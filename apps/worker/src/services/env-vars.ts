import { getEnvVars } from "@repo/database/access-layer/env-vars.dal";
import env from "../env/vars.js";
import crypto from "crypto";
import { registerDiagnosticSecrets } from "./diagnostics.js";

const ALGORITHM = "aes-256-gcm";
// const IV_LENGTH = 12; // Recommended for GCM

function getKey(): Buffer {
  const key = env.variables.ENV_ENCRYPTION_KEY;

  const buffer = Buffer.from(key, "hex");

  if (buffer.length !== 32) {
    throw new Error(
      "ENV_ENCRYPTION_KEY must be exactly 32 bytes (64 hex chars)",
    );
  }

  return buffer;
}

function decrypt(payload: string): string {
  const key = getKey();

  const [ivB64, authTagB64, encryptedB64] = payload.split(":");

  if (!ivB64 || !authTagB64 || encryptedB64 === undefined) {
    throw new Error("Invalid encrypted payload");
  }

  const iv = Buffer.from(ivB64, "base64");
  const authTag = Buffer.from(authTagB64, "base64");
  const encrypted = Buffer.from(encryptedB64, "base64");

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);

  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([
    decipher.update(encrypted),
    decipher.final(),
  ]);

  return decrypted.toString("utf8");
}

// Legacy variables may still appear in logs from a previous deployment.
// Keep the plaintext inside the redactor, out of the execution interface.
export const registerLegacyDiagnostics = async (
  projectId: number,
  env: "production" | "preview",
  userId: string,
): Promise<void> => {
  const envVars = await getEnvVars(projectId, env, userId);

  for (const variable of envVars) {
    registerDiagnosticSecrets(decrypt(variable.encryptedValue));
  }
};
