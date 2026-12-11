// AGIOPAY — aviso diário no celular/PC (notificação push): cobranças de hoje e atrasadas.
//
// - Todo dia de manhã (horário de Brasília) uma rotina (api/enviar-avisos) calcula, para cada pessoa que
//   ativou os avisos, quanto tem para receber hoje e quanto está atrasado, e manda UM aviso por aparelho.
// - O aviso NUNCA leva nome de cliente: ele aparece na tela bloqueada. Só quantidades e valores.
// - O cálculo é o mesmo do app (src/calculo.js), então o número do aviso é igual ao da aba "Hoje".
// - As chaves do envio (VAPID) são criadas pelo próprio servidor na primeira vez e guardadas em config_servidor
//   (tabela que só a chave de serviço enxerga). Ninguém precisa copiar chave nenhuma.

import * as webpush from "web-push";
import { calcularCliente, calcularHoje, emprestimosDeRow, definirRelogio } from "../src/calculo.js";

const FUSO = "America/Sao_Paulo";

// "AAAA-MM-DD" do dia em Brasília (o servidor roda em UTC)
export function dataSP(agora = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit" }).format(agora);
}

const brl = (n) => (Math.round((n || 0) * 100) / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

// ---------- chaves do envio ----------
export async function obterChavesVapid(supa) {
  const ler = async () => {
    const { data, error } = await supa.from("config_servidor").select("valor").eq("chave", "vapid").maybeSingle();
    if (error) throw error;
    return data?.valor || null;
  };
  let v = await ler();
  if (v?.publica && v?.privada) return v;
  const novas = webpush.generateVAPIDKeys();
  // se duas chamadas correrem juntas, só a primeira grava (a outra lê a que ficou)
  const { error } = await supa.from("config_servidor").upsert({ chave: "vapid", valor: { publica: novas.publicKey, privada: novas.privateKey } }, { onConflict: "chave", ignoreDuplicates: true });
  if (error) throw error;
  v = await ler();
  if (!v?.publica || !v?.privada) throw new Error("Não deu para guardar as chaves do envio de avisos.");
  return v;
}

// cria a função que envia de verdade (nos testes entra uma falsa no lugar)
export async function criarEnvio(supa, { assunto = process.env.SITE_URL || "https://agiopay-app.vercel.app" } = {}) {
  const k = await obterChavesVapid(supa);
  webpush.setVapidDetails(assunto, k.publica, k.privada);
  return (sub, payload) =>
    webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), { TTL: 12 * 3600, urgency: "normal" });
}

// ---------- o que dizer ----------
// resumo: { qtdHoje, valorHoje, qtdAtrasados, valorAtrasado }
export function montarAviso(r) {
  const partes = [];
  if (r.qtdHoje > 0) partes.push(`${plural(r.qtdHoje, "cobrança", "cobranças")} para hoje (${brl(r.valorHoje)})`);
  if (r.qtdAtrasados > 0) partes.push(`${plural(r.qtdAtrasados, "atrasada", "atrasadas")} (${brl(r.valorAtrasado)})`);
  if (!partes.length) return null;
  return {
    title: r.qtdHoje > 0 ? "AGIOPAY — cobranças de hoje" : "AGIOPAY — cobranças atrasadas",
    body: partes.join(" · "),
    url: "/",
    tag: "agiopay-diario",
  };
}

// ---------- cálculo por pessoa ----------
export async function buscarDadosDoUsuario(supa, userId) {
  const { data: clientes, error } = await supa.from("clientes").select("*, emprestimos(*, pagamentos(*))").eq("user_id", userId);
  if (error) throw error;
  const parcelas = [];
  for (let from = 0; ; from += 1000) {
    const { data: pg, error: errP } = await supa.from("parcelas").select("*").eq("user_id", userId).order("id").range(from, from + 999);
    if (errP) throw errP;
    parcelas.push(...(pg || []));
    if (!pg || pg.length < 1000) break;
  }
  return { clientes: clientes || [], parcelas };
}

