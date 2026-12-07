// AGIOPAY — regras da assinatura (criar a cobrança no Asaas e reagir aos avisos de pagamento).
// Fica separado dos arquivos de /api para poder ser testado sem internet.

import { PLANOS_PAGOS, planoPorId } from "./planos.js";

export class ErroHttp extends Error {
  constructor(http, mensagem) {
    super(mensagem);
    this.http = http;
  }
}

const so = (v) => String(v || "").replace(/\D/g, "");

// datas no fuso de Brasília (o Asaas trabalha com dia, não com hora)
const dataSP = (d) => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" }).format(d);

// Cria (ou reaproveita) o cliente e a assinatura no Asaas, no plano escolhido, e devolve
// o link de pagamento. Quem já é assinante e só troca de plano não precisa pagar nada na
// hora: o valor novo vale a partir da próxima cobrança e o limite novo vale já.
// usuario: { id, email, nome }
export async function iniciarAssinatura({ supa, asaas, usuario, cpfCnpj, plano, env = process.env, agora = new Date() }) {
  const escolhido = planoPorId(plano, env);
  if (!escolhido || !PLANOS_PAGOS.includes(escolhido.id)) throw new ErroHttp(400, "Escolha um plano para assinar.");

  const { data: ass, error } = await supa.from("assinaturas").select("*").eq("user_id", usuario.id).maybeSingle();
  if (error) throw error;
  if (!ass) throw new ErroHttp(404, "Sua conta ainda não tem assinatura registrada. Saia e entre de novo.");
  if (ass.status === "liberada") throw new ErroHttp(409, "Sua conta já está liberada.");
  if (ass.status === "ativa" && ass.plano === escolhido.id) throw new ErroHttp(409, `Você já está no plano ${escolhido.nome}.`);
  // cancelou, mas o período que já pagou ainda não acabou: reativar não cobra de novo agora
  const aindaVale = ass.status === "cancelada" && !!ass.valido_ate && new Date(ass.valido_ate) > agora;

  // não deixa escolher um plano menor do que a quantidade de clientes que a pessoa já tem
  if (escolhido.limite != null) {
    const { count, error: e0 } = await supa.from("clientes").select("id", { count: "exact", head: true }).eq("user_id", usuario.id);
    if (e0) throw e0;
    if ((count || 0) > escolhido.limite) {
      throw new ErroHttp(409, `Você tem ${count} clientes e o plano ${escolhido.nome} vai até ${escolhido.limite}. Escolha um plano maior ou apague clientes.`);
    }
  }

  // 1) cliente no Asaas (guarda o id pra não criar de novo)
  let clienteId = ass.asaas_customer_id;
  if (!clienteId) {
    const doc = so(cpfCnpj);
    if (doc.length !== 11 && doc.length !== 14) throw new ErroHttp(400, "Informe um CPF ou CNPJ válido.");
    const c = await asaas.criarCliente({ name: usuario.nome || usuario.email, email: usuario.email, cpfCnpj: doc, externalReference: usuario.id });
    clienteId = c.id;
    const { error: e1 } = await supa.from("assinaturas").update({ asaas_customer_id: clienteId, atualizado_em: new Date().toISOString() }).eq("user_id", usuario.id);
    if (e1) throw e1;
  }

  // 2) assinatura mensal no valor do plano (reaproveita a que já existe, trocando o valor)
  let assinaturaId = ass.asaas_subscription_id;
  if (assinaturaId) {
    try {
      const s = await asaas.obterAssinatura(assinaturaId);
      if (s.status !== "ACTIVE" || s.deleted) assinaturaId = null;
    } catch (e) {
      if (e.status === 404) assinaturaId = null;
      else throw e;
    }
  }
  if (assinaturaId) {
    await asaas.atualizarAssinatura(assinaturaId, { value: escolhido.valor, updatePendingPayments: true });
  } else {
    const s = await asaas.criarAssinatura({
      customer: clienteId,
      billingType: "UNDEFINED", // quem paga escolhe PIX, boleto ou cartão
      value: escolhido.valor,
      nextDueDate: aindaVale ? dataSP(new Date(ass.valido_ate)) : dataSP(agora), // reativando: a 1ª cobrança é só quando o período pago acaba
      cycle: "MONTHLY",
      description: `Assinatura AGIOPAY — plano ${escolhido.nome}`,
      externalReference: usuario.id,
    });
    assinaturaId = s.id;
  }
  const { error: e2 } = await supa.from("assinaturas").update({
    asaas_subscription_id: assinaturaId,
    plano: escolhido.id,
    valido_ate: null,
    ...(aindaVale ? { status: "ativa" } : {}),
    atualizado_em: new Date().toISOString(),
  }).eq("user_id", usuario.id);
  if (e2) throw e2;

  // quem já paga só trocou de plano (ou reativou dentro do período pago): não tem cobrança nova pra pagar agora
  if (ass.status === "ativa" || aindaVale) return { trocouPlano: true, plano: escolhido.id };

  // 3) link da cobrança em aberto
  const lista = await asaas.cobrancasDaAssinatura(assinaturaId);
  const aberta = (lista.data || []).find((p) => (p.status === "PENDING" || p.status === "OVERDUE") && p.invoiceUrl);
  if (!aberta) throw new ErroHttp(409, "Não há cobrança em aberto agora. Se você acabou de pagar, aguarde um instante e toque em “Já paguei, atualizar”.");
  return { url: aberta.invoiceUrl, plano: escolhido.id };
}

