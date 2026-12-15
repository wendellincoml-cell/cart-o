function parseAmount(value) {
  let text = String(value || "").replace(/[^\d,.-]/g, "");
  if (text.includes(",")) text = text.replace(/\./g, "").replace(",", ".");
  const amount = Number(text);
  return Number.isFinite(amount) ? amount : 0;
}

function normalizeDate(value, defaultMonth) {
  const text = String(value || "").trim();
  const br = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (br) return `${br[3].length === 2 ? `20${br[3]}` : br[3]}-${br[2].padStart(2, "0")}-${br[1].padStart(2, "0")}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : `${defaultMonth}-01`;
}

function parseInstallmentDetails(value) {
  const match = String(value || "").match(/(\d+)\s*(?:\/|de)\s*(\d+)/i);
  const number = match ? Number(match[1]) : 1;
  const count = match ? Number(match[2]) : 1;
  return number > 0 && count >= number ? { number, count } : { number: 1, count: 1 };
}

function invoiceRow(description, rawAmount, date, installmentText, defaultMonth) {
  const amount = parseAmount(rawAmount);
  if (!description || amount <= 0) return null;
  const { number, count } = parseInstallmentDetails(installmentText);
  return {
    description,
    amount,
    date: normalizeDate(date, defaultMonth),
    installmentNumber: number,
    installments: count,
    checked: true
  };
}

export function parseCSV(text, defaultMonth) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter(line => line.trim());
  if (lines.length < 2) return [];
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
  const header = split(lines[0]).map(value => value.toLowerCase());
  const findIndex = terms => header.findIndex(name => terms.some(term => name.includes(term)));
  return lines.slice(1).flatMap(line => {
    const columns = split(line);
    const description = columns[findIndex(["descr", "estabele", "loja", "merchant", "compra", "lançamento"]) >= 0
      ? findIndex(["descr", "estabele", "loja", "merchant", "compra", "lançamento"])
      : 0];
    const amountIndex = findIndex(["valor", "amount", "total"]);
    const dateIndex = findIndex(["data", "date"]);
    const installmentIndex = header.findIndex(name =>
      (name.includes("parcela") || name.includes("installment")) && !name.includes("valor")
    );
    const row = invoiceRow(
      description || "Compra importada",
      columns[amountIndex >= 0 ? amountIndex : 1],
      columns[dateIndex >= 0 ? dateIndex : 2],
      columns[installmentIndex],
      defaultMonth
    );
    return row ? [row] : [];
  });
}

export function parsePdfLines(lines, defaultMonth) {
  const rows = [];
  for (const raw of lines) {
    const line = raw.replace(/\s+/g, " ").trim();
    const dateMatch = line.match(/(\d{2}[./-]\d{2}(?:[./-]\d{2,4})?)/);
    const amountMatches = line.match(/-?\d{1,3}(?:\.\d{3})*,\d{2}|-?\d+\.\d{2}/g);
    if (!dateMatch || !amountMatches?.length) continue;
    const amountText = amountMatches[amountMatches.length - 1];
    const textWithoutDate = line.replace(dateMatch[0], "");
    const installmentText = textWithoutDate.replace(amountText, "");
    const installmentMatch = installmentText.match(/\d+\s*(?:\/|de)\s*\d+/i);
    const description = installmentText
      .replace(installmentMatch?.[0] || "", "")
      .replace(/\bR\$\s*/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    const row = invoiceRow(description, amountText, dateMatch[0], installmentText, defaultMonth);
    if (row) rows.push(row);
  }
  return rows;
}
