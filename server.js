import express from "express";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { db } from "./db.js";
import { getMonthExpenseRows, invoiceBalance } from "./expense-dashboard.js";
import { getOwnMonthlyShares, rescaleShares, splitAmountEqually } from "./expense-shares.js";
import { installmentAmountCents, toCents } from "./expense-installments.js";
import { createOpaqueToken, createRateLimiter, hashToken } from "./security.js";
import { sendPasswordResetEmail } from "./password-reset-email.js";

const app = express();
app.disable("x-powered-by");
// No Render há um proxy na frente do serviço; sem isto req.ip seria o IP do
// balanceador e todos os usuários compartilhariam o mesmo limite de tentativas.
if (process.env.NODE_ENV === "production" || process.env.TRUST_PROXY === "true") {
  app.set("trust proxy", 1);
}
app.use(helmet({
  contentSecurityPolicy: process.env.NODE_ENV === "production" ? {
    directives: {
      defaultSrc: ["'self'"],
      // 'wasm-unsafe-eval' permite compilar o WASM local do PDF.js (decodificação
      // de imagens); não libera eval de JavaScript.
      scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
      workerSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"]
    }
  } : false
}));
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());

// Arquivos públicos por allowlist: só o frontend e os ativos do PDF.js
// empacotado localmente. Código do servidor, scripts, testes, backups e o
// banco local nunca são servidos.
const publicFiles = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/offline.html", "offline.html"],
  ["/styles.css", "styles.css"],
  ["/app.js", "app.js"],
  ["/expense-dashboard.js", "expense-dashboard.js"],
  ["/expense-filters.js", "expense-filters.js"],
  ["/expense-installments.js", "expense-installments.js"],
  ["/expense-report.js", "expense-report.js"],
  ["/expense-shares.js", "expense-shares.js"],
  ["/invoice-import.js", "invoice-import.js"],
  ["/manifest.webmanifest", "manifest.webmanifest"],
  ["/sw.js", "sw.js"],
  ["/icons/icon.svg", "icons/icon.svg"],
  ["/icons/icon-180.png", "icons/icon-180.png"],
  ["/icons/icon-192.png", "icons/icon-192.png"],
  ["/icons/icon-512.png", "icons/icon-512.png"],
  ["/vendor/pdfjs/pdf.min.mjs", "node_modules/pdfjs-dist/build/pdf.min.mjs"],
  ["/vendor/pdfjs/pdf.worker.min.mjs", "node_modules/pdfjs-dist/build/pdf.worker.min.mjs"]
]);
// Ativos de dados do PDF.js (mapas de caracteres, fontes padrão e decodificadores
// de imagem), somente nomes de arquivo simples dentro dessas pastas da biblioteca.
const pdfjsAssetDirs = new Map([
  ["/vendor/pdfjs/cmaps/", "node_modules/pdfjs-dist/cmaps"],
  ["/vendor/pdfjs/standard_fonts/", "node_modules/pdfjs-dist/standard_fonts"],
  ["/vendor/pdfjs/wasm/", "node_modules/pdfjs-dist/wasm"],
  ["/vendor/pdfjs/iccs/", "node_modules/pdfjs-dist/iccs"]
]);
const pdfjsAssetName = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(bcmap|pfb|ttf|otf|wasm|icc|js)$/;

app.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  let file = publicFiles.get(req.path);
  if (!file) {
    for (const [prefix, directory] of pdfjsAssetDirs) {
      if (!req.path.startsWith(prefix)) continue;
      const name = req.path.slice(prefix.length);
      // O sandbox de scripting do PDF.js nunca é servido nem usado.
      if (pdfjsAssetName.test(name) && !name.includes("quickjs") && !name.includes("sandbox")) {
        file = path.join(directory, name);
      }
      break;
    }
  }
  if (!file) return next();
  const absolute = path.join(process.cwd(), file);
  if (!fs.existsSync(absolute)) return next();
  if (req.path === "/sw.js" || req.path === "/" || req.path === "/index.html") {
    res.setHeader("Cache-Control", "no-cache");
  }
  res.sendFile(absolute);
});

// Limites de tentativas (falhas) pensados para uso familiar: apertados o
// bastante contra força bruta, folgados para erros legítimos de digitação.
const loginLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10 });
const loginIpLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 30 });
const signupLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 10 });
const forgotLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 5 });
const forgotIpLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 20 });
const inviteRedeemLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 10 });
const resetLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 10 });
const adminPasswordLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 20 });
const rateLimiters = [
  loginLimiter, loginIpLimiter, signupLimiter, forgotLimiter,
  forgotIpLimiter, inviteRedeemLimiter, resetLimiter, adminPasswordLimiter
];
const tooManyAttempts = res =>
  res.status(429).json({ error: "Muitas tentativas. Aguarde alguns minutos e tente de novo." });

const cleanupExpiredData = async () => {
  const now = new Date().toISOString();
  await db.run("DELETE FROM sessions WHERE expires_at <= ?", [now]);
  await db.run("DELETE FROM password_reset_tokens WHERE expires_at <= ?", [now]);
  await db.run("DELETE FROM family_invitations WHERE expires_at <= ? AND used_at IS NULL", [now]);
  await db.run("DELETE FROM idempotency_keys WHERE created_at <= ?", [
    new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  ]);
  for (const limiter of rateLimiters) limiter.cleanup();
};
cleanupExpiredData();
setInterval(cleanupExpiredData, 15 * 60 * 1000).unref();

app.get("/api/health", async (req, res) => {
  try {
    await db.get("SELECT 1 AS health");
    res.json({ status: "ok" });
  } catch (error) {
    res.status(503).json({ status: "unavailable" });
  }
});

app.use((req, res, next) => {
  if (process.env.NODE_ENV !== "production") return next();
  if (!["POST", "PATCH", "DELETE", "PUT"].includes(req.method)) return next();
  const origin = req.get("origin");
  if (!origin) return next();
  const allowedOrigin = process.env.APP_URL || `http://${req.get("host")}`;
  if (origin !== allowedOrigin) return res.status(403).json({ error: "Origem não autorizada." });
  next();
});

const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// O cookie carrega o token original; o banco guarda só o hash dele.
const createSession = async (executor, userId) => {
  const token = createOpaqueToken(32);
  await executor.run("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)", [
    hashToken(token),
    userId,
    new Date(Date.now() + SESSION_MAX_AGE_MS).toISOString()
  ]);
  return token;
};

const setSessionCookie = (res, token) => {
  res.cookie("session", token, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    maxAge: SESSION_MAX_AGE_MS
  });
};

const getSessionUser = async req => {
  const sessionToken = req.cookies?.session;
  if (!sessionToken) return null;
  const session = await db.get("SELECT * FROM sessions WHERE id = ?", [hashToken(sessionToken)]);
  if (!session || new Date(session.expires_at) <= new Date()) return null;
  return await db.get("SELECT id, family_id, name, email, role, color, avatar FROM users WHERE id = ?", [session.user_id]) || null;
};

const requireAuth = async (req, res, next) => {
  const user = await getSessionUser(req);
  if (!user) return res.status(401).json({ error: "Não autenticado." });
  req.user = user;
  next();
};

const requireAdmin = (req, res, next) => {
  if (req.user.role !== "admin") return res.status(403).json({ error: "Permissão negada." });
  next();
};

const publicUser = user => ({
  id: user.id,
  name: user.name,
  email: user.email,
  role: user.role,
  color: user.color,
  avatar: user.avatar || "person"
});

// Privacidade entre membros: para quem não é admin, uma compra dividida é
// exposta somente com a parte do próprio membro — o valor passa a ser a
// parte dele e nenhuma linha/nome/valor de outro participante é enviado.
const sanitizeExpenseForRequester = (expense, requester) => {
  if (!expense || requester?.role === "admin" || !expense.shares?.length) return expense;
  const ownShare = expense.shares.find(share => share.userId === requester.id);
  if (!ownShare) return { ...expense, amount: 0, userName: null, shares: [] };
  // Só os valores mensais da própria parte: iguais aos que o admin vê em
  // cada mês, sem enviar valores/nomes dos outros participantes.
  return {
    ...expense,
    amount: ownShare.amount,
    userName: null,
    shares: [ownShare],
    ownMonthlyShares: getOwnMonthlyShares(expense, requester.id)
  };
};

