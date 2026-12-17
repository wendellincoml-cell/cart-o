import {
  cumulativeInstallmentCents,
  fromCents,
  installmentAmountCents,
  installmentForMonth,
  monthForInstallment,
  toCents
} from "./expense-installments.js";

// Divisão igual em centavos, determinística: os primeiros participantes
// (por id) levam o centavo restante. Valores negativos (crédito dividido)
// seguem a mesma regra com sinal. Quem chama valida que ninguém fica com
// R$ 0,00 quando o valor é pequeno demais para o número de participantes.
export function splitAmountEqually(amount, userIds) {
  const participants = [...new Set(userIds)].sort();
  if (!participants.length) throw new Error("A divisão exige pelo menos um usuário autorizado.");
  const totalCents = toCents(amount);
  const sign = totalCents < 0 ? -1 : 1;
  const absolute = Math.abs(totalCents);
  const baseCents = Math.floor(absolute / participants.length);
  const remainderCents = absolute - baseCents * participants.length;
  return participants.map((userId, index) => ({
    userId,
    amount: fromCents(sign * (baseCents + (index < remainderCents ? 1 : 0)))
  }));
}

// Alocação cumulativa da divisão parcelada.
//
// A regra antiga reaplicava a proporção em cada mês isoladamente: o
// centavo de arredondamento caía sempre nos mesmos participantes e, ao
// fim das parcelas, a soma por pessoa divergia da parte gravada (ex.:
// R$ 100 em 12x entre 5 pessoas somava R$ 20,05/R$ 19,93 para o admin e
// R$ 20,00 para cada membro). Agora a alocação é cumulativa: até a
// parcela k, cada pessoa acumulou a sua proporção do total acumulado até
// k (maior resto em centavos), e o valor do mês é a diferença entre os
// acumulados. Com isso, ao mesmo tempo:
//   - a soma das partes no mês é exatamente a parcela;
//   - a soma de todas as parcelas por pessoa é exatamente a parte dela;
//   - a prévia do formulário é o valor que a pessoa verá na fatura.
//
// Para o membro, o servidor envia `ownMonthlyShares` (só os valores
// mensais da própria parte, calculados sobre a divisão completa), então
// admin e membro veem o mesmo valor em cada mês sem vazar os valores dos
// outros participantes.
function cumulativeShareCents(shareTotalsCents, cumulativeTotalCents) {
  const totalShareCents = shareTotalsCents.reduce((sum, cents) => sum + cents, 0);
  if (totalShareCents === 0) return shareTotalsCents.map(() => 0);
  const exact = shareTotalsCents.map(cents =>
    cumulativeTotalCents * cents / totalShareCents);
  const floored = exact.map(value => Math.floor(value));
  let remainder = cumulativeTotalCents - floored.reduce((sum, cents) => sum + cents, 0);
  const byLargestRemainder = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  // remainder fica entre 0 e o número de participantes; o laço também
  // protege contra resíduo de ponto flutuante em valores negativos.
  let cursor = 0;
  while (remainder > 0 && byLargestRemainder.length) {
    floored[byLargestRemainder[cursor % byLargestRemainder.length].index] += 1;
    remainder -= 1;
    cursor += 1;
  }
  while (remainder < 0 && byLargestRemainder.length) {
    floored[byLargestRemainder[byLargestRemainder.length - 1 - (cursor % byLargestRemainder.length)].index] -= 1;
    remainder += 1;
    cursor += 1;
  }
  return floored;
}

