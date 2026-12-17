// Leitura de fatura (PDF/CSV) feita no navegador.
//
// Regra do Wendel (2026-12-17): valores negativos (pagamento da fatura
// anterior, créditos/estornos) NÃO entram na soma dos lançamentos. A prévia
// mostra compras, créditos/pagamentos separados e concilia com o total da
// fatura lido do documento: débitos selecionados − créditos + encargos
// (+ saldo anterior − pagamentos, quando lidos) = total da fatura.

const AMOUNT_PATTERN =
  /\(\s*\d{1,3}(?:\.\d{3})*,\d{2}\s*\)|(?:-\s*)?(?:R\$\s*)?-?\s*\d{1,3}(?:\.\d{3})*,\d{2}(?:\s*-|\s+CR\b|\s+C\b)?|-?\d+\.\d{2}/gi;

function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// Aceita os formatos de sinal usados nas faturas: -1.234,56 / - 1.234,56 /
// -R$ 1.234,56 / R$ -1.234,56 / 1.234,56- / (1.234,56) / 1.234,56 CR / 1.234,56 C
export function parseAmount(value) {
  const raw = String(value || "").trim();
  if (!raw) return 0;
  const negative =
    /^\(.*\)$/.test(raw.replace(/^R\$\s*/i, "")) ||
    /-\s*(?:R\$\s*)?[\d.,]/.test(raw) ||
    /[\d.,]\s*-$/.test(raw) ||
    /\d\s*(?:CR|C)$/i.test(raw);
  let text = raw.replace(/[^\d,.]/g, "");
  if (text.includes(",")) text = text.replace(/\./g, "").replace(",", ".");
  const amount = Number(text);
  if (!Number.isFinite(amount)) return 0;
  return negative ? -amount : amount;
}

function amountTokens(line) {
  return [...String(line).matchAll(AMOUNT_PATTERN)].map(match => ({
    text: match[0],
    index: match.index,
    value: parseAmount(match[0])
  }));
}

