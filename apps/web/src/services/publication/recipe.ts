import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ServiceSource } from "@repo/database/schema";
import type { JobBuild } from "./tasks";

export async function writeRecipe(
  directory: string,
  source: Partial<
    Pick<ServiceSource, "installCommand" | "buildCommand" | "startCommand">
  >,
  images: { baseImage: string; jobBaseImage: string },
  names: string[],
  job?: JobBuild,
) {
  // The app image uses a non-root account. Keep source ownership and
  // temporary secret mounts aligned with the user running npm.
  const base = job ? images.jobBaseImage : images.baseImage;
  const secretOwner = job ? "" : ",uid=1000";
  const mounts = names
    .map((name) => "--mount=type=secret,required=true,id=" + name + secretOwner)
    .join(" ");
  const run = (command: string) =>
    "RUN " + mounts + " " + JSON.stringify(["/bin/sh", "-ec", command]);
  const lines = [
    "FROM " + base,
    ...(job ? [] : ["USER 1000:1000", "ENV HOME=/tmp"]),
    "WORKDIR /app",
    job ? "COPY source/ /app/" : "COPY --chown=1000:1000 source/ /app/",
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
    // The guest sees only original source paths. This step receives no
    // secret mounts and its last layer is covered by the image digest.
    lines.push(
      'RUN --mount=type=bind,source=modules.json,target=/nmt/modules.json ["node","node_modules/@nmt/jobs/dist/discover.js","/nmt/modules.json","/nmt/tasks.json"]',
    );
  }
  await writeFile(join(directory, "Dockerfile"), lines.join("\n") + "\n", {
    flag: "wx",
  });
  await writeFile(
    join(directory, "entry"),
    "#!/bin/sh\ncd /app || exit 1\n" +
      (source.startCommand || "npm start") +
      "\n",
    { flag: "wx" },
  );
}
