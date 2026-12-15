import crypto from "node:crypto";

// Tokens de sessão, recuperação e convite nunca são gravados em texto puro:
// o banco guarda apenas o SHA-256 e o valor original só existe no cookie/link.
export const hashToken = token =>
  crypto.createHash("sha256").update(String(token)).digest("hex");

export const createOpaqueToken = (bytes = 32) =>
  crypto.randomBytes(bytes).toString("base64url");

// Limitador de tentativas em memória, por janela fixa. Suficiente para o
// serviço de instância única; os contadores zeram a cada deploy.
export const createRateLimiter = ({ windowMs, max }) => {
  const attempts = new Map();

  const current = (key, now) => {
    const attempt = attempts.get(key);
    if (!attempt || attempt.startedAt + windowMs <= now) {
      attempts.delete(key);
      return undefined;
    }
    return attempt;
  };

  return {
    isLimited(key, now = Date.now()) {
      return (current(key, now)?.count || 0) >= max;
    },
    record(key, now = Date.now()) {
      const attempt = current(key, now);
      attempts.set(key, {
        count: (attempt?.count || 0) + 1,
        startedAt: attempt?.startedAt || now
      });
    },
    clear(key) {
      attempts.delete(key);
    },
    cleanup(now = Date.now()) {
      for (const key of attempts.keys()) current(key, now);
    }
  };
};