function normalizeDate(value, defaultMonth) {
  const text = String(value || "").trim();
  const br = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (br) return `${br[3].length === 2 ? `20${br[3]}` : br[3]}-${br[2].padStart(2, "0")}-${br[1].padStart(2, "0")}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const short = text.match(/^(\d{1,2})[./-](\d{1,2})$/);
  if (short && defaultMonth) {
    // Fatura Itaú/Magalu usa DD/MM; o ano vem do mês da fatura, voltando um
    // ano quando o mês do lançamento é maior que o mês da fatura (ex.: compra
    // de novembro na fatura de janeiro).
    const [billYear, billMonth] = defaultMonth.split("-").map(Number);
    const month = Number(short[2]);
    const year = month > billMonth ? billYear - 1 : billYear;
    return `${year}-${short[2].padStart(2, "0")}-${short[1].padStart(2, "0")}`;
  }
  return `${defaultMonth}-01`;
}

function parseInstallmentDetails(value) {
  const match = String(value || "").match(/(\d+)\s*(?:\/|de)\s*(\d+)/i);
  const number = match ? Number(match[1]) : 1;
  const count = match ? Number(match[2]) : 1;
  return number > 0 && count >= number ? { number, count } : { number: 1, count: 1 };
}

const PAYMENT_PATTERN = /\bpagamentos?\b/;
const INFO_PATTERN =
  /saldo anterior|total da fatura|total desta fatura|total a pagar|pagamento minimo|pagamento efetuado em|limite|total dos pagamentos|total dos lancamentos|lancamentos atuais|lancamentos no cartao|vencimento|proximo fechamento|parcelas futuras|proximas faturas|fatura anterior|principal \(r\$|nome do pagador|nome do beneficiario|valor do documento/;
const CREDIT_PATTERN =
  /^credito\b|\bestorno\b|\bdevolucao\b|\bdesconto\b|\bcashback\b|\breembolso\b|ajuste a credito|^ajuste\b/;

// Classifica a linha: "debit" (compra), "credit" (crédito/estorno),
// "payment" (pagamento da fatura anterior) ou "info" (subtotal/resumo).
export function classifyInvoiceRow(description, amount) {
  const text = normalizeText(description);
  if (/pagamento minimo|pagamento efetuado em|total dos pagamentos/.test(text)) return "info";
  if (PAYMENT_PATTERN.test(text)) return "payment";
  if (INFO_PATTERN.test(text)) return "info";
  if (CREDIT_PATTERN.test(text)) return "credit";
  if (amount < 0) return "credit";
  return "debit";
}

function invoiceEntry(description, rawAmount, date, installmentText, defaultMonth) {
  const amount = parseAmount(rawAmount);
  if (!description || amount === 0) return null;
  const kind = classifyInvoiceRow(description, amount);
  const { number, count } = parseInstallmentDetails(installmentText);
  return {
    kind,
    description,
    amount: Math.abs(amount),
    date: normalizeDate(date, defaultMonth),
    installmentNumber: number,
    installments: count,
    checked: kind === "debit"
  };
}

function emptyInvoice() {
  return {
    debits: [],
    credits: [],
    payments: [],
    invoiceTotal: null,
    chargesTotal: null,
    currentEntriesTotal: null,
    previousBalance: null,
    paymentsTotal: null
  };
}

function collect(invoice, entry) {
  if (!entry) return;
  if (entry.kind === "debit") invoice.debits.push(entry);
  else if (entry.kind === "credit") invoice.credits.push(entry);
  else if (entry.kind === "payment") invoice.payments.push(entry);
  // "info" nunca vira lançamento.
}

// Lê um valor rotulado do resumo da fatura sem confundir com pagamento
// mínimo, limite ou total financiado.
function labeledAmount(lines, patterns, { exclude = /minimo|financiad|limite/ } = {}) {
  for (const pattern of patterns) {
    for (let i = 0; i < lines.length; i++) {
      const normalized = normalizeText(lines[i]);
      const match = normalized.match(pattern);
      if (!match || exclude.test(normalized)) continue;
      const after = lines[i].slice(match.index + match[0].length);
      const tokens = amountTokens(after).filter(token => token.value !== 0);
      if (tokens.length) return Math.abs(tokens[0].value);
      // Rótulo numa linha e valor na seguinte ("O total da sua fatura é:").
      const next = amountTokens(lines[i + 1] || "").filter(token => token.value !== 0);
      if (next.length) return Math.abs(next[0].value);
    }
  }
  return null;
}

function readInvoiceSummary(lines) {
  return {
    invoiceTotal: labeledAmount(lines, [
      /total desta fatura/,
      /o total da sua fatura e/,
      /valor total da fatura/,
      /total da fatura(?! anterior)/,
      /total a pagar/
    ]),
    chargesTotal: labeledAmount(lines, [
      /total de encargos/,
      /encargos \(financiamento/
    ]),
    currentEntriesTotal: labeledAmount(lines, [
      /total dos lancamentos atuais/,
      /lancamentos atuais/
    ]),
    previousBalance: labeledAmount(lines, [
      /total da fatura anterior/,
      /saldo anterior/
    ]),
    paymentsTotal: labeledAmount(lines, [/pagamento efetuado em/])
  };
}

export function parseInvoiceCSV(text, defaultMonth) {
  const invoice = emptyInvoice();
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter(line => line.trim());
  if (lines.length < 2) return invoice;
  const delimiter = (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length ? ";" : ",";
  const split = line => {
    const result = []; let value = ""; let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        if (quoted && line[i + 1] === '"') { value += '"'; i++; } else quoted = !quoted;
      } else if (char === delimiter && !quoted) { result.push(value.trim()); value = ""; }
      else value += char;
    }
    result.push(value.trim());
    return result;
  };
  const header = split(lines[0]).map(value => normalizeText(value));
  const findIndex = terms => header.findIndex(name => terms.some(term => name.includes(term)));
  const descriptionIndex = findIndex(["descr", "estabele", "loja", "merchant", "compra", "lancamento"]);
  const creditIndex = findIndex(["credito"]);
  const amountIndex = header.findIndex(name =>
    ["valor", "amount", "total", "debito"].some(term => name.includes(term)) && !name.includes("credito")
  );
  const dateIndex = findIndex(["data", "date"]);
  const installmentIndex = header.findIndex(name =>
    (name.includes("parcela") || name.includes("installment")) && !name.includes("valor")
  );
  for (const line of lines.slice(1)) {
    const columns = split(line);
    const description = columns[descriptionIndex >= 0 ? descriptionIndex : 0] || "Compra importada";
    const creditValue = creditIndex >= 0 ? parseAmount(columns[creditIndex]) : 0;
    const rawAmount = creditValue !== 0
      ? -Math.abs(creditValue)
      : columns[amountIndex >= 0 ? amountIndex : 1];
    const entry = invoiceEntry(
      description,
      rawAmount,
      columns[dateIndex >= 0 ? dateIndex : 2],
      columns[installmentIndex],
      defaultMonth
    );
    if (entry?.kind === "info" && /total/.test(normalizeText(description)) && invoice.invoiceTotal === null) {
      invoice.invoiceTotal = entry.amount;
    }
    collect(invoice, entry);
  }
  return invoice;
}

export function parseCSV(text, defaultMonth) {
  return parseInvoiceCSV(text, defaultMonth).debits;
}

// Faturas em duas colunas (Itaú/Magalu) chegam com as colunas misturadas na
// mesma linha reconstruída. Uma nova coluna começa numa data que aparece
// depois de um valor; a data de parcela (03/10) vem antes do valor e não
// quebra a linha.
function splitColumns(line) {
  const amounts = amountTokens(line);
  if (!amounts.length) return [line];
  const dates = [...line.matchAll(/\d{2}[./-]\d{2}(?:[./-]\d{2,4})?/g)];
  const cuts = dates
    .map(match => match.index)
    .filter(index => index > 0 && amounts.some(amount =>
      amount.index + amount.text.length <= index &&
      /^\s*$/.test(line.slice(amount.index + amount.text.length, index))
    ));
  if (!cuts.length) return [line];
  const segments = [];
  let start = 0;
  for (const cut of cuts) {
    segments.push(line.slice(start, cut).trim());
    start = cut;
  }
  segments.push(line.slice(start).trim());
  return segments.filter(Boolean);
}

export function parseInvoicePdf(lines, defaultMonth) {
  const invoice = { ...emptyInvoice(), ...readInvoiceSummary(lines) };
  let futureInstallments = false;
  for (const raw of lines) {
    const line = String(raw).replace(/\s+/g, " ").trim();
    if (!line) continue;
    const normalized = normalizeText(line);
    if (/compras parceladas.*proximas faturas|parcelas futuras/.test(normalized)) {
      futureInstallments = true;
      continue;
    }
    if (futureInstallments) continue;
    for (const segment of splitColumns(line)) {
      const dateMatch = segment.match(/(?<!\d)(\d{2})[./-](\d{2})(?:[./-](\d{2,4}))?(?!\d)/);
      if (!dateMatch) continue;
      const day = Number(dateMatch[1]);
      const month = Number(dateMatch[2]);
      if (day < 1 || day > 31 || month < 1 || month > 12) continue;
      // O valor do lançamento é o primeiro depois da data; colunas vizinhas
      // (encargos, limite, subtotais) vêm depois dele na linha reconstruída.
      const amountToken = amountTokens(segment).find(token => token.index > dateMatch.index);
      if (!amountToken) continue;
      const beforeAmount = segment.slice(dateMatch.index + dateMatch[0].length, amountToken.index);
      const afterAmount = segment.slice(amountToken.index + amountToken.text.length);
      const installmentText = `${beforeAmount} ${afterAmount}`;
      const installmentMatch = beforeAmount.match(/\d+\s*(?:\/|de)\s*\d+/i);
      let description = beforeAmount
        .replace(installmentMatch?.[0] || "", "")
        .replace(/\bR\$\s*/gi, "")
        .replace(/^[A-Z]\s+/, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!description) {
        description = afterAmount.replace(/\bR\$\s*/gi, "").replace(/\s+/g, " ").trim();
      }
      collect(invoice, invoiceEntry(description, amountToken.text, dateMatch[0], installmentText, defaultMonth));
    }
  }
  return invoice;
}

export function parsePdfLines(lines, defaultMonth) {
  return parseInvoicePdf(lines, defaultMonth).debits;
}

// Conciliação em centavos: débitos selecionados − créditos + encargos
// (+ saldo anterior − pagamentos do resumo, quando ambos foram lidos).
export function reconcileInvoice(invoice, selectedDebitsTotal, invoiceTotalOverride) {
  const cents = value => Math.round(Number(value || 0) * 100);
  const debits = cents(selectedDebitsTotal);
  const credits = (invoice.credits || []).reduce((sum, row) => sum + cents(row.amount), 0);
  const charges = cents(invoice.chargesTotal);
  const previousNet = invoice.previousBalance !== null && invoice.previousBalance !== undefined &&
    invoice.paymentsTotal !== null && invoice.paymentsTotal !== undefined
    ? cents(invoice.previousBalance) - cents(invoice.paymentsTotal)
    : 0;
  const total = invoiceTotalOverride !== null && invoiceTotalOverride !== undefined && invoiceTotalOverride !== ""
    ? cents(invoiceTotalOverride)
    : invoice.invoiceTotal === null || invoice.invoiceTotal === undefined
      ? null
      : cents(invoice.invoiceTotal);
  const calculated = debits - credits + charges + previousNet;
  return {
    debits: debits / 100,
    credits: credits / 100,
    charges: charges / 100,
    previousNet: previousNet / 100,
    calculated: calculated / 100,
    invoiceTotal: total === null ? null : total / 100,
    difference: total === null ? null : (total - calculated) / 100,
    matches: total !== null && Math.abs(total - calculated) <= 1
  };
}
