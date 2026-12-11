// AGIOPAY — GET /api/push-chave
// Devolve a chave PÚBLICA que o navegador precisa para ativar os avisos. Pública de propósito (não é segredo).
// Na primeira vez o servidor cria o par de chaves e guarda em config_servidor.

import { createClient } from "@supabase/supabase-js";
import { obterChavesVapid } from "../server/avisos.js";

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ erro: "Método não permitido." });
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const chaveServico = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !chaveServico) return res.status(500).json({ erro: "Servidor sem configuração do banco." });
  const supa = createClient(url, chaveServico, { auth: { autoRefreshToken: false, persistSession: false } });
  try {
    const k = await obterChavesVapid(supa);
    res.setHeader("Cache-Control", "public, max-age=300");
    return res.status(200).json({ chave: k.publica });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("AGIOPAY push-chave —", e?.message || e);
    return res.status(500).json({ erro: "Os avisos não estão disponíveis agora." });
  }
}
