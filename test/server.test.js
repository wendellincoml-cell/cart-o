import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { getMonthExpenseRows } from "../expense-dashboard.js";

process.env.DB_PATH = path.join(os.tmpdir(), `cart-o-test-${process.pid}.db`);
process.env.SEED_DEMO_DATA = "true";
process.env.TRUST_PROXY = "true";
const demoPassword = "senha-demo-dos-testes";
process.env.SEED_DEMO_PASSWORD = demoPassword;
const sha256 = value => createHash("sha256").update(value).digest("hex");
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

// Contas "standalone" não nascem mais pelo cadastro público; para testar o
// vínculo de contas antigas, a família individual é semeada direto no banco.
const createStandaloneAccount = async ({ name, email, password }) => {
  const familyId = randomUUID();
  const userId = randomUUID();
  const now = new Date().toISOString();
  await db.run("INSERT INTO families (id, name, created_at) VALUES (?, ?, ?)", [
    familyId, `${name} e família`, now
  ]);
  await db.run(`
    INSERT INTO users (id, family_id, name, email, password_hash, role, color, avatar, created_at)
    VALUES (?, ?, ?, ?, ?, 'admin', '#7059d8', 'person', ?)
  `, [userId, familyId, name, email, await bcrypt.hash(password, 12), now]);
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password })
  });
  assert.equal(login.status, 200);
  return {
    userId,
    familyId,
    cookie: login.headers.get("set-cookie").split(";")[0]
  };
};

test("unauthenticated session is rejected", async () => {
  const response = await fetch(`${baseUrl}/api/session`);
  assert.equal(response.status, 401);
});

test("demo login creates a secure session", async () => {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "voce@familia.com", password: demoPassword })
  });
  assert.equal(response.status, 200);
  cookie = response.headers.get("set-cookie").split(";")[0];
  const body = await response.json();
  const sessionToken = cookie.split("=")[1];
  assert.ok(sessionToken.length >= 40);
  assert.equal(await db.get("SELECT id FROM sessions WHERE id = ?", [sessionToken]), undefined);
  assert.ok(await db.get("SELECT id FROM sessions WHERE id = ?", [sha256(sessionToken)]));
  assert.equal(body.user.email, "voce@familia.com");
  assert.equal(body.user.avatar, "woman");
  assert.ok(body.users.length >= 3);
  assert.ok(body.cards.length >= 2);
});

test("members start without card access and administrators can grant access", async () => {
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "ana@familia.com", password: demoPassword })
  });
  assert.equal(login.status, 200);
  memberCookie = login.headers.get("set-cookie").split(";")[0];

  let session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(response => response.json());
  assert.deepEqual(session.cards, []);
  // Sem cartão liberado, ela só enxerga a própria compra (com o nome do
  // cartão) — nada de outras pessoas nem compras sem responsável.
  assert.deepEqual(session.expenses.map(expense => [expense.id, expense.cardName]),
    [["expense-2", "Nubank"]]);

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
    body: JSON.stringify({ month: invoiceMonth, confirmFutureMonth: true })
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
    body: JSON.stringify({ month: invoiceMonth, confirmFutureMonth: true })
  });
  assert.equal(duplicate.status, 409);

  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(response => response.json());
  assert.equal(session.invoicePayments.length, 1);
  assert.equal(session.expenses.find(expense => expense.id === expenseId).status, "planned");
  const futureInstallment = getMonthExpenseRows(session.expenses, "2030-02")
    .find(row => row.expense.id === expenseId);
  assert.equal(futureInstallment.installment.amount, 60);

  const memberSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(response => response.json());
  assert.deepEqual(memberSession.invoicePayments, []);
  assert.ok(!memberSession.expenses.some(expense => expense.id === expenseId));

  await db.run("DELETE FROM user_card_access WHERE user_id = 'user-ana' AND card_id = ?", [cardId]);
  await db.run("DELETE FROM expenses WHERE id = ?", [expenseId]);
  const deleteCard = await fetch(`${baseUrl}/api/cards/${cardId}`, {
    method: "DELETE",
    headers: { Cookie: cookie }
  });
  assert.equal(deleteCard.status, 409);
});

