import { parseAmount, parseInvoiceCSV, parseInvoicePdf, reconcileInvoice } from "./invoice-import.js";
import { filterExpenseRows } from "./expense-filters.js";
import {
  buildMonthlyReport,
  getDashboardRows,
  invoiceBalance,
  getMonthExpenseRows,
  summarizeCards,
  summarizeOwners
} from "./expense-dashboard.js";
import { buildMonthlyReportCsv } from "./expense-report.js";
import {
  getExpenseListAmount,
  getInstallmentShares,
  getSplitInstallmentPreview,
  getUserExpenseAmount,
  splitAmountEqually,
  sumExpenseListAmount
} from "./expense-shares.js";

let users = [];
let familyMembers = [];
let cards = [];
let categories = [];
let expenses = [];
let deletedExpenses = [];
let budgets = [];
let invoicePayments = [];
let activeUser = null;
let canLinkInvitation = false;
let billMonth = new Date().toISOString().slice(0, 7);
let dashboardCardId = "all";
let expenseOwnerFilterId = null;
let expenseRecordsMode = false;
let expenseSubpage = "selection";
let importedRows = [];
let importedCredits = [];
let importedPayments = [];
let importedInvoiceSummary = null;
let importedInvoiceTotalOverride = null;
let importedDestination = null;
let importedChargesChecked = true;
let importingExpenses = false;
let lastReportRows = [];
let lastReportContextUserId = null;
let lastReportScopeLabel = "";

const colorOptions = [
  ["#7059d8", "Roxo"],
  ["#8b5cf6", "Violeta"],
  ["#a78bfa", "Lavanda"],
  ["#ee7c55", "Laranja"],
  ["#f59e0b", "Ambar"],
  ["#fbbf24", "Ouro"],
  ["#4a9d91", "Verde"],
  ["#22c55e", "Verde vivo"],
  ["#10b981", "Esmeralda"],
  ["#4d86c6", "Azul"],
  ["#2563eb", "Azul intenso"],
  ["#38bdf8", "Ceu"],
  ["#06b6d4", "Ciano"],
  ["#14b8a6", "Turquesa"],
  ["#d45b78", "Rosa"],
  ["#ec4899", "Pink"],
  ["#f472b6", "Rosa claro"],
  ["#ef4444", "Vermelho"],
  ["#dc2626", "Vermelho intenso"],
  ["#fb7185", "Coral"],
  ["#8b6f47", "Marrom"],
  ["#78716c", "Pedra"],
  ["#64748b", "Ardosia"],
  ["#77766f", "Cinza"]
];

const avatarOptions = [
  ["person", "Pessoa", "🧑"],
  ["woman", "Mulher", "👩"],
  ["man", "Homem", "👨"],
  ["girl", "Menina", "👧"],
  ["boy", "Menino", "👦"],
  ["grandma", "Avó", "👵"],
  ["grandpa", "Avô", "👴"],
  ["baby", "Bebê", "👶"],
  ["student", "Estudante", "🧑‍🎓"],
  ["teacher", "Professor", "🧑‍🏫"],
  ["worker", "Profissional", "🧑‍💼"],
  ["doctor", "Médico", "🧑‍⚕️"],
  ["nurse", "Enfermeiro", "🧑‍⚕️"],
  ["cook", "Cozinheiro", "🧑‍🍳"],
  ["artist", "Artista", "🧑‍🎨"],
  ["pilot", "Piloto", "🧑‍✈️"],
  ["astronaut", "Astronauta", "🧑‍🚀"],
  ["scientist", "Cientista", "🧑‍🔬"],
  ["farmer", "Agricultor", "🧑‍🌾"],
  ["mechanic", "Mecânico", "🧑‍🔧"],
  ["police", "Policial", "👮"],
  ["firefighter", "Bombeiro", "🧑‍🚒"],
  ["superhero", "Super-herói", "🦸"],
  ["superheroine", "Super-heroína", "🦹"],
  ["princess", "Princesa", "👸"],
  ["prince", "Príncipe", "🤴"],
  ["robot", "Robô", "🤖"],
  ["fox", "Raposa", "🦊"],
  ["panda", "Panda", "🐼"],
  ["cat", "Gato", "🐱"],
  ["dog", "Cachorro", "🐶"],
  ["lion", "Leão", "🦁"],
  ["bear", "Urso", "🐻"],
  ["koala", "Coala", "🐨"],
  ["rabbit", "Coelho", "🐰"],
  ["monkey", "Macaco", "🐵"],
  ["penguin", "Pinguim", "🐧"],
  ["owl", "Coruja", "🦉"],
  ["frog", "Sapo", "🐸"],
  ["dragon", "Dragão", "🐲"],
  ["unicorn", "Unicórnio", "🦄"]
];
const avatarGlyph = avatar => avatarOptions.find(option => option[0] === avatar)?.[2] || "🧑";
function setAvatarSelection(avatar) {
  document.querySelectorAll("#user-form [name=avatar]").forEach(input => {
    input.checked = input.value === (avatar || "person");
  });
}
function renderAvatarPicker() {
  const picker = document.querySelector("#user-form .avatar-picker");
  if (!picker) return;
  picker.innerHTML = avatarOptions.map(([value, label, glyph]) =>
    `<label><input type="radio" name="avatar" value="${escapeHTML(value)}" ${value === "person" ? "checked" : ""} /><span title="${escapeHTML(label)}">${escapeHTML(glyph)}</span></label>`
  ).join("");
}

const $ = selector => document.querySelector(selector);
// Filtros e lixeira vivem no menu hambúrguer da tela de Compras.
$("#expense-menu-filters").append(document.querySelector(".expense-filters"));
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
function renderColorPicker(selectSelector, containerId) {
  const select = document.querySelector(selectSelector);
  if (!select) return;
  select.hidden = true;
  let container = document.querySelector(containerId);
  if (!container) {
    container = document.createElement("div");
    container.id = containerId.replace("#", "");
    container.className = "color-picker";
    container.setAttribute("aria-label", "Cores disponíveis");
    select.closest("label")?.after(container);
  }
  const current = select.value || colorOptions[0][0];
  container.innerHTML = colorOptions.map(([value, label]) =>
    `<button type="button" class="color-swatch${value === current ? " active" : ""}" data-color="${value}" title="${escapeHTML(label)}" aria-label="${escapeHTML(label)}" style="background:${value}"></button>`
  ).join("");
  container.querySelectorAll("[data-color]").forEach(button => button.addEventListener("click", () => {
    select.value = button.dataset.color;
    container.querySelectorAll("[data-color]").forEach(item => item.classList.toggle("active", item === button));
  }));
}
renderAvatarPicker();
let toastTimer = null;
function showToast(message, action = null) {
  const toast = $("#toast");
  $("#toast-message").textContent = message;
  const actionButton = $("#toast-action");
  actionButton.hidden = !action;
  actionButton.textContent = action?.label || "Desfazer";
  actionButton.onclick = action ? async () => {
    actionButton.disabled = true;
    try { await action.run(); } finally { actionButton.disabled = false; toast.hidden = true; }
  } : null;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, action ? 8000 : 3500);
}
const money = value => Number(value || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const monthKey = date => String(date || "").slice(0, 7);
const getUser = id => users.find(user => user.id === id);
const getCard = id => cards.find(card => card.id === id) ||
  { name: expenses.find(expense => expense.cardId === id)?.cardName || "Cartão da família", digits: "••••" };
const getInvoicePayment = (cardId, month) =>
  invoicePayments.find(payment => payment.cardId === cardId && payment.invoiceMonth === month);
const api = async (path, options = {}) => {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "Não foi possível concluir a ação.");
  return body;
};

function onSubmit(formSelector, handler) {
  const form = $(formSelector);
  let isSubmitting = false;
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (isSubmitting) {
      event.stopImmediatePropagation();
      return;
    }
    isSubmitting = true;
    const buttons = [...form.querySelectorAll('button[type="submit"], input[type="submit"]')];
    const buttonStates = buttons.map(button => ({
      button,
      disabled: button.disabled,
      ariaBusy: button.getAttribute("aria-busy")
    }));
    buttons.forEach(button => {
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
    });
    try {
      await handler(event);
    } finally {
      isSubmitting = false;
      buttonStates.forEach(({ button, disabled, ariaBusy }) => {
        button.disabled = disabled;
        if (ariaBusy === null) button.removeAttribute("aria-busy");
        else button.setAttribute("aria-busy", ariaBusy);
      });
    }
  });
}

function getIdempotencyHeaders(element, payload) {
  const fingerprint = JSON.stringify(payload);
  if (element.dataset.idempotencyFingerprint !== fingerprint || !element.dataset.idempotencyKey) {
    element.dataset.idempotencyFingerprint = fingerprint;
    element.dataset.idempotencyKey = crypto.randomUUID();
  }
  return { "Idempotency-Key": element.dataset.idempotencyKey };
}

function clearIdempotencyKey(element) {
  delete element.dataset.idempotencyFingerprint;
  delete element.dataset.idempotencyKey;
}

function clearImportPreview() {
  importedRows = [];
  importedCredits = [];
  importedPayments = [];
  importedInvoiceSummary = null;
  importedInvoiceTotalOverride = null;
  importedDestination = null;
  importedChargesChecked = true;
  const fileInput = $("#invoice-file");
  if (fileInput) fileInput.value = "";
  const fileName = $("#file-name");
  if (fileName) fileName.textContent = "Nenhum arquivo selecionado";
  const list = $("#import-list");
  if (list) list.innerHTML = '<div class="empty">Selecione uma fatura para começar</div>';
  const button = $("#import-selected");
  if (button) button.disabled = true;
}

// Logout/troca de conta não pode vazar prévia, filtros nem convite gerado
// para a próxima pessoa no mesmo navegador.
function clearSessionState() {
  clearImportPreview();
  users = []; familyMembers = []; cards = []; categories = [];
  expenses = []; deletedExpenses = []; budgets = []; invoicePayments = [];
  activeUser = null; canLinkInvitation = false;
  billMonth = new Date().toISOString().slice(0, 7);
  dashboardCardId = "all";
  expenseOwnerFilterId = null;
  expenseRecordsMode = false;
  expenseSubpage = "selection";
  document.querySelectorAll("form").forEach(form => form.reset());
  document.querySelectorAll("dialog[open]").forEach(dialog => dialog.close());
  const inviteResult = $("#invite-result");
  if (inviteResult) inviteResult.value = "";
  const inviteCode = $("#invite-code");
  if (inviteCode) inviteCode.textContent = "";
  const billMonthInput = $("#bill-month");
  if (billMonthInput) billMonthInput.value = billMonth;
  document.querySelectorAll("[data-expense-subpage]").forEach(button => {
    const isActive = button.dataset.expenseSubpage === "selection";
    button.classList.toggle("active", isActive);
    button.setAttribute("aria-pressed", String(isActive));
  });
  $("#expense-selection")?.classList.add("active");
  $("#my-expenses")?.classList.remove("active");
  $("#expense-trash")?.classList.remove("active");
  document.querySelectorAll(".nav-item").forEach(button =>
    button.classList.toggle("active", button.dataset.page === "dashboard"));
  document.querySelectorAll(".page").forEach(page =>
    page.classList.toggle("active", page.id === "dashboard"));
}

function applySession(data) {
  if (activeUser && data.user && activeUser.id !== data.user.id) clearSessionState();
  activeUser = data.user;
  canLinkInvitation = Boolean(data.canLinkInvitation);
  users = data.users || [];
  familyMembers = data.familyMembers || users.map(user => ({ id: user.id, name: user.name }));
  cards = data.cards || [];
  categories = data.categories || [];
  expenses = data.expenses || [];
  deletedExpenses = data.deletedExpenses || [];
  budgets = data.budgets || [];
  invoicePayments = data.invoicePayments || [];
  $("#login-screen").hidden = true;
  $("#app-shell").hidden = false;
  $("#sidebar-name").textContent = activeUser.name;
  $("#sidebar-email").textContent = activeUser.email;
  $("#sidebar-avatar").textContent = avatarGlyph(activeUser.avatar);
  $("#sidebar-avatar").style.background = activeUser.color;
  render();
}

function renderOptions() {
  $("#expense-user").innerHTML = `${activeUser?.role === "admin" ? '<option value="">Sem responsável</option>' : ""}` + users.map(user =>
    `<option value="${escapeHTML(user.id)}" ${user.id === activeUser?.id ? "selected" : ""}>${escapeHTML(user.name)}</option>`
  ).join("") + '<option value="__split__">Dividir para todos</option>' +
    '<option value="__split_selected__">Dividido por…</option>';
  $("#expense-card").innerHTML = cards.map(card =>
    `<option value="${escapeHTML(card.id)}">${escapeHTML(card.name)} • ${escapeHTML(card.digits)}</option>`
  ).join("");
  const previousImportCard = importedDestination?.cardId || $("#import-card").value;
  $("#import-card").innerHTML = cards.length
    ? cards.map(card => `<option value="${escapeHTML(card.id)}">${escapeHTML(card.name)} • ${escapeHTML(card.digits)}</option>`).join("")
    : '<option value="">Cadastre um cartão antes de importar</option>';
  if (cards.some(card => card.id === previousImportCard)) $("#import-card").value = previousImportCard;
  document.querySelector('[data-page="invoice"]')?.toggleAttribute("hidden", activeUser?.role !== "admin");
  $("#expense-category").innerHTML = `<option value="">Sem categoria</option>` + categories.map(category =>
    `<option value="${escapeHTML(category.id)}">${escapeHTML(category.name)}</option>`
  ).join("");
  const referencedCards = [...new Map(expenses
    .filter(expense => !cards.some(card => card.id === expense.cardId))
    .map(expense => [expense.cardId, expense.cardName || "Cartão da família"])).entries()];
  $("#dashboard-card").innerHTML = `<option value="all">Todos os cartões</option>` + cards.map(card =>
    `<option value="${escapeHTML(card.id)}">${escapeHTML(card.name)} • ${escapeHTML(card.digits)}</option>`
  ).join("") + referencedCards.map(([cardId, cardName]) =>
    `<option value="${escapeHTML(cardId)}">${escapeHTML(cardName)}</option>`
  ).join("");
  $("#dashboard-card").value =
    cards.some(card => card.id === dashboardCardId) || referencedCards.some(([cardId]) => cardId === dashboardCardId)
      ? dashboardCardId
      : "all";
  $("#expense-filter-owner").innerHTML =
    '<option value="__all__">Todos os responsáveis</option><option value="">Sem responsável</option>' +
    users.map(user => `<option value="${escapeHTML(user.id)}">${escapeHTML(user.name)}</option>`).join("");
  $("#expense-owner-filter-control").hidden = activeUser?.role !== "admin";
  $("#member-print-controls").hidden = activeUser?.role !== "admin";
  const previousPrintUser = $("#member-print-user").value;
  $("#member-print-user").innerHTML = users.map(user =>
    `<option value="${escapeHTML(user.id)}">${escapeHTML(user.name)}</option>`).join("");
  if (users.some(user => user.id === previousPrintUser)) {
    $("#member-print-user").value = previousPrintUser;
  }
  $("#budget-category").innerHTML = `<option value="">Todas</option>` + categories.map(category =>
    `<option value="${escapeHTML(category.id)}">${escapeHTML(category.name)}</option>`
  ).join("");
  $("#budget-user").innerHTML = `<option value="">Todos</option>` + users.map(user =>
    `<option value="${escapeHTML(user.id)}">${escapeHTML(user.name)}</option>`
  ).join("");
}

