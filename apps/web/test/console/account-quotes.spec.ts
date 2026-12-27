import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.setTimeout(120_000);
test.use({ trace: "off", video: "off", screenshot: "off" });

test.afterEach(({ consoleApp }) => {
  consoleApp.host.identity.id = "user_owner";
});

test("Account explains why checkout is closed without approved INR prices", async ({
  page,
  consoleApp: { host, origin },
}) => {
  host.identity.id = "user_no_checkout";
  await page.setViewportSize({ width: 375, height: 812 });
  await openConsole(page, origin);
  await page.goto(origin + "/account");
  await page.getByText("Billing", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Checkout" })).toBeDisabled();
  await expect(
    page.getByText(/merchant approval and INR prices/i),
  ).toBeVisible();
  await expect(page.getByText(/Starter.*2,000 CU-hours/)).toBeVisible();
  await page.getByText("Starter profiles").click();
  const starter = page
    .getByRole("listitem")
    .filter({ hasText: "Starter profiles" });
  const sizes = starter.getByRole("list", { name: "Apps, tasks and hooks" });
  await expect(sizes.getByRole("listitem")).toHaveText([
    "0.5 vCPU · 256 MB · 0.5 CU",
    "0.5 vCPU · 512 MB · 0.5 CU",
    "1 vCPU · 1 GB · 1 CU",
    "1 vCPU · 4 GB · 1 CU",
    "2 vCPU · 4 GB · 2 CU",
  ]);
  await expect(starter).toContainText("Builds · 2 vCPU · 4 GB · 2 CU");
  await expect(starter).not.toContainText(/balanced-4g|build-starter|large-8g/);
  await page.getByText("Pro profiles").click();
  await expect(
    page.getByText("4 vCPU · 8 GB · 4 CU", { exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await expect(page.getByText(/100, 500 or 2,000 CU-hours/)).toBeVisible();
  await expect(page.getByText(/₹/)).toHaveCount(0);
});
