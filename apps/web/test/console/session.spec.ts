import { expect } from "@playwright/test";
import { openConsole, signIn, test, verifyAdmin } from "./fixture";
import { targetId } from "./providers";

test.setTimeout(120_000);

test.afterEach(({ consoleApp: { host } }) => {
  host.identity.mfa = true;
  host.identity.unavailable = false;
  host.identity.hasAuthenticator = true;
  host.identity.tokenAgeSeconds = 0;
  host.permissions.clear();
  host.containers.delete("test-container");
});

test("a signed-out owner returning from GitHub can log in before reconnecting", async ({
  page,
  consoleApp: { origin },
}) => {
  await page.goto(`${origin}/connect/github`);
  await expect(
    page.getByRole("heading", { name: "Your session ended. Log in again." }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();
  await expect(page.getByText("GitHub connection failed")).toHaveCount(0);
});

test("administrator writes require the console origin and JSON, even with an active session", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.permissions.add("admin");
  await openConsole(page, origin);
  const code = { code: "235711" };
  const endpoint = `${origin}/api/auth/step-up`;
  for (const from of [undefined, "null", "https://app.example.invalid"]) {
    const response = await page.request.post(endpoint, {
      headers: from ? { Origin: from } : {},
      data: code,
    });
    expect(response.status()).toBe(403);
    expect(response.headers()["access-control-allow-origin"]).toBeUndefined();
  }
  const plain = await page.request.post(endpoint, {
    headers: { Origin: origin, "Content-Type": "text/plain" },
    data: JSON.stringify(code),
  });
  expect(plain.status()).toBe(403);
  const direct = await page.request.post(
    `${origin}/api/trpc/admin.initialize`,
    {
      headers: { Origin: origin },
      data: { json: { targetId } },
    },
  );
  expect(direct.status()).toBe(428);
  expect(await direct.text()).toContain("Verify your identity to continue.");
});

test("identity provider failure leaves a clean sign-in page with a retry", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.identity.unavailable = true;
  await page.goto(origin);
  await page.getByRole("link", { name: "Log in" }).click();
  await expect(page.getByText("Sign-in failed. Try again.")).toBeVisible({
    timeout: 10_000,
  });
  expect(new URL(page.url()).search).toBe("");
  await expect(page.locator("body")).not.toContainText(
    /private-provider-diagnostic|console-refresh|sk_fixture/,
  );
  expect(
    (await page.request.get(`${origin}/api/trpc/account.plan`)).status(),
  ).toBe(401);
  host.identity.unavailable = false;
  await page.getByRole("link", { name: "Log in" }).click();
  await expect(page.getByRole("link", { name: "Open console" })).toBeVisible();
});

test("host resource deletion needs a new verification on a new session", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.permissions.add("admin");
  host.containers.add("test-container");
  await openConsole(page, origin);
  const started = Date.now() / 1000;
  await verifyAdmin(page, origin);
  const verification = (await page.context().cookies(origin)).find(
    (cookie) => cookie.name === "__Host-nmt-verification",
  );
  expect(verification?.httpOnly).toBe(true);
  expect(verification?.secure).toBe(true);
  expect(verification?.sameSite).toBe("Strict");
  expect(verification?.expires).toBeGreaterThanOrEqual(started + 299);
  expect(verification?.expires).toBeLessThanOrEqual(Date.now() / 1000 + 301);
  await page.context().clearCookies({ name: "__Host-nmt-session" });
  await openConsole(page, origin);
  await page.getByRole("link", { name: "Admin" }).click();
  const remove = page.getByRole("button", { name: "Delete test-container" });
  await remove.click();
  await page
    .getByRole("button", { name: "Delete container", exact: true })
    .click();
  await expect(page.getByLabel("Authenticator code")).toBeVisible();
  expect(host.containers.has("test-container")).toBe(true);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByRole("button", { name: "Verify" })).toBeInViewport({
    ratio: 1,
  });
  await page.screenshot({ path: test.info().outputPath("admin-verify.png") });
  host.identity.hasAuthenticator = false;
  await page.getByLabel("Authenticator code").fill("235711");
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(
    page.getByText("Set up an authenticator app in WorkOS, then try again."),
  ).toBeVisible();
  expect(host.containers.has("test-container")).toBe(true);
  host.identity.hasAuthenticator = true;
  await page.getByLabel("Authenticator code").fill("235711");
  await page.getByRole("button", { name: "Verify" }).click();
  await expect.poll(() => host.containers.has("test-container")).toBe(false);
  await page.reload();
  await expect(page.getByText("Docker resources")).toBeVisible();
  await expect(remove).toHaveCount(0);
});

test("an administrator needs MFA to sign in, while a regular owner can use password sign-in", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.permissions.add("admin");
  host.identity.mfa = false;
  await page.goto(origin);
  await page.getByRole("link", { name: "Log in" }).click();
  await expect(
    page.getByText(
      "Log in with multi-factor authentication to use an administrator account.",
    ),
  ).toBeVisible({ timeout: 10_000 });
  await expect(page.locator("body")).not.toContainText(
    /console-refresh|session_|code=|state=/,
  );
  expect(new URL(page.url()).search).toBe("");
  expect(
    (await page.request.get(`${origin}/api/trpc/admin.targets`)).status(),
  ).toBe(401);
  host.permissions.clear();
  await page.getByRole("link", { name: "Log in" }).click();
  await page.getByRole("link", { name: "Open console" }).click();
  await expect(page.getByRole("link", { name: /catalog/ })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("link", { name: "Admin" })).toHaveCount(0);
});

