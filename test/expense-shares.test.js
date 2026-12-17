import test from "node:test";
import assert from "node:assert/strict";
import {
  getExpenseListAmount,
  getInstallmentShares,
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