function selectedSplitUserIds() {
  return [...document.querySelectorAll('#expense-split-participants input[name="splitUser"]:checked')]
    .map(input => input.value);
}

function selectedSplitShares() {
  return [...document.querySelectorAll('#expense-split-participants input[name="splitUser"]:checked')]
    .map(input => ({
      userId: input.value,
      amount: Number(document.querySelector(
        `#expense-split-participants input[name="splitAmount"][data-user-id="${CSS.escape(input.value)}"]`
      )?.value)
    }));
}

function renderSplitParticipants(selectedIds = [], amountsByUserId = {}) {
  const selected = new Set(selectedIds);
  $("#expense-split-participants").innerHTML = familyMembers.map(member => `
    <label class="split-participant">
      <input type="checkbox" name="splitUser" value="${escapeHTML(member.id)}" ${selected.has(member.id) ? "checked" : ""} />
      <span>${escapeHTML(member.name)}${member.id === activeUser?.id ? " (você)" : ""}</span>
      <input class="split-amount" name="splitAmount" data-user-id="${escapeHTML(member.id)}"
        type="number" step="0.01" inputmode="decimal" placeholder="0,00"
        aria-label="Valor de ${escapeHTML(member.name)} na divisão"
        value="${amountsByUserId[member.id] ?? ""}" ${selected.has(member.id) ? "" : "disabled"} />
    </label>`).join("");
  updateExpenseSplitPanel();
}

// Atalho da divisão igual: reparte o valor da compra entre os participantes
// marcados. Editar qualquer valor depois marca a divisão como personalizada
// e ela deixa de ser recalculada sozinha.
function fillEqualSplitAmounts() {
  const participantIds = selectedSplitUserIds();
  const amount = Number($('#expense-form [name="amount"]').value);
  $("#expense-form").dataset.splitCustomized = "false";
  if (participantIds.length < 2 || !Number.isFinite(amount) || amount === 0) return;
  for (const share of splitAmountEqually(amount, participantIds)) {
    const input = document.querySelector(
      `#expense-split-participants input[name="splitAmount"][data-user-id="${CSS.escape(share.userId)}"]`
    );
    if (input) input.value = share.amount.toFixed(2);
  }
}

function updateExpenseSplitPanel() {
  const panel = $("#expense-split-panel");
  const isSplitSelected = $("#expense-user").value === "__split_selected__";
  panel.hidden = !isSplitSelected;
  if (!isSplitSelected) return;
  const preview = $("#expense-split-preview");
  const monthlyPreview = $("#expense-split-monthly-preview");
  const installments = Number($('#expense-form [name="installments"]').value) || 1;
  const currentInstallment = Number($('#expense-form [name="currentInstallment"]').value) || 1;
  const amountIsInstallment = $("#expense-form").dataset.amountIsInstallment === "true";
  // A base dos valores por participante muda conforme a origem da compra:
  // manual divide o total, importada divide cada parcela. Rotular a base
  // evita a impressão de que o valor do mês "subiu" para o total.
  const basisLabel = amountIsInstallment
    ? "em cada parcela"
    : installments > 1 ? "no total da compra" : "nesta compra";
  $("#expense-split-basis").textContent =
    `Os valores ao lado de cada pessoa são a parte dela ${basisLabel}.`;
  for (const input of document.querySelectorAll(
    '#expense-split-participants input[name="splitAmount"]')) {
    const member = familyMembers.find(item => item.id === input.dataset.userId);
    if (member) input.setAttribute("aria-label", `Valor de ${member.name} ${basisLabel}`);
  }
  const participantIds = selectedSplitUserIds();
  if (participantIds.length < 2) {
    preview.textContent = "Marque pelo menos duas pessoas para dividir a compra entre elas.";
    monthlyPreview.hidden = true;
    return;
  }
  const amount = Number($('#expense-form [name="amount"]').value);
  if (!Number.isFinite(amount) || amount === 0) {
    preview.textContent = `Divisão entre ${participantIds.length} pessoas. Informe o valor da compra para conferir a soma das partes.`;
    monthlyPreview.hidden = true;
    return;
  }
  const shares = selectedSplitShares();
  const sumCents = shares.reduce((sum, share) =>
    sum + (Number.isFinite(share.amount) ? Math.round(share.amount * 100) : 0), 0);
  const totalCents = Math.round(amount * 100);
  const differenceCents = totalCents - sumCents;
  const scope = amountIsInstallment
    ? "de cada parcela"
    : installments > 1 ? "do total da compra (cada parcela segue a mesma proporção)" : "da compra";
  preview.textContent = differenceCents === 0
    ? `Soma das partes: ${money(sumCents / 100)} ${scope} — fecha com o valor.`
    : differenceCents > 0
      ? `Soma das partes: ${money(sumCents / 100)} de ${money(amount)} ${scope} — faltam ${money(differenceCents / 100)}.`
      : `Soma das partes: ${money(sumCents / 100)} de ${money(amount)} ${scope} — sobram ${money(-differenceCents / 100)}.`;
  // Prévia do mês: quanto cada um paga na parcela da fatura de referência,
  // na mesma proporção dos valores acima. É o número que entra no total do
  // mês de cada pessoa — não o total da compra.
  const monthly = getSplitInstallmentPreview({
    amount,
    installments,
    currentInstallment,
    referenceMonth: $('#expense-form [name="installmentReferenceMonth"]').value,
    amountIsInstallment,
    shares
  });
  if (!monthly) {
    monthlyPreview.hidden = true;
    return;
  }
  const parts = monthly.monthlyShares.map(share => {
    const member = familyMembers.find(item => item.id === share.userId);
    const firstName = String(member?.name || "Membro").split(" ")[0];
    return `${firstName} ${money(share.amount)}`;
  }).join(" · ");
  const remaining = currentInstallment > 1
    ? ` Os valores acima são ${amountIsInstallment ? "de cada parcela" : "do total da compra"};` +
      ` restam as parcelas ${currentInstallment}/${installments}` +
      (currentInstallment < installments ? ` a ${installments}/${installments}` : "") +
      ", e os meses anteriores não entram."
    : "";
  monthlyPreview.textContent =
    `Nesta fatura, parcela ${monthly.number}/${monthly.count} de ${money(monthly.installmentAmount)}: ${parts}.${remaining}`;
  monthlyPreview.hidden = false;
}

// contextUserId é a pessoa em contexto na lista (filtro por responsável do
// admin ou o próprio usuário em "Minhas compras"): nesse caso, o valor de
// cada linha e o total somam somente a parte dela nas compras divididas.
// Sem pessoa em contexto, vale a parcela inteira (fatura/sem responsável).
function renderExpenseList(elementId, rows, hasActiveFilters = false, emptyMessage = "Nenhuma compra nesta fatura", contextUserId = null) {
  const element = $(`#${elementId}`);
  const personContextId = elementId === "my-expenses-list" ? activeUser?.id : contextUserId;
  if (elementId === "all-expenses") {
    $("#expenses-total").textContent = money(sumExpenseListAmount(rows, personContextId));
    $("#expenses-visible-count").textContent = rows.length;
  } else if (elementId === "my-expenses-list") {
    $("#my-expenses-total").textContent = money(sumExpenseListAmount(rows, personContextId));
    $("#my-expenses-visible-count").textContent = rows.length;
  }
  if (!rows.length) {
    element.innerHTML = `<div class="empty">${hasActiveFilters ? "Nenhuma compra corresponde aos filtros." : emptyMessage}</div>`;
    if (elementId === "all-expenses") updateBulkDeleteControls();
    if (elementId === "my-expenses-list") updateMyExpenseImageControls(0);
    return;
  }
  element.innerHTML = rows.map(row => {
    const { expense, installment } = row;
    const user = getUser(expense.userId);
    const card = cards.find(item => item.id === expense.cardId) ||
      { name: expense.cardName || "Cartão da família", digits: "••••" };
    const status = expense.status === "paid" ? "Marcada paga (não abate o saldo)" : expense.status === "closed" ? "Fechada" : "Planejada";
    const isAdmin = activeUser?.role === "admin";
    const shares = expense.shares || [];
    const isShared = shares.length > 0;
    const displayAmount = getExpenseListAmount(row, personContextId);
    const partLabel = isShared && personContextId
      ? personContextId === activeUser?.id
        ? "sua parte"
        : `parte de ${getUser(personContextId)?.name || "Membro"}`
      : "";
    const installmentText = installment.count > 1
      ? partLabel
        ? `${installment.number}/${installment.count} · ${partLabel} da parcela`
        : `${installment.number}/${installment.count} · ${money(installment.amount)} da parcela`
      : partLabel
        ? `${status} · ${partLabel}`
        : `${status} · À vista`;
    const isSharedOwner = shares.some(share => share.userId === activeUser?.id);
    const isUnassigned = expense.userId === null && !isShared;
    const canEdit = isAdmin || isUnassigned || expense.userId === activeUser?.id;
    const selectionControl = elementId === "all-expenses"
      ? isAdmin || isUnassigned
        ? `<input type="checkbox" class="expense-select" data-expense-select="${escapeHTML(expense.id)}" aria-label="Selecionar ${escapeHTML(expense.description)}" />`
        : '<span class="expense-select-spacer"></span>'
      : "";
    const ownerSelect = isAdmin
      ? `<select class="expense-owner-select" data-expense-owner="${escapeHTML(expense.id)}" aria-label="Responsável por ${escapeHTML(expense.description)}">
          ${isShared ? `<option value="__shared__" selected>Dividido entre ${shares.length} participantes</option>` : ""}
          <option value="" ${isUnassigned ? "selected" : ""}>Sem responsável</option>
          ${users.map(member => `<option value="${escapeHTML(member.id)}" ${member.id === expense.userId ? "selected" : ""}>${escapeHTML(member.name)}</option>`).join("")}
          <option value="__split__">Dividir para todos</option>
          <option value="__split_selected__">Dividido por…</option>
        </select>`
      : isUnassigned || isSharedOwner
        ? `<select class="expense-owner-select" data-expense-owner="${escapeHTML(expense.id)}" aria-label="Selecionar responsável por ${escapeHTML(expense.description)}">
            ${isShared ? '<option value="__shared__" selected>Dividido · sua parte</option>' : '<option value="" selected>Sem responsável</option>'}
            <option value="${escapeHTML(activeUser.id)}">${isShared ? "Ficar só comigo" : "É minha"}</option>
            ${isShared ? "" : '<option value="__split__">Dividir para todos</option><option value="__split_selected__">Dividido por…</option>'}
          </select>`
        : "";
    const ownerLabel = isShared
      ? isAdmin ? `Dividida entre ${shares.length} participantes` : "Dividida · sua parte"
      : user?.name || expense.userName || "Sem responsável";
    // Para o admin, a composição da divisão continua visível; para o membro,
    // o valor principal da linha já é a parte dele, sem repetir.
    const shareDetails = isShared && isAdmin
      ? getInstallmentShares(expense, installment).map(share =>
        `${escapeHTML(share.userName || getUser(share.userId)?.name || "Membro")}: ${money(share.amount)}`
      ).join(" · ")
      : "";
    return `<div class="expense-item">
      ${selectionControl}
      <div class="expense-icon">${installment.count > 1 ? "◫" : "⌑"}</div>
      <div class="expense-info"><strong>${escapeHTML(expense.description)}</strong>
        <small>${escapeHTML(ownerLabel)} · ${escapeHTML(card.name)} · compra em ${new Date(`${expense.date}T12:00:00`).toLocaleDateString("pt-BR")}</small>
        ${shareDetails ? `<small>${isAdmin ? "Divisão desta parcela: " : ""}${shareDetails}</small>` : ""}
        ${ownerSelect}</div>
      <div class="expense-amount"><strong>${money(displayAmount)}</strong><small>${installmentText}</small>
        ${canEdit ? `<div class="record-actions"><button type="button" class="text-action" data-expense-edit="${escapeHTML(expense.id)}">${isUnassigned && !isAdmin ? "Editar detalhes" : "Editar"}</button>${isAdmin || expense.userId === activeUser?.id ? `<button type="button" class="text-action danger" data-expense-delete="${escapeHTML(expense.id)}">Excluir</button>` : ""}</div>` : ""}
      </div>
    </div>`;
  }).join("");
  element.querySelectorAll("[data-expense-edit]").forEach(button => button.addEventListener("click", () => openExpenseEdit(button.dataset.expenseEdit)));
  element.querySelectorAll("[data-expense-delete]").forEach(button => button.addEventListener("click", () => deleteExpense(button.dataset.expenseDelete)));
  element.querySelectorAll("[data-expense-owner]").forEach(select =>
    select.addEventListener("change", () => updateExpenseOwner(select))
  );
  if (elementId === "all-expenses") {
    element.querySelectorAll("[data-expense-select]").forEach(checkbox =>
      checkbox.addEventListener("change", updateBulkDeleteControls)
    );
    updateBulkDeleteControls();
  } else if (elementId === "my-expenses-list") {
    updateMyExpenseImageControls(rows.length);
  }
}

function renderExpenseContext(filters) {
  const selectedCard = dashboardCardId === "all" ? null : getCard(dashboardCardId);
  const selectedOwner = expenseOwnerFilterId === null
    ? null
    : expenseOwnerFilterId === ""
      ? "Sem responsável"
      : getUser(expenseOwnerFilterId)?.name || "Membro";
  const period = new Date(`${billMonth}-01T12:00:00`).toLocaleDateString("pt-BR", {
    month: "long",
    year: "numeric"
  });
  const details = [
    `Fatura: ${period}`,
    `Cartão: ${selectedCard?.name || "Todos"}`,
    ...(activeUser?.role === "admin" ? [`Responsável: ${selectedOwner || "Todos"}`] : [])
  ];
  if (expenseRecordsMode) details.push("Visão: todos os registros");
  const activeFilters = [];
  if (filters.name) activeFilters.push(`Nome: ${filters.name}`);
  if (filters.minimumAmount) activeFilters.push(`Mínimo: ${money(filters.minimumAmount)}`);
  if (filters.maximumAmount) activeFilters.push(`Máximo: ${money(filters.maximumAmount)}`);
  if (filters.fromDate) activeFilters.push(`A partir de ${filters.fromDate}`);
  if (filters.toDate) activeFilters.push(`Até ${filters.toDate}`);
  if (activeFilters.length) details.push(`Filtros da seleção: ${activeFilters.join(", ")}`);
  $("#expense-context-label").textContent = details.join(" · ");

  const activeFilterCount = [filters.name, filters.minimumAmount, filters.maximumAmount,
    filters.fromDate, filters.toDate].filter(Boolean).length +
    (expenseOwnerFilterId !== null ? 1 : 0);
  const badge = $("#expense-filter-badge");
  badge.hidden = activeFilterCount === 0;
  badge.textContent = activeFilterCount;
  $("#expense-hamburger").setAttribute("aria-label",
    activeFilterCount
      ? `Abrir menu de filtros (${activeFilterCount} ativo${activeFilterCount > 1 ? "s" : ""}), lixeira e impressão`
      : "Abrir menu de filtros, lixeira e impressão");
  const currentMonth = new Date().toISOString().slice(0, 7);
  const hasActiveFilters = billMonth !== currentMonth ||
    dashboardCardId !== "all" ||
    expenseOwnerFilterId !== null ||
    expenseRecordsMode ||
    activeFilters.length > 0;
  $("#clear-all-expense-context").hidden = !hasActiveFilters;
}