test("direct member creation is refused and invited member can receive card access", async () => {
  const email = `member-cards-${process.pid}@familia.com`;
  // Sem senha, com senha qualquer ou com a antiga senha padrão: recusado.
  for (const payload of [
    { name: "Membro Direto", email, role: "member" },
    { name: "Membro Direto", email, role: "member", password: "senha-escolhida-pelo-admin" }
  ]) {
    const refused = await fetch(`${baseUrl}/api/users`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify(payload)
    });
    assert.equal(refused.status, 410);
  }
  assert.equal(await db.get("SELECT id FROM users WHERE email = ?", [email]), undefined);

  // O caminho válido é o convite: a pessoa define a própria senha.
  const invitation = await fetch(`${baseUrl}/api/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ role: "member" })
  }).then(response => response.json());
  const signup = await fetch(`${baseUrl}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Membro com cartões",
      email,
      password: "senha-segura",
      inviteCode: invitation.code
    })
  });
  assert.equal(signup.status, 201);
  const { user } = await signup.json();

  const grant = await fetch(`${baseUrl}/api/users/${user.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ cardIds: ["card-nubank", "card-mercado"] })
  });
  assert.equal(grant.status, 200);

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
  assert.deepEqual(await response.json(), { imported: 2, alreadyTracked: 0, nearDuplicates: 0, inTrash: 0 });
  const replay = await fetch(`${baseUrl}/api/expenses/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": importKey },
    body: JSON.stringify(importBody)
  });
  assert.equal(replay.status, 201);
  assert.equal(replay.headers.get("Idempotency-Replayed"), "true");
  assert.deepEqual(await replay.json(), { imported: 2, alreadyTracked: 0, nearDuplicates: 0, inTrash: 0 });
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
  assert.deepEqual(await nextStatement.json(), { imported: 0, alreadyTracked: 1, nearDuplicates: 0, inTrash: 0 });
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
  // Membro só enxerga a própria parte; a divisão completa fica no banco/admin.
  assert.deepEqual(sharedExpense.shares.map(share => share.userId), ["user-ana"]);
  assert.deepEqual(sharedExpense.shares.map(share => share.amount), [5.01]);
  assert.equal(sharedExpense.amount, 5.01);
  assert.equal(await db.get("SELECT user_id FROM expenses WHERE id = ?", [expense.id]).then(row => row.user_id), null);
  assert.deepEqual(
    (await db.all("SELECT user_id, amount FROM expense_shares WHERE expense_id = ? ORDER BY user_id", [expense.id]))
      .map(share => [share.user_id, share.amount]),
    [["user-ana", 5.01], ["user-voce", 5]]
  );

  const memberSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(response => response.json());
  const memberExpense = memberSession.expenses.find(item => item.id === expense.id);
  assert.deepEqual(memberExpense.shares.map(share => share.userId), ["user-ana"]);
  assert.equal(memberExpense.amount, 5.01);

  const assignToMember = await fetch(`${baseUrl}/api/expenses/${expense.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({ userId: "user-ana", confirmSplitRemoval: true })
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
  assert.ok(!session.expenses.some(expense => expense.id === "expense-1"));
  assert.ok(session.expenses.every(expense =>
    expense.userId === "user-ana" || expense.userId === null));
  assert.ok(session.expenses.some(expense => expense.id === importedExpenseId && expense.userId === null));
  assert.deepEqual(session.invoicePayments, []);
  assert.deepEqual(session.budgets, []);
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
  assert.ok(!session.expenses.some(expense => expense.id === "expense-3"));

  const revoke = await fetch(`${baseUrl}/api/users/user-ana`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ cardIds: ["card-mercado"] })
  });
  assert.equal(revoke.status, 200);
  session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(response => response.json());
  assert.deepEqual(session.cards.map(card => card.id), ["card-mercado"]);
  // Sem acesso ao cartão, a membro continua vendo as próprias compras e a
  // própria parte nas divididas — mas nada de outras pessoas nem sem dono.
  const nubankExpenses = session.expenses.filter(expense => expense.cardId === "card-nubank");
  assert.ok(nubankExpenses.length > 0);
  assert.ok(nubankExpenses.every(expense =>
    expense.userId === "user-ana" || expense.shares?.some(share => share.userId === "user-ana")));
  assert.ok(!session.expenses.some(expense => expense.id === "expense-1"));
  assert.ok(!session.expenses.some(expense => expense.id === importedExpenseId));
});

test("member privacy: own, unassigned and own share only; admin unchanged", async () => {
  const suffix = randomUUID().slice(0, 8);
  const cardId = `card-privacy-${suffix}`;
  const ids = {
    admin: `expense-privacy-admin-${suffix}`,
    other: `expense-privacy-other-${suffix}`,
    own: `expense-privacy-own-${suffix}`,
    unassigned: `expense-privacy-unassigned-${suffix}`,
    shared: `expense-privacy-shared-${suffix}`
  };
  const now = new Date().toISOString();
  await db.run(
    "INSERT INTO cards (id, family_id, name, digits, limit_amount, closing_day, due_day, created_at) VALUES (?, 'family-demo', 'Cartão privacidade', '7777', 9000, 3, 10, ?)",
    [cardId, now]
  );
  await db.run("INSERT INTO user_card_access (user_id, card_id) VALUES ('user-ana', ?)", [cardId]);
  const insertExpense = (id, description, amount, userId) => db.run(`
    INSERT INTO expenses (id, family_id, description, amount, purchase_date, user_id, card_id, installments, status, created_at)
    VALUES (?, 'family-demo', ?, ?, '2026-12-05', ?, ?, 1, 'planned', ?)
  `, [id, description, amount, userId, cardId, now]);
  await insertExpense(ids.admin, "Compra do admin sigilosa", 111, "user-voce");
  await insertExpense(ids.other, "Compra de outro membro sigilosa", 222, "user-carlos");
  await insertExpense(ids.own, "Compra da Ana", 33, "user-ana");
  await insertExpense(ids.unassigned, "Compra sem responsável reivindicável", 44, null);
  await insertExpense(ids.shared, "Compra dividida da Ana", 100, null);
  await db.run("INSERT INTO expense_shares (expense_id, user_id, amount) VALUES (?, 'user-ana', 50)", [ids.shared]);
  await db.run("INSERT INTO expense_shares (expense_id, user_id, amount) VALUES (?, 'user-carlos', 50)", [ids.shared]);
  await db.run(`
    INSERT INTO invoice_payments (id, family_id, card_id, invoice_month, paid_amount_cents, paid_at, paid_by)
    VALUES (?, 'family-demo', ?, '2026-12', 55000, ?, 'user-voce')
  `, [randomUUID(), cardId, now]);

  try {
    const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } })
      .then(response => response.json());
    const visible = session.expenses.filter(expense => expense.cardId === cardId);
    assert.deepEqual(new Set(visible.map(expense => expense.id)),
      new Set([ids.own, ids.unassigned, ids.shared]));
    const serialized = JSON.stringify(session);
    assert.ok(!serialized.includes("sigilosa"));
    assert.ok(!serialized.includes("carlos@familia.com"));
    // Para o "Dividido por", o membro recebe só id + nome da família.
    assert.ok(session.familyMembers.some(member => member.id === "user-carlos" && member.name === "Carlos"));
    assert.ok(session.familyMembers.every(member =>
      Object.keys(member).sort().join(",") === "id,name"));
    const shared = visible.find(expense => expense.id === ids.shared);
    assert.equal(shared.amount, 50);
    assert.deepEqual(shared.shares.map(share => [share.userId, share.amount]), [["user-ana", 50]]);
    assert.equal(session.cards.find(card => card.id === cardId).limitAmount, null);
    assert.deepEqual(session.invoicePayments, []);
    assert.deepEqual(session.budgets, []);
    assert.deepEqual(session.users.map(user => user.id), ["user-ana"]);

    // Admin continua vendo tudo, inclusive limite e pagamento.
    const adminSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } })
      .then(response => response.json());
    const adminVisible = adminSession.expenses.filter(expense => expense.cardId === cardId);
    assert.equal(adminVisible.length, 5);
    assert.equal(adminVisible.find(expense => expense.id === ids.shared).amount, 100);
    assert.equal(adminVisible.find(expense => expense.id === ids.shared).shares.length, 2);
    assert.equal(adminSession.cards.find(card => card.id === cardId).limitAmount, 9000);
    assert.ok(adminSession.invoicePayments.some(payment => payment.cardId === cardId));

    // Bulk-assign não rouba compra dividida, nem sendo participante.
    const bulkShared = await fetch(`${baseUrl}/api/expenses/bulk-assign-to-me`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: memberCookie },
      body: JSON.stringify({ ids: [ids.shared] })
    });
    assert.equal(bulkShared.status, 403);
    assert.equal((await db.get("SELECT user_id FROM expenses WHERE id = ?", [ids.shared])).user_id, null);
    assert.equal((await db.all("SELECT user_id FROM expense_shares WHERE expense_id = ?", [ids.shared])).length, 2);

    // Membro participante não edita valor/dados da dividida.
    const editShared = await fetch(`${baseUrl}/api/expenses/${ids.shared}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: memberCookie },
      body: JSON.stringify({ amount: 50 })
    });
    assert.equal(editShared.status, 403);
    assert.equal((await db.get("SELECT amount FROM expenses WHERE id = ?", [ids.shared])).amount, 100);

    // Membro não atribui compra sem responsável para outra pessoa:
    // o servidor força o responsável para ele mesmo.
    const assignOther = await fetch(`${baseUrl}/api/expenses/${ids.unassigned}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: memberCookie },
      body: JSON.stringify({ userId: "user-carlos" })
    });
    assert.equal(assignOther.status, 200);
    assert.equal((await assignOther.json()).userId, "user-ana");

    // Criar dividida como membro: resposta só com a parte dele.
    const created = await fetch(`${baseUrl}/api/expenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: memberCookie, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        description: "Dividida criada pela Ana",
        amount: 90,
        date: "2026-12-06",
        cardId,
        installments: 1,
        splitAmongCardMembers: true
      })
    });
    assert.equal(created.status, 201);
    const createdBody = await created.json();
    assert.deepEqual(createdBody.shares.map(share => share.userId), ["user-ana"]);
    assert.equal(createdBody.amount, createdBody.shares[0].amount);
    assert.ok(createdBody.amount < 90);
    await db.run("DELETE FROM expenses WHERE id = ?", [createdBody.id]);
  } finally {
    await db.run("DELETE FROM invoice_payments WHERE card_id = ?", [cardId]);
    await db.run("DELETE FROM expenses WHERE card_id = ?", [cardId]);
    await db.run("DELETE FROM user_card_access WHERE card_id = ?", [cardId]);
    await db.run("DELETE FROM cards WHERE id = ?", [cardId]);
  }
});


const loginAs = async email => {
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: demoPassword })
  });
  assert.equal(login.status, 200);
  return login.headers.get("set-cookie").split(";")[0];
};

