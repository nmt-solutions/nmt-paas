import "server-only";
import { createHash, createPublicKey, verify } from "node:crypto";
import { consoleSession } from "./console-session";
import activation from "@/config/activation.json";
import host from "@/config/private-host.json";

export function privateMode() {
  return (
    host.mode === "operator" && activation.workos && !activation.publicWorkloads
  );
}

export async function privateOperator() {
  if (!privateMode()) return null;
  const session = await consoleSession();
  if (!session?.user.emailVerified) return null;
  const email = session.user.email.trim().toLowerCase();
  const hash = createHash("sha256").update(email).digest("hex");
  return hash === host.operatorEmailHash ? session.user.id : null;
}

export function signedBy(
  role: "host" | "operator",
  bytes: Buffer,
  signature: string,
) {
  if (!/^[A-Za-z0-9_-]{86}$/.test(signature)) return false;
  const key = role === "host" ? host.hostKey : host.operatorKey;
  const message = Buffer.concat([
    Buffer.from(host.origin + "/api/private-apps\n"),
    bytes,
  ]);
  return verify(
    null,
    message,
    createPublicKey({
      key: Buffer.from(key, "base64"),
      type: "spki",
      format: "der",
    }),
    Buffer.from(signature, "base64url"),
  );
}
