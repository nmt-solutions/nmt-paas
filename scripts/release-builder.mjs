import { readFileSync } from "node:fs";

const recipe = new URL(
  "../apps/worker/src/deployment/builder.json",
  import.meta.url,
);
const { image, base, packages } = JSON.parse(readFileSync(recipe, "utf8"));

// Send only the Dockerfile. The build context must never include the host
// workspace, its credentials or an application's files.
export function prepareBuilder(docker) {
  console.log("Preparing deployment builder", image);
  const input = [
    "FROM " + base,
    "RUN apk add --no-cache " + packages.join(" "),
    "RUN node --version && npm --version && git --version && docker --version && bash --version",
    "",
  ].join("\n");
  docker(["build", "--tag", image, "-"], {
    input,
    stdio: ["pipe", "pipe", "pipe"],
  });
  docker(["run", "--rm", "--network", "none", image, "git", "--version"]);
}
