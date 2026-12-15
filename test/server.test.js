import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { getMonthExpenseRows } from "../expense-dashboard.js";

process.env.DB_PATH = path.join(os.tmpdir(), `cart-o-test-${process.pid}.db`);
process.env.SEED_DEMO_DATA = "true";
const { app } = await import("../server.js");
const { db } = await import("../db.js");

let server;
let baseUrl;
let cookie;
let memberCookie;
let importedExpenseId;
let memberOwnedExpenseId;

before(async () => {
  await new Promise(resolve => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(process.env.DB_PATH, { force: true });
});

test("unauthenticated session is rejected", async () => {
  const response = await fetch(`${baseUrl}/api/session`);
  assert.equal(response.status, 401);
});

test("demo login creates a secure session", async () => {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "voce@familia.com", password: "demo123" })
  });
  assert.equal(response.status, 200);
  cookie = response.headers.get("set-cookie").split(";")[0];
  const body = await response.json();
  assert.equal(body.user.email, "voce@familia.com");
  assert.equal(body.user.avatar, "woman");
  assert.ok(body.users.length >= 3);
  assert.ok(body.cards.length >= 2);
});

test("members start without card access and administrators can grant access", async () => {
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "ana@familia.com", password: "demo123" })
  });
  assert.equal(login.status, 200);
  memberCookie = login.headers.get("set-cookie").split(";")[0];

  let session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(response => response.json());
  assert.deepEqual(session.cards, []);
  assert.deepEqual(session.expenses, []);

  const invalid = await fetch(`${baseUrl}/api/users/user-ana`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ cardIds: ["card-from-another-family"] })
  });
  assert.equal(invalid.status, 400);

  const grant = await fetch(`${baseUrl}/api/users/user-ana`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ cardIds: ["card-nubank"] })
  });
  assert.equal(grant.status, 200);
  session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(response => response.json());
  assert.deepEqual(session.cards.map(card => card.id), ["card-nubank"]);
  assert.ok(session.expenses.every(expense => expense.cardId === "card-nubank"));
  assert.ok(!session.expenses.some(expense => expense.id === "expense-3"));

  const hiddenExpense = await fetch(`${baseUrl}/api/expenses/expense-3`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({ amount: 1 })
  });
  assert.equal(hiddenExpense.status, 404);
  const unauthorizedPurchase = await fetch(`${baseUrl}/api/expenses`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({
      description: "Cartão sem permissão",
      amount: 20,
      date: "2026-12-10",
      cardId: "card-mercado"
    })
  });
  assert.equal(unauthorizedPurchase.status, 403);
});

test("administrator can register a card invoice payment without changing future installments", async () => {
  const invoiceMonth = "2030-01";
  const cardId = randomUUID();
  const expenseId = randomUUID();
  await db.run(`
    INSERT INTO cards (id, family_id, name, digits, created_at)
    VALUES (?, 'family-demo', 'Cartão de teste de pagamento', '9999', ?)
  `, [cardId, new Date().toISOString()]);
  await db.run("INSERT INTO user_card_access (user_id, card_id) VALUES ('user-ana', ?)", [cardId]);
  await db.run(`
    INSERT INTO expenses
      (id, family_id, description, amount, purchase_date, user_id, card_id,
       category_id, installments, amount_is_installment, installment_start_month,
       installment_start_number, status, created_at)
    VALUES (?, 'family-demo', ?, 120, '2030-01-15', 'user-voce', ?,
            NULL, 2, FALSE, NULL, 1, 'planned', ?)
  `, [expenseId, `Parcela futura ${expenseId}`, cardId, new Date().toISOString()]);
  const paymentUrl = `${baseUrl}/api/cards/${cardId}/invoice-payments`;

  const unauthenticated = await fetch(paymentUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ month: invoiceMonth })
  });
  assert.equal(unauthenticated.status, 401);

  const memberPayment = await fetch(paymentUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({ month: invoiceMonth })
  });
  assert.equal(memberPayment.status, 403);

  const invalidMonth = await fetch(paymentUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ month: "2030-13" })
  });
  assert.equal(invalidMonth.status, 400);

  const response = await fetch(paymentUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ month: invoiceMonth })
  });
  assert.equal(response.status, 201);
  const { invoicePayment } = await response.json();
  assert.equal(invoicePayment.cardId, cardId);
  assert.equal(invoicePayment.invoiceMonth, invoiceMonth);
  assert.equal(invoicePayment.paidAmountCents, 6000);
  assert.equal(invoicePayment.paidBy, "user-voce");
  assert.ok(invoicePayment.paidAt);

  const duplicate = await fetch(paymentUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ month: invoiceMonth })
  });
  assert.equal(duplicate.status, 409);

  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(response => response.json());
  assert.equal(session.invoicePayments.length, 1);
  assert.equal(session.expenses.find(expense => expense.id === expenseId).status, "planned");
  const futureInstallment = getMonthExpenseRows(session.expenses, "2030-02")
    .find(row => row.expense.id === expenseId);
  assert.equal(futureInstallment.installment.amount, 60);

  const memberSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(response => response.json());
  assert.equal(memberSession.invoicePayments[0].cardId, cardId);

  await db.run("DELETE FROM user_card_access WHERE user_id = 'user-ana' AND card_id = ?", [cardId]);
  await db.run("DELETE FROM expenses WHERE id = ?", [expenseId]);
  const deleteCard = await fetch(`${baseUrl}/api/cards/${cardId}`, {
    method: "DELETE",
    headers: { Cookie: cookie }
  });
  assert.equal(deleteCard.status, 409);
});

