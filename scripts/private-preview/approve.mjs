import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { homedir } from "node:os";

const [name, directory, portText] = process.argv.slice(2);
const port = Number(portText);
if (
  !/^[a-z][a-z0-9-]{0,39}$/.test(name ?? "") ||
  !directory ||
  !Number.isInteger(port) ||
  port < 18100 ||
  port > 18199
) {
  throw Error(
    "Expected an app name, a reviewed source directory and a port from 18100 to 18199.",
  );
}

process.umask(0o077);
const state = join(homedir(), ".local/share/nmt-preview/private");
mkdirSync(join(state, "sources"), { recursive: true });
const catalog = join(state, "apps.json");
const apps = existsSync(catalog)
  ? JSON.parse(readFileSync(catalog, "utf8"))
  : {};
if (
  Object.entries(apps).some(
    ([other, app]) => other !== name && app.port === port,
  )
) {
  throw Error("Choose a different port.");
}
if (apps[name] && apps[name].port !== port)
  throw Error("Keep the existing port.");
if (!apps[name] && Object.keys(apps).length >= 4)
  throw Error("This host supports four private apps.");

const cwd = resolve(directory);
const pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
if (!pkg.scripts?.build || !pkg.scripts?.start)
  throw Error("Provide npm build and start scripts.");

// Archive a reviewed export only. Nothing from the console becomes a path,
// command, dependency URL or environment variable on this machine.
const source = execFileSync(
  "/usr/bin/tar",
  [
    "--sort=name",
    "--mtime=@0",
    "--owner=0",
    "--group=0",
    "--numeric-owner",
    "--exclude=.git",
    "--exclude=.env*",
    "--exclude=.npmrc",
    "--exclude=*.pem",
    "--exclude=node_modules",
    "--exclude=dist",
    "--exclude=.next",
    "-cf",
    "-",
    ".",
  ],
  { cwd, maxBuffer: 32 * 1024 ** 2 },
);
const digest = createHash("sha256").update(source).digest("hex");
const target = join(state, "sources", digest + ".tar");
if (!existsSync(target))
  writeFileSync(target, source, { flag: "wx", mode: 0o400 });
apps[name] = { digest, port };
writeFileSync(catalog + ".new", JSON.stringify(apps) + "\n");
renameSync(catalog + ".new", catalog);
console.log(name, digest, port);
