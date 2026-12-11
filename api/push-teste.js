// AGIOPAY — POST /api/push-teste
// Botão "Enviar aviso de teste" do app: manda uma notificação de teste para os aparelhos de quem pediu.

import { createClient } from "@supabase/supabase-js";
import { criarEnvio, enviarTeste } from "../server/avisos.js";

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
  try {
    const enviar = await criarEnvio(supa);
    const r = await enviarTeste({ supa, enviar, userId: quem.user.id });
    return res.status(200).json(r);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("AGIOPAY push-teste —", e?.message || e);
    return res.status(502).json({ erro: "Não deu para mandar o teste agora." });
  }
}
