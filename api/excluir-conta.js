// AGIOPAY — POST /api/excluir-conta
// A pessoa exclui a própria conta e todos os dados dela. Corpo: { confirmar: "EXCLUIR" }.
// Se tiver assinatura paga, ela é cancelada no Asaas antes (sem reembolso automático; para
// reembolso use "Cancelar assinatura" dentro dos 7 dias). Mesmas variáveis do /api/assinar.

import { createClient } from "@supabase/supabase-js";
import { criarAsaas } from "../server/asaas.js";
import { excluirConta, confirmacaoValida } from "../server/conta.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ erro: "Método não permitido." });

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const chaveServico = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !chaveServico) return res.status(500).json({ erro: "Servidor sem configuração do banco." });

  const supa = createClient(url, chaveServico, { auth: { autoRefreshToken: false, persistSession: false } });
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) return res.status(401).json({ erro: "Faça login." });
  const { data: quem, error: errQuem } = await supa.auth.getUser(token);
  if (errQuem || !quem?.user) return res.status(401).json({ erro: "Sessão expirada. Faça login de novo." });

  const corpo = typeof req.body === "string" ? (() => { try { return JSON.parse(req.body || "{}"); } catch { return {}; } })() : req.body || {};
  if (!confirmacaoValida(corpo.confirmar)) return res.status(400).json({ erro: "Digite EXCLUIR para confirmar." });

  // sem chave do Asaas não dá para ter certeza de que a cobrança parou: só segue se a conta nunca assinou
  const asaas = process.env.ASAAS_API_KEY ? criarAsaas({ apiKey: process.env.ASAAS_API_KEY, ambiente: process.env.ASAAS_AMBIENTE || "sandbox" }) : null;
  if (!asaas) {
    const { data: ass } = await supa.from("assinaturas").select("asaas_subscription_id").eq("user_id", quem.user.id).maybeSingle();
    if (ass?.asaas_subscription_id) return res.status(503).json({ erro: "O pagamento não está configurado agora, então não dá para encerrar sua assinatura com segurança. Tente de novo mais tarde." });
  }
  try {
    await excluirConta({ supa, asaas: asaas || { cancelarAssinatura: async () => {}, excluirCliente: async () => {} }, usuario: { id: quem.user.id } });
    return res.status(200).json({ ok: true });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("AGIOPAY excluir-conta —", e.status || "", e.message, e.detalhes || "");
    return res.status(502).json({ erro: "Não deu para excluir agora. Seus dados continuam como estavam. Tente de novo." });
  }
}
