import test from "node:test";
import assert from "node:assert/strict";
import { filterExpenseRows } from "../expense-filters.js";
import { getExpenseListAmount } from "../expense-shares.js";

const rows = [
  {
    expense: { description: "Mercado Central", date: "2026-12-10" },
    installment: { amount: 35.9 }
  },
  {
    expense: { description: "Farmácia", date: "2026-12-18" },
    installment: { amount: 82.5 }
  },
  {
    expense: { description: "Mercado do Bairro", date: "2027-01-03" },
    installment: { amount: 25 }
  }
];

test("purchase filters combine name, installment amount, and inclusive date range", () => {
  assert.deepEqual(filterExpenseRows(rows, {
    name: "FARM",
    minimumAmount: "82.5",
    maximumAmount: "82.5",
    fromDate: "2026-12-18",
    toDate: "2026-12-18"
  }), [rows[1]]);
});

test("amount filters compare the person's share when a context amount is given", () => {
  const sharedRow = {
    expense: {
      description: "Mercado dividido",
      date: "2026-12-10",
      userId: null,
      shares: [
        { userId: "user-a", amount: 50 },
        { userId: "user-b", amount: 50 }
      ]
    },
    installment: { amount: 100 }
  };
  const filters = {
    name: "",
    minimumAmount: "",
    maximumAmount: "60",
    fromDate: "",
    toDate: ""
  };
  // Parcela inteira (100) estoura o máximo; a parte da pessoa (50) não.
  assert.deepEqual(filterExpenseRows([sharedRow], filters), []);
  assert.deepEqual(
    filterExpenseRows([sharedRow], filters, row => getExpenseListAmount(row, "user-a")),
    [sharedRow]
  );
});

test("empty purchase filters preserve all rows", () => {
  assert.deepEqual(filterExpenseRows(rows, {
    name: "",
    minimumAmount: "",
    maximumAmount: "",
    fromDate: "",
    toDate: ""
  }), rows);
});

test("purchase name filter matches without accent marks", () => {
  assert.deepEqual(filterExpenseRows(rows, {
    name: "farmacia",
    minimumAmount: "",
    maximumAmount: "",
    fromDate: "",
    toDate: ""
  }), [rows[1]]);
});
