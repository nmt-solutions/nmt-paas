declare function require(name: string): {
  createServer(
    handler: (
      request: { url: string },
      response: {
        writeHead(status: number, headers: Record<string, string>): void;
        end(text: string): void;
      },
    ) => void,
  ): { listen(port: number, host: string): void };
};
declare const process: { env: { PORT: string } };

const cities = [
  ["Kolkata", "Asia/Kolkata"],
  ["Dubai", "Asia/Dubai"],
  ["London", "Europe/London"],
  ["New York", "America/New_York"],
] as const;

function clock(now: Date) {
  const rows = cities.map(([city, timeZone]) => {
    const local = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(now);
    return `<li><span>${city}</span><strong>${local}</strong></li>`;
  });
  return `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="refresh" content="10">
    <title>Team clock · NMT Solutions</title>
    <style>body{margin:12vh auto;max-width:32rem;padding:1.5rem;background:#fafafa;color:#202123;font:16px system-ui}
    p{color:#575d68;font-size:.9rem}h1{font-size:2.5rem;letter-spacing:-.05em;font-weight:550}
    ul{padding:0}li{display:flex;justify-content:space-between;gap:1rem;padding:1.25rem 0;border-top:1px solid #ddd}
    strong{font-weight:550;font-variant-numeric:tabular-nums}</style>
    <main><p>NMT Solutions</p><h1>Team clock</h1><ul>${rows.join("")}</ul><p>Updates every 10 seconds</p></main></html>`;
}

require("node:http")
  .createServer((request, response) => {
    const health = request.url === "/health";
    response.writeHead(health || request.url === "/" ? 200 : 404, {
      "Content-Type": health ? "application/json" : "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end(
      health
        ? JSON.stringify({ app: "team-clock", time: new Date() })
        : request.url === "/"
          ? clock(new Date())
          : "Page not found",
    );
  })
  .listen(Number(process.env.PORT), "0.0.0.0");
