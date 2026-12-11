// AGIOPAY — cálculo de empréstimos, parcelas, atrasos e da lista de "Hoje".
// Usado pelo app (navegador) e pelo aviso diário (servidor): um só lugar, os dois sempre concordam.

// ---- datas sempre no horário LOCAL (toISOString usa UTC e, no Brasil,
// depois das 21h já "vira" o dia seguinte) ----
export const pad2 = (n) => String(n).padStart(2, "0");
export function isoLocal(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
let relogio = null; // () => "AAAA-MM-DD"; o servidor usa isto para contar o dia em Brasília
export function definirRelogio(fn) { relogio = fn; }
export function hojeISO() {
  return relogio ? relogio() : isoLocal(new Date());
}
export function parseISO(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}
export function addDias(iso, n) {
  const d = parseISO(iso);
  d.setDate(d.getDate() + n);
  return isoLocal(d);
}
// soma `n` meses mantendo o mesmo dia (31 → último dia do mês que não tem 31)
export function addMeses(iso, n) {
  const d = parseISO(iso);
  const dia = d.getDate();
  const alvo = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const ultimo = new Date(alvo.getFullYear(), alvo.getMonth() + 1, 0).getDate();
  alvo.setDate(Math.min(dia, ultimo));
  return isoLocal(alvo);
}
export function diasEntreISO(a, b) {
  return Math.round((parseISO(b) - parseISO(a)) / 86400000);
}
export const DIAS_SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
export const fmtData = (iso) => parseISO(iso).toLocaleDateString("pt-BR");
export const fmtDataCurta = (iso) => {
  const d = parseISO(iso);
  return `${DIAS_SEMANA[d.getDay()]} ${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`;
};

// ---- feriados nacionais (fixos + os que dependem da Páscoa) ----
export function pascoa(ano) {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const dia = ((h + l - 7 * m + 114) % 31) + 1;
  return `${ano}-${pad2(mes)}-${pad2(dia)}`;
}
const feriadosCache = {};
export function feriadosDoAno(ano) {
  if (feriadosCache[ano]) return feriadosCache[ano];
  const p = pascoa(ano);
  const f = {
    [`${ano}-01-01`]: "Confraternização Universal",
    [addDias(p, -48)]: "Carnaval",
    [addDias(p, -47)]: "Carnaval",
    [addDias(p, -2)]: "Sexta-feira Santa",
    [`${ano}-04-21`]: "Tiradentes",
    [`${ano}-05-01`]: "Dia do Trabalho",
    [addDias(p, 60)]: "Corpus Christi",
    [`${ano}-09-07`]: "Independência",
    [`${ano}-10-12`]: "N. Sra. Aparecida",
    [`${ano}-11-02`]: "Finados",
    [`${ano}-11-15`]: "Proclamação da República",
    [`${ano}-11-20`]: "Consciência Negra",
    [`${ano}-12-25`]: "Natal",
  };
  feriadosCache[ano] = f;
  return f;
}
export function nomeFeriado(iso) {
  return feriadosDoAno(Number(iso.slice(0, 4)))[iso] || null;
}

// gera as próximas `n` datas de cobrança a partir de `inicio` (inclusive),
// só nos dias da semana marcados, pulando feriados nacionais se pedido
export function gerarDatasCobranca(inicio, n, dias, pularFeriados, excluir = new Set()) {
  const datas = [];
  const puladas = [];
  if (!inicio || !(n > 0) || !dias?.length) return { datas, puladas };
  let d = inicio;
  for (let guard = 0; datas.length < n && guard < 4000; guard++) {
    const wd = parseISO(d).getDay();
    if (dias.includes(wd) && !excluir.has(d)) {
      const fer = pularFeriados ? nomeFeriado(d) : null;
      if (fer) puladas.push({ data: d, nome: fer });
      else datas.push(d);
    }
    d = addDias(d, 1);
  }
  return { datas, puladas };
}

export function primeiraCobrancaApos(dataEmprestimo, dias, pularFeriados) {
  if (!dataEmprestimo) return "";
  return gerarDatasCobranca(addDias(dataEmprestimo, 1), 1, dias, pularFeriados).datas[0] || "";
}

// empréstimo parcelado: o saldo é a soma das parcelas menos o que já foi pago;
// cada baixa (pagamento) aponta pra parcela que ela pagou
export function calcularEmprestimoParcelado(l) {
  const hoje = hojeISO();
  const pagoPorParcela = {};
  (l.pagamentos || []).forEach((p) => {
    if (p.parcelaId) pagoPorParcela[p.parcelaId] = (pagoPorParcela[p.parcelaId] || 0) + p.valor;
  });
  const parcelas = (l.parcelas || []).map((p, idx) => {
    const pago = pagoPorParcela[p.id] || 0;
    const restante = Math.max(0, p.valor - pago);
    const quitada = restante <= 0.01;
    const pagamentos = (l.pagamentos || []).filter((pg) => pg.parcelaId === p.id);
    return {
      ...p,
      numero: idx + 1,
      pago,
      restante,
      quitada,
      pagamentos,
      atrasada: !quitada && p.vencimento < hoje,
      ehHoje: p.vencimento === hoje,
    };
  });
  const totalDevido = parcelas.reduce((s, p) => s + p.valor, 0);
  const totalPago = (l.pagamentos || []).reduce((s, p) => s + p.valor, 0);
  const saldo = Math.max(0, totalDevido - totalPago);
  const status = saldo <= 0.01 ? "positivo" : "negativo";
  const abertas = parcelas.filter((p) => !p.quitada);
  const atrasadas = parcelas.filter((p) => p.atrasada);
  const diasAtraso = atrasadas.length ? diasEntreISO(atrasadas[0].vencimento, hoje) : 0;
  const proxima = abertas[0] || parcelas[parcelas.length - 1];
  const vencimento = proxima ? parseISO(proxima.vencimento) : parseISO(l.dataEmprestimo);
  return {
    parcelado: true,
    parcelas,
    abertas,
    atrasadas,
    pagas: parcelas.length - abertas.length,
    periodos: 1,
    prazoDias: l.prazoDias,
    juros: Math.max(0, totalDevido - l.valor),
    totalDevido,
    totalPago,
    saldo,
    status,
    vencimento,
    diasAtraso,
    atrasado: status === "negativo" && atrasadas.length > 0,
  };
}

// parcelado mensal: juro simples (% ao mês × nº de meses) sobre o valor emprestado,
// dividido em parcelas iguais. A última parcela absorve o arredondamento para a
// soma bater certinho em centavos.
export function calcularParcelasMensais({ valor, taxaMensal, n, primeira }) {
  const jurosMes = Math.round(valor * (taxaMensal || 0) * n) / 100;
  const total = Math.round((valor + jurosMes) * 100) / 100;
  const cada = Math.round((total / n) * 100) / 100;
  const valores = Array.from({ length: n }, (_, i) => (i === n - 1 ? Math.round((total - cada * (n - 1)) * 100) / 100 : cada));
  const datas = Array.from({ length: n }, (_, i) => addMeses(primeira, i));
  return { jurosMes, total, cada, valores, datas };
}

// datas em que o juro diário soma: os próximos `n` dias de cobrança depois do empréstimo
export function datasJurosDiario(dataEmprestimo, dias, pularFeriados, n) {
  if (!dataEmprestimo || !(n > 0) || !dias?.length) return [];
  const ini = primeiraCobrancaApos(dataEmprestimo, dias, pularFeriados);
  return gerarDatasCobranca(ini, n, dias, pularFeriados).datas;
}

// datas de cobrança do pagamento semanal: 7, 14, 21... dias depois do empréstimo (uma por semana)
export function datasJurosSemanal(dataEmprestimo, n) {
  if (!dataEmprestimo || !(n > 0)) return [];
  return Array.from({ length: n }, (_, i) => addDias(dataEmprestimo, 7 * (i + 1)));
}

// empréstimo de juros diário: o juro total combinado (taxa × valor) é dividido
// em partes iguais pelos dias de cobrança; a cada dia de cobrança que passa soma
// uma parte, até chegar no total. O cliente paga quando e quanto puder.
export function calcularEmprestimoJurosDiario(l) {
  const hoje = hojeISO();
  // em centavos pra não acumular erro de arredondamento
  const totalC = Math.round(l.valor * (l.taxaJuros || 0));
  const diaC = l.taxaDia > 0 ? Math.round(l.valor * l.taxaDia) : 0;
  // modelo novo: % por dia × quantidade de dias de cobrança (prazoDias); o juro total é o resultado.
  // modelo antigo (sem taxa por dia): o juro total é dividido igualmente em `prazoDias` dias.
  const nDias = l.prazoDias;
  const datas = datasJurosDiario(l.dataEmprestimo, l.diasCobranca, l.pularFeriados, nDias);
  const n = datas.length || 1;
  const jurosTotal = totalC / 100;
  const jurosAte = (ate) => {
    const c = datas.filter((d) => d <= ate).length;
    if (c >= n) return jurosTotal;
    return diaC > 0 ? Math.min(totalC, c * diaC) / 100 : Math.round((totalC * c) / n) / 100;
  };

  // o juro para de somar no dia em que o empréstimo foi quitado
  const pagamentos = [...(l.pagamentos || [])].sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : 0));
  let acumulado = 0;
  let quitadoEm = null;
  for (const p of pagamentos) {
    acumulado += p.valor;
    if (acumulado >= l.valor + jurosAte(p.data) - 0.01) {
      quitadoEm = p.data;
      break;
    }
  }

  const ate = quitadoEm || hoje;
  const juros = jurosAte(ate);
  const totalDevido = l.valor + juros;
  const totalPago = pagamentos.reduce((s, p) => s + p.valor, 0);
  const saldo = Math.max(0, totalDevido - totalPago);
  const status = saldo <= 0.01 ? "positivo" : "negativo";

  const vencimentoISO = datas.length ? datas[datas.length - 1] : addDias(l.dataEmprestimo, l.prazoDias || 30);
  const diasAtraso = diasEntreISO(vencimentoISO, hoje);
  const atrasado = status === "negativo" && diasAtraso > 0;

  return {
    diario: true,
    periodos: 1,
    prazoDias: l.prazoDias,
    juros,
    jurosTotal,
    jurosDia: diaC > 0 ? diaC / 100 : jurosTotal / n,
    taxaDia: l.taxaDia > 0 ? l.taxaDia : null,
    diasContados: datas.filter((d) => d <= ate).length,
    diasTotal: n,
    totalDevido,
    totalPago,
    saldo,
    status,
    vencimento: parseISO(vencimentoISO),
    diasAtraso,
    atrasado,
    quitadoEm,
  };
}

