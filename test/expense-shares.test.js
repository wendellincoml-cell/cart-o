import test from "node:test";
import assert from "node:assert/strict";
import {
  getExpenseListAmount,
  getInstallmentShares,
  getSplitInstallmentPreview,
  getUserExpenseAmount,
  splitAmountEqually,
  sumExpenseListAmount
} from "../expense-shares.js";

test("equal splits allocate leftover cents deterministically", () => {
  assert.deepEqual(splitAmountEqually(10, ["user-c", "user-a", "user-b"]), [
    { userId: "user-a", amount: 3.34 },
    { userId: "user-b", amount: 3.33 },
    { userId: "user-c", amount: 3.33 }
  ]);
});

test("shared installment amounts sum to the original installment", () => {
  const expense = {
    userId: null,
    shares: [
      { userId: "user-a", userName: "Ana", amount: 5 },
      { userId: "user-b", userName: "Bia", amount: 5 },
      { userId: "user-c", userName: "Caio", amount: 5 }
    ]
  };
  const installment = { amount: 15 };
  const shares = getInstallmentShares(expense, installment);
  assert.equal(shares.reduce((sum, share) => sum + share.amount, 0), installment.amount);
  assert.equal(getUserExpenseAmount({ expense, installment }, "user-a"), 5);
  assert.equal(getUserExpenseAmount({ expense, installment }, "other"), 0);
});

test("expense list in a person's context shows and sums only their share", () => {
  const sharedInstallment = {
    expense: {
      userId: null,
      shares: [
        { userId: "user-a", userName: "Ana", amount: 100 },
        { userId: "user-b", userName: "Bia", amount: 100 }
      ]
    },
    installment: { number: 1, count: 2, amount: 100 }
  };
  const ownPurchase = {
    expense: { userId: "user-a", shares: [] },
    installment: { number: 1, count: 1, amount: 30 }
  };
  const rows = [sharedInstallment, ownPurchase];
  // Com a pessoa em contexto (filtro por responsável / Minhas compras), a
  // dividida parcelada entra só com a parte dela na parcela: 50 + 30.
  assert.equal(getExpenseListAmount(sharedInstallment, "user-a"), 50);
  assert.equal(getExpenseListAmount(sharedInstallment, "user-b"), 50);
  assert.equal(sumExpenseListAmount(rows, "user-a"), 80);
  // Sem pessoa em contexto (fatura do admin, sem responsável), vale o inteiro.
  assert.equal(getExpenseListAmount(sharedInstallment), 100);
  assert.equal(sumExpenseListAmount(rows), 130);
});

test("unshared purchases remain attributed to their single owner", () => {
  const row = {
    expense: { userId: "user-a", shares: [] },
    installment: { amount: 12.25 }
  };
  assert.equal(getUserExpenseAmount(row, "user-a"), 12.25);
  assert.equal(getUserExpenseAmount(row, "user-b"), 0);
});

test("custom split amounts keep their proportion in each installment", () => {
  const expense = {
    userId: null,
    amount: 300,
    shares: [
      { userId: "user-a", userName: "Ana", amount: 210 },
      { userId: "user-b", userName: "Bia", amount: 90 }
    ]
  };
  const shares = getInstallmentShares(expense, { number: 2, count: 3, amount: 100 });
  assert.deepEqual(shares.map(share => [share.userId, share.amount]), [
    ["user-a", 70],
    ["user-b", 30]
  ]);
  assert.equal(getUserExpenseAmount(
    { expense, installment: { number: 2, count: 3, amount: 100 } }, "user-b"), 30);
});

test("custom split rounding keeps the installment sum exact", () => {
  const expense = {
    userId: null,
    amount: 100,
    shares: [
      { userId: "user-a", amount: 33.33 },
      { userId: "user-b", amount: 33.33 },
      { userId: "user-c", amount: 33.34 }
    ]
  };
  const shares = getInstallmentShares(expense, { number: 1, count: 3, amount: 33.33 });
  assert.equal(
    Math.round(shares.reduce((sum, share) => sum + share.amount, 0) * 100), 3333);
});

// Regressão do caso SHOPPING DA MU: compra manual de R$ 191,72 em 4x, já na
// parcela 3/4 em dezembro/2026. Os campos da divisão somam o total
// (95,86 + 95,86), mas a prévia do mês mostra a parcela de dezembro
// repartida: 23,97 + 23,96 = 47,93 — o mês nunca conta os 191,72.
test("split preview shows each person's share of the current installment", () => {
  const preview = getSplitInstallmentPreview({
    amount: 191.72,
    installments: 4,
    currentInstallment: 3,
    referenceMonth: "2026-12",
    amountIsInstallment: false,
    shares: [
      { userId: "user-a", amount: 95.86 },
      { userId: "user-b", amount: 95.86 }
    ]
  });
  assert.equal(preview.number, 3);
  assert.equal(preview.count, 4);
  assert.equal(preview.installmentAmount, 47.93);
  assert.equal(preview.remainingCount, 2);
  assert.deepEqual(preview.monthlyShares.map(share => [share.userId, share.amount]), [
    ["user-a", 23.97],
    ["user-b", 23.96]
  ]);
  assert.equal(
    Math.round(preview.monthlyShares.reduce((sum, share) => sum + share.amount, 0) * 100),
    4793);
});

test("split preview follows custom amounts and imported installment basis", () => {
  // Valores livres sobre o total: proporção 70/30 na parcela do mês.
  const custom = getSplitInstallmentPreview({
    amount: 300,
    installments: 3,
    currentInstallment: 2,
    referenceMonth: "2026-12",
    shares: [
      { userId: "user-a", amount: 210 },
      { userId: "user-b", amount: 90 }
    ]
  });
  assert.equal(custom.installmentAmount, 100);
  assert.deepEqual(custom.monthlyShares.map(share => share.amount), [70, 30]);
  // Compra importada: amount já é a parcela e os campos dividem a parcela.
  const imported = getSplitInstallmentPreview({
    amount: 47.93,
    installments: 4,
    currentInstallment: 3,
    referenceMonth: "2026-12",
    amountIsInstallment: true,
    shares: [
      { userId: "user-a", amount: 23.97 },
      { userId: "user-b", amount: 23.96 }
    ]
  });
  assert.equal(imported.installmentAmount, 47.93);
  assert.deepEqual(imported.monthlyShares.map(share => share.amount), [23.97, 23.96]);
  // À vista ou divisão incompleta não têm prévia mensal.
  assert.equal(getSplitInstallmentPreview({
    amount: 100, installments: 1, currentInstallment: 1,
    referenceMonth: "2026-12",
    shares: [{ userId: "user-a", amount: 50 }, { userId: "user-b", amount: 50 }]
  }), null);
  assert.equal(getSplitInstallmentPreview({
    amount: 191.72, installments: 4, currentInstallment: 3,
    referenceMonth: "2026-12",
    shares: [{ userId: "user-a", amount: 191.72 }]
  }), null);
});
