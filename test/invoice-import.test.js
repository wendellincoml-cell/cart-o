import test from "node:test";
import assert from "node:assert/strict";
import { parseAmount, parseCSV, parseInvoiceCSV, parseInvoicePdf, parsePdfLines, reconcileInvoice } from "../invoice-import.js";
import { installmentForMonth } from "../expense-installments.js";

test("CSV import preserves the installment amount and current installment number", () => {
  const rows = parseCSV(
    "Descrição;Valor da parcela;Data;Parcela\nLoja;R$ 35,90;10/10/2026;3/10\nEstorno;-R$ 12,00;11/10/2026;1/1",
    "2026-12"
  );

  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    kind: "debit",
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

test("one-off purchase lands in the invoice month, not the purchase month", () => {
  const expense = {
    amount: 192.09,
    date: "2026-11-29",
    installments: 1,
    installmentStartMonth: "2026-12",
    installmentStartNumber: 1
  };
  assert.equal(installmentForMonth(expense, "2026-11"), null);
  assert.deepEqual(installmentForMonth(expense, "2026-12"), {
    number: 1,
    count: 1,
    amount: 192.09
  });
  assert.equal(installmentForMonth(expense, "2027-01"), null);
  // Sem mês da fatura salvo, vale o mês da compra, como antes.
  assert.deepEqual(installmentForMonth({ ...expense, installmentStartMonth: null }, "2026-11"), {
    number: 1,
    count: 1,
    amount: 192.09
  });
});

test("amount sign is read in every invoice format", () => {
  assert.equal(parseAmount("-1.234,56"), -1234.56);
  assert.equal(parseAmount("- 1.234,56"), -1234.56);
  assert.equal(parseAmount("-R$ 1.234,56"), -1234.56);
  assert.equal(parseAmount("R$ -1.234,56"), -1234.56);
  assert.equal(parseAmount("1.234,56-"), -1234.56);
  assert.equal(parseAmount("(1.234,56)"), -1234.56);
  assert.equal(parseAmount("1.234,56 CR"), -1234.56);
  assert.equal(parseAmount("1.234,56 C"), -1234.56);
  assert.equal(parseAmount("R$ 1.234,56"), 1234.56);
});

test("credits and previous-invoice payment stay out of the purchase sum", () => {
  const invoice = parseInvoicePdf([
    "18/11 Pagamento via conta -1.000,00 07/10 parc LOJA A 03/10 100,00",
    "08/12 Credito LOJA B - 400,00 18/11 LOJA B 400,00",
    "09/12 Credito LOJA C 300,00- 20/11 LOJA C 300,00",
    "25/11 MERCADO 660,00",
    "26/11 ESTORNO TARIFA (50,00)",
    "27/11 CASHBACK 10,00 CR",
    "28/11 PIX CREDITO 200,00"
  ], "2026-12");

  assert.deepEqual(invoice.debits.map(row => row.amount), [100, 400, 300, 660, 200]);
  assert.deepEqual(invoice.credits.map(row => row.amount), [400, 300, 50, 10]);
  assert.deepEqual(invoice.payments.map(row => row.amount), [1000]);
  assert.equal(invoice.debits.reduce((sum, row) => sum + row.amount, 0), 1660);
});

test("invoice total is read without confusing minimum, limit or financed total", () => {
  const invoice = parseInvoicePdf([
    "Total da fatura anterior 1.000,00",
    "Pagamento efetuado em 18/11/2026 -1.000,00",
    "E Encargos (Financiamento + moratorio) 30,00",
    "Vencimento: 16/12/2026 L Lancamentos atuais 900,00",
    "Previsao prox. Fechamento: 09/01/2027 = Total desta fatura 930,00",
    "O total da sua fatura e:",
    "R$ 930,00 16/12/2026 R$ 5.000,00",
    "Pagamento minimo: R$ 200,00",
    "Valor total financiado R$ 800,00",
    "Total a pagar R$ 850,00"
  ], "2026-12");

  assert.equal(invoice.invoiceTotal, 930);
  assert.equal(invoice.chargesTotal, 30);
  assert.equal(invoice.currentEntriesTotal, 900);
  assert.equal(invoice.previousBalance, 1000);
  assert.equal(invoice.paymentsTotal, 1000);
  assert.equal(invoice.debits.length, 0);
});

test("reconciliation closes: debits - credits + charges = invoice total", () => {
  const invoice = parseInvoicePdf([
    "Total da fatura anterior 1.000,00",
    "Pagamento efetuado em 18/11/2026 -1.000,00",
    "E Encargos (Financiamento + moratorio) 30,00",
    "= Total desta fatura 930,00",
    "18/11 Pagamento via conta -1.000,00 07/10 parc LOJA A 03/10 100,00",
    "08/12 Credito LOJA B - 400,00 18/11 LOJA B 400,00",
    "09/12 Credito LOJA C 300,00- 20/11 LOJA C 300,00",
    "25/11 MERCADO 660,00",
    "26/11 ESTORNO TARIFA (50,00)",
    "27/11 CASHBACK 10,00 CR",
    "28/11 PIX CREDITO 200,00",
    "L Total dos lancamentos atuais 900,00",
    "Compras parceladas - proximas faturas",
    "18/03 LOJA FUTURA 04/10 999,00"
  ], "2026-12");

  const selected = invoice.debits.reduce((sum, row) => sum + row.amount, 0);
  const result = reconcileInvoice(invoice, selected);
  assert.equal(result.calculated, 930);
  assert.equal(result.difference, 0);
  assert.equal(result.matches, true);

  const missing = reconcileInvoice(invoice, selected - 200);
  assert.equal(missing.difference, 200);
  assert.equal(missing.matches, false);
});

test("CSV credits, payments and total row are classified apart from purchases", () => {
  const invoice = parseInvoiceCSV(
    "Descricao;Valor;Data;Parcela\nLoja;R$ 100,00;10/12/2026;1/1\nEstorno compra;-R$ 40,00;11/12/2026;1/1\nPagamento fatura anterior;-R$ 500,00;12/12/2026;1/1\nTotal da fatura;R$ 60,00;16/12/2026;1/1",
    "2026-12"
  );

  assert.deepEqual(invoice.debits.map(row => row.amount), [100]);
  assert.deepEqual(invoice.credits.map(row => row.amount), [40]);
  assert.deepEqual(invoice.payments.map(row => row.amount), [500]);
  assert.equal(invoice.invoiceTotal, 60);
  assert.equal(reconcileInvoice(invoice, 100).matches, true);
});

test("manual purchase already in progress lands only on the remaining invoices", () => {
  const expense = {
    amount: 191.72,
    date: "2026-09-26",
    installments: 4,
    amountIsInstallment: false,
    installmentStartMonth: "2026-12",
    installmentStartNumber: 3
  };
  assert.equal(installmentForMonth(expense, "2026-10"), null);
  assert.equal(installmentForMonth(expense, "2026-11"), null);
  assert.deepEqual(installmentForMonth(expense, "2026-12"), {
    number: 3,
    count: 4,
    amount: 47.93
  });
  assert.deepEqual(installmentForMonth(expense, "2027-01"), {
    number: 4,
    count: 4,
    amount: 47.93
  });
  assert.equal(installmentForMonth(expense, "2027-02"), null);
});

test("amounts without thousands separator are not truncated or sign-flipped", () => {
  const invoice = parseInvoicePdf([
    "10/12 LOJA 1234,56",
    "11/12 ESTORNO LOJA -1234,56",
    "12/12 OUTRA LOJA 1000,00",
    "13/12 CREDITO LOJA (1234,56)"
  ], "2026-12");
  assert.deepEqual(invoice.debits.map(row => [row.description, row.amount]),
    [["LOJA", 1234.56], ["OUTRA LOJA", 1000]]);
  assert.deepEqual(invoice.credits.map(row => row.amount), [1234.56, 1234.56]);
});

test("classification uses context for payment, credit and limit words", () => {
  const invoice = parseInvoicePdf([
    "10/12 PAGAMENTO BOLETO 100,00",
    "10/12 CREDITO PESSOAL 200,00",
    "10/12 AJUSTE TARIFA 15,00",
    "10/12 LOJA LIMITE MODAS 80,00",
    "10/12 PAGAMENTO DA FATURA -500,00",
    "10/12 LIMITE DE CREDITO 5.000,00"
  ], "2026-12");
  assert.deepEqual(invoice.debits.map(row => row.amount), [100, 200, 15, 80]);
  assert.deepEqual(invoice.payments.map(row => row.amount), [500]);
  assert.equal(invoice.credits.length, 0);
});

test("product fractions are not installments and future section ends", () => {
  const invoice = parseInvoicePdf([
    "10/12 CAMISA 2/3 MANGA 90,00",
    "Compras parceladas -",
    "proximas faturas",
    "10/12 LOJA FUTURA 02/10 50,00",
    "Lancamentos: compras e saques",
    "11/12 MERCADO 70,00",
    "15/01 LOJA ANTIGA 12/12 60,00"
  ], "2027-01");
  assert.deepEqual(invoice.debits.map(row => [row.description, row.installments, row.date]), [
    ["CAMISA 2/3 MANGA", 1, "2026-12-10"],
    ["MERCADO", 1, "2026-12-11"],
    ["LOJA ANTIGA", 12, "2026-01-15"]
  ]);
});

test("CSV headers map by priority and separate installment columns work", () => {
  const invoice = parseInvoiceCSV(
    "Descricao;Cartao de credito;Valor total;Valor da parcela;Parcela atual;Total de parcelas\n" +
    "Loja;5248;1.000,00;100,00;3;10\n" +
    "Estorno loja;5248;-40,00;-40,00;1;1",
    "2026-12"
  );
  assert.equal(invoice.debits.length, 1);
  assert.equal(invoice.debits[0].amount, 100);
  assert.equal(invoice.debits[0].installmentNumber, 3);
  assert.equal(invoice.debits[0].installments, 10);
  assert.deepEqual(invoice.credits.map(row => row.amount), [40]);
});
