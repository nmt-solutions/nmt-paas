import { App, Octokit } from "octokit";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import { step, failure } from "../deployment/operations.js";
import { database } from "@repo/database";
import env from "../env/vars.js";
import { tryCatch } from "../utils/try-catch.js";
import { registerDiagnosticSecrets } from "./diagnostics.js";

function github(signal: AbortSignal) {
  const client = Octokit.defaults({
    retry: { enabled: false },
    throttle: { enabled: false },
    request: {
      fetch: (input: string, init: RequestInit) => {
        if (new URL(input).origin !== "https://api.github.com")
          throw new Error("Unexpected repository origin");
        return fetch(input, { ...init, redirect: "error", signal });
      },
    },
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  });
  return new App({
    appId: env.variables.GITHUB_APP_ID,
    privateKey: env.variables.GITHUB_APP_PRIVATE_KEY,
    Octokit: client,
  });
}

const repository = Schema.Struct({
  id: Schema.Int,
  clone_url: Schema.NonEmptyString,
});
const credential = Schema.Struct({ token: Schema.NonEmptyString });

export const getUserAppInstall = (userId: string) => {
  return database.query.GithubAppInstallations.findFirst({
    where: { userId, resourceStatus: "active" },
  });
};

export async function getUserGithubAppInstallationId(userId: string) {
  const { data: appInstall, error: appInstallError } = await tryCatch(
    getUserAppInstall(userId),
  );

  if (appInstallError) {
    throw new Error("Unable to get app installation");
  }

  if (!appInstall) {
    throw new Error(
      "GitHub installation not found. Connect the GitHub App and grant repository access.",
    );
  }

  if (!appInstall.installationId) {
    throw new Error(
      "GitHub installation not found. Connect the GitHub App and grant repository access.",
    );
  }

  return appInstall.installationId;
}

const resolveClone = Effect.fn("resolveClone")(function* (
  userId: string,
  repositoryId: number,
) {
  const installationId = yield* step(() =>
    getUserGithubAppInstallationId(userId),
  );
  const unavailable = () =>
    failure(
      new Error(
        "GitHub installation unavailable. Reconnect the GitHub App and check repository access.",
      ),
    );
  const denied = () =>
    failure(
      new Error(
        `Unable to access GitHub repository ${repositoryId} with the connected installation. Check repository access.`,
      ),
    );
  // One deadline and abort signal cover authentication and both reads.
  const { octokitToken, cloneUrl } = yield* step(async (signal) => {
    const client = await github(signal).getInstallationOctokit(installationId);
    await client.request("GET /app/installations/{installation_id}", {
      installation_id: installationId,
    });
    const { token: octokitToken } = Schema.decodeUnknownSync(credential)(
      await client.auth({ type: "installation" }),
    );
    registerDiagnosticSecrets(octokitToken);
    try {
      const response = await client.request(
        "GET /repositories/{repository_id}",
        { repository_id: repositoryId },
      );
      const data = Schema.decodeUnknownSync(repository)(response.data);
      if (data.id !== repositoryId) return null;
      return { octokitToken, cloneUrl: new URL(data.clone_url) };
    } catch {
      return null;
    }
  }).pipe(
    Effect.timeout("15 seconds"),
    Effect.mapError(unavailable),
    Effect.flatMap((source) =>
      source ? Effect.succeed(source) : Effect.fail(denied()),
    ),
  );
  if (
    cloneUrl.origin !== "https://github.com" ||
    cloneUrl.username ||
    cloneUrl.password ||
    cloneUrl.search ||
    cloneUrl.hash ||
    !/^\/[\w.-]+\/[\w.-]+\.git$/.test(cloneUrl.pathname)
  ) {
    return yield* failure(new Error("Unexpected repository location"));
  }
  // Only the clone stream needs the installation token. Never put it in the
  // remote URL, command, Docker configuration or repository metadata.
  let token: string | undefined = octokitToken;
  return {
    url: cloneUrl.href,
    authorization() {
      if (!token) {
        throw new Error("Repository credential already used");
      }
      const basic = Buffer.from("x-access-token:" + token).toString("base64");
      token = undefined;
      registerDiagnosticSecrets(basic);
      return Buffer.from(basic + "\n");
    },
  };
});

export function getCloneSource(
  userId: string,
  repositoryId: number,
  signal?: AbortSignal,
) {
  return Effect.runPromise(resolveClone(userId, repositoryId), { signal });
}
