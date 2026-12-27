import { setTimeout as wait } from "node:timers/promises";
import { catalog, prepareSource, probe, running } from "./engine.mjs";

const route = process.argv[2];
if (!["router", "ingress", "migrate"].includes(route))
  throw Error("Unknown route check");
const apps = Object.entries(catalog());
if (!apps.length) throw Error("No approved apps");
for (const [name, app] of apps) {
  prepareSource(name, app.digest);
  const current = await running(name);
  if (!current) {
    if (route === "migrate")
      throw Error("Replacement is not ready for " + name);
    continue;
  }
  const port = route === "ingress" ? app.port : undefined;
  for (let attempt = 1; !(await probe(name, port)); attempt++) {
    if (attempt >= 8) throw Error("No response from " + name);
    await wait(1000);
  }
  console.log(route, name, current.id, "ready");
}
process.exit(0);