test("administrator can create a member with access to multiple cards", async () => {
  const email = `member-cards-${process.pid}@familia.com`;
  const created = await fetch(`${baseUrl}/api/users`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({
      name: "Membro com cartões",
      email,
      password: "senha-segura",
      role: "member",
      cardIds: ["card-nubank", "card-mercado"]
    })
  });
  assert.equal(created.status, 201);
  const user = await created.json();

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "senha-segura" })
  });
  assert.equal(login.status, 200);
  const memberCookieForNewUser = login.headers.get("set-cookie").split(";")[0];
  const session = await fetch(`${baseUrl}/api/session`, {
    headers: { Cookie: memberCookieForNewUser }
  }).then(response => response.json());
  assert.deepEqual(new Set(session.cards.map(card => card.id)), new Set(["card-nubank", "card-mercado"]));

  const deleted = await fetch(`${baseUrl}/api/users/${user.id}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json", Cookie: cookie }
  });
  assert.equal(deleted.status, 200);
});

test("invoice imports are unassigned and saved as a single transaction", async () => {
  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(response => response.json());
  const malformed = await fetch(`${baseUrl}/api/expenses/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ cardId: session.cards[0].id, expenses: [null] })
  });
  assert.equal(malformed.status, 400);

  const invalid = await fetch(`${baseUrl}/api/expenses/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({
      cardId: session.cards[0].id,
      expenses: [
        { description: "Importação não deve persistir", amount: 45, date: "2026-12-10", installments: 1 },
        { description: "Compra inválida", amount: -1, date: "2026-12-10", installments: 1 }
      ]
    })
  });
  assert.equal(invalid.status, 400);
  assert.equal(await db.get("SELECT id FROM expenses WHERE description = ?", ["Importação não deve persistir"]), undefined);

  const importKey = randomUUID();
  const importBody = {
    cardId: session.cards[0].id,
    expenses: [
      {
        description: `Compra importada ${process.pid}`,
        amount: 35.9,
        date: "2026-10-10",
        installments: 10,
        amountIsInstallment: true,
        installmentNumber: 3,
        installmentStartMonth: "2026-12"
      },
      { description: `Outra compra importada ${process.pid}`, amount: 80, date: "2026-12-11", installments: 1 }
    ]
  };
  const response = await fetch(`${baseUrl}/api/expenses/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": importKey },
    body: JSON.stringify(importBody)
  });
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { imported: 2, alreadyTracked: 0 });
  const replay = await fetch(`${baseUrl}/api/expenses/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": importKey },
    body: JSON.stringify(importBody)
  });
  assert.equal(replay.status, 201);
  assert.equal(replay.headers.get("Idempotency-Replayed"), "true");
  assert.deepEqual(await replay.json(), { imported: 2, alreadyTracked: 0 });
  const imported = await db.get(`
    SELECT id, user_id, card_id, amount, installments, amount_is_installment,
           installment_start_month, installment_start_number
    FROM expenses WHERE description = ?
  `, [`Compra importada ${process.pid}`]);
  importedExpenseId = imported.id;
  assert.equal(imported.user_id, null);
  assert.equal(imported.card_id, session.cards[0].id);
  assert.equal(imported.amount, 35.9);
  assert.equal(imported.installments, 10);
  assert.equal(imported.amount_is_installment, 1);
  assert.equal(imported.installment_start_month, "2026-12");
  assert.equal(imported.installment_start_number, 3);
  const updatedSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(result => result.json());
  const importedInSession = updatedSession.expenses.find(expense => expense.id === imported.id);
  assert.equal(Boolean(importedInSession.amountIsInstallment), true);
  assert.equal(importedInSession.installmentStartMonth, "2026-12");
  assert.equal(importedInSession.installmentStartNumber, 3);

  const nextStatement = await fetch(`${baseUrl}/api/expenses/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      cardId: session.cards[0].id,
      expenses: [{
        description: `Compra importada ${process.pid}`,
        amount: 35.9,
        date: "2026-10-10",
        installments: 10,
        amountIsInstallment: true,
        installmentNumber: 4,
        installmentStartMonth: "2027-01"
      }]
    })
  });
  assert.equal(nextStatement.status, 201);
  assert.deepEqual(await nextStatement.json(), { imported: 0, alreadyTracked: 1 });
  assert.equal(await db.get("SELECT COUNT(*) AS count FROM expenses WHERE description = ?", [
    `Compra importada ${process.pid}`
  ]).then(row => row.count), 1);
});

