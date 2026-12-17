const csvCell = value => {
  const text = String(value ?? "");
  const safeText = /^[\u0000-\u0020]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replaceAll('"', '""')}"`;
};
const csvMoney = value => Number(value || 0).toFixed(2).replace(".", ",");

// CSV com escopo explícito e visões separadas: "por pessoa" e "por
// cartão" são duas leituras do mesmo total — somar as duas seções dobra o
// valor. Cada seção tem cabeçalho e total próprios; a contagem por pessoa
// é de participações (compra dividida conta para cada participante) e a
// por cartão é de compras.
export function buildMonthlyReportCsv(report, month, scopeLabel = "") {
  const ownersTotal = report.owners.reduce(
    (sum, row) => sum + Math.round(Number(row.total || 0) * 100), 0) / 100;
  const cardsTotal = report.cards.reduce(
    (sum, row) => sum + Math.round(Number(row.total || 0) * 100), 0) / 100;
  const rows = [
    ["Relatório mensal", month],
    ...(scopeLabel ? [["Escopo", scopeLabel]] : []),
    ["Aviso", "Por pessoa e por cartão são visões alternativas do mesmo total. Não some as duas seções."],
    [],
    ["Visão: por pessoa (participações)"],
    ["Pessoa", "Participações", "Total"],
    ...report.owners.map(row => [row.user.name, row.count, csvMoney(row.total)]),
    ["Total por pessoa", "", csvMoney(ownersTotal)],
    [],
    ["Visão: por cartão (compras)"],
    ["Cartão", "Compras", "Total bruto", "Pago", "Saldo em aberto"],
    ...report.cards.map(row => [
      row.card.name,
      row.count,
      csvMoney(row.gross ?? row.total),
      row.paid === undefined ? "" : csvMoney(row.paid),
      row.open === undefined ? "" : csvMoney(row.open)
    ]),
    ["Total por cartão", "", csvMoney(cardsTotal), "", ""]
  ];
  return `\uFEFF${rows.map(row => row.map(csvCell).join(";")).join("\r\n")}`;
}
