import { execFileSync } from "node:child_process";

const repo = "nmt-solutions/nmt-paas";
// Pin the existing environment. Recreating it with the same name must not
// silently discard its reviewer policy.
const productionId = 15716057587;
const reviewerId = 227400879; // Wafa-Khan-05

export async function requireApproval(env = process.env, request = fetch) {
  const branch = "refs/heads/main";
  if (
    !env.GH_TOKEN ||
    env.GITHUB_REPOSITORY !== repo ||
    env.GITHUB_REF !== branch ||
    env.GITHUB_WORKFLOW_REF !==
      repo + "/.github/workflows/production.yml@" + branch ||
    !["push", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME) ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    !/^\d+$/.test(env.GITHUB_RUN_ID) ||
    !/^[0-9a-f]{40}$/.test(env.GITHUB_SHA)
  )
    throw Error(
      "Use a new approved production workflow on main. For a rehearsal use --prepare.",
    );

  async function get(path) {
    const response = await request(
      "https://api.github.com/repos/" + repo + path,
      {
        headers: {
          Authorization: "Bearer " + env.GH_TOKEN,
          Accept: "application/vnd.github+json",
        },
        signal: AbortSignal.timeout(10000),
        redirect: "error",
      },
    );
    if (!response.ok)
      throw Error("Could not verify the GitHub release approval.");
    return response.json();
  }
  const [ref, reviews] = await Promise.all([
    get("/git/ref/heads/main"),
    get("/actions/runs/" + env.GITHUB_RUN_ID + "/approvals"),
  ]);
  if (ref.object?.sha !== env.GITHUB_SHA)
    throw Error("A newer main revision must be released.");
  const matching = reviews.filter((review) =>
    review.environments.some(
      (item) => item.id === productionId && item.name === "Production",
    ),
  );
  if (
    !matching.length ||
    !matching.every(
      (review) => review.state === "approved" && review.user?.id === reviewerId,
    )
  )
    throw Error(
      "A production environment review by Wafa-Khan-05 is required for this run.",
    );
}

export function verifyCheckout() {
  const git = (args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  if (
    git(["rev-parse", "HEAD"]) !== process.env.GITHUB_SHA ||
    git(["status", "--porcelain", "--untracked-files=normal"])
  )
    throw Error("The production checkout differs from the approved commit.");
}
