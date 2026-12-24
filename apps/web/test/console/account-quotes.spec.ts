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
  await expect(starter.getByText(/balanced-4g/)).toBeVisible();
  await expect(starter).not.toContainText("large-8g");
  await expect(page.getByText(/100, 500 or 2,000 CU-hours/)).toBeVisible();
  await expect(page.getByText(/₹/)).toHaveCount(0);
});
