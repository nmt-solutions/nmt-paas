import type { PoolConfig } from "pg";
import { controlPool } from "./access-layer/control-plane";
import { databaseFor } from "./access-layer/connection";
import env from "./env/vars";

const config: PoolConfig = {
  connectionString: env.databaseUrl,
};

const pool = controlPool(config);

export const database = databaseFor(pool);

export type Transaction = Parameters<
  Parameters<typeof database.transaction>[0]
>[0];