function updateBulkDeleteControls() {
  const checkboxes = [...$("#all-expenses").querySelectorAll("[data-expense-select]")];
  const selectedCount = checkboxes.filter(checkbox => checkbox.checked).length;
  const selectAll = $("#select-all-expenses");
  selectAll.disabled = checkboxes.length === 0;
  selectAll.checked = checkboxes.length > 0 && selectedCount === checkboxes.length;
  selectAll.indeterminate = selectedCount > 0 && selectedCount < checkboxes.length;
  const isAdmin = activeUser?.role === "admin";
  const deleteButton = $("#delete-selected-expenses");
  deleteButton.hidden = !isAdmin;
  deleteButton.disabled = selectedCount === 0;
  deleteButton.textContent = selectedCount
    ? `Excluir selecionadas (${selectedCount})`
    : "Excluir selecionadas";
  const claimButton = $("#claim-selected-expenses");
  claimButton.disabled = selectedCount === 0;
  claimButton.textContent = selectedCount
    ? `Marcar como minhas (${selectedCount})`
    : "Marcar como minhas";
}

function updateMyExpenseImageControls(rowCount) {
  const downloadButton = $("#download-my-expenses-jpeg");
  downloadButton.disabled = rowCount === 0;
}

function fitCanvasText(context, value, maxWidth) {
  let text = String(value ?? "");
  if (context.measureText(text).width <= maxWidth) return text;
  while (text.length && context.measureText(`${text}…`).width > maxWidth) text = text.slice(0, -1);
  return `${text}…`;
}

async function buildMyExpensesJpeg(rows, member = activeUser) {
  const width = 1200;
  const padding = 64;
  const rowHeight = 100;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = 330 + rows.length * rowHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Não foi possível preparar a imagem neste navegador.");

  context.fillStyle = "#f5f3ee";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#2c2a35";
  context.font = "700 40px Arial, sans-serif";
  context.fillText(member?.id === activeUser?.id ? "Minhas compras" : `Compras de ${member?.name || "membro"}`, padding, 76);
  context.fillStyle = "#686575";
  context.font = "22px Arial, sans-serif";
  const cardLabel = dashboardCardId === "all" ? "Todos os cartões" : getCard(dashboardCardId).name;
  context.fillText(`${member?.name || "Usuário"} · ${cardLabel} · Fatura ${billMonth}`, padding, 116);

  const totalCents = rows.reduce(
    (sum, row) => sum + Math.round(getUserExpenseAmount(row, member?.id) * 100),
    0
  );
  context.fillStyle = "#ffffff";
  context.fillRect(padding, 150, width - padding * 2, 78);
  context.fillStyle = "#686575";
  context.font = "20px Arial, sans-serif";
  context.fillText(`${rows.length} ${rows.length === 1 ? "compra incluída" : "compras incluídas"}`, padding + 24, 182);
  context.fillStyle = "#5d49bd";
  context.font = "700 28px Arial, sans-serif";
  context.textAlign = "right";
  context.fillText(money(totalCents / 100), width - padding - 24, 198);
  context.textAlign = "left";

  rows.forEach((row, index) => {
    const { expense, installment } = row;
    const top = 246 + index * rowHeight;
    context.fillStyle = "#ffffff";
    context.fillRect(padding, top, width - padding * 2, 88);
    context.fillStyle = "#2c2a35";
    context.font = "700 22px Arial, sans-serif";
    context.fillText(fitCanvasText(context, expense.description, 700), padding + 22, top + 34);
    context.fillStyle = "#686575";
    context.font = "17px Arial, sans-serif";
    const date = new Date(`${expense.date}T12:00:00`).toLocaleDateString("pt-BR");
    const installmentLabel = (installment.count > 1
      ? ` · Parcela ${installment.number}/${installment.count}`
      : "") + (expense.shares?.length ? " · sua parte" : "");
    context.fillText(fitCanvasText(context, `${getCard(expense.cardId).name} · ${date}${installmentLabel}`, 700), padding + 22, top + 64);
    context.fillStyle = "#2c2a35";
    context.font = "700 22px Arial, sans-serif";
    context.textAlign = "right";
    context.fillText(money(getUserExpenseAmount(row, member?.id)), width - padding - 22, top + 52);
    context.textAlign = "left";
  });

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(image => {
      if (image) resolve(image);
      else reject(new Error("O navegador não conseguiu gerar o arquivo JPEG."));
    }, "image/jpeg", 0.92);
  });
  return blob;
}

async function markInvoicePaid(button) {
  const cardId = button.dataset.markInvoicePaid;
  const invoiceMonth = button.dataset.invoiceMonth;
  const card = getCard(cardId);
  const rows = getMonthExpenseRows(expenses, invoiceMonth);
  const balance = invoiceBalance(rows, invoicePayments, cardId, invoiceMonth);
  if (balance.openCents <= 0) return;
  const typed = prompt(
    `Registrar pagamento da fatura ${card.name} de ${invoiceMonth}.\n` +
    `Total atual: ${money(balance.gross)} · já pago: ${money(balance.paid)} · saldo em aberto: ${money(balance.open)}.\n` +
    "Valor do pagamento (pode ser parcial):",
    balance.open.toFixed(2).replace(".", ",")
  );
  if (typed === null) return;
  const amount = parseAmount(typed);
  const amountCents = Math.round(amount * 100);
  if (!Number.isFinite(amount) || amountCents <= 0 || amountCents > balance.openCents) {
    alert(`Informe um valor entre R$ 0,01 e o saldo em aberto de ${money(balance.open)}.`);
    return;
  }
  const currentMonth = new Date().toLocaleDateString("en-CA", {
    timeZone: "America/Sao_Paulo"
  }).slice(0, 7);
  const confirmFutureMonth = invoiceMonth > currentMonth
    ? confirm(`A fatura de ${invoiceMonth} é de um mês futuro. Registrar o pagamento mesmo assim?`)
    : false;
  if (invoiceMonth > currentMonth && !confirmFutureMonth) return;

  button.disabled = true;
  try {
    await api(`/api/cards/${encodeURIComponent(cardId)}/invoice-payments`, {
      method: "POST",
      body: JSON.stringify({ month: invoiceMonth, amountCents, confirmFutureMonth })
    });
    await refreshSession();
    showToast(amountCents < balance.openCents
      ? "Pagamento parcial registrado. O saldo pendente continua em aberto."
      : "Fatura registrada como paga.");
  } catch (error) {
    alert(error.message);
    if (button.isConnected) button.disabled = false;
  }
}

async function undoInvoicePayment(button) {
  const cardId = button.dataset.undoInvoicePayment;
  const invoiceMonth = button.dataset.invoiceMonth;
  const card = getCard(cardId);
  const payment = getInvoicePayment(cardId, invoiceMonth);
  if (!confirm(
    `Desfazer o pagamento registrado da fatura ${card.name} de ${invoiceMonth} ` +
    `(${money(Number(payment?.paidAmountCents || 0) / 100)})? O saldo volta a ficar em aberto.`
  )) return;
  button.disabled = true;
  try {
    await api(`/api/cards/${encodeURIComponent(cardId)}/invoice-payments?month=${encodeURIComponent(invoiceMonth)}`, {
      method: "DELETE",
      body: "{}"
    });
    await refreshSession();
    showToast("Pagamento desfeito. O saldo voltou a ficar em aberto.");
  } catch (error) {
    alert(error.message);
    if (button.isConnected) button.disabled = false;
  }
}

function openExpenseResults({ ownerId = null, cardId, showAllRecords = false }) {
  const isAdmin = activeUser?.role === "admin";
  const showOwnPurchases = !isAdmin && ownerId === activeUser?.id;
  expenseOwnerFilterId = isAdmin && !showOwnPurchases ? ownerId : null;
  expenseRecordsMode = isAdmin && !showOwnPurchases ? showAllRecords : false;
  if (cardId !== undefined) {
    dashboardCardId = cardId;
    $("#dashboard-card").value = cardId;
  }
  document.querySelectorAll(".expense-filter").forEach(input => { input.value = ""; });
  renderDashboard();
  document.querySelector(`[data-expense-subpage="${showOwnPurchases ? "mine" : "selection"}"]`).click();
  document.querySelector('[data-page="expenses"]').click();
}

function renderDashboard() {
  const isAdmin = activeUser?.role === "admin";
  const monthRows = getMonthExpenseRows(expenses, billMonth);
  const rows = getDashboardRows(expenses, billMonth, dashboardCardId);
  // Membro só enxerga os próprios valores: totais, resumo e CSV usam apenas
  // as linhas dele (próprias + parte dele nas divididas), nunca as sem
  // responsável nem as de outros membros.
  const ownRows = rows.filter(row => getUserExpenseAmount(row, activeUser?.id) !== 0);
  const ownMonthRows = monthRows.filter(row => getUserExpenseAmount(row, activeUser?.id) !== 0);
  const reportRows = isAdmin ? rows : ownRows;
  const effectiveOwnerFilterId = isAdmin ? expenseOwnerFilterId : null;
  const effectiveRecordsMode = isAdmin && expenseRecordsMode;
  $("#expense-filter-owner").value = expenseOwnerFilterId ?? "__all__";
  const filters = {
    name: $("#expense-filter-name").value,
    minimumAmount: $("#expense-filter-minimum").value,
    maximumAmount: $("#expense-filter-maximum").value,
    fromDate: $("#expense-filter-from").value,
    toDate: $("#expense-filter-to").value
  };
  const selectionRows = isAdmin
    ? rows
    : rows.filter(row => row.expense.userId === null && !row.expense.shares?.length);
  const ownerFilteredRows = effectiveOwnerFilterId === null
    ? selectionRows
    : effectiveOwnerFilterId === ""
      ? selectionRows.filter(row => row.expense.userId === null && !row.expense.shares?.length)
      : selectionRows.filter(row => row.expense.shares?.length
        ? row.expense.shares.some(share => share.userId === effectiveOwnerFilterId)
        : row.expense.userId === effectiveOwnerFilterId);
  const visibleExpenseRows = filterExpenseRows(
    ownerFilteredRows,
    filters,
    row => getExpenseListAmount(row, effectiveOwnerFilterId || null)
  );
  const myExpenseRows = ownRows;
  renderExpenseContext(filters);
  const scopedCardIds = [...new Set(rows.map(row => row.expense.cardId))];
  const scopedBalances = scopedCardIds.map(cardId =>
    invoiceBalance(monthRows, invoicePayments, cardId, billMonth));
  const totalCents = isAdmin
    ? scopedBalances.reduce((sum, balance) => sum + balance.openCents, 0)
    : ownRows.reduce((sum, row) => sum + Math.round(getUserExpenseAmount(row, member?.id) * 100), 0);
  const grossCents = scopedBalances.reduce((sum, balance) => sum + balance.grossCents, 0);
  const paidCents = scopedBalances.reduce((sum, balance) => sum + balance.paidCents, 0);
  const selectedCard = dashboardCardId === "all" ? null : getCard(dashboardCardId);
  $("#total-spend").previousElementSibling.textContent = isAdmin
    ? selectedCard ? `Saldo em aberto — ${selectedCard.name}` : "Saldo em aberto nesta fatura"
    : selectedCard ? `Você deve neste mês — ${selectedCard.name}` : "Você deve neste mês";
  $("#total-spend").textContent = money(totalCents / 100);
  $("#purchase-count").previousElementSibling.textContent = isAdmin ? "Compras na fatura" : "Suas compras na fatura";
  $("#purchase-count").textContent = reportRows.length;
  $("#installment-count").textContent = `${reportRows.filter(row => row.installment.count > 1).length} compras parceladas`;
  $("#card-count").previousElementSibling.textContent = isAdmin ? "Cartões cadastrados" : "Cartões liberados";
  $("#card-count").nextElementSibling.textContent = isAdmin ? "Em uso pela família" : "Com acesso para você";
  $("#card-count").textContent = cards.length;
  $("#user-chart-panel").hidden = !isAdmin;
  $("#card-chart-title").textContent = isAdmin ? "Saldo em aberto por cartão" : "Quanto você deve por cartão";
  $("#report-owners-title").textContent = isAdmin ? "Por pessoa" : "Você";
  $("#report-cards-title").textContent = isAdmin ? "Por cartão" : "Quanto você deve por cartão";
  $("#total-spend").nextElementSibling.textContent = isAdmin
    ? `Total atual ${money(grossCents / 100)} · pago ${money(paidCents / 100)} · em aberto ${money(totalCents / 100)}`
    : "Somando suas compras e sua parte nas divididas";
  // Chamada para o membro: cartão não liberado ou compras aguardando dono.
  const callout = $("#member-callout");
  const unassignedCount = isAdmin ? 0
    : rows.filter(row => row.expense.userId === null && !row.expense.shares?.length).length;
  if (!isAdmin && cards.length === 0) {
    callout.hidden = false;
    $("#member-callout-title").textContent = "Você ainda não tem cartão liberado";
    $("#member-callout-text").textContent = ownMonthRows.length
      ? "Sua parte nas compras divididas já aparece aqui. Peça ao administrador para liberar um cartão para você identificar e lançar compras."
      : "Peça ao administrador para liberar um cartão para você. Depois disso, suas compras aparecem aqui.";
    $("#member-callout-action").hidden = true;
  } else if (!isAdmin && unassignedCount > 0) {
    callout.hidden = false;
    $("#member-callout-title").textContent = unassignedCount === 1
      ? "1 compra aguardando você identificar"
      : `${unassignedCount} compras aguardando você identificar`;
    $("#member-callout-text").textContent = "São compras da fatura ainda sem dono. Marque as que são suas para entrarem no seu total.";
    const action = $("#member-callout-action");
    action.hidden = false;
    action.textContent = "Identificar agora";
  } else {
    callout.hidden = true;
  }
  const selectionHelp = $("#selection-help");
  selectionHelp.hidden = isAdmin;
  selectionHelp.textContent = "Marque as compras que são suas e toque em “Marcar como minhas”. Elas passam a entrar no seu total do mês.";
  const chartTotals = isAdmin ? summarizeOwners(rows, users) : [];
  const max = Math.max(...chartTotals.map(row => Math.abs(row.total)), 1);
  $("#user-chart").innerHTML = chartTotals.length ? chartTotals.map(row => `
    <button type="button" class="bar-row chart-link" data-expense-user="${escapeHTML(row.user.id)}" aria-label="Ver compras de ${escapeHTML(row.user.name)}">
      <span>${escapeHTML(row.user.name)}</span>
      <div class="bar"><div style="width:${Math.abs(row.total) / max * 100}%;background:${escapeHTML(row.user.color)}"></div></div>
      <span class="bar-value">${money(row.total)}</span>
    </button>`).join("") : '<div class="empty">Adicione membros para acompanhar os gastos.</div>';
  $("#user-chart").querySelectorAll("[data-expense-user]").forEach(button => button.addEventListener("click", () => {
    openExpenseResults({
      ownerId: button.dataset.expenseUser,
      showAllRecords: button.dataset.expenseUser !== ""
    });
  }));
  const cardTotals = summarizeCards(isAdmin ? monthRows : ownMonthRows, cards);
  const balanceFor = row => isAdmin
    ? invoiceBalance(monthRows, invoicePayments, row.card.id, billMonth)
    : { gross: row.total, paid: 0, open: row.total, openCents: Math.round(row.total * 100) };
  const amountDue = row => balanceFor(row).open;
  const cardMax = Math.max(...cardTotals.map(row => Math.abs(amountDue(row))), 1);
  $("#card-chart").innerHTML = cardTotals.length ? cardTotals.map(row => {
    const payment = getInvoicePayment(row.card.id, billMonth);
    const balance = balanceFor(row);
    const due = amountDue(row);
    return `
    <div class="invoice-card-row">
      <button type="button" class="bar-row card-bar-row chart-link" data-expense-card="${escapeHTML(row.card.id)}" aria-label="${isAdmin ? `Ver registros da fatura do cartão ${escapeHTML(row.card.name)}` : `Ver compras sem responsável do cartão ${escapeHTML(row.card.name)}`}">
        <span>${escapeHTML(row.card.name)}</span>
        <div class="bar"><div style="width:${Math.abs(due) / cardMax * 100}%;background:${dashboardCardId === "all" || dashboardCardId === row.card.id ? "#7059d8" : "#d9d6cf"}"></div></div>
        <span class="bar-value">${money(due)}</span>
      </button>
      ${isAdmin ? `<div class="invoice-paid-status" data-invoice-paid-status="${escapeHTML(row.card.id)}">
            <strong>${payment
              ? balance.openCents > 0 ? "Saldo pendente" : balance.openCents < 0 ? "Pago a maior" : "Fatura paga"
              : "Em aberto"}</strong>
            <small>Total ${money(balance.gross)} · pago ${money(balance.paid)} · em aberto ${money(balance.open)}${payment ? ` · ${new Date(payment.paidAt).toLocaleDateString("pt-BR")}` : ""}</small>
            <span class="invoice-payment-actions">
              ${balance.openCents > 0
                ? `<button type="button" class="secondary invoice-paid-action" data-mark-invoice-paid="${escapeHTML(row.card.id)}" data-invoice-month="${escapeHTML(billMonth)}">${payment ? "Complementar pagamento" : "Registrar pagamento"}</button>`
                : ""}
              ${payment
                ? `<button type="button" class="text-action" data-undo-invoice-payment="${escapeHTML(row.card.id)}" data-invoice-month="${escapeHTML(billMonth)}">Desfazer pagamento</button>`
                : ""}
            </span>
          </div>` : ""}
    </div>`;
  }).join("") : '<div class="empty">Nenhum cartão cadastrado.</div>';
  $("#card-chart").querySelectorAll("[data-expense-card]").forEach(button => button.addEventListener("click", () => {
    openExpenseResults({ cardId: button.dataset.expenseCard, showAllRecords: true });
  }));
  $("#card-chart").querySelectorAll("[data-mark-invoice-paid]").forEach(button =>
    button.addEventListener("click", () => markInvoicePaid(button))
  );
  $("#card-chart").querySelectorAll("[data-undo-invoice-payment]").forEach(button =>
    button.addEventListener("click", () => undoInvoicePayment(button))
  );
  const selectedOwner = effectiveOwnerFilterId === null
    ? null
    : effectiveOwnerFilterId === ""
      ? "Sem responsável"
      : getUser(effectiveOwnerFilterId)?.name || "Membro";
  $("#selection-expense-title").textContent = selectedOwner
    ? `Compras de ${selectedOwner}`
    : effectiveRecordsMode
      ? "Registros da fatura"
      : isAdmin ? "Compras e parcelas" : "Compras sem responsável";
  $("#clear-expense-owner-filter").hidden = !selectedOwner && !effectiveRecordsMode;
  $("#clear-expense-owner-filter").textContent = selectedOwner ? "Limpar filtro" : "Voltar à seleção";
  const reportContextUserId = isAdmin ? effectiveOwnerFilterId : activeUser?.id;
  const scopedReportRows = isAdmin ? visibleExpenseRows : ownRows;
  lastReportRows = scopedReportRows;
  lastReportContextUserId = reportContextUserId;
  lastReportScopeLabel = $("#expense-context-label").textContent;
  const reportScope = $("#report-scope");
  if (reportScope) {
    reportScope.textContent =
      `Escopo: ${lastReportScopeLabel}. Por pessoa e por cartão são visões alternativas do mesmo total — não some as duas.`;
  }
  const monthlyReport = buildMonthlyReport(scopedReportRows, users, cards, {
    contextUserId: reportContextUserId,
    payments: invoicePayments,
    month: billMonth
  });
  $("#monthly-report-owners").innerHTML = monthlyReport.owners.length
    ? monthlyReport.owners.map(row => `<tr><td>${escapeHTML(row.user.name)}</td><td>${row.count}</td><td>${money(row.total)}</td></tr>`).join("")
    : `<tr><td colspan="3" class="empty">${isAdmin ? "Nenhuma compra nesta fatura." : "Você ainda não tem compras nesta fatura. Marque as suas em Compras ou lance uma nova."}</td></tr>`;
  $("#monthly-report-cards").innerHTML = monthlyReport.cards.length
    ? monthlyReport.cards.map(row => `<tr><td>${escapeHTML(row.card.name)}</td><td>${row.count}</td><td>${money(row.total)}</td></tr>`).join("")
    : '<tr><td colspan="3" class="empty">Nenhum cartão cadastrado.</td></tr>';
  $("#download-monthly-report").disabled = scopedReportRows.length === 0;
  renderExpenseList(
    "all-expenses",
    visibleExpenseRows.slice().reverse(),
    visibleExpenseRows.length !== ownerFilteredRows.length,
    isAdmin
      ? "Nenhuma compra nesta fatura"
      : "Nenhuma compra aguardando identificação nesta fatura. Quando a fatura for importada, as compras sem dono aparecem aqui para você marcar as suas.",
    effectiveOwnerFilterId || null
  );
  renderExpenseList(
    "my-expenses-list",
    myExpenseRows.slice().reverse(),
    false,
    isAdmin
      ? "Você ainda não tem compras nesta fatura."
      : "Você ainda não tem compras nesta fatura. Marque as suas na aba “Para identificar” ou toque em “Nova compra”."
  );
}

