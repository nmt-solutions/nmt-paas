import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ServiceSource } from "@repo/database/schema";
import type { JobBuild } from "./tasks";
import type { NodeRuntime } from "./node-runtime";
import imagesConfig from "../../config/node-images.json" with { type: "json" };

export async function writeRecipe(
  directory: string,
  source: Partial<
    Pick<ServiceSource, "installCommand" | "buildCommand" | "startCommand">
  >,
  images: { baseImage: string; jobBaseImage: string },
  names: string[],
  job?: JobBuild,
  runtime?: NodeRuntime,
  packages = false,
) {
  // Source and temporary secrets must be readable by the same guest UID.
  const base = runtime
    ? imagesConfig.runtimeBase
    : job
      ? images.jobBaseImage
      : images.baseImage;
  if (runtime && !/^\d+\.\d+\.\d+$/.test(runtime.version))
    throw new Error("Invalid Node.js version");
  const mounts = names.map(
    (name) => "--mount=type=secret,required=true,id=" + name + ",uid=1000",
  );
  if (packages) {
    // Both commands see the verified content. Writes to this bind mount
    // disappear after each RUN and never become a published image layer.
    mounts.unshift(
      "--mount=type=bind,from=npm-packages,source=/nmt/npm,target=/tmp/.npm,rw",
    );
  }
  const run = (command: string) =>
    "RUN " +
    mounts.join(" ") +
    " " +
    JSON.stringify(["/bin/sh", "-ec", command]);
  const lines = [
    "FROM " + base,
    // Keep the first line for the guest's manifest check. BuildKit requires
    // a named stage for bind mounts and treats a number as a registry image.
    ...(packages
      ? [
          "FROM scratch AS npm-packages",
          "COPY --chown=1000:1000 npm/ /nmt/npm/",
          "FROM nmt-base",
        ]
      : []),
    "USER 1000:1000",
    "ENV HOME=/tmp",
    ...(runtime
      ? [
          // Task execution also uses this absolute path without a shell.
          "COPY --chown=0:0 --chmod=0555 node /usr/local/bin/node",
          "COPY --chown=0:0 --chmod=0444 node-license /usr/local/share/doc/node/LICENSE",
          `RUN ["/usr/local/bin/node","-e","if(process.versions.node!=='${runtime.version}')process.exit(1)"]`,
        ]
      : []),
    "WORKDIR /app",
    "COPY --chown=1000:1000 source/ /app/",
    run(source.installCommand || "npm ci --offline"),
    run(
      source.buildCommand ||
        (job ? "npm run build --if-present" : "npm run build"),
    ),
    "COPY --chmod=0555 entry /nmt/entry",
    'ENTRYPOINT ["/nmt/entry"]',
  ];
  if (job) {
    await writeFile(
      join(directory, "modules.json"),
      JSON.stringify(job.modules),
      { flag: "wx" },
    );
    // A context bind retains root-only permissions. Copy just the list of
    // source paths for the SDK. Discovery itself receives no build secrets
    // and its report must still be in the final measured layer.
    lines.push(
      "COPY --chown=1000:1000 --chmod=0400 modules.json /nmt/modules.json",
      'RUN ["/usr/local/bin/node","node_modules/@nmt/jobs/dist/discover.js","/nmt/modules.json","/nmt/tasks.json"]',
    );
  }
  await writeFile(join(directory, "Dockerfile"), lines.join("\n") + "\n", {
    flag: "wx",
  });
  await writeFile(
    join(directory, "entry"),
    "#!/bin/sh\n" +
      (runtime ? "export PATH=/usr/local/bin:/usr/bin:/bin\n" : "") +
      "cd /app || exit 1\n" +
      (source.startCommand || "npm start") +
      "\n",
    { flag: "wx" },
  );
}
