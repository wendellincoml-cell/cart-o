const csvCell = value => {
  const text = String(value ?? "");
  const safeText = /^[\u0000-\u0020]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replaceAll('"', '""')}"`;
};

export function buildMonthlyReportCsv(report, month) {
  const rows = [
    ["Fatura", "Tipo", "Nome", "Quantidade de compras", "Total previsto"],
    ...report.owners.map(row => [
      month,
      "Pessoa",
      row.user.name,
      row.count,
      Number(row.total).toFixed(2).replace(".", ",")
    ]),
    ...report.cards.map(row => [
      month,
      "Cartão",
      row.card.name,
      row.count,
      Number(row.total).toFixed(2).replace(".", ",")
    ])
  ];
  return `\uFEFF${rows.map(row => row.map(csvCell).join(";")).join("\r\n")}`;
}