document.querySelectorAll(".expense-filter").forEach(input =>
  input.addEventListener("input", renderDashboard)
);
$("#expense-filter-owner").addEventListener("change", event => {
  expenseOwnerFilterId = event.currentTarget.value === "__all__" ? null : event.currentTarget.value;
  renderDashboard();
});
$("#clear-all-expense-context").addEventListener("click", () => {
  billMonth = new Date().toISOString().slice(0, 7);
  dashboardCardId = "all";
  expenseOwnerFilterId = null;
  expenseRecordsMode = false;
  $("#bill-month").value = billMonth;
  $("#dashboard-card").value = dashboardCardId;
  document.querySelectorAll(".expense-filter").forEach(input => { input.value = ""; });
  renderDashboard();
});
$("#clear-expense-filters").addEventListener("click", () => {
  document.querySelectorAll(".expense-filter").forEach(input => { input.value = ""; });
  expenseOwnerFilterId = null;
  renderDashboard();
});
$("#clear-expense-owner-filter").addEventListener("click", () => {
  expenseOwnerFilterId = null;
  expenseRecordsMode = false;
  renderDashboard();
});

$("#member-callout-action").addEventListener("click", () => openExpenseResults({}));
$("#open-how-to").addEventListener("click", () => {
  const isAdmin = activeUser?.role === "admin";
  $("#how-to-member").hidden = isAdmin;
  $("#how-to-admin").hidden = !isAdmin;
  open("#how-to-modal");
});
$("#select-all-expenses").addEventListener("change", event => {
  $("#all-expenses").querySelectorAll("[data-expense-select]").forEach(checkbox => {
    checkbox.checked = event.currentTarget.checked;
  });
  updateBulkDeleteControls();
});
$("#claim-selected-expenses").addEventListener("click", async () => {
  const ids = [...$("#all-expenses").querySelectorAll("[data-expense-select]:checked")]
    .map(checkbox => checkbox.dataset.expenseSelect);
  if (!ids.length) return;
  if (!confirmSplitRemoval(expenses.filter(expense => ids.includes(expense.id)))) return;
  const button = $("#claim-selected-expenses");
  button.disabled = true;
  try {
    await api("/api/expenses/bulk-assign-to-me", {
      method: "POST",
      body: JSON.stringify({ ids, confirmSplitRemoval: true })
    });
    await refreshSession();
    showToast(ids.length === 1 ? "Compra marcada como sua." : `${ids.length} compras marcadas como suas.`);
  } catch (error) {
    alert(error.message);
    updateBulkDeleteControls();
  }
});
$("#delete-selected-expenses").addEventListener("click", async () => {
  const ids = [...$("#all-expenses").querySelectorAll("[data-expense-select]:checked")]
    .map(checkbox => checkbox.dataset.expenseSelect);
  if (!ids.length || !confirm(`Excluir ${ids.length} compra(s) selecionada(s)? Elas vão para a lixeira e podem ser restauradas.`)) return;
  const button = $("#delete-selected-expenses");
  button.disabled = true;
  try {
    await api("/api/expenses/bulk-delete", {
      method: "POST",
      body: JSON.stringify({ ids })
    });
    await refreshSession();
    showToast(ids.length === 1 ? "Compra excluída." : `${ids.length} compras excluídas.`, {
      label: "Desfazer",
      run: async () => {
        await api("/api/expenses/bulk-restore", { method: "POST", body: JSON.stringify({ ids }) });
        await refreshSession();
        showToast(ids.length === 1 ? "Compra restaurada." : `${ids.length} compras restauradas.`);
      }
    });
  } catch (error) {
    alert(error.message);
    updateBulkDeleteControls();
  }
});

function renderCards() {
  $("#card-grid").innerHTML = cards.length ? cards.map((card, index) => `
    <article class="bank-card" style="background:${index % 2 ? "linear-gradient(135deg,#3a3a42,#16171b)" : "linear-gradient(135deg,#7059d8,#4e3aa2)"}">
      <small>CARTÃO FAMÍLIA</small><strong>${escapeHTML(card.name)}</strong>
      ${card.limitAmount ? `<span>Limite ${money(card.limitAmount)}</span>` : ""}
      <span class="digits">•••• •••• •••• ${escapeHTML(card.digits)}</span>
      ${activeUser?.role === "admin" ? `<div class="card-actions"><button type="button" data-card-edit="${escapeHTML(card.id)}">Editar</button><button type="button" data-card-delete="${escapeHTML(card.id)}">Excluir</button></div>` : ""}
    </article>`).join("") : '<div class="empty">Nenhum cartão cadastrado</div>';
  $("#card-grid").querySelectorAll("[data-card-edit]").forEach(button => button.addEventListener("click", () => openCardEdit(button.dataset.cardEdit)));
  $("#card-grid").querySelectorAll("[data-card-delete]").forEach(button => button.addEventListener("click", () => deleteCard(button.dataset.cardDelete)));
}

function renderCategories() {
  $("#category-grid").innerHTML = categories.length ? categories.map(category => `
    <div class="management-item"><div><strong>${escapeHTML(category.name)}</strong><small>Categoria</small></div>
      ${activeUser?.role === "admin" ? `<div class="record-actions"><button type="button" class="text-action" data-category-edit="${escapeHTML(category.id)}">Editar</button><button type="button" class="text-action danger" data-category-delete="${escapeHTML(category.id)}">Excluir</button></div>` : ""}
    </div>`).join("") : '<div class="empty">Nenhuma categoria cadastrada.</div>';
  $("#category-grid").querySelectorAll("[data-category-edit]").forEach(button => button.addEventListener("click", () => openCategoryEdit(button.dataset.categoryEdit)));
  $("#category-grid").querySelectorAll("[data-category-delete]").forEach(button => button.addEventListener("click", () => deleteCategory(button.dataset.categoryDelete)));
}

function renderBudgets() {
  $("#budget-grid").innerHTML = budgets.length ? budgets.map(budget => {
    const category = categories.find(item => item.id === budget.categoryId);
    const user = users.find(item => item.id === budget.userId);
    const scope = category?.name || user?.name || "Família inteira";
    return `<div class="management-item"><div><strong>${money(budget.amount)}</strong><small>${budget.month} · ${escapeHTML(scope)}</small></div>
      ${activeUser?.role === "admin" ? `<div class="record-actions"><button type="button" class="text-action" data-budget-edit="${escapeHTML(budget.id)}">Editar</button><button type="button" class="text-action danger" data-budget-delete="${escapeHTML(budget.id)}">Excluir</button></div>` : ""}</div>`;
  }).join("") : '<div class="empty">Nenhum orçamento cadastrado.</div>';
  $("#budget-grid").querySelectorAll("[data-budget-edit]").forEach(button => button.addEventListener("click", () => openBudgetEdit(button.dataset.budgetEdit)));
  $("#budget-grid").querySelectorAll("[data-budget-delete]").forEach(button => button.addEventListener("click", () => deleteBudget(button.dataset.budgetDelete)));
}

function renderUsers() {
  $("#user-grid").innerHTML = users.map(user => {
    const total = getMonthExpenseRows(expenses, billMonth)
      .reduce((sum, row) => sum + getUserExpenseAmount(row, user.id), 0);
    const cardNames = (user.cardIds || []).map(id => cards.find(card => card.id === id)?.name).filter(Boolean);
    const cardAccess = user.role === "admin" ? "Todos os cartões" : cardNames.join(", ") || "Nenhum cartão autorizado";
    return `<article class="user-card"><div class="avatar" style="background:${escapeHTML(user.color)}">${escapeHTML(avatarGlyph(user.avatar))}</div>
      <div><strong>${escapeHTML(user.name)}</strong><small>${escapeHTML(user.email)} · ${escapeHTML(user.role)} · ${money(total)} nesta fatura<br>Acesso às faturas: ${escapeHTML(cardAccess)}</small>
        ${activeUser?.role === "admin" ? `<div class="record-actions"><button type="button" class="text-action" data-user-edit="${escapeHTML(user.id)}">Editar</button><button type="button" class="text-action" data-user-password="${escapeHTML(user.id)}">Alterar senha</button>${user.id !== activeUser.id ? `<button type="button" class="text-action danger" data-user-delete="${escapeHTML(user.id)}">Excluir</button>` : ""}</div>` : ""}
      </div></article>`;
  }).join("");
  $("#user-grid").querySelectorAll("[data-user-edit]").forEach(button => button.addEventListener("click", () => openUserEdit(button.dataset.userEdit)));
  $("#user-grid").querySelectorAll("[data-user-delete]").forEach(button => button.addEventListener("click", () => deleteUser(button.dataset.userDelete)));
  $("#user-grid").querySelectorAll("[data-user-password]").forEach(button => button.addEventListener("click", () => openUserPassword(button.dataset.userPassword)));
}