test("admin can split a purchase among chosen participants without card access", async () => {
  // Neste ponto a Ana só tem acesso ao card-mercado e o Carlos a nenhum:
  // a compra é no card-nubank e os dois participam mesmo sem acesso a ele.
  const description = `Dividido por escolhidos ${process.pid}`;
  const created = await fetch(`${baseUrl}/api/expenses`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      description,
      amount: 10.01,
      date: "2026-12-10",
      cardId: "card-nubank",
      installments: 1,
      splitUserIds: ["user-carlos", "user-ana"]
    })
  });
  assert.equal(created.status, 201);
  const expense = await created.json();
  assert.equal(expense.userId, null);
  assert.equal(expense.cardName, "Nubank");
  assert.deepEqual(expense.shares.map(share => [share.userId, share.amount]),
    [["user-ana", 5.01], ["user-carlos", 5]]);

  try {
    // Cada participante vê só a própria parte, com o nome do cartão, sem
    // ganhar acesso ao cartão.
    const anaSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } })
      .then(response => response.json());
    const anaExpense = anaSession.expenses.find(item => item.id === expense.id);
    assert.equal(anaExpense.amount, 5.01);
    assert.equal(anaExpense.cardName, "Nubank");
    assert.deepEqual(anaExpense.shares.map(share => [share.userId, share.amount]), [["user-ana", 5.01]]);
    assert.ok(!anaSession.cards.some(card => card.id === "card-nubank"));

    const carlosCookie = await loginAs("carlos@familia.com");
    const carlosSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: carlosCookie } })
      .then(response => response.json());
    const carlosExpense = carlosSession.expenses.find(item => item.id === expense.id);
    assert.equal(carlosExpense.amount, 5);
    assert.deepEqual(carlosExpense.shares.map(share => [share.userId, share.amount]), [["user-carlos", 5]]);
    assert.ok(!carlosSession.cards.some(card => card.id === "card-nubank"));
    assert.ok(carlosSession.familyMembers.every(member =>
      Object.keys(member).sort().join(",") === "id,name"));

    // Membro participante não troca os participantes nem redivide para todos.
    for (const body of [
      { splitUserIds: ["user-ana", "user-voce"] },
      { splitAmongCardMembers: true },
      { amount: 99 }
    ]) {
      const refused = await fetch(`${baseUrl}/api/expenses/${expense.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: memberCookie },
        body: JSON.stringify(body)
      });
      assert.equal(refused.status, 403);
    }
    assert.deepEqual(
      (await db.all("SELECT user_id, amount FROM expense_shares WHERE expense_id = ? ORDER BY user_id", [expense.id]))
        .map(share => [share.user_id, share.amount]),
      [["user-ana", 5.01], ["user-carlos", 5]]
    );

    // Admin troca os participantes; editar só o valor mantém a composição.
    const edited = await fetch(`${baseUrl}/api/expenses/${expense.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ splitUserIds: ["user-voce", "user-ana"] })
    });
    assert.equal(edited.status, 200);
    assert.deepEqual((await edited.json()).shares.map(share => [share.userId, share.amount]),
      [["user-ana", 5.01], ["user-voce", 5]]);

    const amountOnly = await fetch(`${baseUrl}/api/expenses/${expense.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ amount: 20 })
    });
    assert.equal(amountOnly.status, 200);
    // Editar só o valor preserva a proporção original (5,01/5,00), sem
    // transformar a divisão em igual por proximidade.
    assert.deepEqual((await amountOnly.json()).shares.map(share => [share.userId, share.amount]),
      [["user-ana", 10.01], ["user-voce", 9.99]]);

    // Voltar para uma pessoa só remove a divisão.
    const single = await fetch(`${baseUrl}/api/expenses/${expense.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ userId: "user-carlos", confirmSplitRemoval: true })
    });
    assert.equal(single.status, 200);
    const singleBody = await single.json();
    assert.equal(singleBody.userId, "user-carlos");
    assert.deepEqual(singleBody.shares, []);
  } finally {
    await db.run("DELETE FROM expenses WHERE id = ?", [expense.id]);
  }
});

test("split participant selection is validated on the server", async () => {
  const otherFamily = await createStandaloneAccount({
    name: "Outra Família",
    email: `outra-${randomUUID().slice(0, 8)}@familia.com`,
    password: "senha-da-outra-familia"
  });
  const description = `Divisão inválida ${process.pid}`;
  const attempts = [
    { splitUserIds: ["user-ana"] },
    { splitUserIds: ["user-ana", "user-ana"] },
    { splitUserIds: ["user-ana", otherFamily.userId] },
    { splitUserIds: "user-ana" },
    { splitUserIds: ["user-ana", "user-carlos"], splitAmongCardMembers: true },
    { userId: "__split_selected__" },
    { userId: "user-ana", splitUserIds: ["user-ana", "user-carlos"] }
  ];
  for (const attempt of attempts) {
    const response = await fetch(`${baseUrl}/api/expenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        description,
        amount: 30,
        date: "2026-12-10",
        cardId: "card-nubank",
        installments: 1,
        ...attempt
      })
    });
    assert.equal(response.status, 400, JSON.stringify(attempt));
  }
  assert.equal(
    (await db.get("SELECT COUNT(*) AS count FROM expenses WHERE description = ?", [description])).count,
    0
  );
});

test("member can create and claim purchases split among chosen participants", async () => {
  const carlosCookie = await loginAs("carlos@familia.com");
  const createdIds = [];
  try {
    // Ana (acesso ao card-mercado) divide só com o admin; o Carlos fica fora.
    const created = await fetch(`${baseUrl}/api/expenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: memberCookie, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        description: `Dividido por da Ana ${process.pid}`,
        amount: 90,
        date: "2026-12-10",
        cardId: "card-mercado",
        installments: 1,
        splitUserIds: ["user-ana", "user-voce"]
      })
    });
    assert.equal(created.status, 201);
    const createdBody = await created.json();
    createdIds.push(createdBody.id);
    // Resposta sanitizada: só a parte dela.
    assert.equal(createdBody.amount, 45);
    assert.deepEqual(createdBody.shares.map(share => [share.userId, share.amount]), [["user-ana", 45]]);
    assert.deepEqual(
      (await db.all("SELECT user_id, amount FROM expense_shares WHERE expense_id = ? ORDER BY user_id", [createdBody.id]))
        .map(share => [share.user_id, share.amount]),
      [["user-ana", 45], ["user-voce", 45]]
    );
    const carlosSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: carlosCookie } })
      .then(response => response.json());
    assert.ok(!carlosSession.expenses.some(item => item.id === createdBody.id));

    // Reivindicar compra sem responsável já dividindo com quem ela escolher,
    // inclusive participante sem acesso ao cartão.
    const description = `Sem dono para dividir ${process.pid}`;
    const imported = await fetch(`${baseUrl}/api/expenses/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        cardId: "card-mercado",
        expenses: [{ description, amount: 30, date: "2026-12-10", installments: 1 }]
      })
    });
    assert.equal(imported.status, 201);
    const unassigned = await db.get("SELECT id FROM expenses WHERE description = ?", [description]);
    createdIds.push(unassigned.id);

    const claimed = await fetch(`${baseUrl}/api/expenses/${unassigned.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: memberCookie },
      body: JSON.stringify({ splitUserIds: ["user-ana", "user-carlos"] })
    });
    assert.equal(claimed.status, 200);
    const claimedBody = await claimed.json();
    assert.equal(claimedBody.amount, 15);
    assert.deepEqual(claimedBody.shares.map(share => [share.userId, share.amount]), [["user-ana", 15]]);

    const carlosAfter = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: carlosCookie } })
      .then(response => response.json());
    const carlosExpense = carlosAfter.expenses.find(item => item.id === unassigned.id);
    assert.equal(carlosExpense.amount, 15);
    assert.equal(carlosExpense.cardName, "Mercado Pago");
    assert.ok(!carlosAfter.cards.some(card => card.id === "card-mercado"));
  } finally {
    for (const id of createdIds) await db.run("DELETE FROM expenses WHERE id = ?", [id]);
  }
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
  for (const id of ids) {
    const row = await db.get("SELECT deleted_at FROM expenses WHERE id = ?", [id]);
    assert.ok(row?.deleted_at, "exclusão em lote deve ser soft delete (lixeira)");
  }
});

test("password reset flow rejects short passwords", async () => {
  const response = await fetch(`${baseUrl}/api/auth/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "token-invalido", password: "123" })
  });
  assert.equal(response.status, 400);
});

test("password reset revokes sessions and every reset token", async () => {
  // Sessão aberta antes da troca precisa cair.
  const loginBefore = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "ana@familia.com", password: demoPassword })
  });
  assert.equal(loginBefore.status, 200);
  const cookieBeforeReset = loginBefore.headers.get("set-cookie").split(";")[0];

  const token = `test-reset-${process.pid}`;
  const secondToken = `test-reset-second-${process.pid}`;
  await db.run("DELETE FROM password_reset_tokens WHERE user_id = 'user-ana'");
  for (const value of [token, secondToken]) {
    await db.run("INSERT INTO password_reset_tokens (token, user_id, expires_at) VALUES (?, ?, ?)", [
      sha256(value),
      "user-ana",
      new Date(Date.now() + 60 * 60 * 1000).toISOString()
    ]);
  }
  // O token em texto puro não existe no banco.
  assert.equal(
    await db.get("SELECT token FROM password_reset_tokens WHERE token = ?", [token]),
    undefined
  );

  const response = await fetch(`${baseUrl}/api/auth/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, password: "nova-senha-segura" })
  });
  assert.equal(response.status, 200);

  const revokedSession = await fetch(`${baseUrl}/api/session`, {
    headers: { Cookie: cookieBeforeReset }
  });
  assert.equal(revokedSession.status, 401);
  assert.deepEqual(
    await db.all("SELECT token FROM password_reset_tokens WHERE user_id = 'user-ana'"),
    []
  );
  const secondUse = await fetch(`${baseUrl}/api/auth/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: secondToken, password: "outra-senha-segura" })
  });
  assert.equal(secondUse.status, 400);

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "ana@familia.com", password: "nova-senha-segura" })
  });
  assert.equal(login.status, 200);
  memberCookie = login.headers.get("set-cookie").split(";")[0];
});

test("signup without an invitation is refused and creates nothing", async () => {
  const email = `novo-${process.pid}@familia.com`;
  const familiesBefore = Number((await db.get("SELECT COUNT(*) AS count FROM families")).count);
  const response = await fetch(`${baseUrl}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Novo Usuário",
      email,
      password: "senha-segura",
      familyName: "Família Nova",
      avatar: "panda"
    })
  });
  assert.equal(response.status, 403);
  assert.equal(await db.get("SELECT id FROM users WHERE email = ?", [email]), undefined);
  assert.equal(Number((await db.get("SELECT COUNT(*) AS count FROM families")).count), familiesBefore);
});

