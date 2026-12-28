import { createHash } from "node:crypto";
import {
  checkSourceBroker,
  checkWorkloadTunnel,
} from "@repo/api-sdk/node-preflight";
import { database } from "@repo/database";
import { sql } from "@repo/database/drizzle-orm";
import release from "../../../../release.json";
import activation from "../../../config/activation.json";
import settings from "../../../config/releases.json";
import { releasesEnabled } from "../../../services/release-policy";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const probe = request.headers.get("X-NMT-Release-Probe");
    if (
      probe !== null &&
      createHash("sha256").update(probe).digest("hex") !== release.probeDigest
    ) {
      return new Response(null, { status: 403 });
    }
    // The normal runtime pool also checks the independent control authority.
    await database.execute(sql`select 1`);
    if (release.target === "console" && probe !== null) {
      if (
        settings.productionTarget !== "console" ||
        activation.publicWorkloads !== releasesEnabled ||
        activation.privateImports !== false ||
        settings.enabled !== releasesEnabled ||
        settings.taskExecution !== releasesEnabled
      ) {
        return new Response(null, { status: 503 });
      }
      return Response.json(
        {
          release: release.id,
          target: release.target,
          publicWorkloads: releasesEnabled,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (probe !== null) {
      const signal = AbortSignal.timeout(7000);
      const [ready] = await Promise.all([
        checkSourceBroker(signal),
        checkWorkloadTunnel(signal),
      ]);
      if (!ready) return new Response(null, { status: 503 });
    }
    return Response.json(
      probe === null
        ? { release: release.id }
        : { release: release.id, workloadTunnel: true, sourceBroker: true },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return new Response(null, { status: 503 });
  }
}