function renderTrash() {
  const trashButton = document.querySelector('[data-expense-subpage="trash"]');
  if (trashButton) trashButton.textContent = deletedExpenses.length ? `Lixeira (${deletedExpenses.length})` : "Lixeira";
  const element = $("#trash-expenses-list");
  if (!element) return;
  if (!deletedExpenses.length) {
    element.innerHTML = '<div class="empty">Nenhuma compra excluída</div>';
    return;
  }
  element.innerHTML = deletedExpenses.map(expense => {
    const card = cards.find(item => item.id === expense.cardId) || { name: expense.cardName || "Cartão da família" };
    const ownerLabel = expense.shares?.length
      ? `Dividida entre ${expense.shares.length} participantes`
      : expense.userName || "Sem responsável";
    const deletedDate = expense.deletedAt
      ? new Date(expense.deletedAt).toLocaleDateString("pt-BR")
      : "";
    const installmentLabel = expense.installments > 1 ? ` · ${expense.installments}x` : "";
    const amountLabel = expense.amountIsInstallment
      ? expense.installments > 1
        ? `parcela · total ${money(Number(expense.amount) * expense.installments)}`
        : "valor da fatura"
      : expense.installments > 1 ? "total da compra" : "valor da compra";
    return `<div class="expense-item trash-item">
      <div class="expense-icon">🗑</div>
      <div class="expense-info"><strong>${escapeHTML(expense.description)}</strong>
        <small>${escapeHTML(ownerLabel)} · ${escapeHTML(card.name)} · compra em ${new Date(`${expense.date}T12:00:00`).toLocaleDateString("pt-BR")}${installmentLabel}</small>
        <small>Excluída em ${escapeHTML(deletedDate)}${expense.deletedByName ? ` por ${escapeHTML(expense.deletedByName)}` : ""}</small>
        <div class="record-actions trash-actions">
          <button type="button" class="text-action" data-expense-restore="${escapeHTML(expense.id)}">Restaurar</button>
          <button type="button" class="text-action danger" data-expense-permanent-delete="${escapeHTML(expense.id)}">Excluir definitivamente</button>
        </div>
      </div>
      <div class="expense-amount"><strong>${money(expense.amount)}</strong><small>${escapeHTML(amountLabel)}</small></div>
    </div>`;
  }).join("");
  element.querySelectorAll("[data-expense-restore]").forEach(button =>
    button.addEventListener("click", () => restoreExpense(button.dataset.expenseRestore)));
  element.querySelectorAll("[data-expense-permanent-delete]").forEach(button =>
    button.addEventListener("click", () => permanentlyDeleteExpense(button.dataset.expensePermanentDelete)));
}

async function restoreExpense(id) {
  try {
    await api(`/api/expenses/${encodeURIComponent(id)}/restore`, { method: "POST", body: "{}" });
    await refreshSession();
    showToast("Compra restaurada.");
  } catch (error) { alert(error.message); }
}

async function permanentlyDeleteExpense(id) {
  const expense = deletedExpenses.find(item => item.id === id);
  if (!confirm(`Excluir definitivamente "${expense?.description || "esta compra"}"? Esta ação não pode ser desfeita.`)) return;
  try {
    await api(`/api/expenses/${encodeURIComponent(id)}/permanent`, { method: "DELETE", body: "{}" });
    await refreshSession();
    showToast("Compra excluída definitivamente.");
  } catch (error) { alert(error.message); }
}

function render() {
  const isAdmin = activeUser?.role === "admin";
  $("#open-card").hidden = !isAdmin;
  $("#open-user").hidden = !isAdmin;
  $("#open-category").hidden = !isAdmin;
  $("#open-budget").hidden = !isAdmin;
  document.querySelector('[data-page="users"]').hidden = !isAdmin;
  document.querySelector('[data-page="cards"]').hidden = false;
  $("#management-grid").hidden = !isAdmin;
  document.querySelector('[data-expense-subpage="selection"]').textContent =
    isAdmin ? "Seleção de compras" : "Para identificar";
  renderOptions();
  renderDashboard();
  renderTrash();
  renderCards();
  renderCategories();
  renderBudgets();
  renderUsers();
}

async function refreshSession() {
  const data = await api("/api/session");
  applySession(data);
}

onSubmit("#login-form", async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  try {
    const data = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: form.get("email"), password: form.get("password") })
    });
    $("#login-error").textContent = "";
    applySession(data);
  } catch (error) {
    $("#login-error").textContent = error.message;
  }
});

$("#open-signup").addEventListener("click", () => open("#signup-modal"));
onSubmit("#signup-form", async event => {
  event.preventDefault();
  $("#signup-error").textContent = "";
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  try {
    const data = await api("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({
        name: form.get("name"),
        email: form.get("email"),
        password: form.get("password"),
        inviteCode: form.get("inviteCode")
      })
    });
    formElement.reset();
    $("#signup-modal").close();
    applySession(data);
  } catch (error) {
    $("#signup-error").textContent = error.message;
  }
});

$("#open-forgot-password").addEventListener("click", () => open("#forgot-password-modal"));
onSubmit("#forgot-password-form", async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  try {
    await api("/api/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify({ email: form.get("email") })
    });
    $("#forgot-password-modal").close();
    alert("Se o e-mail estiver cadastrado, você receberá as instruções de recuperação.");
  } catch (error) { alert(error.message); }
});

onSubmit("#reset-password-form", async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const password = String(form.get("password"));
  const confirmation = String(form.get("passwordConfirmation"));
  if (password !== confirmation) {
    $("#reset-password-error").textContent = "As senhas não coincidem.";
    return;
  }
  try {
    await api("/api/auth/reset-password", {
      method: "POST",
      body: JSON.stringify({ token: form.get("token"), password })
    });
    $("#reset-password-modal").close();
    alert("Senha alterada com sucesso.");
  } catch (error) {
    $("#reset-password-error").textContent = error.message;
  }
});

$("#logout").addEventListener("click", async () => {
  try { await api("/api/auth/logout", { method: "POST", body: "{}" }); } catch { /* limpa mesmo assim */ }
  clearSessionState();
  $("#app-shell").hidden = true;
  $("#login-screen").hidden = false;
});

document.querySelectorAll("[data-expense-subpage]").forEach(button => button.addEventListener("click", () => {
  if (button.dataset.expenseSubpage === "trash") {
    $("#expense-menu-panel").hidden = true;
    $("#expense-hamburger").setAttribute("aria-expanded", "false");
  }
  expenseSubpage = button.dataset.expenseSubpage;
  document.querySelectorAll("[data-expense-subpage]").forEach(item => {
    const isActive = item === button;
    item.classList.toggle("active", isActive);
    item.setAttribute("aria-pressed", String(isActive));
  });
  $("#expense-selection").classList.toggle("active", expenseSubpage === "selection");
  $("#my-expenses").classList.toggle("active", expenseSubpage === "mine");
  $("#expense-trash").classList.toggle("active", expenseSubpage === "trash");
  if ($("#expenses").classList.contains("active")) {
    $("#page-title").textContent = expenseSubpage === "mine" ? "Minhas compras"
      : expenseSubpage === "trash" ? "Lixeira"
      : activeUser?.role === "admin" ? "Seleção de compras" : "Para identificar";
  }
}));

document.querySelectorAll(".nav-item").forEach(button => button.addEventListener("click", () => {
  document.querySelectorAll(".nav-item").forEach(item => item.classList.toggle("active", item === button));
  document.querySelectorAll(".page").forEach(page => page.classList.toggle("active", page.id === button.dataset.page));
  $("#app-shell").classList.toggle("dashboard-active", button.dataset.page === "dashboard");
  $("#dashboard-filters").classList.remove("open");
  $("#toggle-dashboard-filters").setAttribute("aria-expanded", "false");
  $("#toggle-dashboard-filters").setAttribute("aria-label", "Abrir filtros de fatura e cartão");
  const titles = {
    dashboard: "Visão geral",
    expenses: expenseSubpage === "mine" ? "Minhas compras"
      : expenseSubpage === "trash" ? "Lixeira"
      : activeUser?.role === "admin" ? "Seleção de compras" : "Para identificar",
    cards: "Cartões",
    users: "Usuários",
    invoice: "Importar fatura"
  };
  $("#page-title").textContent = titles[button.dataset.page];
}));

$("#toggle-dashboard-filters").addEventListener("click", event => {
  const button = event.currentTarget;
  const expanded = button.getAttribute("aria-expanded") === "true";
  button.setAttribute("aria-expanded", String(!expanded));
  $("#dashboard-filters").classList.toggle("open", !expanded);
  button.setAttribute("aria-label", expanded ? "Abrir filtros de fatura e cartão" : "Fechar filtros de fatura e cartão");
});