test("authenticated user can create an expense", async () => {
  const cards = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(response => response.json());
  const response = await fetch(`${baseUrl}/api/expenses`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      description: "Teste automatizado",
      amount: 125.5,
      date: "2026-12-10",
      userId: cards.user.id,
      cardId: cards.cards[0].id,
      installments: 2,
      status: "planned"
    })
  });
  assert.equal(response.status, 201);
  const expense = await response.json();
  assert.equal(expense.description, "Teste automatizado");
  assert.equal(expense.installments, 2);
});

test("repeated expense creation with the same idempotency key creates one record", async () => {
  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(response => response.json());
  const description = `Compra idempotente ${process.pid}`;
  const body = {
    description,
    amount: 42.5,
    date: "2026-12-10",
    userId: session.user.id,
    cardId: session.cards[0].id,
    installments: 1
  };
  const key = randomUUID();
  const create = () => fetch(`${baseUrl}/api/expenses`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
      "Idempotency-Key": key
    },
    body: JSON.stringify(body)
  });
  const responses = await Promise.all([create(), create()]);
  assert.deepEqual(responses.map(response => response.status), [201, 201]);
  const created = await Promise.all(responses.map(response => response.json()));
  assert.equal(created[0].id, created[1].id);
  assert.equal(responses.filter(response => response.headers.get("Idempotency-Replayed") === "true").length, 1);
  assert.equal(await db.get("SELECT COUNT(*) AS count FROM expenses WHERE description = ?", [description]).then(row => row.count), 1);

  const conflicting = await fetch(`${baseUrl}/api/expenses`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
      "Idempotency-Key": key
    },
    body: JSON.stringify({ ...body, description: `${description} alterada` })
  });
  assert.equal(conflicting.status, 409);
});

test("purchase can be split among users authorized for its card", async () => {
  const description = `Compra compartilhada ${process.pid}`;
  const imported = await fetch(`${baseUrl}/api/expenses/import`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
      "Idempotency-Key": randomUUID()
    },
    body: JSON.stringify({
      cardId: "card-nubank",
      expenses: [{ description, amount: 10.01, date: "2026-12-10", installments: 1 }]
    })
  });
  assert.equal(imported.status, 201);
  const expense = await db.get("SELECT id FROM expenses WHERE description = ?", [description]);

  const split = await fetch(`${baseUrl}/api/expenses/${expense.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({ splitAmongCardMembers: true })
  });
  assert.equal(split.status, 200);
  const sharedExpense = await split.json();
  assert.deepEqual(sharedExpense.shares.map(share => share.userId), ["user-ana", "user-voce"]);
  assert.deepEqual(sharedExpense.shares.map(share => share.amount), [5.01, 5]);
  assert.equal(sharedExpense.shares.reduce((sum, share) => sum + share.amount, 0), 10.01);
  assert.equal(await db.get("SELECT user_id FROM expenses WHERE id = ?", [expense.id]).then(row => row.user_id), null);

  const memberSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(response => response.json());
  const memberExpense = memberSession.expenses.find(item => item.id === expense.id);
  assert.deepEqual(memberExpense.shares.map(share => share.userId), ["user-ana", "user-voce"]);

  const assignToMember = await fetch(`${baseUrl}/api/expenses/${expense.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({ userId: "user-ana" })
  });
  assert.equal(assignToMember.status, 200);
  const assignedExpense = await assignToMember.json();
  assert.equal(assignedExpense.userId, "user-ana");
  assert.deepEqual(assignedExpense.shares, []);
});