// ---- pagamento diário (como a tabela de cobrança): o juro é fixo no total (ex.: 20%),
// o cliente paga uma parcela igual por dia de cobrança, e o que não pagou num dia soma
// na cobrança do dia seguinte (rolagem automática, sem parcelas separadas).
const arred2 = (x) => Math.round(x * 100) / 100;

// valor do empréstimo + juro total ÷ vezes = parcela por dia (a última absorve os centavos)
export function parcelaDiaria(valor, jurosTotalPct, vezes) {
  const total = arred2(valor * (1 + (jurosTotalPct || 0) / 100));
  const parcela = arred2(total / vezes);
  return { total, parcela, ultima: arred2(total - parcela * (vezes - 1)) };
}

export function calcularEmprestimoPagamentoDiario(l) {
  const hoje = hojeISO();
  const n = Math.max(1, l.prazoDias || 1);
  // semanal: uma cobrança a cada 7 dias; diário: nos dias de cobrança escolhidos
  const plano = l.jurosSemanal ? datasJurosSemanal(l.dataEmprestimo, n) : datasJurosDiario(l.dataEmprestimo, l.diasCobranca, l.pularFeriados, n);
  const ultima = plano.length ? plano[plano.length - 1] : addDias(l.dataEmprestimo, n);
  const total = arred2(l.valor * (1 + (l.taxaJuros || 0) / 100));
  const vd = l.valorDiario || 0;
  const pagamentos = [...(l.pagamentos || [])].sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : 0));

  const totalPago = pagamentos.reduce((s, p) => s + p.valor, 0);
  let acumulado = 0;
  let quitadoEm = null;
  for (const p of pagamentos) {
    acumulado += p.valor;
    if (acumulado >= total - 0.01) { quitadoEm = p.data; break; }
  }
  const saldo = arred2(Math.max(0, total - totalPago));
  const status = saldo <= 0.01 ? "positivo" : "negativo";

  const kAntes = plano.filter((x) => x < hoje).length;
  const kAte = plano.filter((x) => x <= hoje).length;
  // cobrar até a data: parcela × dias previstos que já chegaram, menos o que já pagou
  // (no último dia previsto e depois, cobra tudo que falta)
  const cobrarEm = (data) => {
    if (status === "positivo") return 0;
    const k = plano.filter((x) => x <= data).length;
    return data >= ultima ? saldo : arred2(Math.min(saldo, Math.max(0, vd * k - totalPago)));
  };
  const cobrarHoje = cobrarEm(hoje);
  const proxima = plano.find((x) => x >= hoje) || null;

  const atrasado = status === "negativo" && (totalPago < vd * kAntes - 0.01 || hoje > ultima);
  let diasAtraso = 0;
  let desdeAtraso = ultima;
  if (atrasado) {
    const iFalta = plano.findIndex((x, i) => x < hoje && vd * (i + 1) - totalPago > 0.01);
    if (iFalta >= 0) { desdeAtraso = plano[iFalta]; diasAtraso = diasEntreISO(plano[iFalta], hoje); }
    if (hoje > ultima && diasEntreISO(ultima, hoje) >= diasAtraso) { desdeAtraso = ultima; diasAtraso = diasEntreISO(ultima, hoje); }
  }

  return {
    pagamentoDiario: true,
    semanal: !!l.jurosSemanal,
    periodos: 1,
    prazoDias: n,
    juros: arred2(total - l.valor),
    valorDiario: vd,
    diasPrevistos: n,
    diaAtual: kAte,
    ultimaData: ultima,
    cobrarHoje,
    ehDiaDeCobranca: plano.includes(hoje),
    proximaCobranca: proxima,
    valorProxima: proxima ? cobrarEm(proxima) : cobrarHoje,
    totalDevido: total,
    totalPago,
    saldo,
    status,
    vencimento: parseISO(ultima),
    diasAtraso,
    desdeAtraso,
    atrasado,
    quitadoEm,
  };
}

