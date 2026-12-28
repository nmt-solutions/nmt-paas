import { expect, type Page } from "@playwright/test";
import {
  openConsole,
  signIn,
  test,
  verifyAdmin,
  type ConsoleFixture,
} from "./fixture";
import { targetId, runtimeId } from "./providers";

import type { PGlite } from "@electric-sql/pglite";

async function registerRuntime(db: PGlite) {
  await db.exec(
    'UPDATE "Deployments" SET "executionComplete" = true WHERE id = 11',
  );
  await db.exec(`INSERT INTO "DisposableTargets" (id, "databaseName","clusterId","hostId","projectId","ownerId",inventory)
 SELECT '${targetId}', current_database(), system_identifier::text, 'test-host', 1, 'user_owner',
 '{"apps":[{"id":1,"deployments":[11]}],"artifacts":[{"kind":"runtime","id":"${runtimeId}","deploymentId":11}]}'
 FROM pg_control_system() ON CONFLICT DO NOTHING`);
}

test.setTimeout(120_000);

test("the console keeps source pushes closed while release checks are pending", async ({
  request,
  consoleApp: { origin },
}) => {
  const endpoint = origin + "/api/github/push";
  const unavailable = await request.post(endpoint, { data: {} });
  expect(unavailable.status()).toBe(503);
  const browser = await request.post(endpoint, {
    headers: { Origin: origin },
    data: {},
  });
  expect(browser.status()).toBe(403);
  const other = await request.post(
    origin + "/api/trpc/project.requestRelease",
    { data: {} },
  );
  expect(other.status()).toBe(403);
});

test.afterEach(({ consoleApp: { host } }) => {
  host.identity.id = "user_owner";
  host.identity.mfa = true;
  host.identity.duplicateLoginCode = false;
  host.identity.unavailable = false;
  host.identity.hasAuthenticator = true;
  host.identity.tokenAgeSeconds = 0;
  host.identity.tokenLifetimeSeconds = 3600;
  host.identity.changeSessionOnRefresh = false;
  host.identity.refreshes = 0;
  host.permissions.clear();
});

test("switching accounts never silently signs the same user back in", async ({
  page,
  consoleApp: { origin, host },
}) => {
  await openConsole(page, origin);
  const previous = [...host.sessions.values()].at(-1)!;
  await page.goto(origin + "/account");
  await page.getByRole("link", { name: "Switch account" }).click();
  const email = page.getByRole("textbox", { name: "Email" });
  await expect(email).toBeVisible();
  await email.fill("other@example.invalid");
  await page.getByRole("button", { name: "Switch account" }).click();
  await expect(page.getByText(/different account was returned/i)).toBeVisible();
  const current = [...host.sessions.values()].at(-1)!;
  expect(current).not.toBe(previous);
  expect(previous.status).toBe("revoked");
  expect(current.status).toBe("revoked");
  expect(
    (await page.request.get(origin + "/api/trpc/account.plan")).status(),
  ).toBe(401);
  await expect(email).toBeVisible();
});

test("switch account revokes the previous session and opens a new account with fresh sign-in state", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.permissions.add("admin");
  await openConsole(page, origin);
  await verifyAdmin(page, origin);
  const previous = [...host.sessions.values()].at(-1)!;
  const pending = await page.request.get(origin + "/api/auth/login", {
    maxRedirects: 0,
  });
  expect(pending.status()).toBe(307);
  const oldLogin = (await page.context().cookies(origin)).find(({ name }) =>
    name.startsWith("__Host-nmt-login-"),
  );
  expect(oldLogin).toBeDefined();
  const foreign = await page.request.post(
    origin + "/api/auth/logout?switch=1",
    {
      headers: { Origin: "https://other.invalid" },
      maxRedirects: 0,
    },
  );
  expect(foreign.status()).toBe(403);
  expect(previous.status).toBe("active");
  const chooser = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === "/user_management/authorize" &&
      url.searchParams.get("provider") === "GoogleOAuth" &&
      url.searchParams.get("prompt") === "select_account"
    );
  });
  await page.getByRole("button", { name: /Console Owner/ }).click();
  await page.getByRole("menuitem", { name: "Switch account" }).click();
  await expect(page.getByRole("textbox", { name: "Email" })).toBeVisible();
  expect(previous.status).toBe("active");
  host.identity.id = "user_other";
  host.permissions.clear();
  await page
    .getByRole("textbox", { name: "Email" })
    .fill("Other@example.invalid");
  await page.getByRole("button", { name: "Choose a Google account" }).click();
  await chooser;
  await expect(page.getByRole("link", { name: "Open console" })).toBeVisible();
  expect(previous.status).toBe("revoked");
  expect([...host.sessions.values()].at(-1)?.user_id).toBe("user_other");
  const names = (await page.context().cookies(origin)).map(({ name }) => name);
  expect(names).not.toContain(oldLogin!.name);
  expect(names).not.toContain("__Host-nmt-verification");
  await page.getByRole("link", { name: "Open console" }).click();
  await expect(
    page.getByRole("link", { name: /Private service/ }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: /catalog/ })).toHaveCount(0);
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

