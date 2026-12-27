import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { prepareBuilder } from "../release-builder.mjs";

const guest = join(homedir(), ".local/share/nmt-preview/replica/vm/guest");
prepareBuilder((args, options) => {
  execFileSync(guest, ["docker", ...args], {
    ...options,
    stdio: ["pipe", "inherit", "inherit"],
  });
});
