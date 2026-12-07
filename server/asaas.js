// AGIOPAY — cliente mínimo da API do Asaas (roda só no SERVIDOR da Vercel).
// A chave (ASAAS_API_KEY) nunca vai pro navegador: ela só existe como variável
// de ambiente do servidor, SEM o prefixo VITE_.

const URLS = {
  sandbox: "https://api-sandbox.asaas.com/v3", // ambiente de testes: não cobra de verdade
  production: "https://api.asaas.com/v3",
};

export function criarAsaas({ apiKey, ambiente = "sandbox", fetchImpl = globalThis.fetch }) {
  const base = URLS[ambiente] || URLS.sandbox;

  async function chamar(metodo, caminho, corpo) {
    const r = await fetchImpl(base + caminho, {
      method: metodo,
      headers: { "Content-Type": "application/json", access_token: apiKey, "User-Agent": "AGIOPAY" },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error(`Asaas respondeu ${r.status}`);
      e.status = r.status;
      // só as descrições dos erros (nunca o corpo da requisição, que tem CPF/CNPJ)
      e.detalhes = (j.errors || []).map((x) => x.description || x.code).filter(Boolean);
      throw e;
    }
    return j;
  }

  return {
    criarCliente: (dados) => chamar("POST", "/customers", dados),
    criarAssinatura: (dados) => chamar("POST", "/subscriptions", dados),
    // troca o valor da assinatura (e das cobranças ainda não pagas, se updatePendingPayments)
    atualizarAssinatura: (id, dados) => chamar("PUT", `/subscriptions/${encodeURIComponent(id)}`, dados),
    obterAssinatura: (id) => chamar("GET", `/subscriptions/${encodeURIComponent(id)}`),
    // encerra a assinatura: não gera mais cobranças
    cancelarAssinatura: (id) => chamar("DELETE", `/subscriptions/${encodeURIComponent(id)}`),
    // devolve o valor de uma cobrança já paga (cartão ou PIX)
    estornarCobranca: (id) => chamar("POST", `/payments/${encodeURIComponent(id)}/refund`, {}),
    // QR Code do PIX de uma cobrança: { encodedImage, payload, expirationDate }
    qrCodePix: (id) => chamar("GET", `/payments/${encodeURIComponent(id)}/pixQrCode`),
    // remove o cadastro da pessoa no Asaas
    excluirCliente: (id) => chamar("DELETE", `/customers/${encodeURIComponent(id)}`),
    cobrancasDaAssinatura: (id) => chamar("GET", `/subscriptions/${encodeURIComponent(id)}/payments`),
  };
}
