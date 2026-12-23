/// <reference types="node" />
import z from "zod";
import "dotenv/config";

const nodeConnection = z.object({
  NODE_SIGNING_KEY: z.string().nonempty(),
  API_BASE_URL: z.string().nonempty(),
});

// The console build imports the SDK without access to the signing key.
export function readNodeConnection() {
  const result = nodeConnection.safeParse(process.env);
  if (!result.success) {
    throw new Error("Node connection settings are missing");
  }
  return result.data;
}
