import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

async function loginAsAdmin(page) {
  await page.goto("/");
  await page.locator('#login-form [name="email"]').fill("voce@familia.com");
  await page.locator('#login-form [name="password"]').fill(process.env.SEED_DEMO_PASSWORD);
  await page.locator("#login-form button[type=submit]").click();
  await expect(page.locator("#dashboard")).toHaveClass(/active/);
}

async function createExpense(page, description, ownerId = "user-ana", purchaseDate = new Date().toISOString().slice(0, 10)) {
  await page.locator("#open-expense").click();
  await page.locator('#expense-form [name="description"]').fill(description);
  await page.locator('#expense-form [name="amount"]').fill("137.25");
  await page.locator('#expense-form [name="date"]').fill(purchaseDate);
  await page.locator('#expense-form [name="user"]').selectOption(ownerId);
  await page.locator('#expense-form [name="card"]').selectOption("card-nubank");
  await page.locator('#expense-form [name="installments"]').selectOption("1");
}

test("user and card charts navigate to filtered purchases and report exports to CSV", async ({ page }) => {
  await loginAsAdmin(page);
  const description = `Compra E2E ${Date.now()}`;
  await createExpense(page, description);
  await page.locator("#expense-submit").click();
  await expect(page.locator("#expense-modal")).not.toBeVisible();

  await page.locator('[data-expense-user="user-ana"]').click();
  await expect(page.locator("#selection-expense-title")).toHaveText("Compras de Ana");
  await expect(page.locator("#all-expenses")).toContainText(description);

  await page.locator('[data-page="dashboard"]').click();
  await page.locator('[data-expense-card="card-nubank"]').click();
  await expect(page.locator("#selection-expense-title")).toHaveText("Registros da fatura");
  await expect(page.locator("#dashboard-card")).toHaveValue("card-nubank");
  await expect(page.locator("#all-expenses")).toContainText(description);
  await page.locator("#clear-all-expense-context").click();
  await expect(page.locator("#dashboard-card")).toHaveValue("all");
  await expect(page.locator("#clear-all-expense-context")).toBeHidden();

  await page.locator('[data-page="dashboard"]').click();
  await expect(page.locator("#monthly-report-owners")).toContainText("Ana");
  await expect(page.locator("#monthly-report-cards")).toContainText("Nubank");
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#download-monthly-report").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^relatorio-compras-\d{4}-\d{2}\.csv$/);
  const csv = await readFile(await download.path(), "utf8");
  expect(csv).toContain('"Pessoa";"Ana"');
  expect(csv).toContain('"Cartão";"Nubank"');
});

test("purchase selection filters by member and by unassigned owner", async ({ page }) => {
  await loginAsAdmin(page);
  const assignedDescription = `Com responsável ${Date.now()}`;
  const unassignedDescription = `Sem responsável ${Date.now()}`;

  await createExpense(page, assignedDescription, "user-ana");
  await page.locator("#expense-submit").click();
  await expect(page.locator("#expense-modal")).not.toBeVisible();
  await createExpense(page, unassignedDescription, "");
  await page.locator("#expense-submit").click();
  await expect(page.locator("#expense-modal")).not.toBeVisible();

  await page.locator('[data-page="expenses"]').click();
  const ownerFilter = page.locator("#expense-filter-owner");
  await ownerFilter.selectOption("user-ana");
  await expect(page.locator("#all-expenses")).toContainText(assignedDescription);
  await expect(page.locator("#all-expenses")).not.toContainText(unassignedDescription);

  await ownerFilter.selectOption({ label: "Sem responsável" });
  await expect(page.locator("#all-expenses")).toContainText(unassignedDescription);
  await expect(page.locator("#all-expenses")).not.toContainText(assignedDescription);

  await ownerFilter.selectOption("__all__");
  await expect(page.locator("#all-expenses")).toContainText(assignedDescription);
  await expect(page.locator("#all-expenses")).toContainText(unassignedDescription);
});

test("repeated form submission sends only one create request", async ({ page }) => {
  await loginAsAdmin(page);
  await createExpense(page, `Envio repetido ${Date.now()}`);
  let createRequests = 0;
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/expenses") {
      createRequests++;
    }
  });
  await page.locator("#expense-form").evaluate(form => {
    form.requestSubmit();
    form.requestSubmit();
  });
  await expect(page.locator("#expense-modal")).not.toBeVisible();
  expect(createRequests).toBe(1);
});

test("my purchases shows the total assigned to the signed-in user", async ({ page }) => {
  await loginAsAdmin(page);
  await createExpense(page, `Minha compra ${Date.now()}`, "user-voce");
  await page.locator("#expense-submit").click();
  await expect(page.locator("#expense-modal")).not.toBeVisible();
  await page.locator('[data-page="expenses"]').click();
  await page.locator('[data-expense-subpage="mine"]').click();

  await expect(page.locator("#my-expenses-list")).toContainText("Minha compra");
  await expect(page.locator("#my-expenses-total")).toHaveText("R$ 137,25");
});

test("my purchases exports assigned items as a JPEG without manual selection", async ({ page }) => {
  await loginAsAdmin(page);
  const description = `Imagem compra ${Date.now()}`;
  await createExpense(page, description, "user-voce");
  await page.locator("#expense-submit").click();
  await expect(page.locator("#expense-modal")).not.toBeVisible();
  await page.locator('[data-page="expenses"]').click();
  await page.locator('[data-expense-subpage="mine"]').click();

  const exportButton = page.locator("#download-my-expenses-jpeg");
  await expect(exportButton).toBeEnabled();
  await expect(page.locator("#select-all-my-expenses")).toHaveCount(0);
  await expect(page.locator("[data-my-expense-select]")).toHaveCount(0);
  const downloadPromise = page.waitForEvent("download");
  await exportButton.click();
  const download = await downloadPromise;

  expect(download.suggestedFilename()).toMatch(/^minhas-compras-\d{4}-\d{2}\.jpg$/);
  const jpeg = await readFile(await download.path());
  expect(jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  expect(jpeg.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
});

test("marking a card invoice paid records it and leaves future installments due", async ({ page }) => {
  await loginAsAdmin(page);
  const invoiceMonth = "2035-02";
  await page.locator("#bill-month").fill(invoiceMonth);
  await createExpense(page, `Fatura paga ${Date.now()}`, "user-voce", `${invoiceMonth}-10`);
  await page.locator('#expense-form [name="installments"]').selectOption("2");
  await page.locator("#expense-submit").click();
  await expect(page.locator("#expense-modal")).not.toBeVisible();
  await expect(page.locator("#total-spend")).toHaveText("R$ 68,63");

  page.on("dialog", dialog => dialog.accept());
  await page.locator('[data-mark-invoice-paid="card-nubank"]').click();

  await expect(page.locator("#total-spend")).toHaveText("R$ 0,00");
  await expect(page.locator('[data-invoice-paid-status="card-nubank"]')).toContainText("Fatura paga");
  await expect(page.locator('[data-invoice-paid-status="card-nubank"]')).toContainText("R$ 68,63");

  await page.locator("#bill-month").fill("2035-03");
  await expect(page.locator("#total-spend")).toHaveText("R$ 68,62");
});
