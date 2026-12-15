import { DatabaseSync } from "node:sqlite";
import pg from "pg";
import path from "node:path";
import { BACKUP_TABLES, BACKUP_TABLE_COLUMNS, DELETE_ORDER } from "./backup-tables.js";

if (!process.env.DATABASE_URL) {
  throw new Error("Configure DATABASE_URL com a URL do PostgreSQL gerenciado.");
}

// Garante o esquema no PostgreSQL de destino.
await import("../db.js");

const sqlitePath = process.env.DB_PATH || path.join(process.cwd(), "data", "familia.db");
const sqlite = new DatabaseSync(sqlitePath);
try {
  sqlite.exec("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT 'person'");
} catch {
  // A coluna já existe.
}

// Bancos SQLite antigos podem não ter todas as tabelas/colunas atuais
// (ex.: campos de parcela importada). O que faltar entra com valor padrão,
// sem perder o restante dos dados.
const sqliteTables = new Set(
  sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name)
);
const columnDefaults = {
  avatar: "person",
  amount_is_installment: false,
  installment_start_month: null,
  installment_start_number: 1
};
const readRows = table => {
  if (!sqliteTables.has(table)) return [];
  const existing = new Set(
    sqlite.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name)
  );
  const columns = BACKUP_TABLE_COLUMNS[table];
  const present = columns.filter(column => existing.has(column));
  return sqlite.prepare(`SELECT ${present.join(", ")} FROM ${table}`).all().map(row => {
    const complete = {};
    for (const column of columns) {
      complete[column] = column in row ? row[column] : columnDefaults[column] ?? null;
    }
    // SQLite guarda booleanos como 0/1; o PostgreSQL exige boolean.
    if ("amount_is_installment" in complete) {
      complete.amount_is_installment = Boolean(complete.amount_is_installment);
    }
    return complete;
  });
};

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false
});

const client = await pool.connect();
try {
  await client.query("BEGIN");
  for (const table of DELETE_ORDER) {
    await client.query(`DELETE FROM ${table}`);
  }
  // Mesma lista do backup: todas as tabelas de dados, sem sessões/tokens.
  for (const table of BACKUP_TABLES) {
    const columns = BACKUP_TABLE_COLUMNS[table];
    for (const row of readRows(table)) {
      const values = columns.map(column => row[column]);
      const placeholders = columns.map((_, index) => `$${index + 1}`).join(", ");
      await client.query(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders})`, values);
    }
  }
  await client.query("COMMIT");
  console.log("Migração concluída para PostgreSQL. Sessões antigas não foram migradas; todos precisam entrar de novo.");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
  await pool.end();
  sqlite.close();
}
