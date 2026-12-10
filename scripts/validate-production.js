if (process.env.NODE_ENV !== "production") {
  process.exit(0);
}

const required = ["APP_URL", "DATABASE_URL"];
const missing = required.filter(name => !process.env[name]?.trim());

if (missing.length) {
  throw new Error(`Configuração de produção incompleta: ${missing.join(", ")}`);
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
