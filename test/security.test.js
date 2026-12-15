import test from "node:test";
import assert from "node:assert/strict";
import { createRateLimiter, hashToken } from "../security.js";
import { sendPasswordResetEmail } from "../password-reset-email.js";
import {
  BACKUP_TABLES,
  DELETE_ORDER,
  TRANSIENT_TABLES,
  validateBackup
} from "../scripts/backup-tables.js";
import { validateProductionEnv } from "../scripts/validate-production.js";
import { parsePdfLines } from "../invoice-import.js";

test("tokens are stored only as SHA-256 hashes", () => {
  assert.match(hashToken("algum-token"), /^[a-f0-9]{64}$/);
  assert.equal(hashToken("algum-token"), hashToken("algum-token"));
  assert.notEqual(hashToken("algum-token"), hashToken("outro-token"));
});

test("rate limiter blocks after the limit and resets after the window", () => {
  const limiter = createRateLimiter({ windowMs: 60_000, max: 3 });
  const start = 1_000_000;
  assert.equal(limiter.isLimited("chave", start), false);
  limiter.record("chave", start);
  limiter.record("chave", start + 1_000);
  assert.equal(limiter.isLimited("chave", start + 2_000), false);
  limiter.record("chave", start + 2_000);
  assert.equal(limiter.isLimited("chave", start + 3_000), true);
  assert.equal(limiter.isLimited("outra-chave", start + 3_000), false);
  assert.equal(limiter.isLimited("chave", start + 60_001), false);
  limiter.record("chave", start + 60_001);
  limiter.clear("chave");
  assert.equal(limiter.isLimited("chave", start + 60_002), false);
});

test("backup includes every data table and excludes sessions and tokens", () => {
  for (const table of [
    "families", "users", "family_invitations", "cards", "categories",
    "user_card_access", "expenses", "expense_shares", "budgets", "invoice_payments"
  ]) {
    assert.ok(BACKUP_TABLES.includes(table), table);
  }
  for (const table of TRANSIENT_TABLES) {
    assert.ok(!BACKUP_TABLES.includes(table), table);
    assert.ok(DELETE_ORDER.includes(table), table);
  }
  // Filhos são apagados antes dos pais.
  assert.ok(DELETE_ORDER.indexOf("expense_shares") < DELETE_ORDER.indexOf("expenses"));
  assert.ok(DELETE_ORDER.indexOf("invoice_payments") < DELETE_ORDER.indexOf("cards"));
  assert.ok(DELETE_ORDER.indexOf("user_card_access") < DELETE_ORDER.indexOf("users"));
  assert.ok(DELETE_ORDER.indexOf("users") < DELETE_ORDER.indexOf("families"));
});

test("backup validation rejects unknown tables and columns", () => {
  const complete = { tables: Object.fromEntries(BACKUP_TABLES.map(table => [table, []])) };
  assert.deepEqual(validateBackup(complete), []);

  const old = { tables: { families: [], users: [], sessions: [{ id: "x" }] } };
  assert.ok(validateBackup(old).includes("invoice_payments"));

  assert.throws(
    () => validateBackup({ tables: { "users; DROP TABLE users": [] } }),
    /tabela desconhecida/
  );
  assert.throws(
    () => validateBackup({ tables: { users: [{ "id) VALUES (1); --": 1 }] } }),
    /coluna desconhecida/
  );
  assert.throws(() => validateBackup({}), /tables/);
});

test("production validation refuses demo data and incomplete email config", () => {
  const base = {
    NODE_ENV: "production",
    APP_URL: "https://cartoes.exemplo.com",
    DATABASE_URL: "postgresql://usuario:senha@db.exemplo.com:5432/banco",
    SEED_DEMO_DATA: "false"
  };
  assert.doesNotThrow(() => validateProductionEnv(base));
  assert.throws(
    () => validateProductionEnv({ ...base, SEED_DEMO_DATA: "true" }),
    /SEED_DEMO_DATA=true é proibido/
  );
  assert.throws(
    () => validateProductionEnv({ ...base, RESEND_API_KEY: "chave-de-teste" }),
    /RESEND_FROM/
  );
  assert.doesNotThrow(() => validateProductionEnv({
    ...base,
    RESEND_API_KEY: "chave-de-teste",
    RESEND_FROM: "Familia Cartoes <nao-responda@exemplo.com>"
  }));
  assert.doesNotThrow(() => validateProductionEnv({ NODE_ENV: "development" }));
});