test("administrator invitation links a member to the family", async () => {
  const invitation = await fetch(`${baseUrl}/api/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ role: "member" })
  });
  assert.equal(invitation.status, 201);
  const invite = await invitation.json();
  assert.ok(invite.code.length >= 22);
  assert.equal(
    await db.get("SELECT code FROM family_invitations WHERE code = ?", [invite.code]),
    undefined
  );
  assert.ok(await db.get("SELECT code FROM family_invitations WHERE code = ?", [sha256(invite.code)]));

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
  const standalone = await createStandaloneAccount({
    name: "Conta Vinculada",
    email: `vinculada-${process.pid}@familia.com`,
    password: "senha-segura"
  });
  const signupBody = { user: { id: standalone.userId } };
  const accountCookie = standalone.cookie;
  const sourceFamilyId = standalone.familyId;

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
  // A compra própria transferida continua visível para o membro (só com o
  // nome do cartão); nenhum cartão é liberado automaticamente.
  assert.deepEqual(body.expenses.map(expense => [expense.description, expense.cardName]),
    [["Compra antes do vínculo", "Cartão pessoal"]]);
    assert.deepEqual(body.cards.map(card => card.id), [`card-link-${process.pid}`]);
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
  const standalone = await createStandaloneAccount({
    name: "Admin Vinculado",
    email: `admin-vinculado-${process.pid}@familia.com`,
    password: "senha-segura"
  });
  const accountCookie = standalone.cookie;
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
  const storedInvitation = await db.get("SELECT used_by FROM family_invitations WHERE code = ?", [sha256(invitation.code)]);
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

test("only allowlisted frontend files are served publicly", async () => {
  const blocked = [
    "/server.js",
    "/db.js",
    "/security.js",
    "/password-reset-email.js",
    "/package.json",
    "/package-lock.json",
    "/scripts/backup-postgres.js",
    "/scripts/backup-tables.js",
    "/test/server.test.js",
    "/backups/familia-cartoes.json",
    "/data/familia.db",
    "/.env",
    "/.env.example",
    "/render.yaml",
    "/README.md",
    "/node_modules/pdfjs-dist/package.json",
    "/vendor/pdfjs/pdf.sandbox.min.mjs",
    "/vendor/pdfjs/wasm/quickjs-eval.js",
    "/vendor/pdfjs/cmaps/../../server.js",
    "/icons/../server.js"
  ];
  for (const path of blocked) {
    const response = await fetch(`${baseUrl}${path}`);
    assert.equal(response.status, 404, path);
  }

  const allowed = [
    "/",
    "/index.html",
    "/styles.css",
    "/app.js",
    "/expense-dashboard.js",
    "/expense-filters.js",
    "/expense-installments.js",
    "/expense-report.js",
    "/expense-shares.js",
    "/invoice-import.js",
    "/manifest.webmanifest",
    "/offline.html",
    "/sw.js",
    "/icons/icon.svg",
    "/icons/icon-180.png",
    "/vendor/pdfjs/pdf.min.mjs",
    "/vendor/pdfjs/pdf.worker.min.mjs",
    "/vendor/pdfjs/cmaps/Adobe-CNS1-UCS2.bcmap",
    "/vendor/pdfjs/standard_fonts/FoxitSerif.pfb",
    "/vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf"
  ];
  for (const path of allowed) {
    const response = await fetch(`${baseUrl}${path}`);
    assert.equal(response.status, 200, path);
    await response.arrayBuffer();
  }
});

test("health endpoint reveals nothing beyond status", async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("forgot password answers generically and stores only the token hash", async () => {
  const headers = {
    "Content-Type": "application/json",
    "X-Forwarded-For": "203.0.113.20"
  };
  const missing = await fetch(`${baseUrl}/api/auth/forgot-password`, {
    method: "POST",
    headers,
    body: JSON.stringify({ email: `ninguem-${process.pid}@familia.com` })
  });
  assert.equal(missing.status, 200);
  const missingBody = await missing.json();

  const originalLog = console.log;
  console.log = () => {};
  let existing;
  try {
    existing = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: "POST",
      headers,
      body: JSON.stringify({ email: "ana@familia.com" })
    });
  } finally {
    console.log = originalLog;
  }
  assert.equal(existing.status, 200);
  assert.deepEqual(await existing.json(), missingBody);

  const tokens = await db.all(
    "SELECT token FROM password_reset_tokens WHERE user_id = 'user-ana'"
  );
  assert.equal(tokens.length, 1);
  assert.match(tokens[0].token, /^[a-f0-9]{64}$/);
  await db.run("DELETE FROM password_reset_tokens WHERE user_id = 'user-ana'");
});

test("forgot password is rate limited per account and IP", async () => {
  const headers = {
    "Content-Type": "application/json",
    "X-Forwarded-For": "203.0.113.21"
  };
  const body = JSON.stringify({ email: `limite-${process.pid}@familia.com` });
  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: "POST", headers, body
    });
    assert.equal(response.status, 200);
  }
  const limited = await fetch(`${baseUrl}/api/auth/forgot-password`, {
    method: "POST", headers, body
  });
  assert.equal(limited.status, 429);
});

test("signup with invalid invitations is rate limited per IP", async () => {
  const headers = {
    "Content-Type": "application/json",
    "X-Forwarded-For": "203.0.113.22"
  };
  for (let attempt = 0; attempt < 10; attempt++) {
    const response = await fetch(`${baseUrl}/api/auth/signup`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Tentativa",
        email: `tentativa-${attempt}-${process.pid}@familia.com`,
        password: "senha-segura",
        inviteCode: "codigo-invalido"
      })
    });
    assert.equal(response.status, 400);
  }
  const limited = await fetch(`${baseUrl}/api/auth/signup`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: "Tentativa",
      email: `tentativa-final-${process.pid}@familia.com`,
      password: "senha-segura",
      inviteCode: "codigo-invalido"
    })
  });
  assert.equal(limited.status, 429);
});

test("login failures are rate limited per account and IP", async () => {
  const headers = {
    "Content-Type": "application/json",
    "X-Forwarded-For": "203.0.113.23"
  };
  const body = JSON.stringify({
    email: `forca-bruta-${process.pid}@familia.com`,
    password: "senha-errada"
  });
  for (let attempt = 0; attempt < 10; attempt++) {
    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST", headers, body
    });
    assert.equal(response.status, 401);
  }
  const limited = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST", headers, body
  });
  assert.equal(limited.status, 429);
});

test("deleted split installment purchase leaves totals, sits in trash and restores intact", async () => {
  await fetch(`${baseUrl}/api/users/user-ana`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ cardIds: ["card-nubank"] })
  });
  const created = await fetch(`${baseUrl}/api/expenses`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
      "Idempotency-Key": randomUUID()
    },
    body: JSON.stringify({
      description: "Compra dividida para lixeira",
      amount: 300,
      date: "2026-12-10",
      cardId: "card-nubank",
      installments: 3,
      splitAmongCardMembers: true
    })
  });
  assert.equal(created.status, 201);
  const expense = await created.json();
  assert.ok(expense.shares.length >= 2);

  const deleted = await fetch(`${baseUrl}/api/expenses/${expense.id}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: "{}"
  });
  assert.equal(deleted.status, 200);

  const adminSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(r => r.json());
  assert.ok(!adminSession.expenses.some(item => item.id === expense.id));
  const trashed = adminSession.deletedExpenses.find(item => item.id === expense.id);
  assert.ok(trashed);
  assert.equal(trashed.installments, 3);
  assert.equal(trashed.shares.length, expense.shares.length);
  assert.ok(trashed.deletedAt);

  // Membro participante não vê a excluída dividida na lixeira nem restaura.
  const memberSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(r => r.json());
  assert.ok(!memberSession.expenses.some(item => item.id === expense.id));
  assert.ok(!memberSession.deletedExpenses.some(item => item.id === expense.id));
  const memberRestore = await fetch(`${baseUrl}/api/expenses/${expense.id}/restore`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: "{}"
  });
  assert.equal(memberRestore.status, 403);

  const restored = await fetch(`${baseUrl}/api/expenses/${expense.id}/restore`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: "{}"
  });
  assert.equal(restored.status, 200);
  const restoredExpense = await restored.json();
  assert.equal(restoredExpense.amount, 300);
  assert.equal(restoredExpense.installments, 3);
  assert.equal(restoredExpense.shares.length, expense.shares.length);
  assert.equal(
    Math.round(restoredExpense.shares.reduce((sum, share) => sum + share.amount, 0) * 100),
    30000
  );
  const afterRestore = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(r => r.json());
  assert.ok(afterRestore.expenses.some(item => item.id === expense.id));
  assert.ok(!afterRestore.deletedExpenses.some(item => item.id === expense.id));
});

