import { installmentForMonth } from "./expense-installments.js";

export function splitAmountEqually(amount, userIds) {
  const participants = [...new Set(userIds)].sort();
  if (!participants.length) throw new Error("A divisão exige pelo menos um usuário autorizado.");
  const totalCents = Math.round(Number(amount) * 100);
  const baseCents = Math.floor(totalCents / participants.length);
  const remainderCents = totalCents - baseCents * participants.length;
  return participants.map((userId, index) => ({
    userId,
    amount: (baseCents + (index < remainderCents ? 1 : 0)) / 100
  }));
}

// A parte de cada participante numa parcela segue a proporção do valor
// guardado em expense_shares (divisão igual ou valores livres por pessoa):
// quem ficou com 70% do total paga 70% de cada parcela. O arredondamento em
// centavos usa o maior resto, então as partes sempre somam a parcela exata.
// Para o membro, a sessão só traz a própria parte e o valor da compra já é
// essa parte — a proporção dele é 100% da parcela exibida, como antes.
export function getInstallmentShares(expense, installment) {
  const shares = expense.shares || [];
  if (!shares.length) return [];
  const shareCents = shares.map(share => Math.round(Number(share.amount) * 100));
  const totalShareCents = shareCents.reduce((sum, cents) => sum + cents, 0);
  if (totalShareCents <= 0) {
    return splitAmountEqually(installment.amount, shares.map(share => share.userId))
      .map(share => ({
        ...shares.find(existing => existing.userId === share.userId),
        amount: share.amount
      }));
  }
  const installmentCents = Math.round(Number(installment.amount) * 100);
  const exact = shareCents.map(cents => installmentCents * cents / totalShareCents);
  const floored = exact.map(value => Math.floor(value));
  let remainder = installmentCents - floored.reduce((sum, cents) => sum + cents, 0);
  const byLargestRemainder = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (const { index } of byLargestRemainder) {
    if (remainder <= 0) break;
    floored[index] += 1;
    remainder -= 1;
  }
  return shares.map((share, index) => ({ ...share, amount: floored[index] / 100 }));
}

// Prévia da divisão de compra parcelada no formulário: os campos por
// participante são sobre o total da compra (manual) ou sobre cada parcela
// (importada, amountIsInstallment), mas quem divide quer saber quanto cada
// um paga na fatura do mês de referência. Devolve a parcela desse mês e a
// parte de cada participante nela, na mesma proporção/arredondamento de
// getInstallmentShares — a soma mensal fecha exatamente com a parcela.
export function getSplitInstallmentPreview({
  amount,
  installments = 1,
  currentInstallment = 1,
  referenceMonth = "",
  amountIsInstallment = false,
  shares = []
} = {}) {
  const count = Number(installments) || 1;
  const current = Number(currentInstallment) || 1;
  if (count <= 1 || current < 1 || current > count) return null;
  if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) return null;
  const validShares = shares.filter(share =>
    Number.isFinite(Number(share.amount)) && Number(share.amount) > 0);
  if (validShares.length < 2) return null;
  const installment = installmentForMonth({
    amount: Number(amount),
    installments: count,
    amountIsInstallment: Boolean(amountIsInstallment),
    installmentStartNumber: current,
    installmentStartMonth: referenceMonth,
    date: `${referenceMonth}-01`
  }, referenceMonth);
  if (!installment) return null;
  return {
    number: installment.number,
    count: installment.count,
    installmentAmount: installment.amount,
    remainingCount: count - current + 1,
    monthlyShares: getInstallmentShares({ shares: validShares }, installment)
  };
}

export function getUserExpenseAmount(row, userId) {
  if (row.expense.shares?.length) {
    return getInstallmentShares(row.expense, row.installment)
      .find(share => share.userId === userId)?.amount || 0;
  }
  return row.expense.userId === userId ? row.installment.amount : 0;
}

// Valor de uma linha da lista de compras: sem pessoa em contexto (fatura do
// admin sem filtro, compras sem responsável) é a parcela inteira; com uma
// pessoa em contexto (filtro por responsável, "Minhas compras") é somente a
// parte dela — compra dividida nunca entra inteira no total de um membro.
export function getExpenseListAmount(row, contextUserId = null) {
  return contextUserId
    ? getUserExpenseAmount(row, contextUserId)
    : row.installment.amount;
}

export function sumExpenseListAmount(rows, contextUserId = null) {
  const totalCents = rows.reduce(
    (sum, row) => sum + Math.round(getExpenseListAmount(row, contextUserId) * 100),
    0
  );
  return totalCents / 100;
}
