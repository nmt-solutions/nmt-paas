/// <reference types="node" />
import z from "zod";
import "dotenv/config";

const nodeConnection = z.object({
  NODE_SIGNING_KEY: z.string().nonempty(),
  API_BASE_URL: z.string().nonempty(),
});

const workloadConnections = z.object({
  WORKLOAD_NODE_CONNECTIONS: z.string().optional(),
  RELEASE_BROKER_SIGNING_KEY: z.string().optional(),
});

export function readWorkloadConnections() {
  return workloadConnections.parse(process.env);
}

const releaseConnection = z
  .object({
    NODE_SIGNING_KEY: z.string().nonempty().optional(),
    RELEASE_BROKER_SIGNING_KEY: z.string().nonempty(),
    RELEASE_BROKER_URL: z.string().nonempty().optional(),
    RELEASE_BROKER_CONNECTION: z.string().nonempty().optional(),
  })
  .refine(
    (settings) =>
      Boolean(settings.RELEASE_BROKER_URL) !==
      Boolean(settings.RELEASE_BROKER_CONNECTION),
  );

export function readReleaseConnection() {
  const result = releaseConnection.safeParse(process.env);
  if (!result.success) {
    throw new Error("Source broker connection settings are missing");
  }
  return result.data;
}

// The console build imports the SDK without access to the signing key.
export function readNodeConnection() {
  const result = nodeConnection.safeParse(process.env);
  if (!result.success) {
    throw new Error("Node connection settings are missing");
  }
  return result.data;
}
