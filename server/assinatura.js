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
// formas de pagamento que a pessoa pode escolher no app (qualquer outra vira "escolher no Asaas")
const FORMAS = new Set(["PIX", "CREDIT_CARD", "BOLETO"]);

// formaPagamento: "PIX" | "CREDIT_CARD" | "BOLETO" (ou vazio = a pessoa escolhe na página do Asaas)
// retorno: endereço do site para onde o Asaas leva a pessoa depois de pagar (opcional)
export async function iniciarAssinatura({ supa, asaas, usuario, cpfCnpj, plano, formaPagamento, retorno, env = process.env, agora = new Date() }) {
  const forma = FORMAS.has(formaPagamento) ? formaPagamento : "UNDEFINED";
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
    // quem já paga só troca o valor; quem ainda não pagou também pode trocar a forma de pagamento
    await asaas.atualizarAssinatura(assinaturaId, { value: escolhido.valor, ...(ass.status !== "ativa" && forma !== "UNDEFINED" ? { billingType: forma } : {}), updatePendingPayments: true });
  } else {
    const dados = {
      customer: clienteId,
      billingType: forma, // UNDEFINED = quem paga escolhe na página do Asaas
      value: escolhido.valor,
      nextDueDate: aindaVale ? dataSP(new Date(ass.valido_ate)) : dataSP(agora), // reativando: a 1ª cobrança é só quando o período pago acaba
      cycle: "MONTHLY",
      description: `Assinatura AGIOPAY — plano ${escolhido.nome}`,
      externalReference: usuario.id,
    };
    let s;
    try {
      // depois de pagar, o Asaas leva a pessoa de volta ao site
      s = await asaas.criarAssinatura(retorno ? { ...dados, callback: { successUrl: retorno, autoRedirect: true } } : dados);
    } catch (e) {
      // o Asaas só aceita o retorno para o site cadastrado na conta; se recusar, cria sem ele
      if (retorno && e.status === 400) s = await asaas.criarAssinatura(dados);
      else throw e;
    }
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
  const r = { url: aberta.invoiceUrl, plano: escolhido.id };
  // PIX: devolve o QR Code para mostrar dentro do app (se não conseguir, a pessoa paga pela página do Asaas)
  if (forma === "PIX" && aberta.id) {
    try {
      const qr = await asaas.qrCodePix(aberta.id);
      if (qr?.payload) r.pix = { imagem: qr.encodedImage || null, copiaECola: qr.payload, expiraEm: qr.expirationDate || null };
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("AGIOPAY pix —", e.status || "", e.message, e.detalhes || "");
    }
  }
  return r;
}

// ---- avisos (webhook) do Asaas ----
const STATUS_POR_EVENTO = {
  PAYMENT_CONFIRMED: "ativa",
  PAYMENT_RECEIVED: "ativa",
  PAYMENT_OVERDUE: "atrasada",
  PAYMENT_REFUNDED: "cancelada", // o dinheiro voltou: não há mais plano pago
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
    const { data, error } = await supa.from("assinaturas").select("user_id, status, reembolsado_em").eq(coluna, valor).maybeSingle();
    if (error) throw error;
    return data;
  };
  let linha = null;
  if (assinaturaId) linha = await procurar("asaas_subscription_id", assinaturaId);
  if (!linha && clienteId) linha = await procurar("asaas_customer_id", clienteId);
  if (!linha && ref) linha = await procurar("user_id", ref);
  if (!linha) return { ok: true, ignorado: "assinatura não encontrada" };
  if (linha.status === "liberada") return { ok: true, ignorado: "conta liberada nunca muda" };

  // estorno (pelo app OU direto no painel do Asaas): o dinheiro voltou, então o plano acaba, o reembolso
  // da conta fica como usado e qualquer pedido de reembolso pendente está resolvido
  const estorno = corpo.event === "PAYMENT_REFUNDED"
    ? { valido_ate: null, reembolsado_em: linha.reembolsado_em || agora.toISOString(), reembolso_pendente_em: null }
    : {};
  const { error } = await supa.from("assinaturas").update({ status: novo, ...(novo === "ativa" ? { valido_ate: null } : {}), ...estorno, atualizado_em: agora.toISOString() }).eq("user_id", linha.user_id);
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
// Dois jeitos, a pessoa escolhe:
//  * reembolsar (só até 7 dias depois do 1º pagamento, uma vez por conta): devolve o valor e o
//    plano acaba na hora;
//  * fim do período (sempre): fica com o plano até o fim do que já pagou e não renova.
// Nada é apagado em nenhum dos dois.
export const DIAS_REEMBOLSO = 7;
const PAGAS_REEMBOLSAVEIS = new Set(["RECEIVED", "CONFIRMED"]); // dinheiro em espécie não dá para estornar pelo Asaas
const DIA = 86400000;