test("member deletes and restores own purchase; permanent delete only from trash", async () => {
  const created = await fetch(`${baseUrl}/api/expenses`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: memberCookie,
      "Idempotency-Key": randomUUID()
    },
    body: JSON.stringify({
      description: "Compra da Ana para lixeira",
      amount: 42.5,
      date: "2026-12-11",
      cardId: "card-nubank"
    })
  });
  assert.equal(created.status, 201);
  const expense = await created.json();

  const permanentWhileActive = await fetch(`${baseUrl}/api/expenses/${expense.id}/permanent`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: "{}"
  });
  assert.equal(permanentWhileActive.status, 404);
  assert.ok(await db.get("SELECT id FROM expenses WHERE id = ?", [expense.id]));

  const deleted = await fetch(`${baseUrl}/api/expenses/${expense.id}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: "{}"
  });
  assert.equal(deleted.status, 200);
  const memberSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(r => r.json());
  assert.ok(!memberSession.expenses.some(item => item.id === expense.id));
  assert.ok(memberSession.deletedExpenses.some(item => item.id === expense.id));

  const restored = await fetch(`${baseUrl}/api/expenses/${expense.id}/restore`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: "{}"
  });
  assert.equal(restored.status, 200);

  await fetch(`${baseUrl}/api/expenses/${expense.id}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: "{}"
  });
  const permanent = await fetch(`${baseUrl}/api/expenses/${expense.id}/permanent`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: "{}"
  });
  assert.equal(permanent.status, 200);
  assert.equal(await db.get("SELECT id FROM expenses WHERE id = ?", [expense.id]), undefined);
});

test("manual installment purchase can start mid-plan without past invoices", async () => {
  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(r => r.json());
  const created = await fetch(`${baseUrl}/api/expenses`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
      "Idempotency-Key": randomUUID()
    },
    body: JSON.stringify({
      description: "SHOPPING DA MU teste",
      amount: 191.72,
      date: "2026-09-26",
      userId: null,
      cardId: session.cards[0].id,
      installments: 4,
      currentInstallment: 3,
      installmentReferenceMonth: "2026-12"
    })
  });
  assert.equal(created.status, 201);
  const expense = await created.json();
  assert.equal(expense.installments, 4);
  assert.equal(expense.installmentStartMonth, "2026-12");
  assert.equal(expense.installmentStartNumber, 3);
  assert.equal(expense.userId, null);

  const adminSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(r => r.json());
  const stored = adminSession.expenses.find(item => item.id === expense.id);
  assert.ok(stored);
  const december = getMonthExpenseRows([stored], "2026-12");
  assert.equal(december.length, 1);
  assert.deepEqual(december[0].installment, { number: 3, count: 4, amount: 47.93 });
  const january = getMonthExpenseRows([stored], "2027-01");
  assert.deepEqual(january[0].installment, { number: 4, count: 4, amount: 47.93 });
  assert.equal(getMonthExpenseRows([stored], "2026-10").length, 0);
  assert.equal(getMonthExpenseRows([stored], "2026-11").length, 0);
});

test("one-off purchase respects the invoice month, keeping the purchase date", async () => {
  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(r => r.json());
  // Caso Nubank dez/2026: compras à vista de novembro na fatura de dezembro.
  const items = [
    { description: "Pix no Crédito Tatiane à vista", amount: 89.11, date: "2026-11-20" },
    { description: "MERCADO PAGO à vista", amount: 192.09, date: "2026-11-29" }
  ];
  const created = [];
  for (const item of items) {
    const response = await fetch(`${baseUrl}/api/expenses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        "Idempotency-Key": randomUUID()
      },
      body: JSON.stringify({
        ...item,
        userId: null,
        cardId: session.cards[0].id,
        installments: 1,
        currentInstallment: 1,
        installmentReferenceMonth: "2026-12"
      })
    });
    assert.equal(response.status, 201);
    const expense = await response.json();
    assert.equal(expense.date, item.date);
    assert.equal(expense.installmentStartMonth, "2026-12");
    created.push(expense);
  }

  const adminSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(r => r.json());
  const stored = created.map(expense =>
    adminSession.expenses.find(item => item.id === expense.id));
  const december = getMonthExpenseRows(stored, "2026-12");
  assert.equal(december.length, 2);
  assert.equal(
    Math.round(december.reduce((sum, row) => sum + row.installment.amount, 0) * 100),
    28120
  );
  assert.equal(getMonthExpenseRows(stored, "2026-11").length, 0);
  assert.equal(getMonthExpenseRows(stored, "2027-01").length, 0);

  // Editar sem campos de parcelamento preserva o mês da fatura salvo.
  const renamed = await fetch(`${baseUrl}/api/expenses/${created[0].id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ description: "Pix no Crédito Tatiane à vista (editado)" })
  });
  assert.equal(renamed.status, 200);
  assert.equal((await renamed.json()).installmentStartMonth, "2026-12");

  // E a edição consegue mover uma compra à vista antiga para o mês da
  // fatura, sem mudar a data real da compra.
  const moved = await fetch(`${baseUrl}/api/expenses/${created[1].id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({
      date: "2026-11-29",
      installments: 1,
      currentInstallment: 1,
      installmentReferenceMonth: "2026-12"
    })
  });
  assert.equal(moved.status, 200);
  const movedExpense = await moved.json();
  assert.equal(movedExpense.date, "2026-11-29");
  assert.equal(movedExpense.installmentStartMonth, "2026-12");
});

test("installment plan validation rejects invalid counts and current installment", async () => {
  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(r => r.json());
  const base = {
    description: "Parcelamento inválido",
    amount: 100,
    date: "2026-12-10",
    userId: session.user.id,
    cardId: session.cards[0].id
  };
  for (const plan of [
    { installments: 4, currentInstallment: 5, installmentReferenceMonth: "2026-12" },
    { installments: 37, currentInstallment: 1, installmentReferenceMonth: "2026-12" },
    { installments: 2.5, currentInstallment: 1, installmentReferenceMonth: "2026-12" },
    { installments: 0, currentInstallment: 1, installmentReferenceMonth: "2026-12" },
    { installments: 4, currentInstallment: 2, installmentReferenceMonth: "2026-13" }
  ]) {
    const response = await fetch(`${baseUrl}/api/expenses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        "Idempotency-Key": randomUUID()
      },
      body: JSON.stringify({ ...base, ...plan })
    });
    assert.equal(response.status, 400, JSON.stringify(plan));
  }
});