test("account switching is visible on mobile and opening the switch page leaves the session active", async ({
  page,
  consoleApp: { origin, host },
}) => {
  await openConsole(page, origin);
  const session = [...host.sessions.values()].at(-1)!;
  await page.setViewportSize({ width: 375, height: 812 });
  for (const path of ["/", "/account"]) {
    await page.goto(origin + path);
    await expect(
      page.getByRole("link", { name: "Switch account" }),
    ).toBeVisible();
    if (path !== "/") {
      await expect(
        page.getByText(/owner@example.invalid/).first(),
      ).toBeVisible();
    }
    expect(session.status).toBe("active");
  }
  await page.goto(origin + "/sign-in/switch");
  const email = page.getByRole("textbox", { name: "Email" });
  await expect(email).toBeInViewport();
  expect(session.status).toBe("active");
  await email.fill("owner@example.invalid");
  await page.getByRole("button", { name: "Switch account" }).click();
  await expect(
    page.getByText("Enter a different email address."),
  ).toBeVisible();
  expect(session.status).toBe("active");
  await email.fill("other@example.invalid");
  host.identity.id = "user_other";
  const next = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === "/user_management/authorize",
  );
  await page.getByRole("button", { name: "Switch account" }).click();
  const params = new URL((await next).url()).searchParams;
  expect(params.get("max_age")).toBe("0");
  expect(params.get("prompt")).toBe("login");
  expect(params.get("login_hint")).toBe("other@example.invalid");
  await expect(page.getByRole("link", { name: "Open console" })).toBeVisible();
  expect(session.status).toBe("revoked");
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

test("an ambiguous sign-in callback consumes the verifier and allows a fresh login", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.identity.duplicateLoginCode = true;
  await page.goto(origin);
  await page.getByRole("link", { name: "Log in" }).click();
  await expect(page.getByText("Sign-in failed. Try again.")).toBeVisible({
    timeout: 15_000,
  });
  expect(new URL(page.url()).search).toBe("");
  const names = (await page.context().cookies(origin)).map(
    (cookie) => cookie.name,
  );
  expect(names.some((name) => name.startsWith("__Host-nmt-login-"))).toBe(
    false,
  );
  expect(names).not.toContain("__Host-nmt-session");
  expect(names).not.toContain("__Host-nmt-renew");
  host.identity.duplicateLoginCode = false;
  await page.getByRole("link", { name: "Log in" }).click();
  await expect(page.getByRole("link", { name: "Open console" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("link", { name: "Open console" })).toBeVisible();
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

test("an operator verifies a new session, inspects and stops an owned test runtime", async ({
  page,
  consoleApp: { origin, host, db },
}) => {
  host.permissions.add("admin");
  await registerRuntime(db);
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
  await expect(page.getByText("Docker resources")).toHaveCount(0);
  await page.getByRole("button", { name: "Inspect", exact: true }).click();
  await expect(page.getByLabel("Authenticator code")).toBeVisible();
  expect(
    (await host.runtime.docker.getContainer(runtimeId).inspect()).State.Running,
  ).toBe(true);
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
  expect(
    (await host.runtime.docker.getContainer(runtimeId).inspect()).State.Running,
  ).toBe(true);
  host.identity.hasAuthenticator = true;
  await page.getByLabel("Authenticator code").fill("235711");
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByText("Running", { exact: true })).toBeVisible();
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/api/trpc/admin.operate**",
    async (route) => {
      await waiting;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await stop.click();
    await expect(page.getByText("Stopping…", { exact: true })).toBeVisible();
    await expect(stop).toBeDisabled();
    await expect(page.getByText("Running", { exact: true })).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page.getByText("Stopped", { exact: true })).toBeVisible();
  expect(
    (await host.runtime.docker.getContainer(runtimeId).inspect()).State.Running,
  ).toBe(false);
  await page.reload();
  await expect(page.getByText("Stopped", { exact: true })).toBeVisible();
  expect(host.containers.has(runtimeId)).toBe(true);
  await expect(page.getByRole("button", { name: "Verify" })).toHaveCount(0);
});

test("node operators must sign in with MFA", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.permissions.add("nodes:manage");
  host.identity.mfa = false;
  await page.goto(origin);
  await page.getByRole("link", { name: "Log in" }).first().click();
  await expect(
    page.getByText(/Log in with multi-factor authentication/),
  ).toBeVisible();
  const result = await page.request.get(origin + "/api/trpc/admin.nodes");
  expect(result.status()).toBe(401);
});

test("node operators can open Nodes without platform admin access", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.permissions.add("nodes:manage");
  await openConsole(page, origin);
  await page.getByRole("link", { name: "Nodes", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Workload nodes" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Admin", exact: true }),
  ).toHaveCount(0);
  const result = await page.request.get(origin + "/api/trpc/admin.targets");
  expect(result.status()).toBe(403);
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
  await page.getByRole("link", { name: "Switch account" }).click();
  await page
    .getByRole("textbox", { name: "Email" })
    .fill("owner@example.invalid");
  await page.getByRole("button", { name: "Switch account" }).click();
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
  expect(names).not.toContain("__Host-nmt-renew");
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
  const scope = {
    domain: "localhost",
    path: "/",
    secure: true,
    httpOnly: true,
    sameSite: "Lax",
  };
  expect(session).toMatchObject(scope);
  expect(cookies.find(({ name }) => name === "__Host-nmt-renew")).toMatchObject(
    scope,
  );
  expect(cookies.map(({ name }) => name)).not.toContain("wos-session");
  expect(await page.evaluate(() => document.cookie)).not.toContain(
    "__Host-nmt-session",
  );
  expect(await page.context().cookies("http://app.localhost")).toEqual([]);
});

