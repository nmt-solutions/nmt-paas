import "server-only";
import pg from "pg";
import { pending } from "./preview-releases";

// The Linux API is private. One authenticated outbound connection carries
// wake-ups for every app. The database outbox recovers disconnected deliveries.
export async function waitForDispatch(signal: AbortSignal) {
  const url = new URL(process.env.DEV_DATABASE_URL!);
  if (url.hostname.endsWith(".neon.tech"))
    url.hostname = url.hostname.replace("-pooler.", ".");
  url.search = "";
  url.searchParams.set("sslmode", "verify-full");
  url.searchParams.set("options", "-c search_path=nmt_web_preview_7c7376b");
  const client = new pg.Client({
    connectionString: url.href,
    connectionTimeoutMillis: 7000,
    statement_timeout: 5000,
  });
  let finish!: () => void;
  const wake = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const timer = setTimeout(finish, 240000);
  signal.addEventListener("abort", finish, { once: true });
  client.on("notification", finish);
  client.on("error", finish);
  client.on("end", finish);
  try {
    await client.connect();
    const scope = await client.query("select current_schema() AS scope");
    if (scope.rows[0]?.scope !== "nmt_web_preview_7c7376b")
      throw Error("Unexpected preview database");
    // Subscribe before replay so commits racing the first read cannot be lost.
    await client.query("LISTEN nmt_preview_7c7376b_dispatch");
    const jobs = await pending();
    if (jobs.length || signal.aborted) return Response.json(jobs);
    await wake;
    return Response.json(signal.aborted ? [] : await pending());
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", finish);
    await client.end().catch(() => undefined);
  }
}