export function calcularEmprestimo(l) {
  if (l.pagamentoDiario) return calcularEmprestimoPagamentoDiario(l);
  if (l.parcelado) return calcularEmprestimoParcelado(l);
  if (l.jurosDiario) return calcularEmprestimoJurosDiario(l);
  const hoje = hojeISO();
  const prazoDias = l.prazoDias || 30;
  const taxa = (l.taxaJuros || 0) / 100;
  // quantos períodos de juros já correram até a data `ate`, contando dias
  // inteiros de calendário: o dia do vencimento ainda é do período 1, o
  // período 2 começa no dia seguinte
  const periodosAte = (ate) => Math.max(1, Math.ceil(Math.max(0, diasEntreISO(l.dataEmprestimo, ate)) / prazoDias));
  const devidoAte = (ate) => l.valor * (1 + taxa * periodosAte(ate));

  // os juros param de correr no dia em que o empréstimo foi quitado: sem isso,
  // um empréstimo pago voltava a ficar "em aberto" quando virava o período
  const pagamentos = [...(l.pagamentos || [])].sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : 0));
  let acumulado = 0;
  let quitadoEm = null;
  for (const p of pagamentos) {
    acumulado += p.valor;
    if (acumulado >= devidoAte(p.data) - 0.01) {
      quitadoEm = p.data;
      break;
    }
  }

  const periodos = periodosAte(quitadoEm || hoje);
  const juros = l.valor * taxa * periodos;
  const totalDevido = l.valor + juros;
  const totalPago = pagamentos.reduce((s, p) => s + p.valor, 0);
  const saldo = Math.max(0, totalDevido - totalPago);
  const status = saldo <= 0.01 ? "positivo" : "negativo";

  const vencimentoISO = addDias(l.dataEmprestimo, prazoDias);
  const vencimento = parseISO(vencimentoISO);
  const diasAtraso = diasEntreISO(vencimentoISO, hoje);
  const atrasado = status === "negativo" && diasAtraso > 0;

  return { periodos, prazoDias, juros, totalDevido, totalPago, saldo, status, vencimento, diasAtraso, atrasado, quitadoEm };
}

