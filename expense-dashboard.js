import { installmentForMonth } from "./expense-installments.js";
import { getInstallmentShares } from "./expense-shares.js";

export function getMonthExpenseRows(expenses, month) {
  return expenses
    .map(expense => ({ expense, installment: installmentForMonth(expense, month) }))
    .filter(row => row.installment);
}

export function getDashboardRows(expenses, month, cardId = "all") {
  const rows = getMonthExpenseRows(expenses, month);
  return cardId === "all" ? rows : rows.filter(row => row.expense.cardId === cardId);
}

export function summarizeOwners(rows, users) {
  const totals = new Map(users.map(user => [user.id, { user, total: 0, count: 0 }]));
  const addToOwner = (userId, userName, amount) => {
    if (!totals.has(userId)) {
      totals.set(userId, {
        user: userId
          ? { id: userId, name: userName || "Membro", color: "#7059d8" }
          : { id: "", name: "Sem responsável", color: "#a8a6a0" },
        total: 0,
        count: 0
      });
    }
    const ownerTotal = totals.get(userId);
    ownerTotal.total += amount;
    ownerTotal.count++;
  };
  for (const row of rows) {
    if (row.expense.shares?.length) {
      for (const share of getInstallmentShares(row.expense, row.installment)) {
        addToOwner(share.userId, share.userName, share.amount);
      }
      continue;
    }
    const ownerId = row.expense.userId || "";
    addToOwner(ownerId, row.expense.userName, row.installment.amount);
  }
  return [...totals.values()];
}

export function summarizeCards(rows, cards) {
  const totals = cards.map(card => {
    const cardRows = rows.filter(row => row.expense.cardId === card.id);
    return {
      card,
      count: cardRows.length,
      total: cardRows.reduce((sum, row) => sum + row.installment.amount, 0)
    };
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
      total: 0
    };
    extra.count++;
    extra.total += row.installment.amount;
    extraByCardId.set(row.expense.cardId, extra);
  }
  return [...totals, ...extraByCardId.values()];
}

export function buildMonthlyReport(rows, users, cards) {
  return {
    owners: summarizeOwners(rows, users).filter(row => row.total > 0),
    cards: summarizeCards(rows, cards)
  };
}
