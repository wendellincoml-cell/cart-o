import test from "node:test";
import assert from "node:assert/strict";
import { parseCSV, parsePdfLines } from "../invoice-import.js";
import { installmentForMonth } from "../expense-installments.js";

test("CSV import preserves the installment amount and current installment number", () => {
  const rows = parseCSV(
    "Descrição;Valor da parcela;Data;Parcela\nLoja;R$ 35,90;10/10/2026;3/10\nEstorno;-R$ 12,00;11/10/2026;1/1",
    "2026-12"
  );

  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    description: "Loja",
    amount: 35.9,
    date: "2026-10-10",
    installmentNumber: 3,
    installments: 10,
    checked: true
  });
});

test("PDF import reads the listed installment value without dividing it", () => {
  const rows = parsePdfLines(["10/10/2026 Loja 3/10 R$ 35,90"], "2026-12");

  assert.equal(rows.length, 1);
  assert.equal(rows[0].description, "Loja");
  assert.equal(rows[0].amount, 35.9);
  assert.equal(rows[0].installmentNumber, 3);
  assert.equal(rows[0].installments, 10);
});

test("imported installments keep the listed value and continue their sequence", () => {
  const expense = {
    amount: 35.9,
    amountIsInstallment: true,
    installmentStartMonth: "2026-12",
    installmentStartNumber: 3,
    installments: 10
  };

  assert.deepEqual(installmentForMonth(expense, "2026-12"), {
    number: 3,
    count: 10,
    amount: 35.9
  });
  assert.deepEqual(installmentForMonth(expense, "2027-01"), {
    number: 4,
    count: 10,
    amount: 35.9
  });
  assert.deepEqual(installmentForMonth(expense, "2027-07"), {
    number: 10,
    count: 10,
    amount: 35.9
  });
  assert.equal(installmentForMonth(expense, "2027-08"), null);
});

test("manually entered installment totals continue to be divided as before", () => {
  assert.deepEqual(installmentForMonth({
    amount: 300,
    date: "2026-12-10",
    installments: 3
  }, "2027-01"), {
    number: 2,
    count: 3,
    amount: 100
  });
});