test("temporary WorkOS failures keep the owner's session for a retry", async ({
  page,
  consoleApp: { origin, host },
}) => {
  await openConsole(page, origin);
  const endpoint = origin + "/api/trpc/account.plan";
  host.identity.unavailable = true;
  const failed = await page.request.get(endpoint);
  expect(failed.status()).toBe(503);
  expect(await failed.text()).not.toContain("private-provider-diagnostic");
  await page.goto(origin + "/projects");
  await expect(
    page.getByRole("heading", { name: "Couldn’t verify your session" }),
  ).toBeVisible();
  host.identity.unavailable = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("heading", { name: "Projects", exact: true }),
  ).toBeVisible();
  expect((await page.request.get(endpoint)).status()).toBe(200);
});

async function expireAccessToken(page: Page, { origin, host }: ConsoleFixture) {
  host.identity.tokenLifetimeSeconds = 8;
  await page.goto(origin);
  await page.getByRole("link", { name: "Log in" }).first().click();
  await expect(page.getByRole("link", { name: "Open console" })).toBeVisible({
    timeout: 15000,
  });
  const current = [...host.sessions.values()].at(-1)!;
  host.identity.tokenLifetimeSeconds = 3600;
  await expect
    .poll(() => Date.now(), { timeout: 12000 })
    .toBeGreaterThan(host.identity.accessExpires * 1000);
  expect(current.status).toBe("active");
  return current;
}

test("project polling survives short access token expiry while WorkOS remains active", async ({
  page,
  consoleApp,
}) => {
  const { origin, host } = consoleApp;
  const current = await expireAccessToken(page, consoleApp);
  const endpoint = origin + "/api/trpc/project.appStatuses";
  const requests = await Promise.all([
    page.request.get(endpoint),
    page.request.get(endpoint),
  ]);
  expect(requests.map((response) => response.status())).toEqual([200, 200]);
  expect(host.identity.refreshes).toBe(1);
  await page.goto(origin + "/projects");
  await expect(
    page.getByRole("heading", { name: "Projects", exact: true }),
  ).toBeVisible();
  expect([...host.sessions.values()].at(-1)).toBe(current);
  current.created_at = new Date(Date.now() - 3601_000).toISOString();
  expect((await page.request.get(endpoint)).status()).toBe(401);
});