test("hosted content cannot read the account, submit a form or open the management origin", async ({
  page,
  consoleApp: { origin, host },
}) => {
  await openConsole(page, origin);
  const address = host.server.address();
  if (!address || typeof address === "string")
    throw new Error("No fixture port");
  const hosted = `http://app.localhost:${address.port}`;
  const account = `${origin}/api/trpc/account.plan`;
  await page.goto(`${hosted}/hosted`);
  const readable = await page.evaluate(async (url) => {
    try {
      await fetch(url, { credentials: "include" });
      return true;
    } catch {
      return false;
    }
  }, account);
  expect(readable).toBe(false);
  await page
    .locator("form")
    .evaluate(
      (form, url) => form.setAttribute("action", url),
      `${origin}/api/auth/logout`,
    );
  const submitted = page.waitForResponse("**/api/auth/logout");
  await page.getByRole("button", { name: "Submit" }).click();
  expect((await submitted).status()).toBe(403);
  await expect(page.getByText("Open the console and try again.")).toBeVisible();

  const preflight = await page.request.fetch(account, {
    method: "OPTIONS",
    headers: { Origin: hosted, "Access-Control-Request-Method": "POST" },
  });
  expect(preflight.status()).toBe(403);
  expect(preflight.headers()["access-control-allow-origin"]).toBeUndefined();
  const wrongHost = await page.goto(
    origin.replace("localhost", "app.localhost") + "/account",
  );
  expect(wrongHost?.status()).toBe(403);
  await page.goto(`${origin}/account`);
  await expect(page.getByText("Free plan")).toBeVisible({ timeout: 15_000 });
});

test("logging out revokes this session and clears the console cookie", async ({
  page,
  consoleApp: { origin, host },
}) => {
  await openConsole(page, origin);
  const session = [...host.sessions.values()].at(-1)!;
  await page.getByRole("button", { name: /Console Owner/ }).click();
  await page.getByRole("menuitem", { name: "Log out" }).click();
  await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();
  expect(session.status).toBe("revoked");
  const names = (await page.context().cookies(origin)).map(
    (cookie) => cookie.name,
  );
  expect(names).not.toContain("__Host-nmt-session");
  expect(
    (await page.request.get(`${origin}/api/trpc/account.plan`)).status(),
  ).toBe(401);
});

test("revocation closes a live stream while browser polling is paused", async ({
  page,
  consoleApp: { origin, host },
}) => {
  await page.clock.install();
  await signIn(page, origin);
  await expect(page.getByText("Listening on port 8080")).toBeVisible({
    timeout: 15_000,
  });
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 500));
  expect(host.subscriptions.size).toBe(1);
  [...host.sessions.values()].at(-1)!.status = "revoked";
  await expect.poll(() => host.subscriptions.size, { timeout: 7_000 }).toBe(0);
  await page.clock.resume();
  await expect(page.getByText("Your session ended. Log in again.")).toBeVisible(
    { timeout: 10_000 },
  );
  await expect(page.locator("body")).not.toContainText(
    "Listening on port 8080",
  );
  expect(
    (await page.request.get(`${origin}/api/apps/1/runtime-logs`)).status(),
  ).toBe(401);
});

test("sign-in keeps the session in a secure cookie on the console host", async ({
  page,
  consoleApp: { origin },
}) => {
  await openConsole(page, origin);
  const cookies = await page.context().cookies(origin);
  expect(cookies.map(({ name }) => name)).toContain("__Host-nmt-session");
  const session = cookies.find(({ name }) => name === "__Host-nmt-session");
  expect(session).toMatchObject({
    domain: "localhost",
    path: "/",
    secure: true,
    httpOnly: true,
    sameSite: "Lax",
  });
  expect(cookies.map(({ name }) => name)).not.toContain("wos-session");
  expect(await page.evaluate(() => document.cookie)).not.toContain(
    "__Host-nmt-session",
  );
  expect(await page.context().cookies("http://app.localhost")).toEqual([]);
});

test("an active provider session cannot extend the one-hour console lifetime", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.identity.tokenAgeSeconds = 3601;
  await page.goto(origin);
  await page.getByRole("link", { name: "Log in" }).click();
  await expect(page.getByText("Sign-in failed. Try again.")).toBeVisible();
  expect([...host.sessions.values()].at(-1)?.status).toBe("active");
  expect(
    (await page.request.get(`${origin}/api/trpc/account.plan`)).status(),
  ).toBe(401);
});

for (const reason of ["expired", "revoked"]) {
  test(`a session that is ${reason} loses access even before the signed token expires`, async ({
    page,
    consoleApp: { origin, host },
  }) => {
    await openConsole(page, origin);
    await page.getByRole("link", { name: "Account", exact: true }).click();
    await expect(page.getByText("Free plan")).toBeVisible({ timeout: 15_000 });
    const session = [...host.sessions.values()].at(-1)!;
    if (reason === "expired") {
      session.expires_at = "2025-01-01T00:00:00Z";
    } else {
      session.status = "revoked";
    }
    await page.reload();
    await expect(
      page.getByText("Your session ended. Log in again."),
    ).toBeVisible();
    await expect(page.locator("body")).not.toContainText(
      /Free plan|Console Owner|console-refresh/,
    );
    expect(
      (await page.request.get(`${origin}/api/trpc/account.plan`)).status(),
    ).toBe(401);
    await page.getByRole("link", { name: "Log in" }).click();
    await expect(
      page.getByRole("link", { name: "Open console" }),
    ).toBeVisible();
  });
}
