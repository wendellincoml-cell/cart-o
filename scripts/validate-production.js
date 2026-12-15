import { pathToFileURL } from "node:url";

export const validateProductionEnv = (env = process.env) => {
  if (env.NODE_ENV !== "production") return;

  if (env.SEED_DEMO_DATA === "true") {
    throw new Error(
      "SEED_DEMO_DATA=true é proibido em produção: os usuários demonstrativos " +
      "não podem existir no ambiente real. Defina SEED_DEMO_DATA=false."
    );
  }

  const required = ["APP_URL", "DATABASE_URL"];
  const missing = required.filter(name => !env[name]?.trim());
  if (missing.length) {
    throw new Error(`Configuração de produção incompleta: ${missing.join(", ")}`);
  }

  let databaseUrl;
  try {
    databaseUrl = new URL(env.DATABASE_URL);
  } catch {
    throw new Error("DATABASE_URL inválida: não foi possível interpretar a URL.");
  }
  if (databaseUrl.protocol !== "postgresql:" && databaseUrl.protocol !== "postgres:") {
    throw new Error("DATABASE_URL deve começar com postgresql:// ou postgres://.");
  }
  if (["base", "host", "localhost", "usuario", "senha"].includes(databaseUrl.hostname)) {
    throw new Error("DATABASE_URL ainda contém valores de exemplo; use a Internal Database URL fornecida pelo Render.");
  }

  let appUrl;
  try {
    appUrl = new URL(env.APP_URL);
  } catch {
    throw new Error("APP_URL inválida: não foi possível interpretar a URL.");
  }
  if (appUrl.protocol !== "https:" && env.ALLOW_HTTP !== "true") {
    throw new Error("APP_URL deve usar HTTPS em produção.");
  }

  if (env.RESEND_API_KEY && !(env.RESEND_FROM || env.SMTP_FROM)) {
    throw new Error("RESEND_API_KEY configurada sem remetente: defina RESEND_FROM com um remetente verificado.");
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  validateProductionEnv();
  if (process.env.NODE_ENV === "production") {
    console.log("Configuração de produção validada.");
  }
}
