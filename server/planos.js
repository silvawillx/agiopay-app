// AGIOPAY — planos por quantidade de clientes.
// Fonte ÚNICA dos preços: o app busca em /api/planos, então trocar um valor aqui (ou
// pela variável de ambiente do plano) muda o app e a cobrança do Asaas ao mesmo tempo.
// Os LIMITES de clientes também existem no banco (função limite_do_plano): se mudar
// um limite aqui, mude lá também.

export const PLANOS = [
  { id: "gratis", nome: "Grátis", limite: 10, valor: 0 },
  { id: "basico", nome: "Básico", limite: 50, valor: 29.9, env: "ASAAS_VALOR_BASICO" },
  { id: "profissional", nome: "Profissional", limite: 100, valor: 44.9, env: "ASAAS_VALOR_PROFISSIONAL" },
  { id: "ilimitado", nome: "Ilimitado", limite: null, valor: 79.9, env: "ASAAS_VALOR_ILIMITADO" },
];

export const PLANOS_PAGOS = PLANOS.filter((p) => p.valor > 0).map((p) => p.id);

// lista de planos com o preço em vigor (o valor da variável de ambiente, se houver, vale mais)
export function planosComPreco(env = process.env) {
  return PLANOS.map(({ env: nomeVar, ...p }) => {
    const v = nomeVar ? Number(env[nomeVar]) : 0;
    return { ...p, valor: v > 0 ? Math.round(v * 100) / 100 : p.valor };
  });
}

export function planoPorId(id, env = process.env) {
  return planosComPreco(env).find((p) => p.id === id) || null;
}
