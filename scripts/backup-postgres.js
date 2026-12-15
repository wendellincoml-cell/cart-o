import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { BACKUP_TABLES, BACKUP_TABLE_COLUMNS } from "./backup-tables.js";

if (!process.env.DATABASE_URL) {
  throw new Error("Configure DATABASE_URL antes de executar o backup.");
}

const backupDir = path.join(process.cwd(), "backups");
fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false
});

// Todas as tabelas de dados; sessões, tokens de recuperação e chaves de
// idempotência ficam fora (ver scripts/backup-tables.js). O arquivo contém
// hashes de senha: guarde uma cópia criptografada fora da plataforma.
const backup = { createdAt: new Date().toISOString(), version: 2, tables: {} };

try {
  for (const table of BACKUP_TABLES) {
    const columns = BACKUP_TABLE_COLUMNS[table].join(", ");
    const result = await pool.query(`SELECT ${columns} FROM ${table}`);
    backup.tables[table] = result.rows;
  }
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(backupDir, `familia-cartoes-${timestamp}.json`);
  fs.writeFileSync(file, JSON.stringify(backup, null, 2), { mode: 0o600 });
  const counts = BACKUP_TABLES.map(table => `${table}: ${backup.tables[table].length}`).join(", ");
  console.log(`Backup criado em ${file} (${counts})`);
} finally {
  await pool.end();
}
