// amountForRow permite filtrar pelo valor no contexto da lista: com filtro
// por responsável, o mínimo/máximo compara só a parte daquela pessoa na
// compra dividida, não a parcela inteira.
export function filterExpenseRows(rows, filters, amountForRow = row => row.installment.amount) {
  const normalize = value => String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase();
  const name = normalize(filters.name).trim();
  const minimumAmount = filters.minimumAmount === "" ? null : Number(filters.minimumAmount);
  const maximumAmount = filters.maximumAmount === "" ? null : Number(filters.maximumAmount);
  const fromDate = String(filters.fromDate || "");
  const toDate = String(filters.toDate || "");

  return rows.filter(row => {
    const { expense } = row;
    const amount = amountForRow(row);
    return (!name || normalize(expense.description).includes(name)) &&
    (minimumAmount === null || amount >= minimumAmount) &&
    (maximumAmount === null || amount <= maximumAmount) &&
    (!fromDate || expense.date >= fromDate) &&
    (!toDate || expense.date <= toDate);
  });
}
