import IORedis from "ioredis";
import { workerConnection } from "./connection";

// Compatibility singleton for callers that still manage their own lifetime.
export const redis = new IORedis(workerConnection);
