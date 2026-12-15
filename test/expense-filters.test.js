import test from "node:test";
import assert from "node:assert/strict";
import { filterExpenseRows } from "../expense-filters.js";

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
