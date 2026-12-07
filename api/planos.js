// AGIOPAY — GET /api/planos
// Devolve os planos (nome, limite de clientes e preço em vigor). Público: não tem dado de ninguém.

import { planosComPreco } from "../server/planos.js";

export default function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ erro: "Método não permitido." });
  res.setHeader("Cache-Control", "public, max-age=60, s-maxage=300");
  return res.status(200).json({ planos: planosComPreco() });
}
