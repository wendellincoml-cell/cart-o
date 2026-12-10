import fs from "node:fs";
import pg from "pg";

const file = process.argv[2];
if (!file) throw new Error("Informe o arquivo JSON: npm run restore:postgres -- arquivo.json");
if (!process.env.DATABASE_URL) throw new Error("Configure DATABASE_URL antes de restaurar.");
if (!fs.existsSync(file)) throw new Error("Arquivo de backup não encontrado.");

const backup = JSON.parse(fs.readFileSync(file, "utf8"));
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false
});

const client = await pool.connect();
try {
  await client.query("BEGIN");
  for (const table of ["expenses", "budgets", "categories", "cards", "family_invitations", "password_reset_tokens", "sessions", "users", "families"]) {
    await client.query(`DELETE FROM ${table}`);
  }
  for (const table of ["families", "users", "sessions", "password_reset_tokens", "family_invitations", "cards", "categories", "expenses", "budgets"]) {
    const rows = backup.tables?.[table] || [];
    for (const row of rows) {
      const columns = Object.keys(row);
      const values = columns.map(column => row[column]);
      const placeholders = columns.map((_, index) => `$${index + 1}`).join(", ");
      await client.query(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders})`, values);
    }
  }
  await client.query("COMMIT");
  console.log("Restauração concluída.");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
  await pool.end();
}
