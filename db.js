import { DatabaseSync } from "node:sqlite";
import bcrypt from "bcryptjs";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const usingPostgres = Boolean(process.env.DATABASE_URL);

const convertPlaceholders = sql => {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
};

let adapter;

if (usingPostgres) {
  const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false
  });
  adapter = {
    async exec(sql) {
      await pool.query(sql);
    },
    async get(sql, params = []) {
      const result = await pool.query(convertPlaceholders(sql), params);
      return result.rows[0] || undefined;
    },
    async all(sql, params = []) {
      const result = await pool.query(convertPlaceholders(sql), params);
      return result.rows;
    },
    async run(sql, params = []) {
      const result = await pool.query(convertPlaceholders(sql), params);
      return { changes: result.rowCount || 0 };
    },
    async transaction(callback) {
      const client = await pool.connect();
      const transaction = {
        async exec(sql) { await client.query(sql); },
        async get(sql, params = []) {
          const result = await client.query(convertPlaceholders(sql), params);
          return result.rows[0] || undefined;
        },
        async all(sql, params = []) {
          const result = await client.query(convertPlaceholders(sql), params);
          return result.rows;
        },
        async run(sql, params = []) {
          const result = await client.query(convertPlaceholders(sql), params);
          return { changes: result.rowCount || 0 };
        }
      };
      try {
        await client.query("BEGIN");
        const result = await callback(transaction);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }
  };
} else {
  const dataDir = path.join(process.cwd(), "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const sqlite = new DatabaseSync(process.env.DB_PATH || path.join(dataDir, "familia.db"));
  sqlite.exec("PRAGMA foreign_keys = ON");
  const sqliteAdapter = {
    async exec(sql) { sqlite.exec(sql); },
    async get(sql, params = []) { return sqlite.prepare(sql).get(...params); },
    async all(sql, params = []) { return sqlite.prepare(sql).all(...params); },
    async run(sql, params = []) { return sqlite.prepare(sql).run(...params); }
  };
  let transactionQueue = Promise.resolve();
  adapter = {
    ...sqliteAdapter,
    async transaction(callback) {
      const previous = transactionQueue;
      let release;
      transactionQueue = new Promise(resolve => { release = resolve; });
      await previous;
      let transactionStarted = false;
      try {
        sqlite.exec("BEGIN IMMEDIATE");
        transactionStarted = true;
        const result = await callback(sqliteAdapter);
        sqlite.exec("COMMIT");
        transactionStarted = false;
        return result;
      } catch (error) {
        if (transactionStarted) sqlite.exec("ROLLBACK");
        throw error;
      } finally {
        release();
      }
    }
  };
}

export const db = adapter;
export const databaseType = usingPostgres ? "postgresql" : "sqlite";

await db.exec(`
  CREATE TABLE IF NOT EXISTS families (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    color TEXT NOT NULL DEFAULT '#7059d8',
    avatar TEXT NOT NULL DEFAULT 'person',
    created_at TEXT NOT NULL,
    FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS password_reset_tokens (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS family_invitations (
    id TEXT,
    code TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    created_by TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_by TEXT,
    used_at TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id),
    FOREIGN KEY (used_by) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS cards (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    name TEXT NOT NULL,
    digits TEXT NOT NULL,
    limit_amount DOUBLE PRECISION,
    closing_day INTEGER,
    due_day INTEGER,
    created_at TEXT NOT NULL,
    FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS invoice_payments (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    card_id TEXT NOT NULL,
    invoice_month TEXT NOT NULL,
    paid_amount_cents BIGINT NOT NULL CHECK (paid_amount_cents > 0),
    paid_at TEXT NOT NULL,
    paid_by TEXT,
    UNIQUE (card_id, invoice_month),
    FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY (card_id) REFERENCES cards(id),
    FOREIGN KEY (paid_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS user_card_access (
    user_id TEXT NOT NULL,
    card_id TEXT NOT NULL,
    PRIMARY KEY (user_id, card_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (card_id) REFERENCES cards(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#7059d8',
    created_at TEXT NOT NULL,
    UNIQUE(family_id, name),
    FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS expenses (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    description TEXT NOT NULL,
    amount DOUBLE PRECISION NOT NULL,
    purchase_date TEXT NOT NULL,
    user_id TEXT,
    card_id TEXT NOT NULL,
    category_id TEXT,
    installments INTEGER NOT NULL DEFAULT 1,
    amount_is_installment BOOLEAN NOT NULL DEFAULT FALSE,
    installment_start_month TEXT,
    installment_start_number INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'planned',
    created_at TEXT NOT NULL,
    deleted_at TEXT,
    deleted_by TEXT,
    FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (card_id) REFERENCES cards(id),
    FOREIGN KEY (category_id) REFERENCES categories(id)
  );

  CREATE TABLE IF NOT EXISTS idempotency_keys (
    user_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    operation TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    response_status INTEGER,
    response_body TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, idempotency_key, operation),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS expense_shares (
    expense_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    amount DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (expense_id, user_id),
    FOREIGN KEY (expense_id) REFERENCES expenses(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS budgets (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    category_id TEXT,
    user_id TEXT,
    month TEXT NOT NULL,
    amount DOUBLE PRECISION NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE,
    FOREIGN KEY (category_id) REFERENCES categories(id),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );
`);

if (usingPostgres) {
  await db.exec("ALTER TABLE expenses ADD COLUMN IF NOT EXISTS amount_is_installment BOOLEAN NOT NULL DEFAULT FALSE");
  await db.exec("ALTER TABLE expenses ADD COLUMN IF NOT EXISTS installment_start_month TEXT");
  await db.exec("ALTER TABLE expenses ADD COLUMN IF NOT EXISTS installment_start_number INTEGER NOT NULL DEFAULT 1");
  await db.exec("ALTER TABLE expenses ADD COLUMN IF NOT EXISTS deleted_at TEXT");
  await db.exec("ALTER TABLE expenses ADD COLUMN IF NOT EXISTS deleted_by TEXT");
  const expenseUserColumn = await db.get(`
    SELECT is_nullable FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'expenses' AND column_name = 'user_id'
  `);
  if (expenseUserColumn?.is_nullable === "NO") {
    await db.exec("ALTER TABLE expenses ALTER COLUMN user_id DROP NOT NULL");
  }
} else {
  const expenseColumns = await db.all("PRAGMA table_info(expenses)");
  if (expenseColumns.find(column => column.name === "user_id")?.notnull) {
    await db.transaction(async tx => {
      await tx.exec(`
        CREATE TABLE expenses_new (
          id TEXT PRIMARY KEY,
          family_id TEXT NOT NULL,
          description TEXT NOT NULL,
          amount DOUBLE PRECISION NOT NULL,
          purchase_date TEXT NOT NULL,
          user_id TEXT,
          card_id TEXT NOT NULL,
          category_id TEXT,
          installments INTEGER NOT NULL DEFAULT 1,
          amount_is_installment BOOLEAN NOT NULL DEFAULT FALSE,
          installment_start_month TEXT,
          installment_start_number INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'planned',
          created_at TEXT NOT NULL,
          FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users(id),
          FOREIGN KEY (card_id) REFERENCES cards(id),
          FOREIGN KEY (category_id) REFERENCES categories(id)
        )
      `);
      await tx.exec(`
        INSERT INTO expenses_new (id, family_id, description, amount, purchase_date, user_id, card_id, category_id, installments, status, created_at)
        SELECT id, family_id, description, amount, purchase_date, user_id, card_id, category_id, installments, status, created_at
        FROM expenses
      `);
      await tx.exec("DROP TABLE expenses");
      await tx.exec("ALTER TABLE expenses_new RENAME TO expenses");
    });
  }
  const migratedExpenseColumns = await db.all("PRAGMA table_info(expenses)");
  if (!migratedExpenseColumns.some(column => column.name === "amount_is_installment")) {
    await db.exec("ALTER TABLE expenses ADD COLUMN amount_is_installment BOOLEAN NOT NULL DEFAULT FALSE");
  }
  if (!migratedExpenseColumns.some(column => column.name === "installment_start_month")) {
    await db.exec("ALTER TABLE expenses ADD COLUMN installment_start_month TEXT");
  }
  if (!migratedExpenseColumns.some(column => column.name === "installment_start_number")) {
    await db.exec("ALTER TABLE expenses ADD COLUMN installment_start_number INTEGER NOT NULL DEFAULT 1");
  }
  if (!migratedExpenseColumns.some(column => column.name === "deleted_at")) {
    await db.exec("ALTER TABLE expenses ADD COLUMN deleted_at TEXT");
  }
  if (!migratedExpenseColumns.some(column => column.name === "deleted_by")) {
    await db.exec("ALTER TABLE expenses ADD COLUMN deleted_by TEXT");
  }
}

try {
  await db.exec("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT 'person'");
} catch {
  // A coluna já existe em bancos iniciados após esta atualização.
}

try {
  await db.exec("ALTER TABLE family_invitations ADD COLUMN id TEXT");
} catch {
  // A coluna já existe em bancos iniciados após esta atualização.
}
// Convites antigos ganham um identificador revogável sem expor o código:
// o id é derivado do hash já guardado e só é listado para administradores.
await db.run("UPDATE family_invitations SET id = code WHERE id IS NULL");
try {
  await db.exec("CREATE UNIQUE INDEX IF NOT EXISTS family_invitations_id_idx ON family_invitations(id)");
} catch {
  // Índice já existe ou o banco não permite criá-lo agora; a revogação
  // continua funcionando pela busca por id + família.
}

const familyCount = await db.get("SELECT COUNT(*) AS count FROM families");

if (Number(familyCount?.count || 0) === 0 && process.env.BOOTSTRAP_ADMIN_EMAIL && process.env.BOOTSTRAP_ADMIN_PASSWORD) {
  const now = new Date().toISOString();
  await db.run("INSERT INTO families (id, name, created_at) VALUES (?, ?, ?)", [
    "family-primary",
    process.env.BOOTSTRAP_FAMILY_NAME || "Família",
    now
  ]);
  await db.run(`
    INSERT INTO users (id, family_id, name, email, password_hash, role, color, avatar, created_at)
    VALUES (?, 'family-primary', ?, ?, ?, 'admin', '#7059d8', 'person', ?)
  `, [
    "user-admin",
    process.env.BOOTSTRAP_ADMIN_NAME || "Administrador",
    process.env.BOOTSTRAP_ADMIN_EMAIL.trim().toLowerCase(),
    await bcrypt.hash(process.env.BOOTSTRAP_ADMIN_PASSWORD, 12),
    now
  ]);
  await db.run("INSERT INTO categories (id, family_id, name, color, created_at) VALUES (?, 'family-primary', ?, ?, ?)", [
    "category-geral",
    "Geral",
    "#7059d8",
    now
  ]);
}

if (Number(familyCount?.count || 0) === 0 && process.env.SEED_DEMO_DATA === "true" && process.env.NODE_ENV !== "production") {
  const now = new Date().toISOString();
  await db.run("INSERT INTO families (id, name, created_at) VALUES (?, ?, ?)", ["family-demo", "Família", now]);
  if (!process.env.SEED_DEMO_PASSWORD) {
    throw new Error("Defina SEED_DEMO_PASSWORD para ativar os dados demonstrativos locais.");
  }
  const passwordHash = await bcrypt.hash(process.env.SEED_DEMO_PASSWORD, 12);
  const users = [
    ["user-voce", "Você", "voce@familia.com", "#7059d8", "woman", "admin"],
    ["user-ana", "Ana", "ana@familia.com", "#ee7c55", "girl", "member"],
    ["user-carlos", "Carlos", "carlos@familia.com", "#4a9d91", "man", "member"]
  ];
  for (const [id, name, email, color, avatar, role] of users) {
    await db.run(`
      INSERT INTO users (id, family_id, name, email, password_hash, role, color, avatar, created_at)
      VALUES (?, 'family-demo', ?, ?, ?, ?, ?, ?, ?)
    `, [id, name, email, passwordHash, role, color, avatar, now]);
  }
  const cards = [
    ["card-nubank", "Nubank", "4821", null, null, null],
    ["card-mercado", "Mercado Pago", "9034", null, null, null]
  ];
  for (const [id, name, digits, limitAmount, closingDay, dueDay] of cards) {
    await db.run(`
      INSERT INTO cards (id, family_id, name, digits, limit_amount, closing_day, due_day, created_at)
      VALUES (?, 'family-demo', ?, ?, ?, ?, ?, ?)
    `, [id, name, digits, limitAmount, closingDay, dueDay, now]);
  }
  const categories = [
    ["category-alimentacao", "Alimentação", "#ee7c55"],
    ["category-lazer", "Lazer", "#7059d8"],
    ["category-saude", "Saúde", "#4a9d91"],
    ["category-outros", "Outros", "#77766f"]
  ];
  for (const [id, name, color] of categories) {
    await db.run("INSERT INTO categories (id, family_id, name, color, created_at) VALUES (?, 'family-demo', ?, ?, ?)", [id, name, color, now]);
  }
  const expenses = [
    ["expense-1", "Supermercado Bom Dia", 284.90, "2026-11-17", "user-voce", "card-nubank", "category-alimentacao", 1],
    ["expense-2", "Academia", 149.90, "2026-11-15", "user-ana", "card-nubank", "category-saude", 1],
    ["expense-3", "Notebook", 4200, "2026-11-10", "user-carlos", "card-mercado", "category-outros", 12],
    ["expense-4", "Restaurante", 186.40, "2026-11-08", "user-voce", "card-nubank", "category-alimentacao", 1]
  ];
  for (const [id, description, amount, date, userId, cardId, categoryId, installments] of expenses) {
    await db.run(`
      INSERT INTO expenses (id, family_id, description, amount, purchase_date, user_id, card_id, category_id, installments, status, created_at)
      VALUES (?, 'family-demo', ?, ?, ?, ?, ?, ?, ?, 'planned', ?)
    `, [id, description, amount, date, userId, cardId, categoryId, installments, now]);
  }
}