test("custom split amounts persist, follow installments and stay private", async () => {
  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(r => r.json());
  const created = await fetch(`${baseUrl}/api/expenses`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
      "Idempotency-Key": randomUUID()
    },
    body: JSON.stringify({
      description: "Compra dividida com valores livres",
      amount: 300,
      date: "2026-11-10",
      userId: "__split_selected__",
      cardId: "card-nubank",
      installments: 3,
      currentInstallment: 2,
      installmentReferenceMonth: "2026-12",
      splitShares: [
        { userId: session.user.id, amount: 210 },
        { userId: "user-ana", amount: 90 }
      ]
    })
  });
  assert.equal(created.status, 201);
  const expense = await created.json();
  assert.deepEqual(
    expense.shares.map(share => [share.userId, share.amount]).sort(),
    [[session.user.id, 210], ["user-ana", 90]].sort()
  );

  const adminSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(r => r.json());
  const stored = adminSession.expenses.find(item => item.id === expense.id);
  const december = getMonthExpenseRows([stored], "2026-12");
  assert.deepEqual(december[0].installment, { number: 2, count: 3, amount: 100 });

  // Membro vê só a própria parte: valor total dela e nenhuma linha de outro.
  const memberSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(r => r.json());
  const memberView = memberSession.expenses.find(item => item.id === expense.id);
  assert.ok(memberView);
  assert.equal(memberView.amount, 90);
  assert.equal(memberView.shares.length, 1);
  assert.equal(memberView.shares[0].userId, "user-ana");
  const memberDecember = getMonthExpenseRows([memberView], "2026-12");
  assert.deepEqual(memberDecember[0].installment, { number: 2, count: 3, amount: 30 });

  // Edição pelo admin troca os valores livres mantendo a soma.
  const edited = await fetch(`${baseUrl}/api/expenses/${expense.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({
      userId: "__split_selected__",
      splitShares: [
        { userId: session.user.id, amount: 150 },
        { userId: "user-ana", amount: 150 }
      ]
    })
  });
  assert.equal(edited.status, 200);
  const editedExpense = await edited.json();
  assert.deepEqual(
    editedExpense.shares.map(share => share.amount).sort((a, b) => a - b), [150, 150]);
});

test("custom split sum must close with the purchase total", async () => {
  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(r => r.json());
  for (const splitShares of [
    [{ userId: session.user.id, amount: 200 }, { userId: "user-ana", amount: 90 }],
    [{ userId: session.user.id, amount: 300 }, { userId: "user-ana", amount: 0 }],
    [{ userId: session.user.id, amount: 150 }, { userId: "user-fora-da-familia", amount: 150 }]
  ]) {
    const response = await fetch(`${baseUrl}/api/expenses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        "Idempotency-Key": randomUUID()
      },
      body: JSON.stringify({
        description: "Divisão que não fecha",
        amount: 300,
        date: "2026-12-10",
        userId: "__split_selected__",
        cardId: "card-nubank",
        installments: 1,
        splitShares
      })
    });
    assert.equal(response.status, 400, JSON.stringify(splitShares));
  }
});

test("equal split by participant list keeps working", async () => {
  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(r => r.json());
  const created = await fetch(`${baseUrl}/api/expenses`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
      "Idempotency-Key": randomUUID()
    },
    body: JSON.stringify({
      description: "Compra dividida igualmente",
      amount: 100,
      date: "2026-12-10",
      userId: "__split_selected__",
      cardId: "card-nubank",
      installments: 1,
      splitUserIds: [session.user.id, "user-ana"]
    })
  });
  assert.equal(created.status, 201);
  const expense = await created.json();
  assert.deepEqual(
    expense.shares.map(share => share.amount).sort((a, b) => a - b), [50, 50]);
});