test("password reset email goes through the Resend HTTPS API when configured", async () => {
  const calls = [];
  const result = await sendPasswordResetEmail({
    email: "membro@familia.com",
    token: "token-de-teste",
    env: {
      NODE_ENV: "production",
      APP_URL: "https://cartoes.exemplo.com",
      RESEND_API_KEY: "chave-de-teste",
      RESEND_FROM: "Familia Cartoes <nao-responda@exemplo.com>"
    },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, status: 200 };
    }
  });
  assert.deepEqual(result, { delivered: true, channel: "resend" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.resend.com/emails");
  assert.equal(calls[0].options.method, "POST");
  const body = JSON.parse(calls[0].options.body);
  assert.deepEqual(body.to, ["membro@familia.com"]);
  assert.match(body.text, /https:\/\/cartoes\.exemplo\.com\?reset=token-de-teste/);
});

test("password reset email falls back to SMTP and reports missing provider", async () => {
  const sent = [];
  const smtpResult = await sendPasswordResetEmail({
    email: "membro@familia.com",
    token: "token-de-teste",
    env: {
      NODE_ENV: "production",
      APP_URL: "https://cartoes.exemplo.com",
      SMTP_HOST: "smtp.exemplo.com",
      SMTP_FROM: "nao-responda@exemplo.com"
    },
    createTransport: () => ({
      sendMail: async message => { sent.push(message); }
    })
  });
  assert.deepEqual(smtpResult, { delivered: true, channel: "smtp" });
  assert.equal(sent[0].to, "membro@familia.com");

  const noneResult = await sendPasswordResetEmail({
    email: "membro@familia.com",
    token: "token-de-teste",
    env: { NODE_ENV: "production", APP_URL: "https://cartoes.exemplo.com" }
  });
  assert.deepEqual(noneResult, { delivered: false, channel: "none" });

  await assert.rejects(
    sendPasswordResetEmail({
      email: "membro@familia.com",
      token: "token-de-teste",
      env: {
        NODE_ENV: "production",
        APP_URL: "https://cartoes.exemplo.com",
        RESEND_API_KEY: "chave-de-teste",
        RESEND_FROM: "nao-responda@exemplo.com"
      },
      fetchImpl: async () => ({ ok: false, status: 422 })
    }),
    /HTTP 422/
  );
});

const buildSamplePdf = () => {
  const content = "BT /F1 12 Tf 40 800 Td (10/12/2026 Loja Teste 3/10 123,45) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
};

test("bundled PDF.js extracts invoice text from a real PDF", async () => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  assert.ok(
    pdfjs.version.split(".").map(Number)[0] >= 5,
    `PDF.js ${pdfjs.version} deveria ser uma versão corrigida`
  );
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    "../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs",
    import.meta.url
  ).href;
  const loadingTask = pdfjs.getDocument({
    data: buildSamplePdf(),
    standardFontDataUrl: new URL(
      "../node_modules/pdfjs-dist/standard_fonts/",
      import.meta.url
    ).href
  });
  const pdf = await loadingTask.promise;
  const page = await pdf.getPage(1);
  const textContent = await page.getTextContent();
  const lines = textContent.items.map(item => item.str);
  await loadingTask.destroy();

  const rows = parsePdfLines(lines, "2026-12");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].description, "Loja Teste");
  assert.equal(rows[0].amount, 123.45);
  assert.equal(rows[0].installmentNumber, 3);
  assert.equal(rows[0].installments, 10);
});
