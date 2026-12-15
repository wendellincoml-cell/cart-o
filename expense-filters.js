export function filterExpenseRows(rows, filters) {
  const normalize = value => String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase();
  const name = normalize(filters.name).trim();
  const minimumAmount = filters.minimumAmount === "" ? null : Number(filters.minimumAmount);
  const maximumAmount = filters.maximumAmount === "" ? null : Number(filters.maximumAmount);
  const fromDate = String(filters.fromDate || "");
  const toDate = String(filters.toDate || "");

  return rows.filter(({ expense, installment }) =>
    (!name || normalize(expense.description).includes(name)) &&
    (minimumAmount === null || installment.amount >= minimumAmount) &&
    (maximumAmount === null || installment.amount <= maximumAmount) &&
    (!fromDate || expense.date >= fromDate) &&
    (!toDate || expense.date <= toDate)
  );
}
