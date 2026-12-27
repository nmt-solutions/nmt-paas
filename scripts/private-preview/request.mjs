import { randomUUID } from "node:crypto";
import { writeFileSync, readFileSync, linkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { state } from "./sandbox.mjs";

const apps = JSON.parse(readFileSync(join(state, "apps.json"), "utf8"));
const [action, name] = process.argv.slice(2);
if (!["deploy", "stop"].includes(action) || !Object.hasOwn(apps, name))
  throw Error("Expected deploy or stop and an approved name.");
const request = { id: randomUUID(), name, action, source: apps[name].digest };
const temp = join(state, request.id + ".json");
writeFileSync(temp, JSON.stringify(request), { mode: 0o600, flag: "wx" });
try {
  linkSync(temp, join(state, "local-request.json"));
} finally {
  unlinkSync(temp);
}
console.log(request.id);
