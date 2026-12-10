import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

process.env.DB_PATH = path.join(os.tmpdir(), `cart-o-test-${process.pid}.db`);
process.env.SEED_DEMO_DATA = "true";
const { app } = await import("../server.js");
const { db } = await import("../db.js");

let server;
let baseUrl;
let cookie;
let memberCookie;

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

test("authenticated user can create an expense", async () => {
  const cards = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(response => response.json());
  const response = await fetch(`${baseUrl}/api/expenses`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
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

test("login rejects invalid credentials", async () => {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "voce@familia.com", password: "incorreta" })
  });
  assert.equal(response.status, 401);
});

test("member session exposes only the member's expenses", async () => {
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "ana@familia.com", password: "demo123" })
  });
  assert.equal(login.status, 200);
  memberCookie = login.headers.get("set-cookie").split(";")[0];

  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(response => response.json());
  assert.equal(session.users.length, 1);
  assert.equal(session.users[0].email, "ana@familia.com");
  assert.ok(session.expenses.every(expense => expense.userId === session.user.id));
});

test("member cannot create an expense for another member", async () => {
  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: memberCookie } }).then(response => response.json());
  const response = await fetch(`${baseUrl}/api/expenses`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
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
});

test("member cannot alter another member's expense", async () => {
  const response = await fetch(`${baseUrl}/api/expenses/expense-1`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({ amount: 999 })
  });
  assert.equal(response.status, 403);
});

test("member cannot manage family cards", async () => {
  const response = await fetch(`${baseUrl}/api/cards`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: memberCookie },
    body: JSON.stringify({ name: "Cartão indevido", digits: "1234" })
  });
  assert.equal(response.status, 403);
});

test("admin session exposes all family expenses", async () => {
  const session = await fetch(`${baseUrl}/api/session`, { headers: { Cookie: cookie } }).then(response => response.json());
  assert.equal(session.users.length, 3);
  assert.ok(session.expenses.length >= 4);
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
});