const familyStatement = async (familyId, requester) => {
  // Para montar a lista de participantes do "Dividido por", o membro recebe
  // apenas id + nome da família — nenhum valor, e-mail ou outro dado.
  const familyMembers = await db.all(
    "SELECT id, name FROM users WHERE family_id = ? ORDER BY name, id",
    [familyId]
  );
  const familyUsers = requester.role === "admin"
    ? await db.all("SELECT id, name, email, role, color, avatar FROM users WHERE family_id = ?", [familyId])
    : [publicUser(requester)];
  const cardAccess = requester.role === "admin"
    ? await db.all(`
        SELECT access.user_id AS "userId", access.card_id AS "cardId"
        FROM user_card_access access
        JOIN users ON users.id = access.user_id
        WHERE users.family_id = ?
      `, [familyId])
    : [];
  const accessByUser = new Map();
  for (const access of cardAccess) {
    const cardIds = accessByUser.get(access.userId) || [];
    cardIds.push(access.cardId);
    accessByUser.set(access.userId, cardIds);
  }
  const users = requester.role === "admin"
    ? familyUsers.map(user => ({ ...user, cardIds: accessByUser.get(user.id) || [] }))
    : familyUsers;
  const cards = requester.role === "admin"
    ? await db.all("SELECT id, name, digits, limit_amount AS \"limitAmount\", closing_day AS \"closingDay\", due_day AS \"dueDay\" FROM cards WHERE family_id = ?", [familyId])
    : await db.all(`
        SELECT cards.id, cards.name, cards.digits,
               NULL AS "limitAmount",
               cards.closing_day AS "closingDay",
               cards.due_day AS "dueDay"
        FROM cards
        JOIN user_card_access access ON access.card_id = cards.id
        WHERE cards.family_id = ? AND access.user_id = ?
      `, [familyId, requester.id]);
  const categories = await db.all("SELECT id, name, color FROM categories WHERE family_id = ?", [familyId]);
  const expenseRows = requester.role === "admin"
    ? await db.all(`
        SELECT expenses.id, expenses.description, expenses.amount,
               expenses.purchase_date AS date, expenses.user_id AS "userId",
               users.name AS "userName", expenses.card_id AS "cardId",
               cards.name AS "cardName",
               expenses.category_id AS "categoryId", expenses.installments, expenses.status,
               expenses.amount_is_installment AS "amountIsInstallment",
               expenses.installment_start_month AS "installmentStartMonth",
               expenses.installment_start_number AS "installmentStartNumber"
        FROM expenses
        LEFT JOIN users ON users.id = expenses.user_id
        JOIN cards ON cards.id = expenses.card_id
        WHERE expenses.family_id = ? AND expenses.deleted_at IS NULL
      `, [familyId])
    : await db.all(`
        SELECT expenses.id, expenses.description, expenses.amount,
               expenses.purchase_date AS date, expenses.user_id AS "userId",
               users.name AS "userName", expenses.card_id AS "cardId",
               cards.name AS "cardName",
               expenses.category_id AS "categoryId", expenses.installments, expenses.status,
               expenses.amount_is_installment AS "amountIsInstallment",
               expenses.installment_start_month AS "installmentStartMonth",
               expenses.installment_start_number AS "installmentStartNumber"
        FROM expenses
        LEFT JOIN users ON users.id = expenses.user_id
        JOIN cards ON cards.id = expenses.card_id
        WHERE expenses.family_id = ? AND expenses.deleted_at IS NULL
          AND (
            expenses.user_id = ?
            OR (expenses.user_id IS NULL AND NOT EXISTS (
              SELECT 1 FROM expense_shares shares WHERE shares.expense_id = expenses.id
            ) AND expenses.card_id IN (
              SELECT card_id FROM user_card_access WHERE user_id = ?
            ))
            OR EXISTS (
              SELECT 1 FROM expense_shares shares
              WHERE shares.expense_id = expenses.id AND shares.user_id = ?
            )
          )
      `, [familyId, requester.id, requester.id, requester.id]);
  const shareRows = requester.role === "admin"
    ? await db.all(`
        SELECT shares.expense_id AS "expenseId", shares.user_id AS "userId",
               users.name AS "userName", shares.amount
        FROM expense_shares shares
        JOIN users ON users.id = shares.user_id
        JOIN expenses ON expenses.id = shares.expense_id
        WHERE expenses.family_id = ? AND expenses.deleted_at IS NULL
        ORDER BY shares.expense_id, shares.user_id
      `, [familyId])
    : await db.all(`
        SELECT shares.expense_id AS "expenseId", shares.user_id AS "userId",
               users.name AS "userName", shares.amount
        FROM expense_shares shares
        JOIN users ON users.id = shares.user_id
        JOIN expenses ON expenses.id = shares.expense_id
        WHERE expenses.family_id = ? AND expenses.deleted_at IS NULL
          AND shares.user_id = ?
        ORDER BY shares.expense_id, shares.user_id
      `, [familyId, requester.id]);
  const sharesByExpense = new Map();
  for (const share of shareRows) {
    const shares = sharesByExpense.get(share.expenseId) || [];
    shares.push({ userId: share.userId, userName: share.userName, amount: share.amount });
    sharesByExpense.set(share.expenseId, shares);
  }
  for (const expense of expenseRows) expense.shares = sharesByExpense.get(expense.id) || [];
  const visibleExpenses = expenseRows.map(expense => sanitizeExpenseForRequester(expense, requester));
  // Lixeira: admin vê todas as excluídas da família; membro só as próprias
  // (mesma regra de quem pode excluir/restaurar), sem valores de outros.
  const deletedRows = await db.all(`
    SELECT expenses.id, expenses.description, expenses.amount,
           expenses.purchase_date AS date, expenses.user_id AS "userId",
           users.name AS "userName", expenses.card_id AS "cardId",
           cards.name AS "cardName",
           expenses.category_id AS "categoryId", expenses.installments, expenses.status,
           expenses.amount_is_installment AS "amountIsInstallment",
           expenses.installment_start_month AS "installmentStartMonth",
           expenses.installment_start_number AS "installmentStartNumber",
           expenses.deleted_at AS "deletedAt", expenses.deleted_by AS "deletedBy",
           deleter.name AS "deletedByName"
    FROM expenses
    LEFT JOIN users ON users.id = expenses.user_id
    LEFT JOIN users deleter ON deleter.id = expenses.deleted_by
    JOIN cards ON cards.id = expenses.card_id
    WHERE expenses.family_id = ? AND expenses.deleted_at IS NOT NULL
      ${requester.role === "admin" ? "" : "AND expenses.user_id = ?"}
    ORDER BY expenses.deleted_at DESC
  `, requester.role === "admin" ? [familyId] : [familyId, requester.id]);
  const deletedShareRows = deletedRows.length ? await db.all(`
    SELECT shares.expense_id AS "expenseId", shares.user_id AS "userId",
           users.name AS "userName", shares.amount
    FROM expense_shares shares
    JOIN users ON users.id = shares.user_id
    JOIN expenses ON expenses.id = shares.expense_id
    WHERE expenses.family_id = ? AND expenses.deleted_at IS NOT NULL
      ${requester.role === "admin" ? "" : "AND shares.user_id = ?"}
    ORDER BY shares.expense_id, shares.user_id
  `, requester.role === "admin" ? [familyId] : [familyId, requester.id]) : [];
  const deletedSharesByExpense = new Map();
  for (const share of deletedShareRows) {
    const shares = deletedSharesByExpense.get(share.expenseId) || [];
    shares.push({ userId: share.userId, userName: share.userName, amount: share.amount });
    deletedSharesByExpense.set(share.expenseId, shares);
  }
  for (const expense of deletedRows) expense.shares = deletedSharesByExpense.get(expense.id) || [];
  const deletedExpenses = deletedRows.map(expense => sanitizeExpenseForRequester(expense, requester));
  const budgets = requester.role === "admin"
    ? await db.all(`
        SELECT id, category_id AS "categoryId", user_id AS "userId", month, amount
        FROM budgets WHERE family_id = ?
      `, [familyId])
    : [];
  const invoicePayments = requester.role === "admin"
    ? await db.all(`
        SELECT payments.id, payments.card_id AS "cardId",
               payments.invoice_month AS "invoiceMonth",
               payments.paid_amount_cents AS "paidAmountCents",
               payments.paid_at AS "paidAt", payments.paid_by AS "paidBy",
               users.name AS "paidByName"
        FROM invoice_payments payments
        LEFT JOIN users ON users.id = payments.paid_by
        WHERE payments.family_id = ?
      `, [familyId])
    : [];
  return { users, familyMembers, cards, categories, expenses: visibleExpenses, deletedExpenses, budgets, invoicePayments };
};

const hasCardAccess = async (user, cardId) => user.role === "admin" ||
  Boolean(await db.get("SELECT card_id FROM user_card_access WHERE user_id = ? AND card_id = ?", [user.id, cardId]));

const getAuthorizedCardUserIds = async (tx, familyId, cardId) => (await tx.all(`
  SELECT users.id
  FROM users
  WHERE users.family_id = ?
    AND (
      users.role = 'admin'
      OR EXISTS (
        SELECT 1 FROM user_card_access access
        WHERE access.user_id = users.id AND access.card_id = ?
      )
    )
  ORDER BY users.id
`, [familyId, cardId])).map(user => user.id);

// "Dividido por": valida a lista de participantes escolhida no formulário.
// Exige pelo menos duas pessoas, sem repetidos e todas da mesma família —
// participantes não precisam ter acesso ao cartão da compra.
const parseSplitUserIds = async (familyId, value) => {
  if (value === undefined) return { userIds: null };
  if (!Array.isArray(value) || value.some(userId => typeof userId !== "string" || !userId.trim())) {
    return { error: "Escolha quem participará da divisão." };
  }
  const userIds = value.map(userId => userId.trim());
  if (new Set(userIds).size !== userIds.length) {
    return { error: "A divisão tem participantes repetidos. Confira a lista e tente de novo." };
  }
  if (userIds.length < 2) {
    return { error: "Escolha pelo menos duas pessoas para dividir a compra." };
  }
  for (const userId of userIds) {
    if (!await db.get("SELECT id FROM users WHERE id = ? AND family_id = ?", [userId, familyId])) {
      return { error: "Um dos participantes da divisão é inválido." };
    }
  }
  return { userIds: [...userIds].sort() };
};

// "Dividido por" com valores livres: cada participante tem o próprio valor
// (do total da compra, ou da parcela quando o valor é o da fatura). A soma
// precisa fechar com o valor da compra em centavos — sem isso, os totais por
// pessoa não fechariam com a fatura.
const parseSplitShares = async (familyId, value, totalAmount) => {
  if (value === undefined) return { shares: null };
  if (!Array.isArray(value) || value.length < 2 ||
      value.some(share => !share || typeof share !== "object" || Array.isArray(share) ||
        typeof share.userId !== "string" || !share.userId.trim())) {
    return { error: "Escolha pelo menos duas pessoas e o valor de cada uma na divisão." };
  }
  const shares = value.map(share => ({
    userId: share.userId.trim(),
    amount: Number(share.amount)
  }));
  if (new Set(shares.map(share => share.userId)).size !== shares.length) {
    return { error: "A divisão tem participantes repetidos. Confira a lista e tente de novo." };
  }
  const cents = shares.map(share => Math.round(share.amount * 100));
  if (shares.some((share, index) =>
    !Number.isFinite(share.amount) || share.amount === 0 ||
    Math.sign(share.amount) !== Math.sign(Number(totalAmount)) ||
    Math.abs(share.amount * 100 - cents[index]) > 0.001)) {
    return { error: "Cada participante da divisão precisa de um valor diferente de zero, no mesmo sinal do valor da compra." };
  }
  if (cents.reduce((sum, value) => sum + value, 0) !== Math.round(Number(totalAmount) * 100)) {
    return { error: "A soma dos valores da divisão precisa fechar com o valor da compra." };
  }
  for (const share of shares) {
    if (!await db.get("SELECT id FROM users WHERE id = ? AND family_id = ?", [share.userId, familyId])) {
      return { error: "Um dos participantes da divisão é inválido." };
    }
  }
  return {
    shares: shares
      .map((share, index) => ({ userId: share.userId, amount: cents[index] / 100 }))
      .sort((a, b) => a.userId.localeCompare(b.userId))
  };
};

const MAX_INSTALLMENTS = 36;

// Dinheiro entra sempre em centavos inteiros: fração de centavo (10,005)
// é rejeitada na API em vez de arredondar em pontos diferentes da tela,
// da parcela e da divisão.
const isCentAmount = value =>
  Number.isFinite(Number(value)) &&
  Math.abs(Number(value) * 100 - Math.round(Number(value) * 100)) < 0.001;
const equalSplitHasZeroParticipant = (amount, participantCount) =>
  participantCount > 0 && Math.abs(toCents(amount)) < participantCount;

// Parcelamento livre: número de parcelas inteiro (1–36), parcela atual e o
// mês da fatura em que ela cai — assim uma compra antiga já em andamento
// (ex.: parcela 3/4 na fatura de dezembro) é lançada fiel à fatura, sem
// criar lançamentos nos meses anteriores. O mês da fatura vale também
// para compra à vista (compra de novembro na fatura de dezembro). Sem os
// campos novos, vale o comportamento antigo: parcela 1 no mês da compra.
const parseInstallmentPlan = (body, fallback) => {
  const installments = body.installments === undefined
    ? fallback.installments
    : Number(body.installments);
  const currentInstallment = body.currentInstallment === undefined
    ? fallback.currentInstallment
    : Number(body.currentInstallment);
  const referenceMonth = body.installmentReferenceMonth === undefined
    ? fallback.referenceMonth
    : String(body.installmentReferenceMonth || "");
  if (!Number.isInteger(installments) || installments < 1 || installments > MAX_INSTALLMENTS) {
    return { error: `O número de parcelas precisa ser um inteiro entre 1 e ${MAX_INSTALLMENTS}.` };
  }
  if (!Number.isInteger(currentInstallment) || currentInstallment < 1 || currentInstallment > installments) {
    return { error: "A parcela atual precisa estar entre 1 e o total de parcelas." };
  }
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(referenceMonth)) {
    return { error: "Informe o mês da fatura da parcela atual." };
  }
  return { installments, currentInstallment, referenceMonth };
};

const saveExpenseShares = async (tx, expenseId, amount, userIds, customShares = null) => {
  const shares = customShares || splitAmountEqually(amount, userIds);
  await tx.run("DELETE FROM expense_shares WHERE expense_id = ?", [expenseId]);
  for (const share of shares) {
    await tx.run(
      "INSERT INTO expense_shares (expense_id, user_id, amount) VALUES (?, ?, ?)",
      [expenseId, share.userId, share.amount]
    );
  }
  return shares;
};

const getExpenseWithShares = async (tx, expenseId, requester) => {
  const expense = await tx.get(`
    SELECT expenses.id, expenses.description, expenses.amount,
           expenses.purchase_date AS date, expenses.user_id AS "userId",
           expenses.card_id AS "cardId", cards.name AS "cardName",
           expenses.category_id AS "categoryId",
           expenses.installments, expenses.status,
           expenses.amount_is_installment AS "amountIsInstallment",
           expenses.installment_start_month AS "installmentStartMonth",
           expenses.installment_start_number AS "installmentStartNumber"
    FROM expenses
    JOIN cards ON cards.id = expenses.card_id
    WHERE expenses.id = ? AND expenses.deleted_at IS NULL
  `, [expenseId]);
  if (!expense) return undefined;
  expense.shares = await tx.all(`
    SELECT shares.user_id AS "userId", users.name AS "userName", shares.amount
    FROM expense_shares shares
    JOIN users ON users.id = shares.user_id
    WHERE shares.expense_id = ?
    ORDER BY shares.user_id
  `, [expenseId]);
  return sanitizeExpenseForRequester(expense, requester);
};

