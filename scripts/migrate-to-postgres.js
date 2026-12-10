import { DatabaseSync } from "node:sqlite";
import pg from "pg";
import path from "node:path";

if (!process.env.DATABASE_URL) {
  throw new Error("Configure DATABASE_URL com a URL do PostgreSQL gerenciado.");
}

await import("../db.js");

const sqlitePath = process.env.DB_PATH || path.join(process.cwd(), "data", "familia.db");
const sqlite = new DatabaseSync(sqlitePath);
try {
  sqlite.exec("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT 'person'");
} catch {
  // A coluna já existe.
}
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false
});

const columns = {
  families: ["id", "name", "created_at"],
  users: ["id", "family_id", "name", "email", "password_hash", "role", "color", "avatar", "created_at"],
  sessions: ["id", "user_id", "expires_at"],
  password_reset_tokens: ["token", "user_id", "expires_at"],
  cards: ["id", "family_id", "name", "digits", "limit_amount", "closing_day", "due_day", "created_at"],
  categories: ["id", "family_id", "name", "color", "created_at"],
  expenses: ["id", "family_id", "description", "amount", "purchase_date", "user_id", "card_id", "category_id", "installments", "status", "created_at"],
  budgets: ["id", "family_id", "category_id", "user_id", "month", "amount", "created_at"]
  ,
  family_invitations: ["code", "family_id", "role", "created_by", "expires_at", "used_by", "used_at", "created_at"]
};

const client = await pool.connect();
try {
  await client.query("BEGIN");
  for (const table of ["expenses", "budgets", "categories", "cards", "family_invitations", "password_reset_tokens", "sessions", "users", "families"]) {
    await client.query(`DELETE FROM ${table}`);
  }
  for (const table of ["families", "users", "sessions", "password_reset_tokens", "family_invitations", "cards", "categories", "expenses", "budgets"]) {
    const names = columns[table];
    const rows = sqlite.prepare(`SELECT ${names.join(", ")} FROM ${table}`).all();
    for (const row of rows) {
      const values = names.map(name => row[name]);
      const placeholders = names.map((_, index) => `$${index + 1}`).join(", ");
      await client.query(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${placeholders})`, values);
    }
  }
  await client.query("COMMIT");
  console.log("Migração concluída para PostgreSQL.");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
  await pool.end();
  sqlite.close();
}
