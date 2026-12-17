const monthKey = date => String(date || "").slice(0, 7);
const monthIndex = month =>
  Number(String(month).slice(0, 4)) * 12 + Number(String(month).slice(5, 7));

export const toCents = value => Math.round(Number(value || 0) * 100);
export const fromCents = cents => cents / 100;

// Distribui um total em centavos entre as parcelas sem concentrar o resto
// na última: as primeiras `remainder` parcelas levam um centavo a mais, a
// diferença entre parcelas é no máximo R$ 0,01 e nenhuma parcela fica
// negativa quando o total é positivo (R$ 1,00 em 36x vira 28x R$ 0,03 e
// 8x R$ 0,02). Totais negativos (crédito) seguem a mesma regra com sinal.
export function installmentAmountCents(totalCents, count, number) {
  const total = Math.trunc(Number(totalCents) || 0);
  const installments = Math.max(1, Math.trunc(Number(count) || 1));
  const index = Math.min(installments, Math.max(1, Math.trunc(Number(number) || 1)));
  const sign = total < 0 ? -1 : 1;
  const absolute = Math.abs(total);
  const base = Math.floor(absolute / installments);
  const remainder = absolute - base * installments;
  return sign * (base + (index <= remainder ? 1 : 0));
}

export function cumulativeInstallmentCents(totalCents, count, throughNumber) {
  const installments = Math.max(1, Math.trunc(Number(count) || 1));
  const through = Math.min(installments, Math.max(0, Math.trunc(Number(throughNumber) || 0)));
  let sum = 0;
  for (let number = 1; number <= through; number++) {
    sum += installmentAmountCents(totalCents, installments, number);
  }
  return sum;
}

// Uma compra pode nascer já em andamento (importação de fatura ou
// lançamento manual com parcela atual): installmentStartMonth é o mês da
// fatura em que cai a parcela installmentStartNumber — inclusive compra à
// vista, cuja data pode ser do mês anterior ao da fatura. Meses anteriores
// a ele não ganham lançamento — só as parcelas restantes aparecem,
// numeradas até o total. Sem esses campos, vale o comportamento antigo: a
// parcela 1 cai no mês da compra. amountIsInstallment indica que amount já
// é o valor de cada parcela (lido da fatura); sem ele, amount é o total
// dividido entre as parcelas. amount pode ser negativo em lançamento de
// crédito/estorno importado: ele abate o total do cartão/mês.
export function installmentForMonth(expense, month) {
  const count = Number(expense.installments || 1);
  const hasStart = /^\d{4}-(0[1-9]|1[0-2])$/.test(expense.installmentStartMonth || "");
  const startMonth = hasStart ? expense.installmentStartMonth : monthKey(expense.date);
  const startNumber = hasStart ? Number(expense.installmentStartNumber || 1) : 1;
  const index = monthIndex(month) - monthIndex(startMonth);
  const number = startNumber + index;
  if (index < 0 || number < 1 || number > count) return null;
  if (expense.amountIsInstallment) {
    return { number, count, amount: fromCents(toCents(expense.amount)) };
  }
  return {
    number,
    count,
    amount: fromCents(installmentAmountCents(toCents(expense.amount), count, number))
  };
}

// Mês da fatura de uma parcela específica (para montar a série mensal da
// parte de um membro sem vazar os valores dos outros participantes).
export function monthForInstallment(expense, number) {
  const hasStart = /^\d{4}-(0[1-9]|1[0-2])$/.test(expense.installmentStartMonth || "");
  const startMonth = hasStart ? expense.installmentStartMonth : monthKey(expense.date);
  const startNumber = hasStart ? Number(expense.installmentStartNumber || 1) : 1;
  const index = monthIndex(startMonth) + (Number(number) - startNumber);
  const year = Math.floor((index - 1) / 12);
  const month = index - year * 12;
  return `${year}-${String(month).padStart(2, "0")}`;
}