export function resumirDados({ clientes, parcelas }) {
  const porEmp = {};
  parcelas.forEach((p) => { (porEmp[p.emprestimo_id] ||= []).push(p); });
  const enriched = clientes.map((c) => {
    const base = { id: c.id, nome: c.nome, emprestimos: emprestimosDeRow(c, porEmp) };
    return { ...base, calc: calcularCliente(base) };
  });
  const h = calcularHoje(enriched);
  const abertos = h.itens.filter((i) => i.previsto - i.recebido > 0.01); // já pagas não entram no aviso
  return {
    qtdHoje: abertos.length,
    valorHoje: abertos.reduce((s, i) => s + (i.previsto - i.recebido), 0),
    qtdAtrasados: h.atrasados.length,
    valorAtrasado: h.atrasados.reduce((s, a) => s + a.valor, 0),
  };
}

// ---------- rotina diária ----------
// enviar(sub, payload) → Promise; erro com .statusCode 404/410 = aparelho não existe mais
export async function enviarAvisos({ supa, enviar, hoje = dataSP(), agora = () => Date.now(), limiteMs = 240000 }) {
  definirRelogio(() => hoje);
  const t0 = agora();
  const stats = { pessoas: 0, enviados: 0, semNada: 0, removidos: 0, falhas: 0, pulados: 0, incompleto: false };

  const { data: subs, error } = await supa.from("push_subscriptions").select("id, user_id, endpoint, p256dh, auth, ultimo_aviso").or(`ultimo_aviso.is.null,ultimo_aviso.lt.${hoje}`);
  if (error) throw error;
  const porUsuario = new Map();
  (subs || []).forEach((s) => { if (!porUsuario.has(s.user_id)) porUsuario.set(s.user_id, []); porUsuario.get(s.user_id).push(s); });

  for (const [userId, aparelhos] of porUsuario) {
    if (agora() - t0 > limiteMs) { stats.incompleto = true; stats.pulados += aparelhos.length; continue; } // o resto vai na próxima rodada
    stats.pessoas++;
    try {
      const aviso = montarAviso(resumirDados(await buscarDadosDoUsuario(supa, userId)));
      if (!aviso) {
        stats.semNada++;
        await supa.from("push_subscriptions").update({ ultimo_aviso: hoje }).in("id", aparelhos.map((a) => a.id));
        continue;
      }
      for (const a of aparelhos) {
        try {
          await enviar(a, aviso);
          stats.enviados++;
          await supa.from("push_subscriptions").update({ ultimo_aviso: hoje }).eq("id", a.id);
        } catch (e) {
          if (e?.statusCode === 404 || e?.statusCode === 410) {
            stats.removidos++;
            await supa.from("push_subscriptions").delete().eq("id", a.id);
          } else {
            stats.falhas++;
            // eslint-disable-next-line no-console
            console.error("AGIOPAY avisos — falha ao enviar:", e?.statusCode || "", e?.message || e);
          }
        }
      }
    } catch (e) {
      stats.falhas++;
      // eslint-disable-next-line no-console
      console.error("AGIOPAY avisos — falha ao calcular:", e?.message || e);
    }
  }
  return stats;
}

// aviso de teste (botão no app): vai só para os aparelhos da própria pessoa
export async function enviarTeste({ supa, enviar, userId }) {
  const { data: subs, error } = await supa.from("push_subscriptions").select("id, endpoint, p256dh, auth").eq("user_id", userId);
  if (error) throw error;
  let enviados = 0;
  for (const a of subs || []) {
    try {
      await enviar(a, { title: "AGIOPAY — teste", body: "Deu certo! É assim que os avisos de cobrança vão aparecer aqui.", url: "/", tag: "agiopay-teste" });
      enviados++;
    } catch (e) {
      if (e?.statusCode === 404 || e?.statusCode === 410) await supa.from("push_subscriptions").delete().eq("id", a.id);
    }
  }
  return { aparelhos: (subs || []).length, enviados };
}