export function calcularCliente(cliente) {
  const emprestimos = (cliente.emprestimos || []).map((l) => ({ ...l, calc: calcularEmprestimo(l) }));
  const totalEmprestado = emprestimos.reduce((s, l) => s + l.valor, 0);
  const totalDevido = emprestimos.reduce((s, l) => s + l.calc.totalDevido, 0);
  const totalPago = emprestimos.reduce((s, l) => s + l.calc.totalPago, 0);
  const saldo = emprestimos.reduce((s, l) => s + l.calc.saldo, 0);
  const abertos = emprestimos.filter((l) => l.calc.status === "negativo");
  const atrasados = emprestimos.filter((l) => l.calc.atrasado);
  const status = saldo <= 0.01 ? "positivo" : "negativo";
  const diasAtraso = atrasados.length ? Math.max(...atrasados.map((l) => l.calc.diasAtraso)) : 0;
  return { emprestimos, totalEmprestado, totalDevido, totalPago, saldo, abertos, atrasados, status, atrasado: atrasados.length > 0, diasAtraso };
}

// converte as linhas do banco (emprestimos + pagamentos + parcelas) no formato que o cálculo usa
export function emprestimosDeRow(row, parcelasPorEmprestimo = {}) {
  return (row.emprestimos || [])
      .map((l) => ({
        id: l.id,
        valor: Number(l.valor),
        taxaJuros: Number(l.taxa_juros),
        prazoDias: l.prazo_dias,
        dataEmprestimo: l.data_emprestimo,
        garantia: l.garantia || "",
        jurosDiario: l.juros_diario === true,
        jurosSemanal: l.juros_semanal === true,
        parcelasMensais: l.parcelas_mensais === true,
        taxaDia: l.taxa_dia == null ? 0 : Number(l.taxa_dia),
        pagamentoDiario: l.valor_diario != null,
        valorDiario: l.valor_diario == null ? 0 : Number(l.valor_diario),
        parcelado: (Array.isArray(l.dias_cobranca) && l.juros_diario !== true && l.valor_diario == null) || l.parcelas_mensais === true,
        diasCobranca: l.dias_cobranca || [],
        pularFeriados: l.pular_feriados !== false,
        parcelas: (parcelasPorEmprestimo[l.id] || [])
          .map((p) => ({ id: p.id, vencimento: p.vencimento, valor: Number(p.valor) }))
          .sort((a, b) => (a.vencimento < b.vencimento ? -1 : a.vencimento > b.vencimento ? 1 : a.id < b.id ? -1 : 1)),
        // pagamentos ativos contam no saldo; os estornados (baixa cancelada)
        // ficam só no histórico
        pagamentos: (l.pagamentos || [])
          .filter((p) => !p.estornado_em)
          .map((p) => ({ id: p.id, emprestimoId: l.id, data: p.data, valor: Number(p.valor), parcelaId: p.parcela_id || null, pendente: !!p._pendente }))
          .sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : 0)),
        estornos: (l.pagamentos || [])
          .filter((p) => p.estornado_em)
          .map((p) => ({ id: p.id, data: p.data, valor: Number(p.valor), parcelaId: p.parcela_id || null, estornadoEm: p.estornado_em, motivo: p.estornado_motivo || "", pendente: !!p._pendente }))
          .sort((a, b) => (a.estornadoEm < b.estornadoEm ? 1 : -1)),
      }))
      .sort((a, b) => new Date(b.dataEmprestimo) - new Date(a.dataEmprestimo));
}