// ---- avisos (webhook) do Asaas ----
const STATUS_POR_EVENTO = {
  PAYMENT_CONFIRMED: "ativa",
  PAYMENT_RECEIVED: "ativa",
  PAYMENT_OVERDUE: "atrasada",
  PAYMENT_REFUNDED: "atrasada",
  SUBSCRIPTION_DELETED: "cancelada",
  SUBSCRIPTION_INACTIVATED: "cancelada",
};

export async function tratarEvento({ supa, corpo, agora = new Date() }) {
  const novo = STATUS_POR_EVENTO[corpo?.event];
  if (!novo) return { ok: true, ignorado: "evento sem ação" };

  const pg = corpo.payment || {};
  const sub = corpo.subscription || {};
  const assinaturaId = pg.subscription || sub.id || null;
  const clienteId = pg.customer || sub.customer || null;
  const ref = pg.externalReference || sub.externalReference || null;

  // acha de quem é: pela assinatura, senão pelo cliente, senão pela referência (id do usuário)
  const procurar = async (coluna, valor) => {
    const { data, error } = await supa.from("assinaturas").select("user_id, status").eq(coluna, valor).maybeSingle();
    if (error) throw error;
    return data;
  };
  let linha = null;
  if (assinaturaId) linha = await procurar("asaas_subscription_id", assinaturaId);
  if (!linha && clienteId) linha = await procurar("asaas_customer_id", clienteId);
  if (!linha && ref) linha = await procurar("user_id", ref);
  if (!linha) return { ok: true, ignorado: "assinatura não encontrada" };
  if (linha.status === "liberada") return { ok: true, ignorado: "conta liberada nunca muda" };

  const { error } = await supa.from("assinaturas").update({ status: novo, ...(novo === "ativa" ? { valido_ate: null } : {}), atualizado_em: agora.toISOString() }).eq("user_id", linha.user_id);
  if (error) throw error;
  return { ok: true, status: novo };
}

// ---- conferência direta com o Asaas (plano B do webhook) ----
// Pergunta ao Asaas como estão as cobranças da assinatura e acerta o status da conta.
// Serve pra liberar logo depois do pagamento e pra recuperar se algum aviso se perder.
const PAGAS = new Set(["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"]);

export async function sincronizarAssinatura({ supa, asaas, usuario, agora = new Date() }) {
  const { data: ass, error } = await supa.from("assinaturas").select("*").eq("user_id", usuario.id).maybeSingle();
  if (error) throw error;
  if (!ass) throw new ErroHttp(404, "Sua conta ainda não tem assinatura registrada.");
  if (ass.status === "liberada") return { status: "liberada", mudou: false };
  if (!ass.asaas_subscription_id) return { status: ass.status, mudou: false };

  let sub;
  try {
    sub = await asaas.obterAssinatura(ass.asaas_subscription_id);
  } catch (e) {
    if (e.status === 404) return { status: ass.status, mudou: false };
    throw e;
  }
  if (sub.status !== "ACTIVE" || sub.deleted) return { status: ass.status, mudou: false };

  const lista = (await asaas.cobrancasDaAssinatura(ass.asaas_subscription_id)).data || [];
  const vencida = lista.some((p) => p.status === "OVERDUE");
  const paga = lista.some((p) => PAGAS.has(p.status));
  const novo = vencida ? "atrasada" : paga ? "ativa" : ass.status;
  if (novo === ass.status) return { status: ass.status, mudou: false };

  const { error: e2 } = await supa.from("assinaturas").update({ status: novo, atualizado_em: agora.toISOString() }).eq("user_id", usuario.id);
  if (e2) throw e2;
  return { status: novo, mudou: true };
}

// ---- cancelar a assinatura (quem paga cancela sozinho) ----
// A pessoa continua com o plano até o fim do período que já pagou (a data da próxima cobrança).
// Depois disso a conta volta ao Grátis. Nada é apagado.
export async function cancelarAssinatura({ supa, asaas, usuario, agora = new Date() }) {
  const { data: ass, error } = await supa.from("assinaturas").select("*").eq("user_id", usuario.id).maybeSingle();
  if (error) throw error;
  if (!ass) throw new ErroHttp(404, "Sua conta ainda não tem assinatura registrada.");
  if (ass.status === "liberada") throw new ErroHttp(409, "Sua conta é liberada: não há assinatura para cancelar.");
  if (!ass.asaas_subscription_id || !["ativa", "atrasada"].includes(ass.status)) {
    throw new ErroHttp(409, "Você não tem uma assinatura ativa para cancelar.");
  }

  // até quando o que foi pago vale: só se a conta está em dia e o Asaas informa a próxima cobrança
  let validoAte = null;
  if (ass.status === "ativa") {
    try {
      const s = await asaas.obterAssinatura(ass.asaas_subscription_id);
      if (s.status === "ACTIVE" && !s.deleted && s.nextDueDate) {
        const d = new Date(`${s.nextDueDate}T23:59:59-03:00`);
        if (!Number.isNaN(d.getTime()) && d > agora) validoAte = d.toISOString();
      }
    } catch (e) {
      if (e.status !== 404) throw e;
    }
  }

  // primeiro cancela no Asaas (se falhar, nada muda aqui); se lá já não existe, segue
  try {
    await asaas.cancelarAssinatura(ass.asaas_subscription_id);
  } catch (e) {
    if (e.status !== 404) throw e;
  }
  const { error: e2 } = await supa.from("assinaturas").update({ status: "cancelada", valido_ate: validoAte, atualizado_em: agora.toISOString() }).eq("user_id", usuario.id);
  if (e2) throw e2;
  return { ok: true, validoAte };
}
