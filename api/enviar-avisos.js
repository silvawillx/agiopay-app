// AGIOPAY — GET /api/enviar-avisos
// Rotina diária (a Vercel chama sozinha, ver "crons" no vercel.json): manda para cada aparelho que ativou
// os avisos o resumo "cobranças de hoje + atrasadas". Só a rotina pode chamar: exige o CRON_SECRET.
//   CRON_SECRET                 um texto aleatório qualquer, criado por você nas variáveis da Vercel
//   SUPABASE_SERVICE_ROLE_KEY   a mesma já usada nas outras rotas

import { timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { criarEnvio, enviarAvisos } from "../server/avisos.js";

function mesmoTexto(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") return res.status(405).json({ erro: "Método não permitido." });
  const segredo = process.env.CRON_SECRET;
  if (!segredo) return res.status(503).json({ erro: "Falta a variável CRON_SECRET na Vercel." });
  const recebido = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!recebido || !mesmoTexto(recebido, segredo)) return res.status(401).json({ erro: "Não autorizado." });

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const chaveServico = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !chaveServico) return res.status(500).json({ erro: "Servidor sem configuração do banco." });

  const supa = createClient(url, chaveServico, { auth: { autoRefreshToken: false, persistSession: false } });
  try {
    const enviar = await criarEnvio(supa);
    const stats = await enviarAvisos({ supa, enviar });
    return res.status(200).json({ ok: true, ...stats });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("AGIOPAY enviar-avisos —", e?.message || e);
    return res.status(500).json({ erro: "Não deu para enviar os avisos agora." });
  }
}
