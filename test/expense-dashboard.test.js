import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMonthlyReport,
  getDashboardRows,
  summarizeCards,
  summarizeOwners
} from "../expense-dashboard.js";
import { buildMonthlyReportCsv } from "../expense-report.js";

const expenses = [
  {
    id: "expense-1",
    description: "Mercado",
    date: "2026-01-15",
    amount: 100,
    installments: 2,
    userId: "user-ana",
    cardId: "card-one"
  },
  {
    id: "expense-2",
    description: "Farmácia",
    date: "2026-02-02",
    amount: 25.5,
    installments: 1,
    userId: null,
    cardId: "card-two"
  }
];
const users = [{ id: "user-ana", name: 'Ana "A"', color: "#7059d8" }];
const cards = [
  { id: "card-one", name: "Cartão um" },
  { id: "card-two", name: "Cartão dois" }
];

test("dashboard rows filter by invoice month and card", () => {
  const rows = getDashboardRows(expenses, "2026-02", "card-one");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].expense.id, "expense-1");
  assert.deepEqual(rows[0].installment, { number: 2, count: 2, amount: 50 });
});

test("monthly report totals purchases for each owner and card", () => {
  const rows = getDashboardRows(expenses, "2026-02");
  const report = buildMonthlyReport(rows, users, cards);
  assert.deepEqual(report.owners.map(row => [row.user.name, row.count, row.total]), [
    ['Ana "A"', 1, 50],
    ["Sem responsável", 1, 25.5]
  ]);
  assert.deepEqual(report.cards.map(row => [row.card.name, row.count, row.total]), [
    ["Cartão um", 1, 50],
    ["Cartão dois", 1, 25.5]
  ]);
  assert.equal(summarizeOwners([], users)[0].total, 0);
});

test("monthly CSV escapes text and formats Brazilian decimal values", () => {
  const report = buildMonthlyReport(
    getDashboardRows(expenses, "2026-02"),
    users,
    cards
  );
  const csv = buildMonthlyReportCsv(report, "2026-02");
  assert.match(csv, /"Visão: por pessoa \(participações\)"/);
  assert.match(csv, /"Ana ""A""";"1";"50,00"/);
  assert.match(csv, /"Visão: por cartão \(compras\)"/);
  assert.match(csv, /"Cartão dois";"1";"25,50"/);
  assert.match(csv, /Não some as duas seções/);
});

test("member report from sanitized rows totals only the member share", () => {
  const memberExpenses = [
    {
      id: "own", description: "Minha compra", date: "2026-02-03", amount: 80,
      installments: 1, userId: "user-ana", userName: "Ana", cardId: "card-one", shares: []
    },
    {
      // Como o servidor entrega a dividida ao membro: valor = parte dele.
      id: "shared", description: "Dividida", date: "2026-02-04", amount: 50,
      installments: 1, userId: null, userName: null, cardId: "card-one",
      shares: [{ userId: "user-ana", userName: "Ana", amount: 50 }]
    }
  ];
  const report = buildMonthlyReport(getDashboardRows(memberExpenses, "2026-02"), users, cards);
  assert.deepEqual(report.owners.map(row => [row.user.name, row.count, row.total]),
    [['Ana "A"', 2, 130]]);
  // Cartão fora do escopo das linhas não entra zerado no resumo.
  assert.deepEqual(report.cards.map(row => [row.card.name, row.count, row.total]), [
    ["Cartão um", 2, 130]
  ]);
});

test("card summary includes a share on a card the member cannot access", () => {
  const rows = getDashboardRows([
    {
      id: "shared-elsewhere", description: "Dividida", date: "2026-02-04", amount: 50,
      installments: 1, userId: null, cardId: "card-hidden", cardName: "Cartão do admin",
      shares: [{ userId: "user-ana", userName: "Ana", amount: 50 }]
    }
  ], "2026-02");
  const totals = summarizeCards(rows, cards);
  assert.deepEqual(totals.map(row => [row.card.name, row.count, row.total]), [
    ["Cartão um", 0, 0],
    ["Cartão dois", 0, 0],
    ["Cartão do admin", 1, 50]
  ]);
});

test("invoice balance shows pending difference after paying, with partial payments", async () => {
  const { invoiceBalance } = await import("../expense-dashboard.js");
  const rows = getDashboardRows([
    { id: "a", date: "2026-02-03", amount: 6055.26, installments: 1,
      userId: "user-ana", cardId: "card-one", shares: [] }
  ], "2026-02");
  const payment = [{ cardId: "card-one", invoiceMonth: "2026-02", paidAmountCents: 605526 }];
  assert.equal(invoiceBalance(rows, payment, "card-one", "2026-02").open, 0);
  // Lançar depois de pagar: saldo pendente aparece.
  const withExtra = getDashboardRows([
    { id: "a", date: "2026-02-03", amount: 6055.26, installments: 1,
      userId: "user-ana", cardId: "card-one", shares: [] },
    { id: "b", date: "2026-02-04", amount: 70, installments: 1,
      userId: null, cardId: "card-one", shares: [] }
  ], "2026-02");
  assert.equal(invoiceBalance(withExtra, payment, "card-one", "2026-02").open, 70);
  // Pagamento parcial: aberto = total − pago.
  const partial = [{ cardId: "card-one", invoiceMonth: "2026-02", paidAmountCents: 100000 }];
  const balance = invoiceBalance(rows, partial, "card-one", "2026-02");
  assert.deepEqual([balance.gross, balance.paid, balance.open], [6055.26, 1000, 5055.26]);
});

test("report owners and cards close on the same total, including credits", () => {
  const rows = getDashboardRows([
    { id: "buy", date: "2026-02-03", amount: 100, installments: 1,
      userId: null, cardId: "card-one",
      shares: [{ userId: "user-ana", userName: "Ana", amount: 60 },
               { userId: "user-bia", userName: "Bia", amount: 40 }] },
    { id: "credit", date: "2026-02-04", amount: -30, installments: 1,
      amountIsInstallment: true, installmentStartMonth: "2026-02",
      installmentStartNumber: 1, userId: null, cardId: "card-one", shares: [] }
  ], "2026-02");
  const report = buildMonthlyReport(rows, users, cards, { month: "2026-02", payments: [] });
  const ownersTotal = report.owners.reduce((sum, row) => sum + Math.round(row.total * 100), 0);
  const cardsTotal = report.cards.reduce((sum, row) => sum + Math.round(row.total * 100), 0);
  assert.equal(ownersTotal, 7000);
  assert.equal(cardsTotal, 7000);
  assert.ok(report.owners.some(row => row.user.id === "" && row.total === -30));
});