const validateCardIds = async (familyId, cardIds) => {
  if (!Array.isArray(cardIds)) return null;
  const uniqueIds = [...new Set(cardIds.map(cardId => String(cardId).trim()))];
  if (uniqueIds.some(cardId => !cardId)) return null;
  for (const cardId of uniqueIds) {
    if (!await db.get("SELECT id FROM cards WHERE id = ? AND family_id = ?", [cardId, familyId])) return null;
  }
  return uniqueIds;
};

const saveCardAccess = async (transaction, userId, cardIds) => {
  await transaction.run("DELETE FROM user_card_access WHERE user_id = ?", [userId]);
  for (const cardId of cardIds) {
    await transaction.run("INSERT INTO user_card_access (user_id, card_id) VALUES (?, ?)", [userId, cardId]);
  }
};

const canLinkInvitation = async user => {
  if (user.role !== "admin") return false;
  const result = await db.get("SELECT COUNT(*) AS count FROM users WHERE family_id = ?", [user.family_id]);
  return Number(result?.count) === 1;
};

// Hash descartável para igualar o tempo de resposta quando o e-mail não
// existe, evitando revelar quais e-mails estão cadastrados pelo relógio.
let dummyPasswordHash;
const getDummyPasswordHash = () => {
  dummyPasswordHash ??= bcrypt.hash(createOpaqueToken(32), 12);
  return dummyPasswordHash;
};

app.post("/api/auth/login", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  if (!email || !password) return res.status(400).json({ error: "E-mail e senha são obrigatórios." });
  const attemptKey = `${req.ip}:${email}`;
  if (loginLimiter.isLimited(attemptKey) || loginIpLimiter.isLimited(req.ip)) {
    return tooManyAttempts(res);
  }
  const user = await db.get("SELECT * FROM users WHERE email = ?", [email]);
  const passwordMatches = await bcrypt.compare(
    password,
    user?.password_hash || await getDummyPasswordHash()
  );
  if (!user || !passwordMatches) {
    loginLimiter.record(attemptKey);
    loginIpLimiter.record(req.ip);
    return res.status(401).json({ error: "E-mail ou senha inválidos." });
  }
  loginLimiter.clear(attemptKey);
  setSessionCookie(res, await createSession(db, user.id));
  res.json({
    user: publicUser(user),
    ...(await familyStatement(user.family_id, user)),
    canLinkInvitation: await canLinkInvitation(user)
  });
});

