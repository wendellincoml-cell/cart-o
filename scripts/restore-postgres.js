import fs from "node:fs";
import pg from "pg";
import {
  BACKUP_TABLES,
  BACKUP_TABLE_COLUMNS,
  DELETE_ORDER,
  validateBackup
} from "./backup-tables.js";

const args = process.argv.slice(2);
const allowIncomplete = args.includes("--allow-incomplete-backup");
const file = args.find(arg => !arg.startsWith("--"));
if (!file) throw new Error("Informe o arquivo JSON: npm run restore:postgres -- arquivo.json");
if (!process.env.DATABASE_URL) throw new Error("Configure DATABASE_URL antes de restaurar.");
if (!fs.existsSync(file)) throw new Error("Arquivo de backup não encontrado.");

const backup = JSON.parse(fs.readFileSync(file, "utf8"));
const missingTables = validateBackup(backup);
if (missingTables.length && !allowIncomplete) {
  throw new Error(
    `Backup incompleto: faltam as tabelas ${missingTables.join(", ")}. ` +
    "Restaurar assim apagaria esses dados. Se for intencional (backup antigo), " +
    "repita com --allow-incomplete-backup."
  );
}
if (missingTables.length) {
  console.warn(`Aviso: restaurando backup incompleto, sem ${missingTables.join(", ")}.`);
}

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
  for (const table of BACKUP_TABLES) {
    const rows = backup.tables?.[table] || [];
    const allowedColumns = BACKUP_TABLE_COLUMNS[table];
    for (const row of rows) {
      const columns = allowedColumns.filter(column => column in row);
      const values = columns.map(column => row[column]);
      const placeholders = columns.map((_, index) => `$${index + 1}`).join(", ");
      await client.query(
        `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders})`,
        values
      );
    }
  }
  await client.query("COMMIT");
  console.log("Restauração concluída. Sessões e links de recuperação antigos foram invalidados; todos precisam entrar de novo.");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
  await pool.end();
}