test("login rejects invalid credentials", async () => {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "voce@familia.com", password: "incorreta" })
  });
  assert.equal(response.status, 401);
});

test("member session exposes only the member's expenses", async () => {
  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(response => response.json());
  assert.equal(session.users.length, 1);
  assert.equal(session.users[0].email, "ana@familia.com");
  assert.deepEqual(session.cards.map(card => card.id), ["card-nubank"]);
  assert.ok(session.expenses.every(expense => expense.cardId === "card-nubank"));
  assert.ok(session.expenses.some(expense => expense.id === "expense-1" && expense.userId === "user-voce"));
  assert.ok(session.expenses.some(expense => expense.id === importedExpenseId && expense.userId === null));
});

test("member can claim an unassigned purchase and administrator can reassign it", async () => {
  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(response => response.json());
  const claim = await fetch(`${baseUrl}/api/expenses/${importedExpenseId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({ userId: session.user.id })
  });
  assert.equal(claim.status, 200);
  const claimed = await claim.json();
  assert.equal(claimed.userId, session.user.id);
  assert.equal(claimed.installments, 10);

  const reassignment = await fetch(`${baseUrl}/api/expenses/${importedExpenseId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ userId: "user-carlos" })
  });
  assert.equal(reassignment.status, 200);
  assert.equal((await reassignment.json()).userId, "user-carlos");
  assert.equal((await db.get("SELECT user_id FROM expenses WHERE id = ?", [importedExpenseId])).user_id, "user-carlos");
});

test("member cannot create an expense for another member", async () => {
  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(response => response.json());
  const response = await fetch(`${baseUrl}/api/expenses`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: memberCookie, "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      description: "Compra da Ana",
      amount: 80,
      date: "2026-12-10",
      userId: "user-carlos",
      cardId: session.cards[0].id,
      installments: 1,
      status: "planned"
    })
  });
  assert.equal(response.status, 201);
  const expense = await response.json();
  assert.equal(expense.userId, session.user.id);
  memberOwnedExpenseId = expense.id;
});

test("member cannot alter another member's expense", async () => {
  const response = await fetch(`${baseUrl}/api/expenses/expense-1`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({ amount: 999 })
  });
  assert.equal(response.status, 403);
});

test("member can assign unassigned purchases to themselves but not another member's purchases", async () => {
  const description = `Compra sem responsável ${process.pid}`;
  const imported = await fetch(`${baseUrl}/api/expenses/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      cardId: "card-nubank",
      expenses: [{ description, amount: 45, date: "2026-12-10", installments: 1 }]
    })
  });
  assert.equal(imported.status, 201);
  const unassignedExpense = await db.get("SELECT id FROM expenses WHERE description = ?", [description]);

  const claimed = await fetch(`${baseUrl}/api/expenses/bulk-assign-to-me`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({ ids: [unassignedExpense.id] })
  });
  assert.equal(claimed.status, 200);
  assert.deepEqual(await claimed.json(), { assigned: 1 });
  assert.equal((await db.get("SELECT user_id FROM expenses WHERE id = ?", [unassignedExpense.id])).user_id, "user-ana");

  const rejected = await fetch(`${baseUrl}/api/expenses/bulk-assign-to-me`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({ ids: ["expense-1", "expense-3"] })
  });
  assert.equal(rejected.status, 403);
  assert.equal((await db.get("SELECT user_id FROM expenses WHERE id = ?", ["expense-3"])).user_id, "user-carlos");
});

test("member bulk deletion is all-or-nothing and limited to their own purchases", async () => {
  const response = await fetch(`${baseUrl}/api/expenses/bulk-delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({ ids: [memberOwnedExpenseId, "expense-1"] })
  });
  assert.equal(response.status, 403);
  assert.ok(await db.get("SELECT id FROM expenses WHERE id = ?", [memberOwnedExpenseId]));
  assert.ok(await db.get("SELECT id FROM expenses WHERE id = ?", ["expense-1"]));
});

test("member cannot manage family cards", async () => {
  const response = await fetch(`${baseUrl}/api/cards`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({ name: "Cartão indevido", digits: "1234" })
  });
  assert.equal(response.status, 403);
});