// Cadastro somente com convite: não existe mais criação pública de família.
app.post("/api/auth/signup", async (req, res) => {
  const name = String(req.body.name || "").trim();
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const inviteCode = String(req.body.inviteCode || "").trim();
  if (signupLimiter.isLimited(req.ip)) return tooManyAttempts(res);
  if (!inviteCode) {
    signupLimiter.record(req.ip);
    return res.status(403).json({
      error: "O cadastro é somente com convite. Peça um link ou código ao administrador da família."
    });
  }
  if (!name || !email || password.length < 8) {
    return res.status(400).json({ error: "Nome, e-mail e uma senha de pelo menos 8 caracteres são obrigatórios." });
  }
  const inviteHash = hashToken(inviteCode);
  // Checagem rápida antes do hash caro; a transação abaixo revalida tudo.
  const existingInvite = await db.get("SELECT * FROM family_invitations WHERE code = ?", [inviteHash]);
  if (!existingInvite || existingInvite.used_at || new Date(existingInvite.expires_at) <= new Date()) {
    signupLimiter.record(req.ip);
    return res.status(400).json({ error: "Convite inválido ou expirado." });
  }
  if (await db.get("SELECT id FROM users WHERE email = ?", [email])) {
    return res.status(409).json({ error: "Este e-mail já está cadastrado." });
  }
  const passwordHash = await bcrypt.hash(password, 12);
  let result;
  try {
    result = await db.transaction(async tx => {
      if (await tx.get("SELECT id FROM users WHERE email = ?", [email])) {
        return { error: "Este e-mail já está cadastrado.", status: 409 };
      }

      const now = new Date().toISOString();
      const invitation = await tx.get("SELECT * FROM family_invitations WHERE code = ?", [inviteHash]);
      if (!invitation || invitation.used_at || new Date(invitation.expires_at) <= new Date()) {
        return { error: "Convite inválido ou expirado.", status: 400 };
      }
      const familyId = invitation.family_id;
      const role = invitation.role === "admin" ? "admin" : "member";

      const userId = crypto.randomUUID();
      await tx.run(`
        INSERT INTO users (id, family_id, name, email, password_hash, role, color, avatar, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        userId,
        familyId,
        name,
        email,
        passwordHash,
        role,
        req.body.color || "#7059d8",
        req.body.avatar || "person",
        now
      ]);

      const claimed = await tx.run(
        "UPDATE family_invitations SET used_by = ?, used_at = ? WHERE code = ? AND used_at IS NULL AND expires_at > ?",
        [userId, now, inviteHash, now]
      );
      if (!claimed.changes) {
        const error = new Error("Convite inválido ou expirado.");
        error.statusCode = 400;
        throw error;
      }
      const user = await tx.get("SELECT * FROM users WHERE id = ?", [userId]);
      const sessionToken = await createSession(tx, userId);
      return { user, sessionToken };
    });
  } catch (error) {
    if (error.statusCode === 400) {
      signupLimiter.record(req.ip);
      return res.status(400).json({ error: error.message });
    }
    throw error;
  }

  if (result.error) {
    if (result.status === 400) signupLimiter.record(req.ip);
    return res.status(result.status).json({ error: result.error });
  }
  const { user, sessionToken } = result;
  setSessionCookie(res, sessionToken);
  res.status(201).json({
    user: publicUser(user),
    ...(await familyStatement(user.family_id, user)),
    canLinkInvitation: await canLinkInvitation(user)
  });
});

app.post("/api/auth/logout", requireAuth, async (req, res) => {
  await db.run("DELETE FROM sessions WHERE id = ?", [hashToken(req.cookies.session)]);
  res.clearCookie("session");
  res.json({ ok: true });
});

app.post("/api/auth/forgot-password", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const attemptKey = `${req.ip}:${email}`;
  if (forgotLimiter.isLimited(attemptKey) || forgotIpLimiter.isLimited(req.ip)) {
    return tooManyAttempts(res);
  }
  forgotLimiter.record(attemptKey);
  forgotIpLimiter.record(req.ip);

  const user = email
    ? await db.get("SELECT * FROM users WHERE email = ?", [email])
    : undefined;
  if (user) {
    const token = createOpaqueToken(32);
    const tokenHash = hashToken(token);
    // Só o link mais recente vale.
    await db.run("DELETE FROM password_reset_tokens WHERE user_id = ?", [user.id]);
    await db.run("INSERT INTO password_reset_tokens (token, user_id, expires_at) VALUES (?, ?, ?)", [
      tokenHash,
      user.id,
      new Date(Date.now() + 60 * 60 * 1000).toISOString()
    ]);
    // Envio fora do caminho da resposta: o tempo de resposta não revela se o
    // e-mail existe. Se o envio falhar, o token é descartado.
    sendPasswordResetEmail({ email, token })
      .then(async result => {
        if (!result.delivered) {
          console.error("Recuperação de senha sem provedor de e-mail configurado (RESEND_API_KEY ou SMTP_HOST).");
          await db.run("DELETE FROM password_reset_tokens WHERE token = ?", [tokenHash]);
        }
      })
      .catch(async error => {
        console.error("Falha ao enviar e-mail de recuperação:", error.message);
        await db.run("DELETE FROM password_reset_tokens WHERE token = ?", [tokenHash]);
      });
  }
  // Resposta idêntica exista ou não a conta.
  res.json({
    ok: true,
    message: "Se o e-mail estiver cadastrado, você receberá as instruções de recuperação."
  });
});

app.post("/api/auth/reset-password", async (req, res) => {
  const token = String(req.body.token || "");
  const password = String(req.body.password || "");
  if (password.length < 8) return res.status(400).json({ error: "A senha deve ter pelo menos 8 caracteres." });
  if (resetLimiter.isLimited(req.ip)) return tooManyAttempts(res);
  const tokenHash = hashToken(token);
  const reset = await db.get("SELECT * FROM password_reset_tokens WHERE token = ?", [tokenHash]);
  if (!reset || new Date(reset.expires_at) <= new Date()) {
    resetLimiter.record(req.ip);
    return res.status(400).json({ error: "Link inválido ou expirado." });
  }
  const passwordHash = await bcrypt.hash(password, 12);
  await db.transaction(async tx => {
    await tx.run("UPDATE users SET password_hash = ? WHERE id = ?", [passwordHash, reset.user_id]);
    // Trocar a senha expulsa qualquer sessão aberta e invalida todos os
    // links de recuperação do usuário.
    await tx.run("DELETE FROM sessions WHERE user_id = ?", [reset.user_id]);
    await tx.run("DELETE FROM password_reset_tokens WHERE user_id = ?", [reset.user_id]);
  });
  res.clearCookie("session");
  res.json({ ok: true });
});

app.get("/api/session", requireAuth, async (req, res) => {
  res.json({
    user: publicUser(req.user),
    ...(await familyStatement(req.user.family_id, req.user)),
    canLinkInvitation: await canLinkInvitation(req.user)
  });
});

app.patch("/api/profile", requireAuth, async (req, res) => {
  const name = String(req.body.name || "").trim();
  const color = String(req.body.color || "");
  const avatar = String(req.body.avatar || "");
  if (!name || name.length > 80) return res.status(400).json({ error: "Informe um nome com até 80 caracteres." });
  if (!/^#[0-9a-f]{6}$/i.test(color)) return res.status(400).json({ error: "Escolha uma cor válida para o perfil." });
  if (!/^[a-z0-9-]{1,32}$/i.test(avatar)) return res.status(400).json({ error: "Escolha um avatar válido." });
  await db.run("UPDATE users SET name = ?, color = ?, avatar = ? WHERE id = ?", [
    name,
    color,
    avatar,
    req.user.id
  ]);
  const user = await db.get("SELECT * FROM users WHERE id = ?", [req.user.id]);
  res.json({ user: publicUser(user) });
});

app.post("/api/profile/link-invitation", requireAuth, async (req, res) => {
  const code = String(req.body.code || "").trim();
  if (!code) return res.status(400).json({ error: "Informe o código do administrador." });
  const attemptKey = `${req.ip}:${req.user.id}`;
  if (inviteRedeemLimiter.isLimited(attemptKey)) return tooManyAttempts(res);
  const codeHash = hashToken(code);

  const result = await db.transaction(async tx => {
    const user = await tx.get("SELECT * FROM users WHERE id = ?", [req.user.id]);
    const sourceUsers = await tx.get("SELECT COUNT(*) AS count FROM users WHERE family_id = ?", [user.family_id]);
    if (user.role !== "admin" || Number(sourceUsers?.count) !== 1) {
      return { error: "Esta conta não pode ser vinculada. Somente uma conta que ainda seja a única da própria família pode usar um código.", status: 409 };
    }
    const lockedUser = await tx.run(
      "UPDATE users SET family_id = family_id WHERE id = ? AND family_id = ? AND role = 'admin'",
      [user.id, user.family_id]
    );
    if (!lockedUser.changes) {
      return { error: "Esta conta já foi vinculada a outra família.", status: 409 };
    }

    const invitation = await tx.get("SELECT * FROM family_invitations WHERE code = ?", [codeHash]);
    const now = new Date().toISOString();
    if (!invitation || invitation.used_at || new Date(invitation.expires_at) <= new Date() || invitation.family_id === user.family_id) {
      return { error: "Código inválido, expirado ou já utilizado.", status: 400 };
    }

    const claimed = await tx.run(
      "UPDATE family_invitations SET used_by = ?, used_at = ? WHERE code = ? AND used_at IS NULL AND expires_at > ?",
      [user.id, now, codeHash, now]
    );
    if (!claimed.changes) return { error: "Código inválido, expirado ou já utilizado.", status: 400 };

    const sourceCategories = await tx.all("SELECT id, name FROM categories WHERE family_id = ?", [user.family_id]);
    const targetCategories = await tx.all("SELECT id, name FROM categories WHERE family_id = ?", [invitation.family_id]);
    const targetCategoryByName = new Map(targetCategories.map(category => [category.name, category.id]));
    for (const category of sourceCategories) {
      const targetCategoryId = targetCategoryByName.get(category.name);
      if (targetCategoryId) {
        await tx.run("UPDATE expenses SET category_id = ? WHERE category_id = ? AND family_id = ?", [
          targetCategoryId, category.id, user.family_id
        ]);
        await tx.run("UPDATE budgets SET category_id = ? WHERE category_id = ? AND family_id = ?", [
          targetCategoryId, category.id, user.family_id
        ]);
        await tx.run("DELETE FROM categories WHERE id = ?", [category.id]);
      } else {
        await tx.run("UPDATE categories SET family_id = ? WHERE id = ?", [invitation.family_id, category.id]);
      }
    }

    const sourceCards = await tx.all("SELECT id FROM cards WHERE family_id = ?", [user.family_id]);
    await tx.run("UPDATE cards SET family_id = ? WHERE family_id = ?", [invitation.family_id, user.family_id]);
    await tx.run("UPDATE expenses SET family_id = ? WHERE family_id = ?", [invitation.family_id, user.family_id]);
    await tx.run("UPDATE budgets SET family_id = ? WHERE family_id = ?", [invitation.family_id, user.family_id]);
    // Pagamentos de fatura acompanham os cartões: sem isto, apagar a família
    // antiga os apagaria em cascade e a fatura voltaria a parecer não paga.
    await tx.run("UPDATE invoice_payments SET family_id = ? WHERE family_id = ?", [invitation.family_id, user.family_id]);
    await tx.run("DELETE FROM user_card_access WHERE user_id = ?", [user.id]);
    if (invitation.role !== "admin") {
      // Como admin da família antiga o acesso era implícito; como membro da
      // nova, recria o acesso aos cartões que ele trouxe.
      for (const card of sourceCards) {
        await tx.run("INSERT INTO user_card_access (user_id, card_id) VALUES (?, ?)", [user.id, card.id]);
      }
    }
    await tx.run("UPDATE users SET family_id = ?, role = ? WHERE id = ?", [
      invitation.family_id,
      invitation.role === "admin" ? "admin" : "member",
      user.id
    ]);
    await tx.run("DELETE FROM families WHERE id = ?", [user.family_id]);

    const linkedUser = await tx.get("SELECT * FROM users WHERE id = ?", [user.id]);
    return { user: linkedUser };
  });

  if (result.error) {
    if (result.status === 400) inviteRedeemLimiter.record(attemptKey);
    return res.status(result.status).json({ error: result.error });
  }
  res.json({
    user: publicUser(result.user),
    ...(await familyStatement(result.user.family_id, result.user)),
    canLinkInvitation: await canLinkInvitation(result.user)
  });
});

// Criação direta de membro foi removida: ninguém nasce com senha definida por
// outra pessoa (nem padrão, nem escolhida pelo administrador). Membro novo
// entra somente pelo convite, definindo a própria senha no cadastro.
app.post("/api/users", requireAuth, requireAdmin, async (req, res) => {
  res.status(410).json({
    error: "Novos membros entram somente por convite. Gere um link ou código em \"Convidar membro\"."
  });
});

app.get("/api/invitations", requireAuth, requireAdmin, async (req, res) => {
  const invitations = await db.all(`
    SELECT invitations.id, invitations.role,
           invitations.expires_at AS "expiresAt",
           invitations.created_at AS "createdAt",
           users.name AS "createdByName"
    FROM family_invitations invitations
    LEFT JOIN users ON users.id = invitations.created_by
    WHERE invitations.family_id = ? AND invitations.used_at IS NULL
      AND invitations.expires_at > ?
    ORDER BY invitations.created_at DESC
  `, [req.user.family_id, new Date().toISOString()]);
  res.json({ invitations });
});

app.delete("/api/invitations/:id", requireAuth, requireAdmin, async (req, res) => {
  const result = await db.run(
    "DELETE FROM family_invitations WHERE id = ? AND family_id = ? AND used_at IS NULL",
    [req.params.id, req.user.family_id]
  );
  if (!result.changes) return res.status(404).json({ error: "Convite ativo não encontrado." });
  res.json({ ok: true });
});

app.post("/api/invitations", requireAuth, requireAdmin, async (req, res) => {
  const code = createOpaqueToken(16);
  const role = req.body.role === "admin" ? "admin" : "member";
  const now = new Date();
  const invitationId = crypto.randomUUID();
  await db.run(`
    INSERT INTO family_invitations (id, code, family_id, role, created_by, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `, [
    invitationId,
    hashToken(code),
    req.user.family_id,
    role,
    req.user.id,
    new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    now.toISOString()
  ]);
  res.status(201).json({
    id: invitationId,
    code,
    link: `${process.env.APP_URL || "http://localhost:3000"}?invite=${encodeURIComponent(code)}`,
    expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString()
  });
});

app.patch("/api/users/:id", requireAuth, requireAdmin, async (req, res) => {
  const user = await db.get("SELECT * FROM users WHERE id = ? AND family_id = ?", [req.params.id, req.user.family_id]);
  if (!user) return res.status(404).json({ error: "Membro não encontrado." });
  if (req.body.role !== undefined && !["admin", "member"].includes(req.body.role)) {
    return res.status(400).json({ error: "Perfil inválido." });
  }
  // Ausência de role preserva o papel atual: editar só o nome nunca rebaixa.
  const role = req.body.role === undefined ? user.role : req.body.role;
  if (user.role === "admin" && role !== "admin") {
    const admins = await db.get(
      "SELECT COUNT(*) AS count FROM users WHERE family_id = ? AND role = 'admin'",
      [req.user.family_id]
    );
    if (Number(admins?.count || 0) <= 1) {
      return res.status(409).json({
        error: "A família precisa de pelo menos um administrador. Promova outra pessoa antes de rebaixar esta."
      });
    }
  }
  if (req.body.cardIds !== undefined && !Array.isArray(req.body.cardIds)) {
    return res.status(400).json({ error: "A lista de cartões é inválida." });
  }
  const cardIds = role === "admin" || req.body.cardIds === undefined
    ? []
    : await validateCardIds(req.user.family_id, req.body.cardIds);
  if (!cardIds) return res.status(400).json({ error: "Um ou mais cartões selecionados são inválidos." });
  await db.transaction(async tx => {
    await tx.run("UPDATE users SET name = ?, color = ?, avatar = ?, role = ? WHERE id = ?", [
      req.body.name?.trim() || user.name,
      req.body.color || user.color,
      req.body.avatar || user.avatar || "person",
      role,
      user.id
    ]);
    if (role === "admin" || req.body.cardIds !== undefined) {
      await saveCardAccess(tx, user.id, role === "admin" ? [] : cardIds);
    }
  });
  res.json(publicUser(await db.get("SELECT * FROM users WHERE id = ?", [user.id])));
});

// Administrador redefine a senha de um membro da própria família (ex.: pessoa
// esqueceu a senha e não tem acesso ao e-mail de recuperação). A nova senha
// nunca é registrada em log nem devolvida na resposta; só o hash é gravado.
// Trocar a senha de outra pessoa encerra todas as sessões dela e invalida
// links de recuperação. Na própria conta, o admin confirma a senha atual e
// a sessão corrente é mantida (as demais são encerradas), para ninguém se
// trancar para fora sem querer.
app.post("/api/users/:id/password", requireAuth, requireAdmin, async (req, res) => {
  const password = String(req.body.password || "");
  if (password.length < 8) {
    return res.status(400).json({ error: "A senha deve ter pelo menos 8 caracteres." });
  }
  if (adminPasswordLimiter.isLimited(req.ip)) return tooManyAttempts(res);
  const target = await db.get(
    "SELECT id, name, password_hash FROM users WHERE id = ? AND family_id = ?",
    [req.params.id, req.user.family_id]
  );
  if (!target) return res.status(404).json({ error: "Membro não encontrado." });
  const isSelf = target.id === req.user.id;
  if (isSelf) {
    const currentPassword = String(req.body.currentPassword || "");
    const matches = currentPassword
      ? await bcrypt.compare(currentPassword, target.password_hash)
      : false;
    if (!matches) {
      adminPasswordLimiter.record(req.ip);
      return res.status(400).json({ error: "Informe sua senha atual para trocar a própria senha." });
    }
  }
  const passwordHash = await bcrypt.hash(password, 12);
  await db.transaction(async tx => {
    await tx.run("UPDATE users SET password_hash = ? WHERE id = ?", [passwordHash, target.id]);
    if (isSelf) {
      await tx.run("DELETE FROM sessions WHERE user_id = ? AND id <> ?",
        [target.id, hashToken(req.cookies.session)]);
    } else {
      await tx.run("DELETE FROM sessions WHERE user_id = ?", [target.id]);
    }
    await tx.run("DELETE FROM password_reset_tokens WHERE user_id = ?", [target.id]);
  });
  res.json({ ok: true, userId: target.id, name: target.name });
});

// Administrador gera um link de redefinição para copiar e enviar à pessoa
// (ex.: pelo WhatsApp). Quem abre o link só define a nova senha — não precisa
// da senha antiga nem de e-mail. O token é de uso único, fica guardado só o
// hash dele, vale por 24 horas e gerar um novo invalida o anterior. Ao usar,
// a troca revoga as sessões como no fluxo de recuperação por e-mail.
app.post("/api/users/:id/password-reset-link", requireAuth, requireAdmin, async (req, res) => {
  if (adminPasswordLimiter.isLimited(req.ip)) return tooManyAttempts(res);
  const target = await db.get(
    "SELECT id, name FROM users WHERE id = ? AND family_id = ?",
    [req.params.id, req.user.family_id]
  );
  if (!target) return res.status(404).json({ error: "Membro não encontrado." });
  const token = createOpaqueToken(32);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  await db.transaction(async tx => {
    await tx.run("DELETE FROM password_reset_tokens WHERE user_id = ?", [target.id]);
    await tx.run("INSERT INTO password_reset_tokens (token, user_id, expires_at) VALUES (?, ?, ?)",
      [hashToken(token), target.id, expiresAt]);
  });
  const baseUrl = process.env.APP_URL || `${req.protocol}://${req.get("host")}`;
  res.status(201).json({
    ok: true,
    userId: target.id,
    name: target.name,
    link: `${baseUrl}/?reset=${encodeURIComponent(token)}`,
    expiresAt
  });
});

app.delete("/api/users/:id", requireAuth, requireAdmin, async (req, res) => {
  if (req.params.id === req.user.id) return res.status(400).json({ error: "Você não pode remover a própria conta." });
  const member = await db.get(
    "SELECT id, role FROM users WHERE id = ? AND family_id = ?",
    [req.params.id, req.user.family_id]
  );
  if (!member) return res.status(404).json({ error: "Membro não encontrado." });
  if (member.role === "admin") {
    const admins = await db.get(
      "SELECT COUNT(*) AS count FROM users WHERE family_id = ? AND role = 'admin'",
      [req.user.family_id]
    );
    if (Number(admins?.count || 0) <= 1) {
      return res.status(409).json({
        error: "A família precisa de pelo menos um administrador. Promova outra pessoa antes de remover esta."
      });
    }
  }
  // Excluir quem tem compras, orçamentos ou parte em divisão apagaria ou
  // redistribuiria valores em silêncio. Bloqueia com orientação: o admin
  // transfere/atribui os lançamentos antes, ou mantém o membro.
  const usage = await db.get(`
    SELECT
      (SELECT COUNT(*) FROM expenses WHERE user_id = ? AND family_id = ?) AS owned,
      (SELECT COUNT(*) FROM expense_shares shares
         JOIN expenses ON expenses.id = shares.expense_id
        WHERE shares.user_id = ? AND expenses.family_id = ?) AS shared,
      (SELECT COUNT(*) FROM budgets WHERE user_id = ? AND family_id = ?) AS budgets
  `, [member.id, req.user.family_id, member.id, req.user.family_id, member.id, req.user.family_id]);
  if (Number(usage.owned) > 0 || Number(usage.shared) > 0 || Number(usage.budgets) > 0) {
    return res.status(409).json({
      error: "Este membro ainda tem compras, participação em divisões ou orçamentos. " +
        "Transfira ou ajuste esses lançamentos antes de remover, para nenhum valor mudar de dono em silêncio.",
      usage: {
        ownedExpenses: Number(usage.owned),
        splitParticipations: Number(usage.shared),
        budgets: Number(usage.budgets)
      }
    });
  }
  await db.transaction(async tx => {
    // Convite usado nunca volta a valer: apaga o registro em vez de zerar
    // used_by. Convites ativos criados pelo membro são revogados; convites
    // usados criados por ele passam para o administrador que removeu.
    await tx.run("DELETE FROM family_invitations WHERE used_by = ?", [member.id]);
    await tx.run(
      "DELETE FROM family_invitations WHERE created_by = ? AND used_at IS NULL",
      [member.id]
    );
    await tx.run("UPDATE family_invitations SET created_by = ? WHERE created_by = ?", [req.user.id, member.id]);
    await tx.run("UPDATE expenses SET deleted_by = NULL WHERE deleted_by = ? AND family_id = ?", [member.id, req.user.family_id]);
    await tx.run("DELETE FROM users WHERE id = ?", [member.id]);
  });
  res.json({ ok: true });
});

app.post("/api/cards", requireAuth, requireAdmin, async (req, res) => {
  const name = String(req.body.name || "").trim();
  const digits = String(req.body.digits || "").replace(/\D/g, "").slice(-4);
  if (!name || !/^\d{4}$/.test(digits)) return res.status(400).json({ error: "Nome e quatro dígitos são obrigatórios." });
  const id = crypto.randomUUID();
  await db.run(`
    INSERT INTO cards (id, family_id, name, digits, limit_amount, closing_day, due_day, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `, [id, req.user.family_id, name, digits, Number(req.body.limitAmount) || null, Number(req.body.closingDay) || null, Number(req.body.dueDay) || null, new Date().toISOString()]);
  res.status(201).json(await db.get('SELECT id, name, digits, limit_amount AS "limitAmount", closing_day AS "closingDay", due_day AS "dueDay" FROM cards WHERE id = ?', [id]));
});

app.patch("/api/cards/:id", requireAuth, requireAdmin, async (req, res) => {
  const card = await db.get("SELECT * FROM cards WHERE id = ? AND family_id = ?", [req.params.id, req.user.family_id]);
  if (!card) return res.status(404).json({ error: "Cartão não encontrado." });
  await db.run("UPDATE cards SET name = ?, digits = ?, limit_amount = ?, closing_day = ?, due_day = ? WHERE id = ?", [
    req.body.name?.trim() || card.name,
    /^\d{4}$/.test(String(req.body.digits || card.digits).replace(/\D/g, "").slice(-4)) ? String(req.body.digits).replace(/\D/g, "").slice(-4) : card.digits,
    req.body.limitAmount === undefined ? card.limit_amount : Number(req.body.limitAmount) || null,
    req.body.closingDay === undefined ? card.closing_day : Number(req.body.closingDay) || null,
    req.body.dueDay === undefined ? card.due_day : Number(req.body.dueDay) || null,
    card.id
  ]);
  res.json(await db.get('SELECT id, name, digits, limit_amount AS "limitAmount", closing_day AS "closingDay", due_day AS "dueDay" FROM cards WHERE id = ?', [card.id]));
});

app.delete("/api/cards/:id", requireAuth, requireAdmin, async (req, res) => {
  const usage = await db.get(`
    SELECT
      (SELECT COUNT(*) FROM expenses WHERE card_id = ? AND family_id = ?) +
      (SELECT COUNT(*) FROM invoice_payments WHERE card_id = ? AND family_id = ?) AS count
  `, [req.params.id, req.user.family_id, req.params.id, req.user.family_id]);
  if (usage.count > 0) return res.status(409).json({ error: "Não é possível excluir um cartão com compras ou pagamentos de fatura registrados." });
  const result = await db.run("DELETE FROM cards WHERE id = ? AND family_id = ?", [req.params.id, req.user.family_id]);
  if (!result.changes) return res.status(404).json({ error: "Cartão não encontrado." });
  res.json({ ok: true });
});

// Pagamento de fatura: saldo em aberto = total atual do mês/cartão −
// pagamentos registrados. Aceita pagamento parcial e complementar (o
// registro acumula), e desfazer apaga o registro. Lançar/excluir depois
// de pagar mostra a diferença pendente, sem congelar em R$ 0.
const currentInvoiceMonth = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit"
  }).format(new Date()).slice(0, 7);

const readInvoicePayment = async (tx, cardId, invoiceMonth) => tx.get(`
  SELECT payments.id, payments.card_id AS "cardId",
         payments.invoice_month AS "invoiceMonth",
         payments.paid_amount_cents AS "paidAmountCents",
         payments.paid_at AS "paidAt", payments.paid_by AS "paidBy",
         users.name AS "paidByName"
  FROM invoice_payments payments
  LEFT JOIN users ON users.id = payments.paid_by
  WHERE payments.card_id = ? AND payments.invoice_month = ?
`, [cardId, invoiceMonth]);

app.post("/api/cards/:id/invoice-payments", requireAuth, requireAdmin, async (req, res) => {
  const invoiceMonth = String(req.body.month || "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(invoiceMonth)) {
    return res.status(400).json({ error: "Informe um mês de fatura válido." });
  }
  if (invoiceMonth > currentInvoiceMonth() && req.body.confirmFutureMonth !== true) {
    return res.status(400).json({
      error: "Esta fatura é de um mês futuro. Confirme explicitamente para registrar o pagamento mesmo assim.",
      requiresFutureMonthConfirmation: true
    });
  }
  const card = await db.get("SELECT id FROM cards WHERE id = ? AND family_id = ?", [
    req.params.id,
    req.user.family_id
  ]);
  if (!card) return res.status(404).json({ error: "Cartão não encontrado." });
  const requestedCents = req.body.amountCents === undefined
    ? null
    : Number(req.body.amountCents);
  if (requestedCents !== null &&
      (!Number.isInteger(requestedCents) || requestedCents <= 0)) {
    return res.status(400).json({ error: "Informe um valor de pagamento maior que zero, em centavos inteiros." });
  }

  const result = await db.transaction(async tx => {
    const expenses = await tx.all(`
      SELECT id, card_id AS "cardId", amount, purchase_date AS date, installments,
             amount_is_installment AS "amountIsInstallment",
             installment_start_month AS "installmentStartMonth",
             installment_start_number AS "installmentStartNumber"
      FROM expenses
      WHERE family_id = ? AND card_id = ? AND deleted_at IS NULL
    `, [req.user.family_id, card.id]);
    const rows = getMonthExpenseRows(expenses, invoiceMonth);
    const existing = await readInvoicePayment(tx, card.id, invoiceMonth);
    const balance = invoiceBalance(rows, existing ? [existing] : [], card.id, invoiceMonth);
    if (balance.grossCents <= 0 && !existing) return { state: "empty", balance };
    if (balance.openCents <= 0) return { state: "alreadyPaid", payment: existing, balance };
    const amountCents = requestedCents === null ? balance.openCents : requestedCents;
    if (amountCents > balance.openCents) {
      return { state: "exceedsOpen", balance };
    }
    const paidAt = new Date().toISOString();
    if (existing) {
      await tx.run(`
        UPDATE invoice_payments
        SET paid_amount_cents = paid_amount_cents + ?, paid_at = ?, paid_by = ?
        WHERE id = ?
      `, [amountCents, paidAt, req.user.id, existing.id]);
    } else {
      await tx.run(`
        INSERT INTO invoice_payments
          (id, family_id, card_id, invoice_month, paid_amount_cents, paid_at, paid_by)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `, [crypto.randomUUID(), req.user.family_id, card.id, invoiceMonth,
          amountCents, paidAt, req.user.id]);
    }
    const payment = await readInvoicePayment(tx, card.id, invoiceMonth);
    return {
      state: existing ? "complemented" : amountCents < balance.openCents ? "partial" : "created",
      payment,
      balance: invoiceBalance(rows, [payment], card.id, invoiceMonth)
    };
  });

  if (result.state === "empty") {
    return res.status(400).json({ error: "Não há compras nesta fatura para registrar como paga." });
  }
  if (result.state === "alreadyPaid") {
    return res.status(409).json({
      error: "Esta fatura já está quitada no valor atual. Se lançar algo novo, o saldo pendente aparece para complementar.",
      invoicePayment: result.payment,
      balance: result.balance
    });
  }
  if (result.state === "exceedsOpen") {
    return res.status(400).json({
      error: "O pagamento é maior que o saldo em aberto desta fatura.",
      balance: result.balance
    });
  }
  res.status(201).json({ invoicePayment: result.payment, balance: result.balance });
});

// Desfazer pagamento: apaga o registro e o saldo volta a ser o total atual.
app.delete("/api/cards/:id/invoice-payments", requireAuth, requireAdmin, async (req, res) => {
  const invoiceMonth = String(req.query.month || req.body?.month || "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(invoiceMonth)) {
    return res.status(400).json({ error: "Informe um mês de fatura válido." });
  }
  const result = await db.run(
    "DELETE FROM invoice_payments WHERE card_id = ? AND family_id = ? AND invoice_month = ?",
    [req.params.id, req.user.family_id, invoiceMonth]
  );
  if (!result.changes) {
    return res.status(404).json({ error: "Pagamento desta fatura não encontrado." });
  }
  res.json({ ok: true });
});

const runIdempotentRequest = async (req, operation, payload, action) => {
  const key = req.get("Idempotency-Key") || "";
  if (!/^[\w-]{16,128}$/.test(key)) {
    return {
      status: 400,
      body: { error: "Envie uma chave Idempotency-Key válida para esta operação." },
      replayed: false
    };
  }
  const requestHash = crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  return db.transaction(async tx => {
    // Resposta guardada expira em 24h: replay antigo não ressuscita compra
    // excluída nem devolve valores que a permissão atual não enxerga.
    await tx.run("DELETE FROM idempotency_keys WHERE created_at <= ?", [
      new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    ]);
    await tx.run(`
      INSERT INTO idempotency_keys (
        user_id, idempotency_key, operation, request_hash, response_status, response_body, created_at
      )
      VALUES (?, ?, ?, ?, NULL, NULL, ?)
      ON CONFLICT (user_id, idempotency_key, operation) DO NOTHING
    `, [req.user.id, key, operation, requestHash, new Date().toISOString()]);
    const stored = await tx.get(`
      SELECT request_hash AS "requestHash", response_status AS "responseStatus", response_body AS "responseBody"
      FROM idempotency_keys
      WHERE user_id = ? AND idempotency_key = ? AND operation = ?
    `, [req.user.id, key, operation]);
    if (stored.requestHash !== requestHash) {
      return {
        status: 409,
        body: { error: "Esta chave de operação já foi usada com outros dados." },
        replayed: false
      };
    }
    if (stored.responseBody !== null) {
      const body = JSON.parse(stored.responseBody);
      if (operation === "expense.create" && body?.id) {
        const current = await getExpenseWithShares(tx, body.id, req.user);
        if (!current) {
          return {
            status: 410,
            body: { error: "Esta compra já foi excluída. Recarregue a tela para ver o estado atual." },
            replayed: true
          };
        }
        // Releitura com a permissão de agora: quem foi rebaixado não recebe
        // de volta os valores dos outros participantes.
        return { status: Number(stored.responseStatus), body: current, replayed: true };
      }
      return {
        status: Number(stored.responseStatus),
        body,
        replayed: true
      };
    }
    const response = await action(tx);
    await tx.run(`
      UPDATE idempotency_keys
      SET response_status = ?, response_body = ?
      WHERE user_id = ? AND idempotency_key = ? AND operation = ?
    `, [
      response.status,
      JSON.stringify(response.body),
      req.user.id,
      key,
      operation
    ]);
    return { ...response, replayed: false };
  });
};

app.post("/api/expenses", requireAuth, async (req, res) => {
  const description = String(req.body.description || "").trim();
  const amount = Number(req.body.amount);
  const date = String(req.body.date || "");
  const splitAmongCardMembers = req.body.splitAmongCardMembers === true || req.body.userId === "__split__";
  const splitSelection = await parseSplitUserIds(req.user.family_id, req.body.splitUserIds);
  if (splitSelection.error) return res.status(400).json({ error: splitSelection.error });
  const splitUserIds = splitSelection.userIds;
  const splitSharesSelection = await parseSplitShares(req.user.family_id, req.body.splitShares, amount);
  if (splitSharesSelection.error) return res.status(400).json({ error: splitSharesSelection.error });
  const splitShares = splitSharesSelection.shares;
  if (splitAmongCardMembers && (splitUserIds || splitShares)) {
    return res.status(400).json({ error: "Escolha “Dividir para todos” ou os participantes do “Dividido por”, não os dois." });
  }
  if (splitUserIds && splitShares) {
    return res.status(400).json({ error: "Escolha a divisão igual ou os valores por participante, não os dois." });
  }
  if (req.body.userId === "__split_selected__" && !splitUserIds && !splitShares) {
    return res.status(400).json({ error: "Escolha quem participará da divisão." });
  }
  if ((splitUserIds || splitShares) && req.body.userId && req.body.userId !== "__split_selected__") {
    return res.status(400).json({ error: "Compra dividida não tem um único responsável. Confira a divisão e tente de novo." });
  }
  if (req.user.role !== "admin") {
    const participantIds = splitShares?.map(share => share.userId) || splitUserIds;
    if (participantIds && !participantIds.includes(req.user.id)) {
      return res.status(403).json({
        error: "Você só pode dividir compras das quais participa. Inclua você na divisão ou peça ao administrador."
      });
    }
  }
  const userId = splitAmongCardMembers || splitUserIds || splitShares
    ? null
    : req.user.role === "admin"
      ? req.body.userId === undefined
        ? req.user.id
        : req.body.userId
          ? String(req.body.userId)
          : null
      : req.user.id;
  const cardId = String(req.body.cardId || "");
  if (!description || !Number.isFinite(amount) || amount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: "Descrição, valor e data são obrigatórios." });
  }
  if (!isCentAmount(amount)) {
    return res.status(400).json({ error: "O valor precisa fechar em centavos inteiros (sem fração de centavo)." });
  }
  if (splitUserIds && equalSplitHasZeroParticipant(amount, splitUserIds.length)) {
    return res.status(400).json({ error: "O valor é pequeno demais para dividir entre tantas pessoas sem deixar alguém com R$ 0,00." });
  }
  if (userId && !await db.get("SELECT id FROM users WHERE id = ? AND family_id = ?", [userId, req.user.family_id])) return res.status(400).json({ error: "Responsável inválido." });
  if (!await db.get("SELECT id FROM cards WHERE id = ? AND family_id = ?", [cardId, req.user.family_id])) return res.status(400).json({ error: "Cartão inválido." });
  if (!await hasCardAccess(req.user, cardId)) return res.status(403).json({ error: "Você não tem acesso a este cartão." });
  if (splitAmongCardMembers) {
    const authorized = await getAuthorizedCardUserIds(db, req.user.family_id, cardId);
    if (equalSplitHasZeroParticipant(amount, authorized.length)) {
      return res.status(400).json({ error: "O valor é pequeno demais para dividir entre tantas pessoas sem deixar alguém com R$ 0,00." });
    }
  }
  const installmentPlan = parseInstallmentPlan(req.body, {
    installments: 1,
    currentInstallment: 1,
    referenceMonth: date.slice(0, 7)
  });
  if (installmentPlan.error) return res.status(400).json({ error: installmentPlan.error });
  const expenseData = {
    description,
    amount,
    date,
    userId,
    cardId,
    categoryId: req.body.categoryId || null,
    installments: installmentPlan.installments,
    // O mês da fatura vale também para compra à vista: uma compra de
    // novembro pode cair na fatura de dezembro (fechamento do cartão),
    // mantendo a data real da compra.
    installmentStartMonth: installmentPlan.referenceMonth,
    installmentStartNumber: installmentPlan.installments > 1 ? installmentPlan.currentInstallment : 1,
    status: req.body.status || "planned",
    splitAmongCardMembers,
    splitUserIds,
    splitShares
  };
  const response = await runIdempotentRequest(req, "expense.create", expenseData, async tx => {
    const id = crypto.randomUUID();
    await tx.run(`
      INSERT INTO expenses (id, family_id, description, amount, purchase_date, user_id, card_id, category_id,
                            installments, amount_is_installment, installment_start_month, installment_start_number,
                            status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, FALSE, ?, ?, ?, ?)
    `, [
      id, req.user.family_id, expenseData.description, expenseData.amount, expenseData.date,
      expenseData.userId, expenseData.cardId, expenseData.categoryId, expenseData.installments,
      expenseData.installmentStartMonth, expenseData.installmentStartNumber,
      expenseData.status, new Date().toISOString()
    ]);
    if (expenseData.splitAmongCardMembers) {
      const authorizedUserIds = await getAuthorizedCardUserIds(tx, req.user.family_id, expenseData.cardId);
      await saveExpenseShares(tx, id, expenseData.amount, authorizedUserIds);
    } else if (expenseData.splitShares) {
      await saveExpenseShares(tx, id, expenseData.amount, null, expenseData.splitShares);
    } else if (expenseData.splitUserIds) {
      await saveExpenseShares(tx, id, expenseData.amount, expenseData.splitUserIds);
    }
    return {
      status: 201,
      body: await getExpenseWithShares(tx, id, req.user)
    };
  });
  res.set("Idempotency-Replayed", String(response.replayed));
  res.status(response.status).json(response.body);
});


// Dedupe da importação: compara a parcela importada com compras já
// acompanhadas (importadas, manuais em andamento e até na lixeira), de forma
// tolerante a acento/pontuação/sufixo e ao centavo da última parcela.
// É multiconjunto: cada compra existente "cobre" no máximo uma linha do
// lote, então duas compras idênticas legítimas não viram uma só.
const normalizeImportDescription = value => String(value || "")
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const importDescriptionsMatch = (a, b) => {
  const left = normalizeImportDescription(a);
  const right = normalizeImportDescription(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const leftTokens = left.split(" ");
  const rightTokens = right.split(" ");
  const [shorter, longer] = leftTokens.length <= rightTokens.length
    ? [leftTokens, rightTokens] : [rightTokens, leftTokens];
  // Sufixo de cidade/UF muda entre faturas: prefixo de tokens igual casa.
  return shorter.length >= 2 && shorter.every((token, index) => longer[index] === token);
};
const monthIndex = month => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
const existingInstallmentCents = existing => {
  const totalCents = toCents(existing.amount);
  if (existing.amount_is_installment) return totalCents;
  const count = Math.max(1, Number(existing.installments) || 1);
  // Parcela do mês de referência do plano, com a mesma distribuição de
  // centavos da fatura (sem concentrar na última).
  return installmentAmountCents(
    totalCents, count, Number(existing.installment_start_number || 1));
};
// Retorna "exact", "near" (quase-duplicata: centavo final ou ano da data) ou null.
const matchImportedPurchase = (existing, purchase) => {
  if (Number(existing.installments) !== purchase.installments) return null;
  if (!importDescriptionsMatch(existing.description, purchase.description)) return null;
  const centsDiff = Math.abs(existingInstallmentCents(existing) - Math.round(purchase.amount * 100));
  const isLastInstallment = purchase.installmentNumber === purchase.installments;
  if (centsDiff > 0 && !(isLastInstallment && centsDiff <= 1)) return null;
  const sameDayMonth = String(existing.purchase_date).slice(5) === purchase.date.slice(5);
  const sameDate = String(existing.purchase_date) === purchase.date;
  if (!sameDayMonth) return null;
  if (purchase.installments > 1 || purchase.amountIsInstallment) {
    const existingStartMonth = existing.installment_start_month ||
      String(existing.purchase_date).slice(0, 7);
    const existingStartNumber = Number(existing.installment_start_number || 1);
    const expectedNumber = existingStartNumber +
      monthIndex(purchase.installmentStartMonth) - monthIndex(existingStartMonth);
    if (expectedNumber !== purchase.installmentNumber) return null;
    if (expectedNumber < 1 || expectedNumber > purchase.installments) return null;
  }
  return sameDate && centsDiff === 0 ? "exact" : "near";
};

app.post("/api/expenses/import", requireAuth, requireAdmin, async (req, res) => {
  const cardId = String(req.body.cardId || "");
  const rows = req.body.expenses;
  if (!Array.isArray(rows) || rows.length === 0) {
    return res.status(400).json({ error: "Selecione ao menos uma compra para importar." });
  }
  if (rows.some(row => !row || typeof row !== "object" || Array.isArray(row))) {
    return res.status(400).json({ error: "Uma ou mais compras importadas são inválidas." });
  }
  if (!await db.get("SELECT id FROM cards WHERE id = ? AND family_id = ?", [cardId, req.user.family_id])) {
    return res.status(400).json({ error: "Cartão inválido." });
  }
  if (!await hasCardAccess(req.user, cardId)) return res.status(403).json({ error: "Você não tem acesso a este cartão." });

  const purchases = rows.map(row => ({
    description: String(row.description || "").trim(),
    // Crédito/estorno entra como lançamento negativo sem responsável:
    // fora da soma das compras, abatendo o total do cartão/mês para a
    // fatura fechar no sistema sem desmarcar compras anuladas.
    amount: row.kind === "credit" || row.isCredit === true
      ? -Math.abs(Number(row.amount))
      : Number(row.amount),
    isCredit: row.kind === "credit" || row.isCredit === true,
    date: String(row.date || ""),
    installments: Number(row.installments),
    amountIsInstallment: row.amountIsInstallment === true,
    installmentNumber: row.amountIsInstallment === true ? Number(row.installmentNumber) : 1,
    installmentStartMonth: row.amountIsInstallment === true ? String(row.installmentStartMonth || "") : null
  }));
  if (purchases.some(purchase =>
    !purchase.description ||
    !Number.isFinite(purchase.amount) ||
    purchase.amount === 0 ||
    !isCentAmount(purchase.amount) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(purchase.date) ||
    !Number.isInteger(purchase.installments) ||
    purchase.installments < 1 ||
    purchase.installments > MAX_INSTALLMENTS ||
    (purchase.amountIsInstallment && (
      !Number.isInteger(purchase.installmentNumber) ||
      purchase.installmentNumber < 1 ||
      purchase.installmentNumber > purchase.installments ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(purchase.installmentStartMonth)
    ))
  )) {
    return res.status(400).json({ error: "Uma ou mais compras importadas são inválidas." });
  }

  const response = await runIdempotentRequest(req, "expense.import", { cardId, purchases }, async tx => {
    let importedCount = 0;
    let alreadyTrackedCount = 0;
    let nearDuplicateCount = 0;
    let inTrashCount = 0;
    const createdAt = new Date().toISOString();
    // Fotografia anterior ao lote: linhas novas não casam entre si, e cada
    // compra existente cobre uma única linha (multiconjunto).
    const existingRows = await tx.all(`
      SELECT id, description, amount, purchase_date, installments,
             amount_is_installment, installment_start_month,
             installment_start_number, deleted_at
      FROM expenses
      WHERE family_id = ? AND card_id = ?
    `, [req.user.family_id, cardId]);
    const consumed = new Set();
    for (const purchase of purchases) {
      let match = null;
      let matchKind = null;
      for (const kind of ["exact", "near"]) {
        match = existingRows.find(existing =>
          !consumed.has(existing.id) && matchImportedPurchase(existing, purchase) === kind);
        if (match) { matchKind = kind; break; }
      }
      if (match) {
        consumed.add(match.id);
        alreadyTrackedCount++;
        if (matchKind === "near") nearDuplicateCount++;
        if (match.deleted_at) inTrashCount++;
        continue;
      }
      const id = crypto.randomUUID();
      await tx.run(`
        INSERT INTO expenses (
          id, family_id, description, amount, purchase_date, user_id, card_id, category_id,
          installments, amount_is_installment, installment_start_month, installment_start_number,
          status, created_at
        )
        VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?, ?, ?, 'planned', ?)
      `, [
        id, req.user.family_id, purchase.description, purchase.amount, purchase.date, cardId,
        purchase.installments, purchase.amountIsInstallment, purchase.installmentStartMonth,
        purchase.installmentNumber, createdAt
      ]);
      importedCount++;
    }
    return {
      status: 201,
      body: {
        imported: importedCount,
        alreadyTracked: alreadyTrackedCount,
        nearDuplicates: nearDuplicateCount,
        inTrash: inTrashCount
      }
    };
  });
  res.set("Idempotency-Replayed", String(response.replayed));
  res.status(response.status).json(response.body);
});

app.patch("/api/expenses/:id", requireAuth, async (req, res) => {
  const expense = await db.get("SELECT * FROM expenses WHERE id = ? AND family_id = ? AND deleted_at IS NULL", [req.params.id, req.user.family_id]);
  if (!expense) return res.status(404).json({ error: "Compra não encontrada." });
  const currentShares = await db.all(
    "SELECT user_id AS \"userId\", amount FROM expense_shares WHERE expense_id = ? ORDER BY user_id",
    [expense.id]
  );
  const currentlyShared = currentShares.length > 0;
  const isParticipant = currentShares.some(share => share.userId === req.user.id);
  const hasAccessToCurrentCard = await hasCardAccess(req.user, expense.card_id);
  // Participante de compra dividida (ou dono) enxerga a própria parte mesmo
  // sem acesso ao cartão; compra sem responsável continua exigindo acesso.
  if (!hasAccessToCurrentCard && !isParticipant && expense.user_id !== req.user.id) {
    return res.status(404).json({ error: "Compra não encontrada." });
  }
  const splitAmongCardMembers = req.body.splitAmongCardMembers === true || req.body.userId === "__split__";
  const splitSelection = await parseSplitUserIds(req.user.family_id, req.body.splitUserIds);
  if (splitSelection.error) return res.status(400).json({ error: splitSelection.error });
  const splitUserIds = splitSelection.userIds;
  const amount = req.body.amount === undefined ? expense.amount : Number(req.body.amount);
  if (!Number.isFinite(amount) || amount === 0 || !isCentAmount(amount)) {
    return res.status(400).json({ error: "Informe um valor diferente de zero, fechando em centavos inteiros." });
  }
  if (amount < 0 && Number(expense.amount) > 0) {
    return res.status(400).json({ error: "Compra não vira crédito pela edição. Crédito entra pela importação da fatura." });
  }
  const splitSharesSelection = await parseSplitShares(req.user.family_id, req.body.splitShares, amount);
  if (splitSharesSelection.error) return res.status(400).json({ error: splitSharesSelection.error });
  const splitShares = splitSharesSelection.shares;
  if (splitAmongCardMembers && (splitUserIds || splitShares)) {
    return res.status(400).json({ error: "Escolha “Dividir para todos” ou os participantes do “Dividido por”, não os dois." });
  }
  if (splitUserIds && splitShares) {
    return res.status(400).json({ error: "Escolha a divisão igual ou os valores por participante, não os dois." });
  }
  if (req.body.userId === "__split_selected__" && !splitUserIds && !splitShares) {
    return res.status(400).json({ error: "Escolha quem participará da divisão." });
  }
  if ((splitUserIds || splitShares) && req.body.userId && req.body.userId !== "__split_selected__") {
    return res.status(400).json({ error: "Compra dividida não tem um único responsável. Confira a divisão e tente de novo." });
  }
  if (req.user.role !== "admin") {
    const canEdit = currentlyShared
      ? isParticipant
      : expense.user_id === req.user.id || (expense.user_id === null && hasAccessToCurrentCard);
    if (!canEdit) return res.status(403).json({ error: "Você só pode alterar suas próprias compras." });
    if (currentlyShared) {
      // O membro só enxerga a própria parte; editar valor/descrição/etc. ou
      // trocar os participantes corromperia a compra inteira. Ele pode
      // selecionar só para si ou manter a divisão — o restante é com o
      // administrador.
      const changesDivision = splitAmongCardMembers ||
        (splitUserIds !== null &&
          JSON.stringify(splitUserIds) !== JSON.stringify(currentShares.map(share => share.userId))) ||
        (splitShares !== null &&
          JSON.stringify(splitShares.map(share => [share.userId, Math.round(share.amount * 100)])) !==
            JSON.stringify(currentShares.map(share => [share.userId, Math.round(Number(share.amount) * 100)])));
      const changesSharedFields = changesDivision ||
        (req.body.description !== undefined && String(req.body.description).trim() !== expense.description) ||
        (req.body.amount !== undefined && Number(req.body.amount) !== Number(expense.amount)) ||
        (req.body.date !== undefined && req.body.date !== expense.purchase_date) ||
        (req.body.cardId !== undefined && String(req.body.cardId) !== expense.card_id) ||
        (req.body.categoryId !== undefined && (req.body.categoryId || null) !== expense.category_id) ||
        (req.body.installments !== undefined && Number(req.body.installments) !== Number(expense.installments)) ||
        (req.body.currentInstallment !== undefined &&
          Number(req.body.currentInstallment) !== Number(expense.installment_start_number || 1)) ||
        (req.body.installmentReferenceMonth !== undefined &&
          String(req.body.installmentReferenceMonth || "") !==
            String(expense.installment_start_month || String(expense.purchase_date).slice(0, 7))) ||
        (req.body.status !== undefined && req.body.status !== expense.status);
      if (changesSharedFields) {
        return res.status(403).json({ error: "Compra dividida: você pode selecionar só para você ou manter a divisão. Para editar os dados, peça ao administrador." });
      }
    }
  }
  const status = ["planned", "closed", "paid"].includes(req.body.status) ? req.body.status : expense.status;
  const shouldBeShared = splitAmongCardMembers || splitUserIds !== null || splitShares !== null ||
    (currentlyShared && req.body.userId === undefined);
  const userId = shouldBeShared
    ? null
    : req.user.role === "admin"
      ? req.body.userId === undefined ? expense.user_id : req.body.userId ? String(req.body.userId) : null
      : expense.user_id || req.user.id;
  const cardId = req.body.cardId ? String(req.body.cardId) : expense.card_id;
  const description = req.body.description?.trim() || expense.description;
  const purchaseDate = req.body.date || expense.purchase_date;
  const categoryId = req.body.categoryId === undefined ? expense.category_id : req.body.categoryId || null;
  // Sem campos de parcelamento no pedido, o plano atual é preservado como
  // está (inclusive compras importadas); com qualquer campo, valida o plano
  // inteiro usando os valores atuais como base.
  const touchesInstallments = req.body.installments !== undefined ||
    req.body.currentInstallment !== undefined ||
    req.body.installmentReferenceMonth !== undefined;
  const installmentPlan = touchesInstallments
    ? parseInstallmentPlan(req.body, {
        installments: Number(expense.installments || 1),
        currentInstallment: Number(expense.installment_start_number || 1),
        referenceMonth: expense.installment_start_month || String(purchaseDate).slice(0, 7)
      })
    : {
        installments: Number(expense.installments || 1),
        currentInstallment: Number(expense.installment_start_number || 1),
        referenceMonth: expense.installment_start_month || null
      };
  if (installmentPlan.error) return res.status(400).json({ error: installmentPlan.error });
  const installments = installmentPlan.installments;
  // Mês da fatura também em compra à vista (ver criação); sem campos de
  // parcelamento no pedido, o mês salvo é preservado como está.
  const installmentStartMonth = installmentPlan.referenceMonth;
  const installmentStartNumber = installments > 1 ? installmentPlan.currentInstallment : 1;
  if (userId !== null && !await db.get("SELECT id FROM users WHERE id = ? AND family_id = ?", [userId, req.user.family_id])) {
    return res.status(400).json({ error: "Responsável inválido." });
  }
  if (!await db.get("SELECT id FROM cards WHERE id = ? AND family_id = ?", [cardId, req.user.family_id])) {
    return res.status(400).json({ error: "Cartão inválido." });
  }
  // Manter o mesmo cartão não exige acesso (participante/dono sem acesso);
  // trocar de cartão exige acesso ao cartão de destino.
  if (cardId !== expense.card_id && !await hasCardAccess(req.user, cardId)) {
    return res.status(403).json({ error: "Você não tem acesso a este cartão." });
  }
  if (splitUserIds && equalSplitHasZeroParticipant(amount, splitUserIds.length)) {
    return res.status(400).json({ error: "O valor é pequeno demais para dividir entre tantas pessoas sem deixar alguém com R$ 0,00." });
  }
  // Apagar uma divisão existente exige confirmação explícita mostrando os
  // valores afetados; sem ela, nada muda — e o total da fatura nunca muda
  // ao trocar responsável, só a redistribuição entre pessoas.
  const removesSplit = currentlyShared && !shouldBeShared;
  if (removesSplit && req.body.confirmSplitRemoval !== true) {
    return res.status(409).json({
      error: "Esta compra está dividida. Confirme para apagar a divisão e deixar um único responsável; o valor da parcela e o total da fatura não mudam.",
      requiresSplitRemovalConfirmation: true,
      shares: currentShares
    });
  }
  const rescaledShares = shouldBeShared && !splitShares && !splitUserIds &&
      !splitAmongCardMembers && currentlyShared
    ? rescaleShares(currentShares, amount)
    : null;
  if (shouldBeShared && !splitShares && !splitUserIds && !splitAmongCardMembers &&
      currentlyShared && !rescaledShares) {
    return res.status(400).json({ error: "Com este valor, algum participante da divisão ficaria com R$ 0,00. Ajuste os valores da divisão." });
  }
  await db.transaction(async tx => {
    await tx.run(`
      UPDATE expenses
      SET description = ?, amount = ?, purchase_date = ?, user_id = ?, card_id = ?,
          category_id = ?, installments = ?, installment_start_month = ?,
          installment_start_number = ?, status = ?
      WHERE id = ?
    `, [description, amount, purchaseDate, userId, cardId, categoryId, installments,
        installmentStartMonth, installmentStartNumber, status, expense.id]);
    if (shouldBeShared) {
      // Valores livres valem como enviados; participantes sem valores são
      // divididos igualmente; "Dividir para todos" reparte entre quem tem
      // acesso ao cartão; sem pedido novo de divisão, os valores atuais são
      // mantidos (reescalados na mesma proporção se o valor da compra mudou),
      // inclusive ao trocar de cartão.
      if (splitShares) {
        await saveExpenseShares(tx, expense.id, amount, null, splitShares);
      } else if (splitUserIds || splitAmongCardMembers) {
        const shareUserIds = splitUserIds ||
          await getAuthorizedCardUserIds(tx, req.user.family_id, cardId);
        await saveExpenseShares(tx, expense.id, amount, shareUserIds);
      } else {
        // Sem pedido novo de divisão, a proporção original é preservada
        // em centavos — divisão livre quase igual não vira divisão igual.
        await saveExpenseShares(tx, expense.id, amount, null, rescaledShares);
      }
    } else if (currentlyShared) {
      await tx.run("DELETE FROM expense_shares WHERE expense_id = ?", [expense.id]);
    }
  });
  res.json(await getExpenseWithShares(db, expense.id, req.user));
});

app.post("/api/expenses/bulk-assign-to-me", requireAuth, async (req, res) => {
  if (!Array.isArray(req.body.ids) || req.body.ids.length === 0 || req.body.ids.some(id => typeof id !== "string" || !id.trim())) {
    return res.status(400).json({ error: "Selecione ao menos uma compra válida para atribuir." });
  }
  const ids = [...new Set(req.body.ids.map(id => id.trim()))];
  const result = await db.transaction(async tx => {
    for (const id of ids) {
      const expense = await tx.get("SELECT id, user_id, card_id FROM expenses WHERE id = ? AND family_id = ? AND deleted_at IS NULL", [id, req.user.family_id]);
      if (!expense) return { error: "Uma ou mais compras selecionadas não foram encontradas.", status: 404 };
      if (req.user.role !== "admin") {
        const shared = await tx.get("SELECT expense_id FROM expense_shares WHERE expense_id = ? LIMIT 1", [id]);
        if (shared) {
          return { error: "Compras divididas não podem ser selecionadas em lote.", status: 403 };
        }
        if (expense.user_id !== null && expense.user_id !== req.user.id) {
          return { error: "Você só pode selecionar compras sem responsável ou que já sejam suas.", status: 403 };
        }
        if (!await tx.get("SELECT card_id FROM user_card_access WHERE user_id = ? AND card_id = ?", [req.user.id, expense.card_id])) {
          return { error: "Uma ou mais compras selecionadas não foram encontradas.", status: 404 };
        }
      }
    }
    const sharedIds = [];
    for (const id of ids) {
      const shared = await tx.get("SELECT expense_id FROM expense_shares WHERE expense_id = ? LIMIT 1", [id]);
      if (shared) sharedIds.push(id);
    }
    if (sharedIds.length && req.body.confirmSplitRemoval !== true) {
      return {
        error: "Algumas compras selecionadas estão divididas. Confirme para apagar as divisões e marcar tudo como seu; os valores das parcelas e o total da fatura não mudam.",
        status: 409,
        requiresSplitRemovalConfirmation: true,
        sharedIds
      };
    }
    for (const id of ids) {
      await tx.run("UPDATE expenses SET user_id = ? WHERE id = ? AND family_id = ?", [req.user.id, id, req.user.family_id]);
      await tx.run("DELETE FROM expense_shares WHERE expense_id = ?", [id]);
    }
    return { assigned: ids.length };
  });
  if (result.error) {
    return res.status(result.status).json({
      error: result.error,
      ...(result.requiresSplitRemovalConfirmation
        ? { requiresSplitRemovalConfirmation: true, sharedIds: result.sharedIds }
        : {})
    });
  }
  res.json(result);
});

app.post("/api/expenses/bulk-delete", requireAuth, async (req, res) => {
  if (!Array.isArray(req.body.ids) || req.body.ids.length === 0 || req.body.ids.some(id => typeof id !== "string" || !id.trim())) {
    return res.status(400).json({ error: "Selecione ao menos uma compra válida para excluir." });
  }
  const ids = [...new Set(req.body.ids.map(id => id.trim()))];
  const result = await db.transaction(async tx => {
    for (const id of ids) {
      const expense = await tx.get("SELECT id, user_id, card_id FROM expenses WHERE id = ? AND family_id = ? AND deleted_at IS NULL", [id, req.user.family_id]);
      if (!expense) return { error: "Uma ou mais compras selecionadas não foram encontradas.", status: 404 };
      if (req.user.role !== "admin") {
        if (expense.user_id !== req.user.id) {
          return { error: "Você só pode excluir suas próprias compras.", status: 403 };
        }
        if (!await tx.get("SELECT card_id FROM user_card_access WHERE user_id = ? AND card_id = ?", [req.user.id, expense.card_id])) {
          return { error: "Uma ou mais compras selecionadas não foram encontradas.", status: 404 };
        }
      }
    }
    const deletedAt = new Date().toISOString();
    for (const id of ids) {
      await tx.run(
        "UPDATE expenses SET deleted_at = ?, deleted_by = ? WHERE id = ? AND family_id = ? AND deleted_at IS NULL",
        [deletedAt, req.user.id, id, req.user.family_id]
      );
    }
    return { deleted: ids.length };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json(result);
});

app.delete("/api/expenses/:id", requireAuth, async (req, res) => {
  const expense = await db.get("SELECT * FROM expenses WHERE id = ? AND family_id = ? AND deleted_at IS NULL", [req.params.id, req.user.family_id]);
  if (!expense) return res.status(404).json({ error: "Compra não encontrada." });
  if (expense.user_id !== req.user.id && !await hasCardAccess(req.user, expense.card_id)) {
    return res.status(404).json({ error: "Compra não encontrada." });
  }
  if (req.user.role !== "admin" && expense.user_id !== req.user.id) {
    return res.status(403).json({ error: "Você só pode excluir suas próprias compras." });
  }
  const deletedAt = new Date().toISOString();
  const result = await db.run(
    "UPDATE expenses SET deleted_at = ?, deleted_by = ? WHERE id = ? AND family_id = ? AND deleted_at IS NULL",
    [deletedAt, req.user.id, req.params.id, req.user.family_id]
  );
  if (!result.changes) return res.status(404).json({ error: "Compra não encontrada." });
  res.json({ ok: true, deletedAt });
});

// Restaurar da lixeira: mesma regra de permissão da exclusão (admin qualquer
// compra da família; membro só as próprias). A compra volta exatamente como
// estava, com parcelas e divisões preservadas pelo soft delete.
const getDeletedExpenseForRestore = async (req, res) => {
  const expense = await db.get(
    "SELECT * FROM expenses WHERE id = ? AND family_id = ? AND deleted_at IS NOT NULL",
    [req.params.id, req.user.family_id]
  );
  if (!expense) {
    res.status(404).json({ error: "Compra excluída não encontrada." });
    return null;
  }
  if (req.user.role !== "admin" && expense.user_id !== req.user.id) {
    const visible = expense.user_id === req.user.id || await hasCardAccess(req.user, expense.card_id);
    res.status(visible ? 403 : 404).json({
      error: visible ? "Você só pode restaurar suas próprias compras." : "Compra excluída não encontrada."
    });
    return null;
  }
  return expense;
};

app.post("/api/expenses/:id/restore", requireAuth, async (req, res) => {
  const expense = await getDeletedExpenseForRestore(req, res);
  if (!expense) return;
  await db.run(
    "UPDATE expenses SET deleted_at = NULL, deleted_by = NULL WHERE id = ? AND family_id = ? AND deleted_at IS NOT NULL",
    [expense.id, req.user.family_id]
  );
  res.json(await getExpenseWithShares(db, expense.id, req.user));
});

app.post("/api/expenses/bulk-restore", requireAuth, async (req, res) => {
  if (!Array.isArray(req.body.ids) || req.body.ids.length === 0 || req.body.ids.some(id => typeof id !== "string" || !id.trim())) {
    return res.status(400).json({ error: "Selecione ao menos uma compra válida para restaurar." });
  }
  const ids = [...new Set(req.body.ids.map(id => id.trim()))];
  const result = await db.transaction(async tx => {
    for (const id of ids) {
      const expense = await tx.get(
        "SELECT id, user_id, card_id FROM expenses WHERE id = ? AND family_id = ? AND deleted_at IS NOT NULL",
        [id, req.user.family_id]
      );
      if (!expense) return { error: "Uma ou mais compras excluídas não foram encontradas.", status: 404 };
      if (req.user.role !== "admin") {
        if (expense.user_id !== req.user.id) {
          return { error: "Você só pode restaurar suas próprias compras.", status: 403 };
        }
        if (!await tx.get("SELECT card_id FROM user_card_access WHERE user_id = ? AND card_id = ?", [req.user.id, expense.card_id])) {
          return { error: "Uma ou mais compras excluídas não foram encontradas.", status: 404 };
        }
      }
    }
    for (const id of ids) {
      await tx.run(
        "UPDATE expenses SET deleted_at = NULL, deleted_by = NULL WHERE id = ? AND family_id = ? AND deleted_at IS NOT NULL",
        [id, req.user.family_id]
      );
    }
    return { restored: ids.length };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json(result);
});

// Exclusão definitiva só a partir da lixeira, com a mesma permissão.
app.delete("/api/expenses/:id/permanent", requireAuth, async (req, res) => {
  const expense = await getDeletedExpenseForRestore(req, res);
  if (!expense) return;
  await db.run("DELETE FROM expenses WHERE id = ? AND family_id = ? AND deleted_at IS NOT NULL", [expense.id, req.user.family_id]);
  res.json({ ok: true });
});

app.post("/api/categories", requireAuth, requireAdmin, async (req, res) => {
  const name = String(req.body.name || "").trim();
  if (!name) return res.status(400).json({ error: "Nome da categoria é obrigatório." });
  const id = crypto.randomUUID();
  try {
    await db.run("INSERT INTO categories (id, family_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)", [id, req.user.family_id, name, req.body.color || "#7059d8", new Date().toISOString()]);
  } catch (error) {
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") return res.status(409).json({ error: "Esta categoria já existe." });
    throw error;
  }
  res.status(201).json(await db.get("SELECT id, name, color FROM categories WHERE id = ?", [id]));
});

app.patch("/api/categories/:id", requireAuth, requireAdmin, async (req, res) => {
  const category = await db.get("SELECT * FROM categories WHERE id = ? AND family_id = ?", [req.params.id, req.user.family_id]);
  if (!category) return res.status(404).json({ error: "Categoria não encontrada." });
  await db.run("UPDATE categories SET name = ?, color = ? WHERE id = ?", [
    req.body.name?.trim() || category.name,
    req.body.color || category.color,
    category.id
  ]);
  res.json(await db.get("SELECT id, name, color FROM categories WHERE id = ?", [category.id]));
});

app.delete("/api/categories/:id", requireAuth, requireAdmin, async (req, res) => {
  const expenseUsage = await db.get("SELECT COUNT(*) AS count FROM expenses WHERE category_id = ? AND family_id = ?", [req.params.id, req.user.family_id]);
  const budgetUsage = await db.get("SELECT COUNT(*) AS count FROM budgets WHERE category_id = ? AND family_id = ?", [req.params.id, req.user.family_id]);
  if (expenseUsage.count > 0 || budgetUsage.count > 0) {
    return res.status(409).json({ error: "Não é possível excluir uma categoria em uso." });
  }
  const result = await db.run("DELETE FROM categories WHERE id = ? AND family_id = ?", [req.params.id, req.user.family_id]);
  if (!result.changes) return res.status(404).json({ error: "Categoria não encontrada." });
  res.json({ ok: true });
});

app.post("/api/budgets", requireAuth, requireAdmin, async (req, res) => {
  const month = String(req.body.month || "");
  const amount = Number(req.body.amount);
  if (!/^\d{4}-\d{2}$/.test(month) || !Number.isFinite(amount) || amount < 0) return res.status(400).json({ error: "Mês e limite são inválidos." });
  const id = crypto.randomUUID();
  await db.run(`
    INSERT INTO budgets (id, family_id, category_id, user_id, month, amount, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `, [id, req.user.family_id, req.body.categoryId || null, req.body.userId || null, month, amount, new Date().toISOString()]);
  res.status(201).json(await db.get('SELECT id, category_id AS "categoryId", user_id AS "userId", month, amount FROM budgets WHERE id = ?', [id]));
});

app.patch("/api/budgets/:id", requireAuth, requireAdmin, async (req, res) => {
  const budget = await db.get("SELECT * FROM budgets WHERE id = ? AND family_id = ?", [req.params.id, req.user.family_id]);
  if (!budget) return res.status(404).json({ error: "Orçamento não encontrado." });
  await db.run("UPDATE budgets SET month = ?, amount = ?, category_id = ?, user_id = ? WHERE id = ?", [
    req.body.month || budget.month,
    req.body.amount === undefined ? budget.amount : Number(req.body.amount),
    req.body.categoryId === undefined ? budget.category_id : req.body.categoryId || null,
    req.body.userId === undefined ? budget.user_id : req.body.userId || null,
    budget.id
  ]);
  res.json(await db.get('SELECT id, category_id AS "categoryId", user_id AS "userId", month, amount FROM budgets WHERE id = ?', [budget.id]));
});

app.delete("/api/budgets/:id", requireAuth, requireAdmin, async (req, res) => {
  const result = await db.run("DELETE FROM budgets WHERE id = ? AND family_id = ?", [req.params.id, req.user.family_id]);
  if (!result.changes) return res.status(404).json({ error: "Orçamento não encontrado." });
  res.json({ ok: true });
});

app.use((req, res) => {
  res.status(404).json({ error: "Não encontrado." });
});

app.use((error, req, res, next) => {
  console.error(error);
  res.status(500).json({ error: "Erro interno do servidor." });
});

export { app };

if (process.argv[1] === new URL(import.meta.url).pathname) {
  if (process.env.NODE_ENV === "production") {
    const familyCount = await db.get("SELECT COUNT(*) AS count FROM families");
    if (Number(familyCount?.count || 0) === 0) {
      throw new Error("Produção sem dados: configure BOOTSTRAP_ADMIN_EMAIL e BOOTSTRAP_ADMIN_PASSWORD.");
    }
  }
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => console.log(`Família Cartões rodando em http://localhost:${port}`));
}