test("used invitation never becomes valid again and active invitations can be revoked", async () => {
  const created = await fetch(`${baseUrl}/api/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ role: "admin" })
  });
  assert.equal(created.status, 201);
  const invitation = await created.json();
  const signup = await fetch(`${baseUrl}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Admin Temporário",
      email: `admin-temp-${process.pid}@familia.com`,
      password: "senha-admin-temp",
      inviteCode: invitation.code
    })
  });
  assert.equal(signup.status, 201);
  const tempUser = (await signup.json()).user;
  const removed = await fetch(`${baseUrl}/api/users/${tempUser.id}`, {
    method: "DELETE", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: "{}"
  });
  assert.equal(removed.status, 200);
  const reuse = await fetch(`${baseUrl}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Invasor",
      email: `invasor-${process.pid}@familia.com`,
      password: "senha-invasor",
      inviteCode: invitation.code
    })
  });
  assert.equal(reuse.status, 400);

  const active = await fetch(`${baseUrl}/api/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ role: "member" })
  }).then(r => r.json());
  const listed = await fetch(`${baseUrl}/api/invitations`, { headers: { Cookie: cookie } })
    .then(r => r.json());
  assert.ok(listed.invitations.some(item => item.id === active.id));
  const revoked = await fetch(`${baseUrl}/api/invitations/${active.id}`, {
    method: "DELETE", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: "{}"
  });
  assert.equal(revoked.status, 200);
  const revokedSignup = await fetch(`${baseUrl}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Revogado",
      email: `revogado-${process.pid}@familia.com`,
      password: "senha-revogado",
      inviteCode: active.code
    })
  });
  assert.equal(revokedSignup.status, 400);
});

test("patch without role preserves admin and last admin cannot be demoted", async () => {
  const renamed = await fetch(`${baseUrl}/api/users/user-voce`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ name: "Você" })
  });
  assert.equal(renamed.status, 200);
  assert.equal((await renamed.json()).role, "admin");
  const admins = await db.all(
    "SELECT id FROM users WHERE family_id = 'family-demo' AND role = 'admin'");
  if (admins.length === 1) {
    const demoted = await fetch(`${baseUrl}/api/users/user-voce`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ role: "member" })
    });
    assert.equal(demoted.status, 409);
  }
});

test("deleting a member with purchases or split shares is blocked with guidance", async () => {
  const response = await fetch(`${baseUrl}/api/users/user-ana`, {
    method: "DELETE", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: "{}"
  });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.ok(body.usage.ownedExpenses + body.usage.splitParticipations > 0);
  assert.ok(await db.get("SELECT id FROM users WHERE id = 'user-ana'"));
});

test("member cannot split only among others nor import invoices", async () => {
  const split = await fetch(`${baseUrl}/api/expenses`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json", Cookie: memberCookie,
      "Idempotency-Key": randomUUID()
    },
    body: JSON.stringify({
      description: "Divisão de terceiros",
      amount: 100,
      date: "2026-12-10",
      userId: "__split_selected__",
      cardId: "card-nubank",
      installments: 1,
      splitUserIds: ["user-voce", "user-carlos"]
    })
  });
  assert.equal(split.status, 403);
  const imported = await fetch(`${baseUrl}/api/expenses/import`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json", Cookie: memberCookie,
      "Idempotency-Key": randomUUID()
    },
    body: JSON.stringify({
      cardId: "card-nubank",
      expenses: [{ description: "Importação de membro", amount: 10, date: "2026-12-10", installments: 1 }]
    })
  });
  assert.equal(imported.status, 403);
});

test("import dedupe is a tolerant multiset including manual and trashed purchases", async () => {
  const cardId = `card-dedupe-${process.pid}`;
  await db.run("INSERT INTO cards (id, family_id, name, digits, created_at) VALUES (?, 'family-demo', 'Dedupe', '7777', ?)",
    [cardId, new Date().toISOString()]);
  const importRows = async expenses => {
    const response = await fetch(`${baseUrl}/api/expenses/import`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json", Cookie: cookie,
        "Idempotency-Key": randomUUID()
      },
      body: JSON.stringify({ cardId, expenses })
    });
    assert.equal(response.status, 201);
    return response.json();
  };
  const ride = {
    description: "UBER *TRIP SAO PAULO", amount: 25, date: "2026-12-10",
    installments: 1, amountIsInstallment: true, installmentNumber: 1,
    installmentStartMonth: "2026-12"
  };
  // Duas corridas idênticas legítimas no mesmo lote: as duas entram.
  assert.deepEqual(await importRows([ride, ride]),
    { imported: 2, alreadyTracked: 0, nearDuplicates: 0, inTrash: 0 });
  // Reimportar as mesmas duas: nenhuma duplica.
  assert.deepEqual(await importRows([ride, ride]),
    { imported: 0, alreadyTracked: 2, nearDuplicates: 0, inTrash: 0 });

  // Compra manual em andamento é reconhecida pela parcela importada.
  await db.run(`
    INSERT INTO expenses (id, family_id, description, amount, purchase_date, user_id, card_id,
      installments, amount_is_installment, installment_start_month, installment_start_number,
      status, created_at)
    VALUES (?, 'family-demo', 'SHOPPING DA MU', 191.72, '2026-09-26', NULL, ?,
      4, FALSE, '2026-12', 3, 'planned', ?)
  `, [randomUUID(), cardId, new Date().toISOString()]);
  assert.deepEqual(await importRows([{
    description: "SHOPPING DA MU RIO DE JANEIR", amount: 47.93, date: "2026-09-26",
    installments: 4, amountIsInstallment: true, installmentNumber: 3,
    installmentStartMonth: "2026-12"
  }]), { imported: 0, alreadyTracked: 1, nearDuplicates: 0, inTrash: 0 });

  // Última parcela com centavo diferente e compra na lixeira não duplicam.
  const trashedId = randomUUID();
  await db.run(`
    INSERT INTO expenses (id, family_id, description, amount, purchase_date, user_id, card_id,
      installments, amount_is_installment, installment_start_month, installment_start_number,
      status, created_at, deleted_at, deleted_by)
    VALUES (?, 'family-demo', 'LOJA FINAL', 33.33, '2026-10-10', NULL, ?,
      3, TRUE, '2026-10', 1, 'planned', ?, ?, 'user-voce')
  `, [trashedId, cardId, new Date().toISOString(), new Date().toISOString()]);
  assert.deepEqual(await importRows([{
    description: "LOJA FINAL", amount: 33.34, date: "2026-10-10",
    installments: 3, amountIsInstallment: true, installmentNumber: 3,
    installmentStartMonth: "2026-12"
  }]), { imported: 0, alreadyTracked: 1, nearDuplicates: 1, inTrash: 1 });
});

test("idempotent replay is sanitized by current permission and expires", async () => {
  const key = randomUUID();
  const body = {
    description: "Replay dividido",
    amount: 100,
    date: "2026-12-10",
    userId: "__split_selected__",
    cardId: "card-nubank",
    installments: 1,
    splitUserIds: ["user-voce", "user-ana"]
  };
  const created = await fetch(`${baseUrl}/api/expenses`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": key },
    body: JSON.stringify(body)
  });
  assert.equal(created.status, 201);
  const expense = await created.json();
  assert.equal(expense.shares.length, 2);
  await db.run(
    "UPDATE idempotency_keys SET created_at = ? WHERE user_id = 'user-voce' AND idempotency_key = ?",
    [new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(), key]
  );
  const replayAfterExpiry = await fetch(`${baseUrl}/api/expenses`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": key },
    body: JSON.stringify(body)
  });
  assert.equal(replayAfterExpiry.status, 201);
  assert.equal(replayAfterExpiry.headers.get("Idempotency-Replayed"), "false");
  assert.notEqual((await replayAfterExpiry.json()).id, expense.id);
});

test("calculation packages: credits close the invoice and owner changes never change totals", async () => {
  const cardResponse = await fetch(`${baseUrl}/api/cards`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ name: "Cartão cálculos", digits: "4242", limitAmount: 20000, closingDay: 9, dueDay: 16 })
  });
  assert.equal(cardResponse.status, 201);
  const card = await cardResponse.json();
  const month = "2020-01";
  const monthTotal = async () => {
    const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } })
      .then(response => response.json());
    return getMonthExpenseRows(
      session.expenses.filter(expense => expense.cardId === card.id), month)
      .reduce((sum, row) => sum + Math.round(row.installment.amount * 100), 0);
  };
  try {
    // Fração de centavo é rejeitada na criação e na importação.
    const fractional = await fetch(`${baseUrl}/api/expenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({ description: "Fração", amount: 10.005, date: "2020-01-10", cardId: card.id })
    });
    assert.equal(fractional.status, 400);
    // Divisão igual pequena demais não grava participante zerado.
    const tinySplit = await fetch(`${baseUrl}/api/expenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        description: "Centavo dividido", amount: 0.01, date: "2020-01-10",
        cardId: card.id, splitUserIds: ["user-ana", "user-voce"]
      })
    });
    assert.equal(tinySplit.status, 400);

    // Fatura tipo Magalu: débitos 10.792,90 − créditos 4.935,87 + encargos
    // 198,23 = 6.055,26, fechando no sistema sem desmarcar anuladas.
    const imported = await fetch(`${baseUrl}/api/expenses/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        cardId: card.id,
        expenses: [
          { description: "EC WENDEL anulada", amount: 2925.50, date: "2019-11-18", installments: 1, amountIsInstallment: true, installmentNumber: 1, installmentStartMonth: month },
          { description: "INFPAY anulada", amount: 2010.37, date: "2019-11-20", installments: 1, amountIsInstallment: true, installmentNumber: 1, installmentStartMonth: month },
          { description: "parc ECWENDEL", amount: 856.42, date: "2019-12-08", installments: 4, amountIsInstallment: true, installmentNumber: 1, installmentStartMonth: month },
          { description: "Outras compras", amount: 5000.61, date: "2019-12-20", installments: 1, amountIsInstallment: true, installmentNumber: 1, installmentStartMonth: month },
          { description: "Credito ECWENDEL", amount: 2925.50, kind: "credit", date: "2019-12-08", installments: 1, amountIsInstallment: true, installmentNumber: 1, installmentStartMonth: month },
          { description: "Credito INFPAY", amount: 2010.37, kind: "credit", date: "2019-12-09", installments: 1, amountIsInstallment: true, installmentNumber: 1, installmentStartMonth: month },
          { description: "ENCARGOS DA FATURA", amount: 198.23, date: "2020-01-01", installments: 1, amountIsInstallment: true, installmentNumber: 1, installmentStartMonth: month }
        ]
      })
    });
    assert.equal(imported.status, 201);
    assert.equal((await imported.json()).imported, 7);
    assert.equal(await monthTotal(), 605526);

    // Regra do Wendel: atribuir, dividir (igual e valores livres) e
    // reivindicar nunca alteram parcela nem total da fatura.
    const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } })
      .then(response => response.json());
    const parcel = session.expenses.find(expense =>
      expense.cardId === card.id && expense.description === "parc ECWENDEL");
    const patch = async body => fetch(`${baseUrl}/api/expenses/${parcel.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify(body)
    });
    assert.equal((await patch({ userId: "user-ana" })).status, 200);
    assert.equal(await monthTotal(), 605526);
    assert.equal((await patch({ splitUserIds: ["user-ana", "user-voce"] })).status, 200);
    assert.equal(await monthTotal(), 605526);
    assert.equal((await patch({
      splitShares: [
        { userId: "user-ana", amount: 500 },
        { userId: "user-voce", amount: 356.42 }
      ]
    })).status, 200);
    assert.equal(await monthTotal(), 605526);
    // Apagar a divisão sem confirmação é recusado e nada muda.
    const unconfirmed = await patch({ userId: "user-voce" });
    assert.equal(unconfirmed.status, 409);
    assert.equal((await unconfirmed.json()).requiresSplitRemovalConfirmation, true);
    assert.equal(await monthTotal(), 605526);
    assert.equal((await patch({ userId: "user-voce", confirmSplitRemoval: true })).status, 200);
    assert.equal(await monthTotal(), 605526);
    // Lote sobre compra dividida também exige confirmação.
    assert.equal((await patch({ splitUserIds: ["user-ana", "user-voce"] })).status, 200);
    const bulkUnconfirmed = await fetch(`${baseUrl}/api/expenses/bulk-assign-to-me`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ ids: [parcel.id] })
    });
    assert.equal(bulkUnconfirmed.status, 409);
    const bulkConfirmed = await fetch(`${baseUrl}/api/expenses/bulk-assign-to-me`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ ids: [parcel.id], confirmSplitRemoval: true })
    });
    assert.equal(bulkConfirmed.status, 200);
    assert.equal(await monthTotal(), 605526);

    // Pagamento parcial, complementar, saldo pendente e desfazer.
    const paymentUrl = `${baseUrl}/api/cards/${card.id}/invoice-payments`;
    const pay = async body => fetch(paymentUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify(body)
    });
    const partial = await pay({ month, amountCents: 100000 });
    assert.equal(partial.status, 201);
    assert.equal((await partial.json()).balance.openCents, 505526);
    const complement = await pay({ month });
    assert.equal(complement.status, 201);
    assert.equal((await complement.json()).balance.openCents, 0);
    // Lançar depois de pagar mostra o saldo pendente para complementar.
    const extra = await fetch(`${baseUrl}/api/expenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        description: "Lançamento tardio", amount: 70, date: "2020-01-15",
        cardId: card.id, installments: 1, currentInstallment: 1,
        installmentReferenceMonth: month
      })
    });
    assert.equal(extra.status, 201);
    const pending = await pay({ month });
    assert.equal(pending.status, 201);
    assert.equal((await pending.json()).balance.openCents, 0);
    const undo = await fetch(`${paymentUrl}?month=${month}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: "{}"
    });
    assert.equal(undo.status, 200);
    const afterUndo = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } })
      .then(response => response.json());
    assert.ok(!afterUndo.invoicePayments.some(payment => payment.cardId === card.id));
  } finally {
    await db.run("DELETE FROM invoice_payments WHERE card_id = ?", [card.id]);
    await db.run("DELETE FROM expenses WHERE card_id = ?", [card.id]);
    await db.run("DELETE FROM cards WHERE id = ?", [card.id]);
  }
});

test("admin resets a member password, revoking sessions; non-admin cannot", async () => {
  const suffix = randomUUID();
  const memberId = `user-senha-${suffix}`;
  const memberEmail = `senha-${suffix}@familia.com`;
  const now = new Date().toISOString();
  await db.run(`
    INSERT INTO users (id, family_id, name, email, password_hash, role, color, avatar, created_at)
    VALUES (?, 'family-demo', 'Membro Senha', ?, ?, 'member', '#7059d8', 'person', ?)
  `, [memberId, memberEmail, await bcrypt.hash("senha-antiga-1", 12), now]);
  const loginAs = async (email, password) => fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password })
  });
  try {
    const memberLogin = await loginAs(memberEmail, "senha-antiga-1");
    assert.equal(memberLogin.status, 200);
    const memberSession = memberLogin.headers.get("set-cookie").split(";")[0];
    const url = `${baseUrl}/api/users/${memberId}/password`;
    const post = (sessionCookie, body) => fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(sessionCookie ? { Cookie: sessionCookie } : {}) },
      body: JSON.stringify(body)
    });
    // Sem login e como membro comum: barrado.
    assert.equal((await post(null, { password: "senha-nova-123" })).status, 401);
    assert.equal((await post(memberSession, { password: "senha-nova-123" })).status, 403);
    // Senha curta demais: recusada pela mesma regra do cadastro.
    assert.equal((await post(cookie, { password: "curta" })).status, 400);
    // Usuário de outra família não é alcançável.
    const outsider = await createStandaloneAccount({
      name: "Fora", email: `fora-${suffix}@familia.com`, password: "senha-fora-123"
    });
    const crossFamily = await fetch(`${baseUrl}/api/users/${outsider.userId}/password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ password: "senha-nova-123" })
    });
    assert.equal(crossFamily.status, 404);
    // Admin redefine: sessão antiga cai, senha antiga falha, nova entra.
    const reset = await post(cookie, { password: "senha-nova-123" });
    assert.equal(reset.status, 200);
    const resetBody = await reset.json();
    assert.equal(resetBody.name, "Membro Senha");
    assert.ok(!JSON.stringify(resetBody).includes("senha-nova-123"));
    const staleSession = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberSession } });
    assert.equal(staleSession.status, 401);
    assert.equal((await loginAs(memberEmail, "senha-antiga-1")).status, 401);
    assert.equal((await loginAs(memberEmail, "senha-nova-123")).status, 200);
  } finally {
    await db.run("DELETE FROM sessions WHERE user_id = ?", [memberId]);
    await db.run("DELETE FROM users WHERE id = ?", [memberId]);
  }
});