export function getInstallmentShares(expense, installment) {
  const shares = expense.shares || [];
  if (!shares.length) return [];
  // Visão do membro: valores mensais da própria parte vindos do servidor.
  if (Array.isArray(expense.ownMonthlyShares) && expense.ownMonthlyShares.length) {
    const own = expense.ownMonthlyShares.find(entry =>
      Number(entry.number) === Number(installment.number));
    if (own) return shares.map(share => ({ ...share, amount: fromCents(toCents(own.amount)) }));
  }
  const count = Math.max(1, Number(installment.count || expense.installments || 1));
  const number = Math.min(count, Math.max(1, Number(installment.number || 1)));
  // Base gravada: compra manual guarda o total; importada guarda o valor
  // de cada parcela — o total da parte é parcela × número de parcelas.
  const shareTotalsCents = shares.map(share =>
    toCents(share.amount) * (expense.amountIsInstallment ? count : 1));
  const totalCents = shareTotalsCents.reduce((sum, cents) => sum + cents, 0);
  const cumulativeTotal = expense.amountIsInstallment
    ? toCents(installment.amount) * number
    : cumulativeInstallmentCents(totalCents, count, number);
  const cumulativePrevious = expense.amountIsInstallment
    ? toCents(installment.amount) * (number - 1)
    : cumulativeInstallmentCents(totalCents, count, number - 1);
  const through = cumulativeShareCents(shareTotalsCents, cumulativeTotal);
  const before = cumulativeShareCents(shareTotalsCents, cumulativePrevious);
  return shares.map((share, index) => ({
    ...share,
    amount: fromCents(through[index] - before[index])
  }));
}

// Série mensal da parte de um participante, calculada sobre a divisão
// completa. O servidor usa isto para enviar ao membro apenas os valores
// dele, mês a mês, iguais aos que o admin enxerga.
export function getOwnMonthlyShares(expense, userId) {
  const count = Math.max(1, Number(expense.installments || 1));
  const series = [];
  for (let number = 1; number <= count; number++) {
    const month = monthForInstallment(expense, number);
    const installment = installmentForMonth(expense, month);
    if (!installment) continue;
    const share = getInstallmentShares(expense, installment)
      .find(entry => entry.userId === userId);
    if (share) series.push({ number, month, amount: share.amount });
  }
  return series;
}

// Prévia da divisão de compra parcelada no formulário: os campos por
// participante são sobre o total da compra (manual) ou sobre cada parcela
// (importada, amountIsInstallment), mas quem divide quer saber quanto cada
// um paga na fatura do mês de referência. Usa a mesma alocação cumulativa
// da fatura, então a prévia é o valor final de cada pessoa naquele mês.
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
  if (!Number.isFinite(Number(amount)) || Number(amount) === 0) return null;
  const validShares = shares.filter(share =>
    Number.isFinite(Number(share.amount)) && Number(share.amount) !== 0);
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
    monthlyShares: getInstallmentShares(
      { shares: validShares, amountIsInstallment: Boolean(amountIsInstallment), installments: count },
      installment
    )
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
// Atribuir/trocar/dividir responsável nunca altera a parcela nem o total
// da fatura: só redistribui entre pessoas.
export function getExpenseListAmount(row, contextUserId = null) {
  return contextUserId
    ? getUserExpenseAmount(row, contextUserId)
    : row.installment.amount;
}

export function sumExpenseListAmount(rows, contextUserId = null) {
  const totalCents = rows.reduce(
    (sum, row) => sum + toCents(getExpenseListAmount(row, contextUserId)),
    0
  );
  return fromCents(totalCents);
}

// Reescala uma divisão existente para um novo valor preservando a
// proporção original em centavos (maior resto). Usado na edição quando só
// o valor da compra muda: divisão livre quase igual não vira divisão
// igual. Retorna null se algum participante ficaria com R$ 0,00.
export function rescaleShares(shares, newTotalAmount) {
  const currentCents = shares.map(share => toCents(share.amount));
  const currentTotal = currentCents.reduce((sum, cents) => sum + cents, 0);
  const totalCents = toCents(newTotalAmount);
  if (!currentTotal || !totalCents) return null;
  const scaled = cumulativeShareCents(currentCents, totalCents);
  if (scaled.some(cents => cents === 0 || Math.sign(cents) !== Math.sign(totalCents))) {
    return null;
  }
  return shares.map((share, index) => ({
    userId: share.userId,
    amount: fromCents(scaled[index])
  }));
}

export { installmentAmountCents };