test("administrator can grant multiple cards and revoke a member's access", async () => {
  const grant = await fetch(`${baseUrl}/api/users/user-ana`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ cardIds: ["card-nubank", "card-mercado"] })
  });
  assert.equal(grant.status, 200);
  let session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(response => response.json());
  assert.deepEqual(new Set(session.cards.map(card => card.id)), new Set(["card-nubank", "card-mercado"]));
  assert.ok(session.expenses.some(expense => expense.id === "expense-3"));

  const revoke = await fetch(`${baseUrl}/api/users/user-ana`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ cardIds: ["card-mercado"] })
  });
  assert.equal(revoke.status, 200);
  session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(response => response.json());
  assert.deepEqual(session.cards.map(card => card.id), ["card-mercado"]);
  assert.ok(session.expenses.every(expense => expense.cardId === "card-mercado"));
  assert.ok(!session.expenses.some(expense => expense.cardId === "card-nubank"));
});

test("admin session exposes all family expenses", async () => {
  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(response => response.json());
  assert.equal(session.users.length, 3);
  assert.ok(session.expenses.length >= 4);
});

test("administrator can bulk delete selected purchases", async () => {
  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(response => response.json());
  const created = await Promise.all(["Exclusão em lote 1", "Exclusão em lote 2"].map(description =>
    fetch(`${baseUrl}/api/expenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        description,
        amount: 25,
        date: "2026-12-10",
        userId: session.user.id,
        cardId: session.cards[0].id,
        installments: 1
      })
    })
  ));
  assert.ok(created.every(response => response.status === 201));
  const ids = await Promise.all(created.map(response => response.json().then(expense => expense.id)));

  const deleted = await fetch(`${baseUrl}/api/expenses/bulk-delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ ids })
  });
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { deleted: 2 });
  for (const id of ids) assert.equal(await db.get("SELECT id FROM expenses WHERE id = ?", [id]), undefined);
});

test("password reset flow rejects short passwords", async () => {
  const response = await fetch(`${baseUrl}/api/auth/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "token-invalido", password: "123" })
  });
  assert.equal(response.status, 400);
});

test("password reset flow accepts a valid temporary token", async () => {
  const token = `test-reset-${process.pid}`;
  await db.run("DELETE FROM password_reset_tokens WHERE token = ?", [token]);
  await db.run("INSERT OR REPLACE INTO password_reset_tokens (token, user_id, expires_at) VALUES (?, ?, ?)", [
    token,
    "user-ana",
    new Date(Date.now() + 60 * 60 * 1000).toISOString()
  ]);
  const response = await fetch(`${baseUrl}/api/auth/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, password: "nova-senha-segura" })
  });
  assert.equal(response.status, 200);
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "ana@familia.com", password: "nova-senha-segura" })
  });
  assert.equal(login.status, 200);
});