// aba "Hoje": o que está previsto pra receber hoje, o que já entrou e o que falta
// (recebe os clientes já com .calc = calcularCliente(c))
export function calcularHoje(enriched) {
  const hoje = hojeISO();
  const itens = [];
  const atrasados = [];
  let caixaHoje = 0;
  enriched.forEach((c) => {
    c.calc.emprestimos.forEach((l) => {
      const pagoHoje = l.pagamentos.filter((p) => p.data === hoje).reduce((s, p) => s + p.valor, 0);
      caixaHoje += pagoHoje;
      if (l.calc.parcelado) {
        l.calc.parcelas.forEach((p) => {
          if (p.vencimento !== hoje) return;
          itens.push({
            key: p.id, cliente: c, loan: l, parcela: p,
            rotulo: `parcela ${p.numero}/${l.calc.parcelas.length}`,
            previsto: p.valor, recebido: Math.min(p.pago, p.valor),
          });
        });
        if (l.calc.atrasadas.length > 0) {
          atrasados.push({
            key: l.id, cliente: c, loan: l,
            qtd: l.calc.atrasadas.length,
            valor: l.calc.atrasadas.reduce((s, p) => s + p.restante, 0),
            desde: l.calc.atrasadas[0].vencimento,
          });
        }
      } else if (l.calc.pagamentoDiario) {
        const cd = l.calc;
        const previsto = cd.cobrarHoje + pagoHoje;
        if (cd.ehDiaDeCobranca && (previsto > 0.01 || pagoHoje > 0)) {
          itens.push({
            key: l.id, cliente: c, loan: l, parcela: null,
            rotulo: cd.diaAtual >= cd.diasPrevistos ? (cd.semanal ? "última semana: quitar" : "último dia: quitar") : `${cd.semanal ? "semanal" : "diária"} ${cd.diaAtual}/${cd.diasPrevistos}`,
            previsto, recebido: pagoHoje,
          });
        } else if (cd.atrasado) {
          atrasados.push({ key: l.id, cliente: c, loan: l, qtd: null, valor: cd.cobrarHoje, desde: cd.desdeAtraso });
        }
      } else {
        if (isoLocal(l.calc.vencimento) === hoje && (l.calc.saldo > 0.01 || pagoHoje > 0)) {
          itens.push({
            key: l.id, cliente: c, loan: l, parcela: null,
            rotulo: "pagamento único",
            previsto: l.calc.saldo + pagoHoje, recebido: pagoHoje,
          });
        }
        if (l.calc.atrasado) {
          atrasados.push({
            key: l.id, cliente: c, loan: l, qtd: null, valor: l.calc.saldo,
            desde: isoLocal(l.calc.vencimento),
          });
        }
      }
    });
  });
  // em aberto primeiro, depois os já pagos; dentro de cada grupo, por nome
  itens.sort((a, b) => {
    const pa = a.previsto - a.recebido <= 0.01, pb = b.previsto - b.recebido <= 0.01;
    if (pa !== pb) return pa ? 1 : -1;
    return a.cliente.nome.localeCompare(b.cliente.nome, "pt-BR");
  });
  atrasados.sort((a, b) => (a.desde < b.desde ? -1 : 1));
  const previsto = itens.reduce((s, i) => s + i.previsto, 0);
  const recebido = itens.reduce((s, i) => s + i.recebido, 0);
  return { itens, atrasados, previsto, recebido, falta: Math.max(0, previsto - recebido), caixaHoje };

}
