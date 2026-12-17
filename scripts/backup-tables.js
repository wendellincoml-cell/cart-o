// Tabelas de dados incluídas no backup, na ordem de inserção (respeitando as
// chaves estrangeiras). Sessões, tokens de recuperação e chaves de
// idempotência ficam fora de propósito: são credenciais/estado transitório e
// não devem viajar em arquivo de backup. Após restaurar, todos fazem login
// de novo e links antigos de recuperação deixam de valer.
export const BACKUP_TABLE_COLUMNS = {
  families: ["id", "name", "created_at"],
  users: ["id", "family_id", "name", "email", "password_hash", "role", "color", "avatar", "created_at"],
  family_invitations: ["code", "family_id", "role", "created_by", "expires_at", "used_by", "used_at", "created_at"],
  cards: ["id", "family_id", "name", "digits", "limit_amount", "closing_day", "due_day", "created_at"],
  categories: ["id", "family_id", "name", "color", "created_at"],
  user_card_access: ["user_id", "card_id"],
  expenses: [
    "id", "family_id", "description", "amount", "purchase_date", "user_id", "card_id",
    "category_id", "installments", "amount_is_installment", "installment_start_month",
    "installment_start_number", "status", "created_at", "deleted_at", "deleted_by"
  ],
  expense_shares: ["expense_id", "user_id", "amount"],
  budgets: ["id", "family_id", "category_id", "user_id", "month", "amount", "created_at"],
  invoice_payments: ["id", "family_id", "card_id", "invoice_month", "paid_amount_cents", "paid_at", "paid_by"]
};

export const BACKUP_TABLES = Object.keys(BACKUP_TABLE_COLUMNS);

// Tabelas transitórias: nunca entram no backup, mas são limpas no restore
// para não sobrarem sessões/tokens apontando para usuários restaurados.
export const TRANSIENT_TABLES = ["sessions", "password_reset_tokens", "idempotency_keys"];

// Ordem de exclusão (filhos antes dos pais).
export const DELETE_ORDER = [
  "expense_shares",
  "invoice_payments",
  "budgets",
  "expenses",
  "user_card_access",
  "categories",
  "cards",
  "family_invitations",
  "password_reset_tokens",
  "sessions",
  "idempotency_keys",
  "users",
  "families"
];

// Valida a estrutura de um backup antes de apagar qualquer coisa. Retorna a
// lista de tabelas de dados ausentes (backups antigos incompletos) e lança
// erro para tabelas/colunas desconhecidas, evitando SQL montado a partir de
// um arquivo adulterado.
export const validateBackup = backup => {
  if (!backup || typeof backup !== "object" || !backup.tables || typeof backup.tables !== "object") {
    throw new Error("Arquivo de backup inválido: campo \"tables\" ausente.");
  }
  for (const [table, rows] of Object.entries(backup.tables)) {
    if (TRANSIENT_TABLES.includes(table)) continue; // backups antigos: ignoradas
    const columns = BACKUP_TABLE_COLUMNS[table];
    if (!columns) throw new Error(`Arquivo de backup inválido: tabela desconhecida "${table}".`);
    if (!Array.isArray(rows)) throw new Error(`Arquivo de backup inválido: "${table}" não é uma lista.`);
    for (const row of rows) {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        throw new Error(`Arquivo de backup inválido: registro malformado em "${table}".`);
      }
      for (const column of Object.keys(row)) {
        if (!columns.includes(column)) {
          throw new Error(`Arquivo de backup inválido: coluna desconhecida "${table}.${column}".`);
        }
      }
    }
  }
  return BACKUP_TABLES.filter(table => !Array.isArray(backup.tables[table]));
};