// diz se a pessoa ainda pode pedir o reembolso e até quando o plano vale se cancelar sem reembolso
export async function analisarCancelamento({ supa, asaas, usuario, agora = new Date() }) {
  const { data: ass, error } = await supa.from("assinaturas").select("*").eq("user_id", usuario.id).maybeSingle();
  if (error) throw error;
  if (!ass) throw new ErroHttp(404, "Sua conta ainda não tem assinatura registrada.");
  if (ass.status === "liberada") throw new ErroHttp(409, "Sua conta é liberada: não há assinatura para cancelar.");
  if (!ass.asaas_subscription_id || !["ativa", "atrasada"].includes(ass.status)) {
    throw new ErroHttp(409, "Você não tem uma assinatura ativa para cancelar.");
  }

  const r = { ass, validoAte: null, reembolso: { elegivel: false } };
  if (ass.status !== "ativa") return r; // atrasado: nada pago a mais, cancela na hora

  // até quando o que foi pago vale: a data da próxima cobrança
  try {
    const s = await asaas.obterAssinatura(ass.asaas_subscription_id);
    if (s.status === "ACTIVE" && !s.deleted && s.nextDueDate) {
      const d = new Date(`${s.nextDueDate}T23:59:59-03:00`);
      if (!Number.isNaN(d.getTime()) && d > agora) r.validoAte = d.toISOString();
    }
  } catch (e) {
    if (e.status !== 404) throw e;
  }

  // reembolso: só se houve UM pagamento, pago há no máximo 7 dias, e a conta nunca foi reembolsada
  if (!ass.reembolsado_em) {
    const lista = (await asaas.cobrancasDaAssinatura(ass.asaas_subscription_id)).data || [];
    const pagas = lista.filter((p) => ["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"].includes(p.status));
    const p = pagas.length === 1 && PAGAS_REEMBOLSAVEIS.has(pagas[0].status) ? pagas[0] : null;
    const dia = p && (p.paymentDate || p.confirmedDate || p.clientPaymentDate);
    const pagoEm = dia ? new Date(`${dia}T00:00:00-03:00`) : null;
    if (pagoEm && !Number.isNaN(pagoEm.getTime())) {
      const limite = new Date(pagoEm.getTime() + (DIAS_REEMBOLSO + 1) * DIA - 1000); // o 7º dia inteiro conta
      if (agora <= limite) r.reembolso = { elegivel: true, valor: p.value, cobrancaId: p.id, ate: limite.toISOString() };
    }
  }
  return r;
}

export async function cancelarAssinatura({ supa, asaas, usuario, reembolsar = false, agora = new Date() }) {
  const a = await analisarCancelamento({ supa, asaas, usuario, agora });
  const { ass } = a;
  if (reembolsar && !a.reembolso.elegivel) {
    throw new ErroHttp(409, ass.reembolsado_em ? "Esta conta já usou o reembolso." : `O prazo de ${DIAS_REEMBOLSO} dias para reembolso já passou. Você ainda pode cancelar e ficar com o plano até o fim do período pago.`);
  }

  // 1) encerra a assinatura no Asaas, para não haver nova cobrança (se falhar, nada muda aqui)
  try {
    await asaas.cancelarAssinatura(ass.asaas_subscription_id);
  } catch (e) {
    if (e.status !== 404) throw e;
  }

  const gravar = async (campos) => {
    const { error } = await supa.from("assinaturas").update({ status: "cancelada", atualizado_em: agora.toISOString(), ...campos }).eq("user_id", usuario.id);
    if (error) throw error;
  };

  if (!reembolsar) {
    await gravar({ valido_ate: a.validoAte });
    return { ok: true, reembolsado: false, validoAte: a.validoAte };
  }

  // 2) devolve o dinheiro. Se falhar, a assinatura já está cancelada: a pessoa fica com o plano até o
  //    fim do período e o pedido de reembolso fica marcado para atendimento manual
  try {
    await asaas.estornarCobranca(a.reembolso.cobrancaId);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("AGIOPAY reembolso —", e.status || "", e.message, e.detalhes || "");
    await gravar({ valido_ate: a.validoAte, reembolso_pendente_em: agora.toISOString() });
    return { ok: true, reembolsado: false, reembolsoFalhou: true, validoAte: a.validoAte };
  }
  await gravar({ valido_ate: null, reembolsado_em: agora.toISOString(), reembolso_pendente_em: null });
  return { ok: true, reembolsado: true, valor: a.reembolso.valor, validoAte: null };
}
