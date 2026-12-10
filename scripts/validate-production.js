if (process.env.NODE_ENV !== "production") {
  process.exit(0);
}

const required = ["APP_URL", "DATABASE_URL"];
const missing = required.filter(name => !process.env[name]?.trim());

if (missing.length) {
  throw new Error(`Configuração de produção incompleta: ${missing.join(", ")}`);
}

try {
  const databaseUrl = new URL(process.env.DATABASE_URL);
  if (databaseUrl.protocol !== "postgresql:" && databaseUrl.protocol !== "postgres:") {
    throw new Error("DATABASE_URL deve começar com postgresql:// ou postgres://.");
  }
  if (["base", "host", "localhost", "usuario", "senha"].includes(databaseUrl.hostname)) {
    throw new Error("DATABASE_URL ainda contém valores de exemplo; use a Internal Database URL fornecida pelo Render.");
  }
} catch (error) {
  throw new Error(`DATABASE_URL inválida: ${error.message}`);
}

try {
  const url = new URL(process.env.APP_URL);
  if (url.protocol !== "https:" && process.env.ALLOW_HTTP !== "true") {
    throw new Error("APP_URL deve usar HTTPS em produção.");
  }
} catch (error) {
  throw new Error(`APP_URL inválida: ${error.message}`);
}

console.log("Configuração de produção validada.");