test("admin changing own password requires current password and keeps current session", async () => {
  const suffix = randomUUID();
  const adminId = `admin-senha-${suffix}`;
  const adminEmail = `admin-senha-${suffix}@familia.com`;
  const now = new Date().toISOString();
  await db.run(`
    INSERT INTO users (id, family_id, name, email, password_hash, role, color, avatar, created_at)
    VALUES (?, 'family-demo', 'Admin Senha', ?, ?, 'admin', '#7059d8', 'person', ?)
  `, [adminId, adminEmail, await bcrypt.hash("senha-atual-1", 12), now]);
  const loginAs = async password => fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: adminEmail, password })
  });
  try {
    const first = await loginAs("senha-atual-1");
    const currentSession = first.headers.get("set-cookie").split(";")[0];
    const second = await loginAs("senha-atual-1");
    const otherSession = second.headers.get("set-cookie").split(";")[0];
    const url = `${baseUrl}/api/users/${adminId}/password`;
    const post = body => fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: currentSession },
      body: JSON.stringify(body)
    });
    assert.equal((await post({ password: "senha-nova-456" })).status, 400);
    assert.equal((await post({ password: "senha-nova-456", currentPassword: "errada-123" })).status, 400);
    assert.equal((await post({ password: "senha-nova-456", currentPassword: "senha-atual-1" })).status, 200);
    // Sessão corrente continua; a outra foi encerrada.
    assert.equal((await fetch(`${baseUrl}/api/session`, { headers: { Cookie: currentSession } })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/session`, { headers: { Cookie: otherSession } })).status, 401);
    assert.equal((await loginAs("senha-atual-1")).status, 401);
    assert.equal((await loginAs("senha-nova-456")).status, 200);
  } finally {
    await db.run("DELETE FROM sessions WHERE user_id = ?", [adminId]);
    await db.run("DELETE FROM users WHERE id = ?", [adminId]);
  }
});

test("admin generates a single-use 24h password reset link for a member", async () => {
  const suffix = randomUUID();
  const memberId = `user-link-${suffix}`;
  const memberEmail = `link-${suffix}@familia.com`;
  const now = new Date().toISOString();
  await db.run(`
    INSERT INTO users (id, family_id, name, email, password_hash, role, color, avatar, created_at)
    VALUES (?, 'family-demo', 'Membro Link', ?, ?, 'member', '#7059d8', 'person', ?)
  `, [memberId, memberEmail, await bcrypt.hash("senha-antiga-2", 12), now]);
  const loginAs = async password => fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: memberEmail, password })
  });
  try {
    const memberLogin = await loginAs("senha-antiga-2");
    const memberSession = memberLogin.headers.get("set-cookie").split(";")[0];
    const url = `${baseUrl}/api/users/${memberId}/password-reset-link`;
    const generate = sessionCookie => fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(sessionCookie ? { Cookie: sessionCookie } : {}) },
      body: "{}"
    });
    assert.equal((await generate(null)).status, 401);
    assert.equal((await generate(memberSession)).status, 403);
    const created = await generate(cookie);
    assert.equal(created.status, 201);
    const { link, expiresAt } = await created.json();
    const token = new URL(link).searchParams.get("reset");
    assert.ok(token.length >= 40);
    const hours = (new Date(expiresAt) - Date.now()) / 3600000;
    assert.ok(hours > 23 && hours <= 24);
    // No banco fica só o hash do token, nunca o token do link.
    assert.equal(await db.get("SELECT token FROM password_reset_tokens WHERE token = ?", [token]), undefined);
    assert.ok(await db.get("SELECT token FROM password_reset_tokens WHERE token = ?", [sha256(token)]));
    // Quem abre o link só define a nova senha; sessões antigas caem.
    const use = password => fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, password })
    });
    assert.equal((await use("senha-pelo-link-1")).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberSession } })).status, 401);
    assert.equal((await loginAs("senha-antiga-2")).status, 401);
    assert.equal((await loginAs("senha-pelo-link-1")).status, 200);
    // Uso único: o mesmo link não funciona de novo.
    assert.equal((await use("outra-senha-123")).status, 400);
    // Link expirado também é recusado sem revelar nada da conta.
    const expired = await (await generate(cookie)).json();
    const expiredToken = new URL(expired.link).searchParams.get("reset");
    await db.run("UPDATE password_reset_tokens SET expires_at = ? WHERE user_id = ?",
      [new Date(Date.now() - 1000).toISOString(), memberId]);
    const expiredUse = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: expiredToken, password: "senha-expirada-1" })
    });
    assert.equal(expiredUse.status, 400);
    assert.equal((await loginAs("senha-pelo-link-1")).status, 200);
  } finally {
    await db.run("DELETE FROM password_reset_tokens WHERE user_id = ?", [memberId]);
    await db.run("DELETE FROM sessions WHERE user_id = ?", [memberId]);
    await db.run("DELETE FROM users WHERE id = ?", [memberId]);
  }
});