$("#bill-month").value = billMonth;
renderColorPicker("#user-form [name=color]", "#user-color-picker");
renderColorPicker("#category-form [name=color]", "#category-color-picker");
$("#bill-month").addEventListener("change", event => {
  if (event.target.value) { billMonth = event.target.value; renderDashboard(); renderUsers(); }
});
$("#dashboard-card").addEventListener("change", event => {
  dashboardCardId = event.target.value;
  renderDashboard();
});
$("#download-monthly-report").addEventListener("click", () => {
  const report = buildMonthlyReport(lastReportRows, users, cards, {
    contextUserId: lastReportContextUserId,
    payments: invoicePayments,
    month: billMonth
  });
  const blob = new Blob(
    [buildMonthlyReportCsv(report, billMonth, lastReportScopeLabel)],
    { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `relatorio-compras-${billMonth}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
});
$("#download-my-expenses-jpeg").addEventListener("click", async () => {
  const rows = getDashboardRows(expenses, billMonth, dashboardCardId)
    .filter(row => getUserExpenseAmount(row, activeUser?.id) !== 0);
  if (!rows.length) return;

  try {
    const blob = await buildMyExpensesJpeg(rows);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `minhas-compras-${billMonth}.jpg`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  } catch (error) {
    alert(error.message);
  }
});

$("#expense-hamburger").addEventListener("click", () => {
  const panel = $("#expense-menu-panel");
  panel.hidden = !panel.hidden;
  $("#expense-hamburger").setAttribute("aria-expanded", String(!panel.hidden));
});
$("#print-member-expenses").addEventListener("click", async () => {
  if (activeUser?.role !== "admin") return;
  const member = getUser($("#member-print-user").value);
  if (!member) return;
  const rows = getDashboardRows(expenses, billMonth, dashboardCardId)
    .filter(row => row.expense.shares?.length
      ? row.expense.shares.some(share => share.userId === member.id)
      : row.expense.userId === member.id);
  if (!rows.length) {
    alert(`${member.name} não tem compras neste cartão/mês.`);
    return;
  }
  try {
    const blob = await buildMyExpensesJpeg(rows, member);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `compras-${member.name.toLowerCase().replace(/[^a-z0-9]+/gi, "-")}-${billMonth}.jpg`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    showToast(`JPEG de ${member.name} gerado com o total do mês/cartão.`);
  } catch (error) {
    alert(error.message);
  }
});

const open = selector => $(selector).showModal();
$("#profile-avatar").innerHTML = avatarOptions.map(([value, label, glyph]) =>
  `<option value="${escapeHTML(value)}">${escapeHTML(glyph)} ${escapeHTML(label)}</option>`
).join("");
$("#profile-color").innerHTML = colorOptions.map(([value, label]) =>
  `<option value="${escapeHTML(value)}">${escapeHTML(label)}</option>`
).join("");
function openProfile() {
  $("#profile-form [name=name]").value = activeUser.name;
  $("#profile-avatar").value = activeUser.avatar || "person";
  $("#profile-color").value = activeUser.color || colorOptions[0][0];
  renderColorPicker("#profile-color", "#profile-color-picker");
  $("#profile-link-section").hidden = !canLinkInvitation;
  $("#profile-invite-code").value = "";
  $("#profile-link-error").textContent = "";
  open("#profile-modal");
}
$("#open-profile").addEventListener("click", openProfile);
$("#open-profile-header").addEventListener("click", openProfile);
onSubmit("#profile-form", async event => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  try {
    await api("/api/profile", {
      method: "PATCH",
      body: JSON.stringify({
        name: form.get("name"),
        avatar: form.get("avatar"),
        color: form.get("color")
      })
    });
    await refreshSession();
    $("#profile-modal").close();
  } catch (error) {
    alert(error.message);
  }
});
$("#link-profile").addEventListener("click", async () => {
  const button = $("#link-profile");
  $("#profile-link-error").textContent = "";
  button.disabled = true;
  try {
    const data = await api("/api/profile/link-invitation", {
      method: "POST",
      body: JSON.stringify({ code: $("#profile-invite-code").value })
    });
    applySession(data);
    $("#profile-modal").close();
    alert(`Conta vinculada com o perfil de ${data.user.role === "admin" ? "administrador" : "membro"}.`);
  } catch (error) {
    $("#profile-link-error").textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
const monthLabel = month => {
  const [year, monthNumber] = String(month || "").split("-").map(Number);
  if (!year || !monthNumber) return "";
  return new Date(year, monthNumber - 1, 1)
    .toLocaleDateString("pt-BR", { month: "short", year: "numeric" });
};
const addMonths = (month, offset) => {
  const [year, monthNumber] = String(month || "").split("-").map(Number);
  if (!year || !monthNumber) return "";
  const date = new Date(year, monthNumber - 1 + offset, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
};

// Dica do parcelamento livre: deixa claro que o valor é o total (ou o da
// parcela, em compra vinda da fatura) e em quais faturas as parcelas
// restantes caem, a partir da parcela atual no mês de referência.
function updateInstallmentHint() {
  const installments = Number($('#expense-form [name="installments"]').value) || 1;
  const current = Number($('#expense-form [name="currentInstallment"]').value) || 1;
  const referenceMonth = $('#expense-form [name="installmentReferenceMonth"]').value;
  const amountIsInstallment = $("#expense-form").dataset.amountIsInstallment === "true";
  const hint = $("#expense-installment-hint");
  if (installments <= 1) {
    hint.textContent = amountIsInstallment
      ? `Compra à vista lida da fatura, na fatura de ${monthLabel(referenceMonth)}.`
      : `Compra à vista, na fatura de ${monthLabel(referenceMonth)}. ` +
        "A data da compra pode ser de outro mês.";
    return;
  }
  const lastMonth = addMonths(referenceMonth, installments - current);
  const range = current === installments
    ? `parcela ${current}/${installments} em ${monthLabel(referenceMonth)}`
    : `parcela ${current}/${installments} em ${monthLabel(referenceMonth)} até ${installments}/${installments} em ${monthLabel(lastMonth)}`;
  const amountCents = Math.round(Number($('#expense-form [name="amount"]').value || 0) * 100);
  const zeroWarning = !amountIsInstallment && amountCents !== 0 &&
      Math.abs(amountCents) < installments
    ? " Atenção: o valor é pequeno para tantas parcelas e algumas ficarão em R$ 0,00."
    : "";
  hint.textContent = (amountIsInstallment
    ? `O valor é o de cada parcela: ${range}.`
    : `O valor total será dividido entre as ${installments} parcelas (diferença de no máximo R$ 0,01 entre elas): ${range}. Meses anteriores não ganham lançamento.`) + zeroWarning;
}

function openExpenseCreate() {
  if (!cards.length) {
    alert(activeUser?.role === "admin"
      ? "Cadastre um cartão antes de criar compras."
      : "Você ainda não tem acesso a nenhum cartão. Peça ao administrador para liberar um cartão.");
    return;
  }
  document.querySelectorAll('#expense-card option[data-temporary-card="true"]')
    .forEach(option => option.remove());
  $("#expense-form").reset();
  $("#expense-form").dataset.amountIsInstallment = "false";
  $("#expense-form").dataset.splitCustomized = "false";
  $("#expense-form").dataset.referenceMonthTouched = "false";
  $("#expense-form [name=id]").value = "";
  $("#expense-modal-title").textContent = "Nova compra";
  $("#expense-submit").textContent = "Salvar compra";
  $("#expense-amount-label").firstChild.textContent = "Valor total da compra";
  $('#expense-form [name="date"]').value = new Date().toISOString().slice(0, 10);
  $('#expense-form [name="installments"]').value = "1";
  $('#expense-form [name="currentInstallment"]').value = "1";
  $('#expense-form [name="installmentReferenceMonth"]').value =
    $('#expense-form [name="date"]').value.slice(0, 7);
  updateInstallmentHint();
  const userHint = $("#expense-user-hint");
  userHint.hidden = activeUser?.role === "admin";
  userHint.textContent = "A compra entra no seu nome. “Dividir para todos” reparte entre quem tem acesso a este cartão; em “Dividido por…” você escolhe quem participará.";
  renderSplitParticipants(activeUser ? [activeUser.id] : []);
  open("#expense-modal");
}
function openExpenseEdit(id, { splitSelected = false } = {}) {
  const expense = expenses.find(item => item.id === id);
  if (!expense) return;
  $("#expense-form [name=id]").value = expense.id;
  $("#expense-form [name=description]").value = expense.description;
  $("#expense-form [name=amount]").value = expense.amount;
  $("#expense-form [name=date]").value = expense.date;
  $("#expense-form").dataset.referenceMonthTouched = "false";
  $("#expense-form").dataset.amountIsInstallment = String(Boolean(expense.amountIsInstallment));
  const isShared = Boolean(expense.shares?.length);
  const isAdmin = activeUser?.role === "admin";
  $("#expense-form").dataset.splitCustomized = isShared && isAdmin ? "true" : "false";
  if (splitSelected || (isShared && isAdmin)) {
    $("#expense-form [name=user]").value = "__split_selected__";
    renderSplitParticipants(
      isShared && isAdmin
        ? expense.shares.map(share => share.userId)
        : activeUser ? [activeUser.id] : [],
      isShared && isAdmin
        ? Object.fromEntries(expense.shares.map(share => [share.userId, Number(share.amount).toFixed(2)]))
        : {}
    );
  } else {
    $("#expense-form [name=user]").value = isShared ? "__split__" : expense.userId || "";
    renderSplitParticipants(activeUser ? [activeUser.id] : []);
  }
  const cardSelect = $("#expense-form [name=card]");
  if (![...cardSelect.options].some(option => option.value === expense.cardId)) {
    // Compra própria/dividida em cartão sem acesso liberado: mostra o nome
    // do cartão sem liberar o cartão para novos lançamentos.
    const option = document.createElement("option");
    option.value = expense.cardId;
    option.dataset.temporaryCard = "true";
    option.textContent = expense.cardName || "Cartão da família";
    cardSelect.append(option);
  }
  cardSelect.value = expense.cardId;
  $("#expense-form [name=category]").value = expense.categoryId || "";
  $("#expense-form [name=status]").value = expense.status || "planned";
  $('#expense-form [name="installments"]').value = String(expense.installments || 1);
  $('#expense-form [name="currentInstallment"]').value = String(expense.installmentStartNumber || 1);
  $('#expense-form [name="installmentReferenceMonth"]').value =
    expense.installmentStartMonth || String(expense.date || "").slice(0, 7);
  $("#expense-amount-label").firstChild.textContent = expense.amountIsInstallment
    ? "Valor da parcela"
    : "Valor total da compra";
  updateInstallmentHint();
  updateExpenseSplitPanel();
  $("#expense-modal-title").textContent = "Editar compra";
  $("#expense-submit").textContent = "Salvar alterações";
  const userHint = $("#expense-user-hint");
  userHint.hidden = activeUser?.role === "admin";
  userHint.textContent = "A compra entra no seu nome. “Dividir para todos” reparte entre quem tem acesso a este cartão; em “Dividido por…” você escolhe quem participará.";
  open("#expense-modal");
}
async function deleteExpense(id) {
  if (!confirm("Excluir esta compra? Ela vai para a lixeira e pode ser restaurada.")) return;
  try {
    await api(`/api/expenses/${encodeURIComponent(id)}`, { method: "DELETE", body: "{}" });
    await refreshSession();
    showToast("Compra excluída.", {
      label: "Desfazer",
      run: async () => {
        await api(`/api/expenses/${encodeURIComponent(id)}/restore`, { method: "POST", body: "{}" });
        await refreshSession();
        showToast("Compra restaurada.");
      }
    });
  } catch (error) { alert(error.message); }
}
// Trocar responsável nunca altera parcela nem total da fatura — só
// redistribui entre pessoas. Apagar uma divisão existente pede
// confirmação mostrando os valores afetados neste mês.
function confirmSplitRemoval(expensesToChange) {
  const shared = expensesToChange.filter(expense => expense.shares?.length);
  if (!shared.length) return true;
  const details = shared.map(expense => {
    const row = getMonthExpenseRows([expense], billMonth)[0];
    const parts = row
      ? getInstallmentShares(expense, row.installment)
          .map(share => `${share.userName || getUser(share.userId)?.name || "Membro"} ${money(share.amount)}`)
          .join(" · ")
      : expense.shares.map(share =>
          `${share.userName || getUser(share.userId)?.name || "Membro"} ${money(share.amount)}`).join(" · ");
    return `• ${expense.description}: ${parts}`;
  }).join("\n");
  return confirm(
    "Apagar a divisão destas compras e deixar um único responsável?\n\n" +
    `${details}\n\nO valor da parcela e o total da fatura não mudam — só a redistribuição entre pessoas.`
  );
}

async function updateExpenseOwner(select) {
  const expense = expenses.find(item => item.id === select.dataset.expenseOwner);
  if (!expense) return;
  const previousUserId = expense.userId;
  const isCurrentlyShared = Boolean(expense.shares?.length);
  if (select.value === "__shared__") return;
  if (select.value === "__split_selected__") {
    select.value = isCurrentlyShared ? "__shared__" : previousUserId || "";
    openExpenseEdit(expense.id, { splitSelected: true });
    return;
  }
  const splitAmongCardMembers = select.value === "__split__";
  const userId = select.value || null;
  if (!isCurrentlyShared && userId === previousUserId) return;
  if (isCurrentlyShared && !splitAmongCardMembers && !confirmSplitRemoval([expense])) {
    select.value = "__shared__";
    return;
  }
  select.disabled = true;
  let saved = false;
  try {
    await api(`/api/expenses/${encodeURIComponent(expense.id)}`, {
      method: "PATCH",
      body: JSON.stringify(splitAmongCardMembers ? { splitAmongCardMembers: true } : { userId, confirmSplitRemoval: isCurrentlyShared })
    });
    saved = true;
    await refreshSession();
    showToast(splitAmongCardMembers
      ? "Compra dividida entre quem tem acesso ao cartão."
      : userId ? "Compra marcada como sua." : "Compra sem responsável.");
  } catch (error) {
    if (!saved && select.isConnected) select.value = isCurrentlyShared ? "__shared__" : previousUserId || "";
    alert(saved ? `A compra foi salva, mas a lista não pôde ser atualizada: ${error.message}` : error.message);
  } finally {
    if (select.isConnected) select.disabled = false;
  }
}
$("#open-expense").addEventListener("click", openExpenseCreate);
$("#expense-user").addEventListener("change", () => {
  if ($("#expense-user").value === "__split_selected__" &&
      $("#expense-form").dataset.splitCustomized !== "true") {
    fillEqualSplitAmounts();
  }
  updateExpenseSplitPanel();
});
$('#expense-form [name="amount"]').addEventListener("input", () => {
  if ($("#expense-form").dataset.splitCustomized !== "true") fillEqualSplitAmounts();
  updateInstallmentHint();
  updateExpenseSplitPanel();
});
for (const field of ["installments", "currentInstallment", "installmentReferenceMonth"]) {
  $(`#expense-form [name="${field}"]`).addEventListener("input", () => {
    if (field === "installmentReferenceMonth") {
      $("#expense-form").dataset.referenceMonthTouched = "true";
    }
    updateInstallmentHint();
    updateExpenseSplitPanel();
  });
}
$('#expense-form [name="date"]').addEventListener("change", () => {
  // Compra nova começando da parcela 1: o mês da fatura acompanha a data
  // da compra até o usuário mexer nele; depois de mexido, trocar a data
  // não desfaz a escolha (compra de novembro na fatura de dezembro).
  if (!$("#expense-form [name=id]").value &&
      $("#expense-form").dataset.referenceMonthTouched !== "true" &&
      Number($('#expense-form [name="currentInstallment"]').value) === 1) {
    $('#expense-form [name="installmentReferenceMonth"]').value =
      $('#expense-form [name="date"]').value.slice(0, 7);
  }
  updateInstallmentHint();
});
$("#expense-split-participants").addEventListener("change", event => {
  if (event.target.name === "splitUser") {
    const amountInput = document.querySelector(
      `#expense-split-participants input[name="splitAmount"][data-user-id="${CSS.escape(event.target.value)}"]`
    );
    if (amountInput) amountInput.disabled = !event.target.checked;
    fillEqualSplitAmounts();
  }
  updateExpenseSplitPanel();
});
$("#expense-split-participants").addEventListener("input", event => {
  if (event.target.name === "splitAmount") {
    $("#expense-form").dataset.splitCustomized = "true";
    updateExpenseSplitPanel();
  }
});
$("#expense-split-equal").addEventListener("click", () => {
  fillEqualSplitAmounts();
  updateExpenseSplitPanel();
});
function openCardCreate() {
  $("#card-form").reset();
  $("#card-form [name=id]").value = "";
  $("#card-modal-title").textContent = "Novo cartão";
  $("#card-submit").textContent = "Adicionar cartão";
  open("#card-modal");
}
function openCardEdit(id) {
  const card = cards.find(item => item.id === id);
  if (!card) return;
  $("#card-form [name=id]").value = card.id;
  $("#card-form [name=name]").value = card.name;
  $("#card-form [name=digits]").value = card.digits;
  $("#card-form [name=limitAmount]").value = card.limitAmount || "";
  $("#card-form [name=closingDay]").value = card.closingDay || "";
  $("#card-form [name=dueDay]").value = card.dueDay || "";
  $("#card-modal-title").textContent = "Editar cartão";
  $("#card-submit").textContent = "Salvar alterações";
  open("#card-modal");
}
async function deleteCard(id) {
  if (!confirm("Excluir este cartão? Compras vinculadas podem impedir a exclusão.")) return;
  try {
    await api(`/api/cards/${encodeURIComponent(id)}`, { method: "DELETE", body: "{}" });
    await refreshSession();
  } catch (error) { alert(error.message); }
}
$("#open-card").addEventListener("click", openCardCreate);
function openCategoryCreate() {
  $("#category-form").reset();
  $("#category-form [name=id]").value = "";
  $("#category-modal-title").textContent = "Nova categoria";
  $("#category-submit").textContent = "Adicionar categoria";
  renderColorPicker("#category-form [name=color]", "#category-color-picker");
  open("#category-modal");
}
function openCategoryEdit(id) {
  const category = categories.find(item => item.id === id);
  if (!category) return;
  $("#category-form [name=id]").value = category.id;
  $("#category-form [name=name]").value = category.name;
  $("#category-form [name=color]").value = category.color;
  renderColorPicker("#category-form [name=color]", "#category-color-picker");
  $("#category-modal-title").textContent = "Editar categoria";
  $("#category-submit").textContent = "Salvar alterações";
  open("#category-modal");
}
async function deleteCategory(id) {
  if (!confirm("Excluir esta categoria?")) return;
  try {
    await api(`/api/categories/${encodeURIComponent(id)}`, { method: "DELETE", body: "{}" });
    await refreshSession();
  } catch (error) { alert(error.message); }
}
$("#open-category").addEventListener("click", openCategoryCreate);
function openBudgetCreate() {
  $("#budget-form").reset();
  $("#budget-form [name=id]").value = "";
  $("#budget-form [name=month]").value = billMonth;
  $("#budget-modal-title").textContent = "Novo orçamento";
  $("#budget-submit").textContent = "Salvar orçamento";
  open("#budget-modal");
}
function openBudgetEdit(id) {
  const budget = budgets.find(item => item.id === id);
  if (!budget) return;
  $("#budget-form [name=id]").value = budget.id;
  $("#budget-form [name=month]").value = budget.month;
  $("#budget-form [name=amount]").value = budget.amount;
  $("#budget-form [name=category]").value = budget.categoryId || "";
  $("#budget-form [name=user]").value = budget.userId || "";
  $("#budget-modal-title").textContent = "Editar orçamento";
  $("#budget-submit").textContent = "Salvar alterações";
  open("#budget-modal");
}
async function deleteBudget(id) {
  if (!confirm("Excluir este orçamento?")) return;
  try {
    await api(`/api/budgets/${encodeURIComponent(id)}`, { method: "DELETE", body: "{}" });
    await refreshSession();
  } catch (error) { alert(error.message); }
}
$("#open-budget").addEventListener("click", openBudgetCreate);
function renderUserCardAccess(selectedCardIds = []) {
  const selected = new Set(selectedCardIds);
  $("#user-card-options").innerHTML = cards.length
    ? cards.map(card => `
      <label class="user-card-access-option">
        <input type="checkbox" name="cardAccess" value="${escapeHTML(card.id)}" ${selected.has(card.id) ? "checked" : ""} />
        <span>${escapeHTML(card.name)} • ${escapeHTML(card.digits)}</span>
      </label>`).join("")
    : '<small>Nenhum cartão cadastrado.</small>';
  $("#user-card-access").hidden = $("#user-form [name=role]").value === "admin";
}
function setUserEditFieldsVisible(visible) {
  $("#user-edit-fields").hidden = !visible;
  document.querySelectorAll("#user-edit-fields input, #user-edit-fields select, #user-edit-fields button")
    .forEach(field => { field.disabled = !visible; });
  $("#user-submit").hidden = !visible;
}
function openUserCreate() {
  $("#user-form").reset();
  $("#user-form [name=id]").value = "";
  $("#invite-section").hidden = false;
  $("#invite-result").value = "";
  $("#invite-code").textContent = "";
  $("#invite-help").textContent = "Gere um convite vinculado à sua família. A pessoa cria a própria conta e senha pelo link; depois você libera os cartões dela em \u201cEditar membro\u201d.";
  $("#user-modal-title").textContent = "Convidar membro";
  setUserEditFieldsVisible(false);
  open("#user-modal");
  renderActiveInvitations();
}
function openUserEdit(id) {
  const user = users.find(item => item.id === id);
  if (!user) return;
  $("#invite-section").hidden = true;
  setUserEditFieldsVisible(true);
  $("#user-form [name=id]").value = user.id;
  $("#user-form [name=name]").value = user.name;
  $("#user-form [name=email]").value = user.email;
  $("#user-form [name=email]").disabled = true;
  $("#user-form [name=role]").value = user.role;
  $("#user-form [name=color]").value = user.color;
  renderUserCardAccess(user.cardIds || []);
  setAvatarSelection(user.avatar);
  renderColorPicker("#user-form [name=color]", "#user-color-picker");
  $("#user-modal-title").textContent = "Editar membro";
  $("#user-submit").textContent = "Salvar alterações";
  open("#user-modal");
}
function openUserPassword(id) {
  const user = users.find(item => item.id === id);
  if (!user || activeUser?.role !== "admin") return;
  const form = $("#user-password-form");
  form.reset();
  form.elements.id.value = user.id;
  const isSelf = user.id === activeUser.id;
  $("#user-password-title").textContent = isSelf ? "Alterar minha senha" : `Alterar senha de ${user.name}`;
  $("#user-password-help").textContent = isSelf
    ? "Confirme sua senha atual e defina a nova. Você continua conectado neste aparelho; as outras sessões são encerradas."
    : `Defina a nova senha de ${user.name} e passe para a pessoa. As sessões abertas dela serão encerradas e ela entra com a nova senha.`;
  $("#user-password-current-field").hidden = !isSelf;
  $("#user-password-link-section").hidden = isSelf;
  $("#password-link-result").value = "";
  form.elements.currentPassword.required = isSelf;
  open("#user-password-modal");
}
onSubmit("#user-password-form", async event => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  const id = form.get("id");
  if (form.get("password") !== form.get("confirmPassword")) {
    alert("A confirmação não bate com a nova senha.");
    return;
  }
  try {
    const result = await api(`/api/users/${encodeURIComponent(id)}/password`, {
      method: "POST",
      body: JSON.stringify({
        password: form.get("password"),
        currentPassword: form.get("currentPassword") || undefined
      })
    });
    formElement.reset();
    $("#user-password-modal").close();
    showToast(id === activeUser?.id
      ? "Sua senha foi alterada."
      : `Senha de ${result.name} alterada. As sessões dela foram encerradas.`);
  } catch (error) { alert(error.message); }
});

