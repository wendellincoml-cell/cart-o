import nodemailer from "nodemailer";

// Envia o e-mail de recuperação. Ordem de preferência:
// 1. Resend (API HTTPS — funciona em serviços que bloqueiam SMTP, como o
//    plano free do Render), quando RESEND_API_KEY está configurada;
// 2. SMTP tradicional, quando SMTP_HOST está configurado;
// 3. em desenvolvimento, apenas registra o link no console.
// Em produção sem nenhum provedor, retorna delivered:false para o chamador
// descartar o token em vez de fingir que o e-mail foi enviado.
export const sendPasswordResetEmail = async ({
  email,
  token,
  env = process.env,
  fetchImpl = globalThis.fetch,
  createTransport = nodemailer.createTransport
}) => {
  const appUrl = (env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
  const resetUrl = `${appUrl}?reset=${encodeURIComponent(token)}`;
  const subject = "Recuperação de senha - Família Cartões";
  const text = `Use este link para definir uma nova senha: ${resetUrl}\n\nO link expira em 1 hora.`;

  if (env.RESEND_API_KEY) {
    const from = env.RESEND_FROM || env.SMTP_FROM;
    if (!from) {
      throw new Error("Configure RESEND_FROM (remetente verificado) junto com RESEND_API_KEY.");
    }
    const response = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ from, to: [email], subject, text })
    });
    if (!response.ok) {
      throw new Error(`Falha ao enviar e-mail de recuperação via Resend (HTTP ${response.status}).`);
    }
    return { delivered: true, channel: "resend" };
  }

  if (env.SMTP_HOST) {
    const transporter = createTransport({
      host: env.SMTP_HOST,
      port: Number(env.SMTP_PORT || 587),
      secure: env.SMTP_SECURE === "true",
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined
    });
    await transporter.sendMail({
      from: env.SMTP_FROM || env.SMTP_USER,
      to: email,
      subject,
      text
    });
    return { delivered: true, channel: "smtp" };
  }

  if (env.NODE_ENV !== "production") {
    console.log(`Link de recuperação: ${resetUrl}`);
    return { delivered: true, channel: "console" };
  }

  return { delivered: false, channel: "none" };
};
