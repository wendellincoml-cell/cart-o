const monthKey = date => String(date || "").slice(0, 7);

export function installmentForMonth(expense, month) {
  if (expense.amountIsInstallment) {
    const startYear = Number(expense.installmentStartMonth.slice(0, 4));
    const startMonth = Number(expense.installmentStartMonth.slice(5, 7));
    const targetYear = Number(month.slice(0, 4));
    const targetMonth = Number(month.slice(5, 7));
    const index = (targetYear - startYear) * 12 + targetMonth - startMonth;
    const number = Number(expense.installmentStartNumber || 1) + index;
    const count = Number(expense.installments || 1);
    if (index < 0 || number > count) return null;
    return { number, count, amount: Number(expense.amount) };
  }
  const startYear = Number(monthKey(expense.date).slice(0, 4));
  const startMonth = Number(monthKey(expense.date).slice(5, 7));
  const targetYear = Number(month.slice(0, 4));
  const targetMonth = Number(month.slice(5, 7));
  const index = (targetYear - startYear) * 12 + targetMonth - startMonth;
  const count = Number(expense.installments || 1);
  if (index < 0 || index >= count) return null;
  const portion = Math.round((Number(expense.amount) / count + Number.EPSILON) * 100) / 100;
  const amount = index === count - 1
    ? Math.round((Number(expense.amount) - portion * (count - 1) + Number.EPSILON) * 100) / 100
    : portion;
  return { number: index + 1, count, amount };
}