$("#generate-password-link").addEventListener("click", async () => {
  const id = $("#user-password-form").elements.id.value;
  if (!id) return;
  try {
    const result = await api(`/api/users/${encodeURIComponent(id)}/password-reset-link`, {
      method: "POST",
      body: "{}"
    });
    $("#password-link-result").value = result.link;
    showToast(`Link de nova senha de ${result.name} gerado. Vale por 24 horas.`);
  } catch (error) { alert(error.message); }
});
$("#copy-password-link").addEventListener("click", async () => {
  const input = $("#password-link-result");
  if (!input.value) {
    alert("Gere o link primeiro.");
    return;
  }
  try {
    await navigator.clipboard.writeText(input.value);
    showToast("Link copiado. Agora é só enviar para a pessoa.");
  } catch {
    input.select();
    document.execCommand("copy");
    showToast("Link copiado. Agora é só enviar para a pessoa.");
  }
});

async function deleteUser(id) {
  if (!confirm("Excluir este membro?")) return;
  try {
    await api(`/api/users/${encodeURIComponent(id)}`, { method: "DELETE", body: "{}" });
    await refreshSession();
  } catch (error) { alert(error.message); }
}
$("#open-user").addEventListener("click", openUserCreate);
$("#user-form [name=role]").addEventListener("change", () => renderUserCardAccess());
async function renderActiveInvitations() {
  const container = $("#invite-active-list");
  if (!container || activeUser?.role !== "admin") return;
  try {
    const { invitations } = await api("/api/invitations");
    container.innerHTML = invitations.length
      ? `<p class="import-section-title">Convites ativos</p>` + invitations.map(invitation => `
        <div class="import-row"><span class="import-badge">${invitation.role === "admin" ? "Admin" : "Membro"}</span>
          <div class="expense-info"><strong>Convite de ${escapeHTML(invitation.createdByName || "administrador")}</strong>
          <small>Expira em ${new Date(invitation.expiresAt).toLocaleDateString("pt-BR")}</small></div>
          <button type="button" class="secondary" data-revoke-invite="${escapeHTML(invitation.id)}">Revogar</button>
        </div>`).join("")
      : "";
    container.querySelectorAll("[data-revoke-invite]").forEach(button =>
      button.addEventListener("click", async () => {
        if (!confirm("Revogar este convite? O link deixará de funcionar.")) return;
        try {
          await api(`/api/invitations/${encodeURIComponent(button.dataset.revokeInvite)}`,
            { method: "DELETE", body: "{}" });
          await renderActiveInvitations();
        } catch (error) { alert(error.message); }
      }));
  } catch { container.innerHTML = ""; }
}
$("#generate-invite").addEventListener("click", async () => {
  try {
    const invitation = await api("/api/invitations", {
      method: "POST",
      body: JSON.stringify({ role: $("#invite-role").value })
    });
    $("#invite-result").value = invitation.link;
    $("#invite-code").textContent = `Código: ${invitation.code}`;
    $("#invite-help").textContent = "Convite válido por 7 dias.";
    await renderActiveInvitations();
  } catch (error) { alert(error.message); }
});
document.querySelectorAll("[data-close]").forEach(button => button.addEventListener("click", () => button.closest("dialog").close()));

onSubmit("#expense-form", async event => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  const id = form.get("id");
  const splitAmongCardMembers = form.get("user") === "__split__";
  const splitSelected = form.get("user") === "__split_selected__";
  const splitShares = splitSelected ? selectedSplitShares() : null;
  if (splitSelected && splitShares.length < 2) {
    alert("Escolha pelo menos duas pessoas para dividir a compra.");
    updateExpenseSplitPanel();
    return;
  }
  const amount = Number(form.get("amount"));
  if (splitSelected) {
    const sumCents = splitShares.reduce((sum, share) =>
      sum + (Number.isFinite(share.amount) ? Math.round(share.amount * 100) : 0), 0);
    if (splitShares.some(share => !Number.isFinite(share.amount) || share.amount === 0 ||
        Math.sign(share.amount) !== Math.sign(amount)) ||
        sumCents !== Math.round(amount * 100)) {
      alert("A soma dos valores da divisão precisa fechar com o valor da compra. Confira os valores por participante.");
      updateExpenseSplitPanel();
      return;
    }
  }
  const installments = Number(form.get("installments"));
  const currentInstallment = Number(form.get("currentInstallment"));
  if (!Number.isInteger(installments) || installments < 1 || installments > 36 ||
      !Number.isInteger(currentInstallment) || currentInstallment < 1 ||
      currentInstallment > installments ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(form.get("installmentReferenceMonth") || "")) {
    alert("Confira o parcelamento: número de parcelas de 1 a 36, parcela atual dentro do total e o mês da fatura.");
    updateInstallmentHint();
    return;
  }
  const expenseData = {
    description: form.get("description"),
    amount,
    date: form.get("date"),
    userId: splitAmongCardMembers || splitSelected ? null : form.get("user"),
    cardId: form.get("card"),
    categoryId: form.get("category") || null,
    status: form.get("status"),
    installments,
    currentInstallment,
    installmentReferenceMonth: form.get("installmentReferenceMonth"),
    splitAmongCardMembers,
    ...(splitSelected ? { splitShares } : {})
  };
  const existingExpense = id ? expenses.find(item => item.id === id) : null;
  if (existingExpense?.shares?.length && !splitAmongCardMembers && !splitSelected) {
    if (!confirmSplitRemoval([existingExpense])) return;
    expenseData.confirmSplitRemoval = true;
  }
  try {
    await api(id ? `/api/expenses/${encodeURIComponent(id)}` : "/api/expenses", {
      method: id ? "PATCH" : "POST",
      headers: id ? {} : getIdempotencyHeaders(formElement, expenseData),
      body: JSON.stringify(expenseData)
    });
    if (!id) clearIdempotencyKey(formElement);
    formElement.reset();
    renderSplitParticipants(activeUser ? [activeUser.id] : []);
    $('#expense-form [name="date"]').value = new Date().toISOString().slice(0, 10);
    $("#expense-modal").close();
    await refreshSession();
    showToast(splitSelected
      ? "Compra dividida entre os participantes escolhidos."
      : id ? "Compra salva." : "Compra lançada.");
  } catch (error) { alert(error.message); }
});

onSubmit("#card-form", async event => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  const id = form.get("id");
  try {
    await api(id ? `/api/cards/${encodeURIComponent(id)}` : "/api/cards", {
      method: id ? "PATCH" : "POST",
      body: JSON.stringify({
        name: form.get("name"),
        digits: form.get("digits"),
        limitAmount: form.get("limitAmount") ? Number(form.get("limitAmount")) : null,
        closingDay: form.get("closingDay") ? Number(form.get("closingDay")) : null,
        dueDay: form.get("dueDay") ? Number(form.get("dueDay")) : null
      })
    });
    formElement.reset();
    $("#card-modal").close();
    await refreshSession();
  } catch (error) { alert(error.message); }
});

