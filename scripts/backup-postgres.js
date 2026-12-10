import fs from "node:fs";
import path from "node:path";
import pg from "pg";

if (!process.env.DATABASE_URL) {
  throw new Error("Configure DATABASE_URL antes de executar o backup.");
}

const backupDir = path.join(process.cwd(), "backups");
fs.mkdirSync(backupDir, { recursive: true });

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false
});

const tables = ["families", "users", "sessions", "password_reset_tokens", "family_invitations", "cards", "categories", "expenses", "budgets"];
const backup = { createdAt: new Date().toISOString(), tables: {} };

try {
  for (const table of tables) {
    const result = await pool.query(`SELECT * FROM ${table}`);
    backup.tables[table] = result.rows;
  }
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(backupDir, `familia-cartoes-${timestamp}.json`);
  fs.writeFileSync(file, JSON.stringify(backup, null, 2));
  console.log(`Backup criado em ${file}`);
} finally {
  await pool.end();
}
