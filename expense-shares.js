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

export function getInstallmentShares(expense, installment) {
  const shares = expense.shares || [];
  if (!shares.length) return [];
  return splitAmountEqually(installment.amount, shares.map(share => share.userId))
    .map(share => ({
      ...shares.find(existing => existing.userId === share.userId),
      amount: share.amount
    }));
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