onSubmit("#user-form", async event => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  const id = form.get("id");
  if (!id) return; // novo membro entra somente pelo convite
  try {
    await api(`/api/users/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({
        name: form.get("name"),
        color: form.get("color"),
        avatar: form.get("avatar"),
        role: form.get("role"),
        cardIds: form.get("role") === "admin"
          ? []
          : [...document.querySelectorAll("#user-card-options [name=cardAccess]:checked")].map(input => input.value)
      })
    });
    formElement.reset();
    $("#user-modal").close();
    await refreshSession();
  } catch (error) { alert(error.message); }
});

onSubmit("#category-form", async event => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  const id = form.get("id");
  try {
    await api(id ? `/api/categories/${encodeURIComponent(id)}` : "/api/categories", {
      method: id ? "PATCH" : "POST",
      body: JSON.stringify({ name: form.get("name"), color: form.get("color") })
    });
    formElement.reset();
    $("#category-modal").close();
    await refreshSession();
  } catch (error) { alert(error.message); }
});

onSubmit("#budget-form", async event => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  const id = form.get("id");
  try {
    await api(id ? `/api/budgets/${encodeURIComponent(id)}` : "/api/budgets", {
      method: id ? "PATCH" : "POST",
      body: JSON.stringify({
        month: form.get("month"),
        amount: Number(form.get("amount")),
        categoryId: form.get("category") || null,
        userId: form.get("user") || null
      })
    });
    formElement.reset();
    $("#budget-modal").close();
    await refreshSession();
  } catch (error) { alert(error.message); }
});

function importDuplicateStatus(row, consumed) {
  if (!importedDestination) return null;
  const normalize = value => String(value || "").normalize("NFD")
    .replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const monthIndex = month => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
  const candidates = [
    ...expenses.map(expense => ({ expense, inTrash: false })),
    ...deletedExpenses.map(expense => ({ expense, inTrash: true }))
  ].filter(({ expense }) => expense.cardId === importedDestination.cardId && !consumed.has(expense.id));
  for (const { expense, inTrash } of candidates) {
    if (Number(expense.installments) !== Number(row.installments || 1)) continue;
    const left = normalize(expense.description).split(" ");
    const right = normalize(row.description).split(" ");
    const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
    if (!(shorter.length >= 2 && shorter.every((token, i) => longer[i] === token)) &&
        normalize(expense.description) !== normalize(row.description)) continue;
    const existingCents = expense.amountIsInstallment
      ? Math.round(Number(expense.amount) * 100)
      : Math.round(Math.round(Number(expense.amount) * 100) / Math.max(1, Number(expense.installments) || 1));
    const expectedCents = row.kind === "credit"
      ? -Math.abs(Math.round(Number(row.amount) * 100))
      : Math.round(Number(row.amount) * 100);
    const centsDiff = Math.abs(existingCents - expectedCents);
    const isLast = Number(row.installmentNumber || 1) === Number(row.installments || 1);
    if (centsDiff > 0 && !(isLast && centsDiff <= 1)) continue;
    if (String(expense.date).slice(5) !== String(row.date).slice(5)) continue;
    if (Number(row.installments || 1) > 1) {
      const startMonth = expense.installmentStartMonth || String(expense.date).slice(0, 7);
      const expected = Number(expense.installmentStartNumber || 1) +
        monthIndex(importedDestination.month) - monthIndex(startMonth);
      if (expected !== Number(row.installmentNumber || 1)) continue;
    }
    consumed.add(expense.id);
    if (inTrash) return "Na lixeira — não será duplicada";
    return centsDiff === 0 && String(expense.date) === String(row.date)
      ? "Já acompanhada — não será duplicada"
      : "Possível duplicada — confira antes de importar";
  }
  return null;
}

function importedChargesAlreadyListed() {
  const charges = Number(importedInvoiceSummary?.chargesTotal || 0);
  if (!charges) return 0;
  const listed = importedRows
    .filter(row => row.checked && /juros|multa|iof|encargos/i.test(row.description))
    .reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0) / 100;
  return Math.min(charges, listed);
}

function renderImportedRows() {
  const container = $("#import-list");
  const destinationCard = cards.find(card => card.id === importedDestination?.cardId);
  const destinationLabel = importedDestination
    ? `${destinationCard ? `${destinationCard.name} • ${destinationCard.digits}` : "cartão selecionado"} · fatura de ${new Date(`${importedDestination.month}-15T12:00:00`).toLocaleDateString("pt-BR", { month: "long", year: "numeric" })}`
    : "";
  const selectedPurchases = importedRows.filter(row => row.checked);
  const selectedCredits = importedCredits.filter(row => row.checked);
  $("#import-selected").disabled =
    (!selectedPurchases.length && !selectedCredits.length) || !importedDestination?.cardId;
  $("#import-selected").textContent = importedDestination
    ? `Importar para ${destinationLabel}` : "Importar selecionadas";
  if (!importedRows.length && !importedCredits.length && !importedPayments.length) {
    container.innerHTML = '<div class="empty">Não encontramos lançamentos automaticamente.</div>';
    return;
  }
  const centsOf = rows => rows.reduce(
    (sum, row) => sum + Math.round(Number(row.amount) * 100), 0);
  const selectedTotal = centsOf(selectedPurchases) / 100;
  const summary = importedInvoiceSummary || {};
  // Duplicados são marcados consumindo cada compra existente uma vez
  // (multiconjunto), na ordem da prévia: compras, créditos e encargos.
  const consumed = new Set();
  const purchaseDuplicates = importedRows.map(row => importDuplicateStatus(row, consumed));
  const creditDuplicates = importedCredits.map(row => importDuplicateStatus(row, consumed));
  const chargesListed = importedChargesAlreadyListed();
  const chargesAlreadyLaunched = importedDestination && [...expenses, ...deletedExpenses].some(expense =>
    expense.cardId === importedDestination.cardId &&
    expense.description.trim().toUpperCase() === "ENCARGOS DA FATURA" &&
    getMonthExpenseRows([expense], importedDestination.month).length)
    ? "já lançado" : null;
  const chargesToLaunch = chargesAlreadyLaunched ? 0 : Math.max(0,
    Math.round((Number(summary.chargesTotal || 0) - chargesListed) * 100)) / 100;
  const effectiveCharges = importedChargesChecked && chargesToLaunch > 0
    ? chargesToLaunch : 0;
  const reconciliation = reconcileInvoice(
    { ...summary, credits: selectedCredits, chargesTotal: effectiveCharges },
    selectedTotal,
    importedInvoiceTotalOverride
  );
  // O que efetivamente entra no sistema: selecionado menos o que já está
  // acompanhado/na lixeira (não será duplicado), com crédito abatendo.
  const trackedPurchasesCents = centsOf(selectedPurchases.filter((row, index) =>
    purchaseDuplicates[importedRows.indexOf(row)]));
  const trackedCreditsCents = centsOf(selectedCredits.filter(row =>
    creditDuplicates[importedCredits.indexOf(row)]));
  const newPurchasesCents = centsOf(selectedPurchases) - trackedPurchasesCents;
  const newCreditsCents = centsOf(selectedCredits) - trackedCreditsCents;
  const effectiveNewCents = newPurchasesCents - newCreditsCents +
    Math.round(effectiveCharges * 100);
  const formatDate = row => new Date(`${row.date}T12:00:00`).toLocaleDateString("pt-BR");
  const kindSelect = (row, group, index) => `
    <select data-kind-group="${group}" data-kind-index="${index}" aria-label="Tipo do lançamento">
      <option value="debit" ${row.kind === "debit" ? "selected" : ""}>Compra</option>
      <option value="credit" ${row.kind === "credit" ? "selected" : ""}>Crédito</option>
      <option value="payment" ${row.kind === "payment" ? "selected" : ""}>Pagamento</option>
      <option value="info">Excluir da prévia</option>
    </select>`;
  const purchases = importedRows.map((row, index) => {
    const duplicate = purchaseDuplicates[index];
    return `
    <div class="import-row"><label class="import-check"><input type="checkbox" data-row="${index}" ${row.checked ? "checked" : ""} /><span></span></label>
      <div class="expense-info"><strong>${escapeHTML(row.description)}</strong><small>${formatDate(row)} · ${row.installments > 1 ? `${row.installmentNumber}/${row.installments} parcelas` : "à vista"} · responsável será escolhido depois${duplicate ? ` · <span class="import-duplicate">${escapeHTML(duplicate)}</span>` : ""}</small>${kindSelect(row, "debit", index)}</div>
      <div class="expense-amount"><strong>${money(row.amount)}</strong></div>
    </div>`;
  }).join("");
  const creditRows = importedCredits.map((row, index) => {
    const duplicate = creditDuplicates[index];
    return `
    <div class="import-row import-credit-row"><label class="import-check"><input type="checkbox" data-credit-row="${index}" ${row.checked ? "checked" : ""} /><span></span></label>
      <div class="expense-info"><strong>${escapeHTML(row.description)}</strong><small>${formatDate(row)} · crédito fora da soma das compras; entra como lançamento negativo sem responsável, abatendo o total do mês${duplicate ? ` · <span class="import-duplicate">${escapeHTML(duplicate)}</span>` : ""}</small>${kindSelect(row, "credit", index)}</div>
      <div class="expense-amount"><strong>− ${money(row.amount)}</strong></div>
    </div>`;
  }).join("");
  const paymentRows = importedPayments.map((row, index) => `
    <div class="import-row import-credit-row"><span class="import-badge">Pagamento</span>
      <div class="expense-info"><strong>${escapeHTML(row.description)}</strong><small>${formatDate(row)} · pagamento da fatura anterior: fora da soma e da importação</small>${kindSelect(row, "payment", index)}</div>
      <div class="expense-amount"><strong>− ${money(row.amount)}</strong></div>
    </div>`).join("");
  const totalValue = reconciliation.invoiceTotal === null
    ? ""
    : reconciliation.invoiceTotal.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const differenceLine = reconciliation.invoiceTotal === null
    ? '<div class="import-reconcile-status warn">Não li o total da fatura. Digite o total acima para conferir o fechamento.</div>'
    : reconciliation.matches
      ? '<div class="import-reconcile-status ok">✓ Fecha com o total da fatura.</div>'
      : `<div class="import-reconcile-status warn">Diferença de ${money(Math.abs(reconciliation.difference))} ${reconciliation.difference > 0 ? "a menos" : "a mais"} que o total da fatura. Confira os lançamentos antes de importar.</div>`;
  container.innerHTML = `
    ${destinationLabel ? `<div class="import-reconcile-status ok">Destino congelado desta prévia: <strong>${escapeHTML(destinationLabel)}</strong>. Trocar o mês ou o cartão na tela não muda para onde ela será importada.</div>` : ""}
    <p class="import-section-title">Compras (${importedRows.length})</p>
    ${purchases || '<div class="empty">Nenhuma compra encontrada.</div>'}
    <div class="import-total"><span>Total de compras selecionado (${selectedPurchases.length})</span><strong>${money(selectedTotal)}</strong></div>
    ${creditRows ? `<p class="import-section-title">Créditos e estornos (${importedCredits.length})</p>${creditRows}` : ""}
    ${paymentRows ? `<p class="import-section-title">Pagamentos detectados</p>${paymentRows}` : ""}
    <div class="import-reconcile">
      <p class="import-section-title">Conciliação com a fatura</p>
      <div class="import-reconcile-row"><span>Compras selecionadas</span><strong>${money(selectedTotal)}</strong></div>
      ${selectedCredits.length ? `<div class="import-reconcile-row"><span>Créditos selecionados (fora da soma das compras)</span><strong>− ${money(centsOf(selectedCredits) / 100)}</strong></div>` : ""}
      ${chargesToLaunch > 0 ? `<label class="import-reconcile-row"><span><input type="checkbox" id="import-charges" ${importedChargesChecked ? "checked" : ""} /> Lançar encargos da fatura</span><strong>+ ${money(chargesToLaunch)}</strong></label>` : ""}
      ${chargesAlreadyLaunched ? `<div class="import-reconcile-row"><span>Encargos já lançados neste mês</span><strong>não duplicar</strong></div>` : ""}
      ${chargesListed > 0 ? `<div class="import-reconcile-row"><span>Encargos já nas linhas selecionadas</span><strong>${money(chargesListed)}</strong></div>` : ""}
      ${reconciliation.previousNet ? `<div class="import-reconcile-row"><span>Saldo anterior − pagamentos</span><strong>${reconciliation.previousNet < 0 ? "− " : "+ "}${money(Math.abs(reconciliation.previousNet))}</strong></div>` : ""}
      <div class="import-reconcile-row"><span>Total calculado</span><strong>${money(reconciliation.calculated)}</strong></div>
      <label class="import-reconcile-total">Total da fatura (R$)
        <input id="import-invoice-total" type="text" inputmode="decimal" value="${totalValue}" placeholder="0,00" />
      </label>
      ${differenceLine}
      <p class="import-section-title">O que entra no sistema</p>
      <div class="import-reconcile-row"><span>Compras novas</span><strong>${money(newPurchasesCents / 100)}</strong></div>
      ${trackedPurchasesCents ? `<div class="import-reconcile-row"><span>Já acompanhado/lixeira (não entra de novo)</span><strong>${money(trackedPurchasesCents / 100)}</strong></div>` : ""}
      ${newCreditsCents ? `<div class="import-reconcile-row"><span>Créditos novos (abatimento)</span><strong>− ${money(newCreditsCents / 100)}</strong></div>` : ""}
      ${effectiveCharges ? `<div class="import-reconcile-row"><span>Encargos a lançar</span><strong>+ ${money(effectiveCharges)}</strong></div>` : ""}
      <div class="import-reconcile-row"><span><strong>Efetivamente novo no mês</strong></span><strong>${money(effectiveNewCents / 100)}</strong></div>
    </div>`;
  container.querySelectorAll("[data-row]").forEach(input => input.addEventListener("change", () => {
    importedRows[Number(input.dataset.row)].checked = input.checked;
    renderImportedRows();
  }));
  container.querySelectorAll("[data-credit-row]").forEach(input => input.addEventListener("change", () => {
    importedCredits[Number(input.dataset.creditRow)].checked = input.checked;
    renderImportedRows();
  }));
  container.querySelectorAll("[data-kind-group]").forEach(select => select.addEventListener("change", () => {
    const group = select.dataset.kindGroup;
    const index = Number(select.dataset.kindIndex);
    const source = group === "debit" ? importedRows : group === "credit" ? importedCredits : importedPayments;
    const [row] = source.splice(index, 1);
    if (!row) return;
    row.kind = select.value;
    if (select.value === "debit") { row.checked = true; importedRows.push(row); }
    else if (select.value === "credit") { row.checked = true; importedCredits.push(row); }
    else if (select.value === "payment") importedPayments.push(row);
    renderImportedRows();
  }));
  container.querySelector("#import-charges")?.addEventListener("change", event => {
    importedChargesChecked = event.target.checked;
    renderImportedRows();
  });
  container.querySelector("#import-invoice-total")?.addEventListener("change", event => {
    const value = parseAmount(event.target.value);
    importedInvoiceTotalOverride = value > 0 ? value : null;
    renderImportedRows();
  });
}

$("#import-card").addEventListener("change", () => {
  // Antes de escolher o arquivo, o seletor define o destino; depois da
  // prévia gerada, o destino fica congelado e o seletor volta a ele.
  if (importedDestination) $("#import-card").value = importedDestination.cardId;
  renderImportedRows();
});

$("#invoice-file").addEventListener("change", async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  if (activeUser?.role !== "admin") {
    alert("Somente o administrador pode importar faturas.");
    event.target.value = "";
    return;
  }
  const destination = { cardId: $("#import-card").value, month: billMonth };
  $("#file-name").textContent = `Analisando ${file.name}…`;
  try {
    let invoice;
    if (file.name.toLowerCase().match(/\.(csv|txt)$/)) invoice = parseInvoiceCSV(await file.text(), destination.month);
    else {
      const pdfjsLib = await import("/vendor/pdfjs/pdf.min.mjs");
      pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.mjs";
      const loadingTask = pdfjsLib.getDocument({
        data: await file.arrayBuffer(),
        cMapUrl: "/vendor/pdfjs/cmaps/",
        cMapPacked: true,
        standardFontDataUrl: "/vendor/pdfjs/standard_fonts/",
        wasmUrl: "/vendor/pdfjs/wasm/"
      });
      const pdf = await loadingTask.promise;
      const lines = [];
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        let line = ""; let previousY = null;
        for (const item of content.items) {
          const y = item.transform?.[5];
          if (previousY !== null && Math.abs(y - previousY) > 3) { lines.push(line); line = ""; }
          line += `${item.str} `; previousY = y;
        }
        if (line) lines.push(line);
      }
      invoice = parseInvoicePdf(lines, destination.month);
      await loadingTask.destroy();
    }
    importedRows = invoice.debits;
    importedCredits = invoice.credits;
    importedPayments = invoice.payments;
    importedInvoiceSummary = invoice;
    importedInvoiceTotalOverride = null;
    importedDestination = destination;
    importedChargesChecked = true;
    $("#file-name").textContent = file.name;
    renderImportedRows();
  } catch (error) {
    clearImportPreview();
    $("#file-name").textContent = file.name;
    $("#import-list").innerHTML = `<div class="empty">Não foi possível ler: ${escapeHTML(error.message)}</div>`;
    $("#import-selected").disabled = true;
  }
});

$("#import-selected").addEventListener("click", async () => {
  if (importingExpenses) return;
  const selected = importedRows.filter(row => row.checked);
  const selectedCredits = importedCredits.filter(row => row.checked);
  if (!selected.length && !selectedCredits.length) return;
  const button = $("#import-selected");
  if (!importedDestination?.cardId) { alert("Selecione o cartão desta fatura e envie o arquivo de novo."); return; }
  importingExpenses = true;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.textContent = "Importando…";
  $("#import-loading").hidden = false;
  try {
    const chargesAlreadyLaunched = [...expenses, ...deletedExpenses].some(expense =>
      expense.cardId === importedDestination.cardId &&
      expense.description.trim().toUpperCase() === "ENCARGOS DA FATURA" &&
      getMonthExpenseRows([expense], importedDestination.month).length);
    const chargesToLaunch = importedChargesChecked && !chargesAlreadyLaunched
      ? Math.max(0, Math.round((Number(importedInvoiceSummary?.chargesTotal || 0) -
          importedChargesAlreadyListed()) * 100)) / 100
      : 0;
    const rowsToImport = [
      ...selected,
      ...selectedCredits.map(row => ({ ...row, kind: "credit" })),
      ...(chargesToLaunch > 0
        ? [{
            description: "ENCARGOS DA FATURA",
            amount: chargesToLaunch,
            date: `${importedDestination.month}-01`,
            installments: 1,
            installmentNumber: 1
          }]
        : [])
    ];
    const requestBody = {
      cardId: importedDestination.cardId,
      expenses: rowsToImport.map(row => ({
        description: row.description,
        amount: row.amount,
        kind: row.kind === "credit" ? "credit" : "debit",
        date: row.date,
        installments: row.installments || 1,
        amountIsInstallment: true,
        installmentNumber: row.installmentNumber || 1,
        installmentStartMonth: importedDestination.month
      }))
    };
    const result = await api("/api/expenses/import", {
      method: "POST",
      headers: getIdempotencyHeaders(button, requestBody),
      body: JSON.stringify(requestBody)
    });
    clearIdempotencyKey(button);
    clearImportPreview();
    const trackedNote = result.alreadyTracked
      ? ` ${result.alreadyTracked} já acompanhadas${result.inTrash ? ` (${result.inTrash} na lixeira)` : ""}${result.nearDuplicates ? `, ${result.nearDuplicates} quase-duplicadas conferidas` : ""}.`
      : "";
    $("#file-name").textContent = `${result.imported} compras novas.${trackedNote}`;
    $("#import-list").innerHTML =
      `<div class="empty">Importação concluída.${trackedNote}</div>`;
    await refreshSession();
    showToast(result.imported
      ? "Fatura importada. Agora marque as suas compras em Compras."
      : "Nenhuma compra nova para importar.");
  } catch (error) {
    alert(error.message);
  } finally {
    importingExpenses = false;
    $("#import-loading").hidden = true;
    button.removeAttribute("aria-busy");
    button.textContent = "Importar selecionadas";
    button.disabled = (!importedRows.some(row => row.checked) && !importedCredits.some(row => row.checked)) || !importedDestination?.cardId;
  }
});

$('#expense-form [name="date"]').value = new Date().toISOString().slice(0, 10);
$("#bill-month").value = billMonth;

const inviteCode = new URLSearchParams(window.location.search).get("invite");
if (inviteCode) {
  $("#signup-modal").querySelector('[name=inviteCode]').value = inviteCode;
  open("#signup-modal");
}

const resetToken = new URLSearchParams(window.location.search).get("reset");
if (resetToken) {
  $("#reset-password-form [name=token]").value = resetToken;
  open("#reset-password-modal");
}

refreshSession().catch(() => {
  $("#login-screen").hidden = false;
  $("#app-shell").hidden = true;
});

let deferredInstallPrompt = null;
const installButtons = [$("#install-app-login"), $("#install-app-header")];
const updateInstallButtons = visible => installButtons.forEach(button => { button.hidden = !visible; });

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  deferredInstallPrompt = event;
  updateInstallButtons(true);
});

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  updateInstallButtons(false);
});

installButtons.forEach(button => button.addEventListener("click", async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  updateInstallButtons(false);
}));

if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(error => {
      console.error("Não foi possível registrar o modo instalável:", error);
    });
  });
}
