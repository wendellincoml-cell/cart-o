import test from "node:test";
import assert from "node:assert/strict";
import {
  getInstallmentShares,
  getUserExpenseAmount,
  splitAmountEqually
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

test("unshared purchases remain attributed to their single owner", () => {
  const row = {
    expense: { userId: "user-a", shares: [] },
    installment: { amount: 12.25 }
  };
  assert.equal(getUserExpenseAmount(row, "user-a"), 12.25);
  assert.equal(getUserExpenseAmount(row, "user-b"), 0);
});