test("logging out after access token expiry revokes the session and clears both cookies", async ({
  page,
  consoleApp,
}) => {
  const { origin } = consoleApp;
  const current = await expireAccessToken(page, consoleApp);
  const response = await page.request.post(origin + "/api/auth/logout", {
    headers: { Origin: origin },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(303);
  expect(current.status).toBe("revoked");
  const names = (await page.context().cookies(origin)).map(({ name }) => name);
  expect(names).not.toContain("__Host-nmt-session");
  expect(names).not.toContain("__Host-nmt-renew");
});

test("a temporary refresh failure can recover on navigation without a new login", async ({
  page,
  consoleApp,
}) => {
  const { origin, host } = consoleApp;
  const current = await expireAccessToken(page, consoleApp);
  host.identity.unavailable = true;
  const failure = await page.request.get(origin + "/api/trpc/account.plan");
  expect(failure.status()).toBe(503);
  expect(await failure.text()).not.toContain("private-provider-diagnostic");
  host.identity.unavailable = false;
  await page.goto(origin + "/projects");
  await expect(
    page.getByRole("heading", { name: "Projects", exact: true }),
  ).toBeVisible();
  expect([...host.sessions.values()].at(-1)).toBe(current);
  expect(host.identity.refreshes).toBe(1);
  current.status = "revoked";
  expect(
    (await page.request.get(origin + "/api/trpc/account.plan")).status(),
  ).toBe(401);
});

test("an expired token cannot be renewed into a different WorkOS session", async ({
  page,
  consoleApp,
}) => {
  const { origin, host } = consoleApp;
  await expireAccessToken(page, consoleApp);
  host.identity.changeSessionOnRefresh = true;
  const response = await page.request.get(origin + "/api/trpc/account.plan");
  expect(response.status()).toBe(401);
  expect(host.identity.refreshes).toBe(1);
  expect(response.headers()["set-cookie"]).toBeUndefined();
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

test("a foreign runtime is denied and a lost stop response stays unknown until inspection", async ({
  page,
  consoleApp: { origin, db, host },
}) => {
  await registerRuntime(db);
  host.permissions.add("admin");
  host.runtime.seed(1, 11, runtimeId);
  host.runtime.changedOwnership.add(runtimeId);
  await openConsole(page, origin);
  await verifyAdmin(page, origin);
  await page.getByRole("link", { name: "Admin" }).click();
  const inspect = page.getByRole("button", { name: "Inspect", exact: true });
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  await inspect.click();
  await expect(page.getByText(/Access denied/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Access denied/)).toBeVisible();
  await expect(stop).toHaveCount(0);
  expect(
    (await host.runtime.docker.getContainer(runtimeId).inspect()).State.Running,
  ).toBe(true);
  host.runtime.changedOwnership.delete(runtimeId);
  await inspect.click();
  await expect(stop).toBeVisible();
  host.loseReply.add(runtimeId);
  await stop.click();
  await expect(page.getByText(/Outcome unknown/)).toBeVisible();
  expect(
    (await host.runtime.docker.getContainer(runtimeId).inspect()).State.Running,
  ).toBe(false);
  await page.reload();
  await expect(page.getByText(/Outcome unknown/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start", exact: true }),
  ).toHaveCount(0);
  await inspect.click();
  await expect(page.getByText("Stopped", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(stop).toBeVisible();
  expect(
    (await host.runtime.docker.getContainer(runtimeId).inspect()).State.Running,
  ).toBe(true);
});

test("the management API refuses stale, concurrent, overridden and foreign runtime selections", async ({
  page,
  consoleApp: { origin, db, host },
}) => {
  await registerRuntime(db);
  host.permissions.add("admin");
  await openConsole(page, origin);
  await verifyAdmin(page, origin);
  const endpoint = origin + "/api/trpc/admin";
  const list = async () =>
    (await (await page.request.get(endpoint + ".runtimes")).json()).result.data
      .json;
  const selected = {
    targetId,
    runtimeId,
    action: "inspect",
    previous: (await list())[0].last?.id ?? null,
  };
  const operate = async (input: object) =>
    (
      await page.request.post(endpoint + ".operate", {
        headers: { Origin: origin },
        data: { json: input },
      })
    ).status();
  expect(await operate({ ...selected, mounts: [] })).toBe(400);
  expect(await operate({ ...selected, runtimeId: "b".repeat(64) })).toBe(412);
  // Competing requests must observe exactly one new persisted revision.
  let observation = (await list())[0].last;
  for (let round = 0; round < 4; round++) {
    const current = { ...selected, previous: observation?.id ?? null };
    expect(
      (await Promise.all([operate(current), operate(current)])).sort(),
    ).toEqual([200, 412]);
    expect(await operate(current)).toBe(412);
    const next = (await list())[0].last;
    expect(next.revision).toBe((observation?.revision ?? 0) + 1);
    observation = next;
  }
  const previous = observation.id;
  await db.exec(`UPDATE "Deployments" SET "userId"='user_other' WHERE id=11`);
  try {
    expect(await list()).toEqual([]);
    expect(await operate({ ...selected, previous })).toBe(412);
  } finally {
    await db.exec(`UPDATE "Deployments" SET "userId"='user_owner' WHERE id=11`);
  }
  for (const path of ["host", "resources", "deleteResource"]) {
    expect((await page.request.get(endpoint + "." + path)).status()).toBe(404);
  }
});
