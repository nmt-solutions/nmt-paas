// Only numbered app labels are delegated. The apex, management console and
// existing NMT products must never be eligible for a customer route.
export const appZone = "nmtsolutions.in";
export const consoleHost = "deploy." + appZone;
export const productionCallback =
  "https://" + consoleHost + "/api/auth/callback";

export function productionSites(callback: string, hosted: string) {
  return callback === productionCallback && hosted === appZone;
}

export function numberedApp(name: string) {
  const [label, ...zone] = name.split(".");
  return (
    /^app[1-9][0-9]{0,15}$/.test(label ?? "") && zone.join(".") === appZone
  );
}