test("account signup creates a new family and an administrator", async () => {
  const response = await fetch(`${baseUrl}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Novo Usuário",
      email: `novo-${process.pid}@familia.com`,
      password: "senha-segura",
      familyName: "Família Nova",
      avatar: "panda"
    })
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.user.role, "admin");
  assert.equal(body.user.avatar, "panda");
});

test("administrator invitation links a member to the family", async () => {
  const invitation = await fetch(`${baseUrl}/api/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ role: "member" })
  });
  assert.equal(invitation.status, 201);
  const invite = await invitation.json();

  const response = await fetch(`${baseUrl}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Convidado",
      email: `convidado-${process.pid}@familia.com`,
      password: "senha-segura",
      inviteCode: invite.code,
      avatar: "fox"
    })
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.user.role, "member");
  assert.equal(body.user.avatar, "fox");
  assert.equal(body.users.length, 1);
  assert.deepEqual(body.cards, []);
});

test("a standalone account can link by code and transfer its family data", async () => {
  const signup = await fetch(`${baseUrl}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Conta Vinculada",
      email: `vinculada-${process.pid}@familia.com`,
      password: "senha-segura"
    })
  });
  assert.equal(signup.status, 201);
  const signupBody = await signup.json();
  const accountCookie = signup.headers.get("set-cookie").split(";")[0];
  const sourceFamilyId = (await db.get("SELECT family_id FROM users WHERE id = ?", [signupBody.user.id])).family_id;

  await db.run("INSERT INTO cards (id, family_id, name, digits, created_at) VALUES (?, ?, ?, ?, ?)", [
    `card-link-${process.pid}`, sourceFamilyId, "Cartão pessoal", "1234", new Date().toISOString()
  ]);
  await db.run("INSERT INTO categories (id, family_id, name, created_at) VALUES (?, ?, ?, ?)", [
    `category-link-${process.pid}`, sourceFamilyId, "Alimentação", new Date().toISOString()
  ]);
  await db.run(`
    INSERT INTO expenses (id, family_id, description, amount, purchase_date, user_id, card_id, category_id, installments, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    `expense-link-${process.pid}`, sourceFamilyId, "Compra antes do vínculo", 42, "2026-12-10",
    signupBody.user.id, `card-link-${process.pid}`, `category-link-${process.pid}`, 1, "planned", new Date().toISOString()
  ]);
  await db.run(`
    INSERT INTO budgets (id, family_id, category_id, user_id, month, amount, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `, [
    `budget-link-${process.pid}`, sourceFamilyId, `category-link-${process.pid}`, signupBody.user.id,
    "2026-12", 200, new Date().toISOString()
  ]);

  const invitationResponse = await fetch(`${baseUrl}/api/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ role: "member" })
  });
  const invitation = await invitationResponse.json();
  const invalidCode = await fetch(`${baseUrl}/api/profile/link-invitation`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: accountCookie },
    body: JSON.stringify({ code: "codigo-invalido" })
  });
  assert.equal(invalidCode.status, 400);

  const response = await fetch(`${baseUrl}/api/profile/link-invitation`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: accountCookie },
    body: JSON.stringify({ code: invitation.code })
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.user.role, "member");
  assert.equal(body.canLinkInvitation, false);
  assert.deepEqual(body.expenses, []);
  assert.deepEqual(body.cards, []);
  assert.ok(body.categories.some(category => category.name === "Alimentação"));
  const adminSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(result => result.json());
  assert.ok(adminSession.expenses.some(expense => expense.description === "Compra antes do vínculo"));
  assert.ok(adminSession.cards.some(card => card.id === `card-link-${process.pid}`));

  const migratedExpense = await db.get("SELECT family_id, category_id FROM expenses WHERE id = ?", [
    `expense-link-${process.pid}`
  ]);
  assert.equal(migratedExpense.family_id, "family-demo");
  assert.equal(migratedExpense.category_id, "category-alimentacao");
  const migratedBudget = await db.get("SELECT family_id, category_id FROM budgets WHERE id = ?", [
    `budget-link-${process.pid}`
  ]);
  assert.equal(migratedBudget.family_id, "family-demo");
  assert.equal(migratedBudget.category_id, "category-alimentacao");
  assert.equal(await db.get("SELECT id FROM families WHERE id = ?", [sourceFamilyId]), undefined);
});

test("profile linking applies the administrator role selected for the code", async () => {
  const invitationResponse = await fetch(`${baseUrl}/api/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ role: "admin" })
  });
  const invitation = await invitationResponse.json();
  const signup = await fetch(`${baseUrl}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Admin Vinculado",
      email: `admin-vinculado-${process.pid}@familia.com`,
      password: "senha-segura"
    })
  });
  const accountCookie = signup.headers.get("set-cookie").split(";")[0];
  const response = await fetch(`${baseUrl}/api/profile/link-invitation`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: accountCookie },
    body: JSON.stringify({ code: invitation.code })
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.user.role, "admin");
  assert.ok(body.users.some(user => user.id === body.user.id));
});

test("an account already in a family cannot claim another invitation", async () => {
  const invitationResponse = await fetch(`${baseUrl}/api/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ role: "member" })
  });
  const invitation = await invitationResponse.json();
  const response = await fetch(`${baseUrl}/api/profile/link-invitation`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({ code: invitation.code })
  });
  assert.equal(response.status, 409);
  const storedInvitation = await db.get("SELECT used_by FROM family_invitations WHERE code = ?", [invitation.code]);
  assert.equal(storedInvitation.used_by, null);
});

test("a member can update their own profile", async () => {
  const response = await fetch(`${baseUrl}/api/profile`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({ name: "Ana Atualizada", avatar: "fox", color: "#4a9d91" })
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.user.name, "Ana Atualizada");
  assert.equal(body.user.avatar, "fox");
  assert.equal(body.user.color, "#4a9d91");

  const invalidColor = await fetch(`${baseUrl}/api/profile`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({ name: "Ana", avatar: "fox", color: "red" })
  });
  assert.equal(invalidColor.status, 400);
});
