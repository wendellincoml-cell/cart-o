const monthKey = date => String(date || "").slice(0, 7);
const monthIndex = month =>
  Number(String(month).slice(0, 4)) * 12 + Number(String(month).slice(5, 7));

// Uma compra pode nascer já em andamento (importação de fatura ou
// lançamento manual com parcela atual): installmentStartMonth é o mês da
// fatura em que cai a parcela installmentStartNumber — inclusive compra à
// vista, cuja data pode ser do mês anterior ao da fatura. Meses anteriores
// a ele não ganham lançamento — só as parcelas restantes aparecem,
// numeradas até o total. Sem esses campos, vale o comportamento antigo: a
// parcela 1 cai no mês da compra. amountIsInstallment indica que amount já
// é o valor de cada parcela (lido da fatura); sem ele, amount é o total
// dividido igualmente.
export function installmentForMonth(expense, month) {
  const count = Number(expense.installments || 1);
  const hasStart = /^\d{4}-(0[1-9]|1[0-2])$/.test(expense.installmentStartMonth || "");
  const startMonth = hasStart ? expense.installmentStartMonth : monthKey(expense.date);
  const startNumber = hasStart ? Number(expense.installmentStartNumber || 1) : 1;
  const index = monthIndex(month) - monthIndex(startMonth);
  const number = startNumber + index;
  if (index < 0 || number < 1 || number > count) return null;
  if (expense.amountIsInstallment) {
    return { number, count, amount: Number(expense.amount) };
  }
  const portion = Math.round((Number(expense.amount) / count + Number.EPSILON) * 100) / 100;
  const amount = number === count
    ? Math.round((Number(expense.amount) - portion * (count - 1) + Number.EPSILON) * 100) / 100
    : portion;
  return { number, count, amount };
}
