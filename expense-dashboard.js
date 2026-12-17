import { fromCents, installmentForMonth, toCents } from "./expense-installments.js";
import { getExpenseListAmount, getInstallmentShares, getUserExpenseAmount } from "./expense-shares.js";

export function getMonthExpenseRows(expenses, month) {
  return expenses
    .map(expense => ({ expense, installment: installmentForMonth(expense, month) }))
    .filter(row => row.installment);
}

export function getDashboardRows(expenses, month, cardId = "all") {
  const rows = getMonthExpenseRows(expenses, month);
  return cardId === "all" ? rows : rows.filter(row => row.expense.cardId === cardId);
}

// Totais sempre em centavos inteiros: soma por pessoa e soma por cartão
// partem das mesmas linhas e fecham no mesmo total, inclusive com
// créditos negativos e participantes zerados num mês específico.
export function summarizeOwners(rows, users, contextUserId = null) {
  const totals = new Map(users.map(user => [user.id, { user, totalCents: 0, count: 0 }]));
  const addToOwner = (userId, userName, amountCents) => {
    if (!totals.has(userId)) {
      totals.set(userId, {
        user: userId
          ? { id: userId, name: userName || "Membro", color: "#7059d8" }
          : { id: "", name: "Sem responsável", color: "#a8a6a0" },
        totalCents: 0,
        count: 0
      });
    }
    const ownerTotal = totals.get(userId);
    ownerTotal.totalCents += amountCents;
    ownerTotal.count++;
  };
  for (const row of rows) {
    if (contextUserId !== null && contextUserId !== undefined) {
      // Escopo de uma pessoa: só a parte dela entra, como na lista.
      // contextUserId "" é o escopo "sem responsável".
      const amount = contextUserId === ""
        ? (row.expense.userId === null && !row.expense.shares?.length
            ? row.installment.amount : 0)
        : getUserExpenseAmount(row, contextUserId);
      const participates = contextUserId === ""
        ? row.expense.userId === null && !row.expense.shares?.length
        : row.expense.shares?.length
          ? row.expense.shares.some(share => share.userId === contextUserId)
          : row.expense.userId === contextUserId;
      if (participates) {
        const user = users.find(item => item.id === contextUserId);
        addToOwner(contextUserId, user?.name, toCents(amount));
      }
      continue;
    }
    if (row.expense.shares?.length) {
      for (const share of getInstallmentShares(row.expense, row.installment)) {
        addToOwner(share.userId, share.userName, toCents(share.amount));
      }
      continue;
    }
    const ownerId = row.expense.userId || "";
    addToOwner(ownerId, row.expense.userName, toCents(row.installment.amount));
  }
  return [...totals.values()].map(row => ({ ...row, total: fromCents(row.totalCents) }));
}

export function summarizeCards(rows, cards, contextUserId = null) {
  const totals = cards.map(card => {
    const cardRows = rows.filter(row => row.expense.cardId === card.id);
    const totalCents = cardRows.reduce(
      (sum, row) => sum + toCents(getExpenseListAmount(row, contextUserId)), 0);
    return { card, count: cardRows.length, totalCents, total: fromCents(totalCents) };
  });
  // Participante de compra dividida pode não ter acesso ao cartão: a parte
  // dele entra no resumo por cartão mesmo assim, só com o nome do cartão.
  const knownCardIds = new Set(cards.map(card => card.id));
  const extraByCardId = new Map();
  for (const row of rows) {
    if (knownCardIds.has(row.expense.cardId)) continue;
    const extra = extraByCardId.get(row.expense.cardId) || {
      card: { id: row.expense.cardId, name: row.expense.cardName || "Cartão da família", digits: "••••" },
      count: 0,
      totalCents: 0
    };
    extra.count++;
    extra.totalCents += toCents(getExpenseListAmount(row, contextUserId));
    extraByCardId.set(row.expense.cardId, extra);
  }
  return [...totals, ...[...extraByCardId.values()].map(row => ({
    ...row,
    total: fromCents(row.totalCents)
  }))];
}

// Saldo da fatura de um cartão/mês: aberto = total atual − pagamentos
// registrados. Lançar, excluir ou restaurar depois de pagar mostra a
// diferença pendente em vez de congelar em R$ 0.
export function invoiceBalance(rows, payments, cardId, month) {
  const grossCents = rows
    .filter(row => row.expense.cardId === cardId)
    .reduce((sum, row) => sum + toCents(row.installment.amount), 0);
  const paidCents = (payments || [])
    .filter(payment => payment.cardId === cardId && payment.invoiceMonth === month)
    .reduce((sum, payment) => sum + Number(payment.paidAmountCents || 0), 0);
  const openCents = grossCents - paidCents;
  return {
    grossCents,
    paidCents,
    openCents,
    gross: fromCents(grossCents),
    paid: fromCents(paidCents),
    open: fromCents(openCents)
  };
}

// Resumo mensal no mesmo escopo das linhas recebidas (mês, cartão, pessoa
// e filtros da lista): pessoa e cartão são visões alternativas do mesmo
// dinheiro, nunca somáveis entre si. Quem participou aparece mesmo com
// total zero ou negativo (crédito), para a soma por pessoa fechar com a
// soma por cartão.
export function buildMonthlyReport(rows, users, cards, options = {}) {
  const { contextUserId = null, payments = [], month = "" } = options;
  const owners = summarizeOwners(rows, users, contextUserId)
    .filter(row => row.count > 0);
  const cardRows = summarizeCards(rows, cards, contextUserId)
    .filter(row => row.count > 0)
    .map(row => {
      if (contextUserId || !month) return row;
      const balance = invoiceBalance(rows, payments, row.card.id, month);
      return { ...row, gross: balance.gross, paid: balance.paid, open: balance.open };
    });
  return { owners, cards: cardRows };
}
