import { Pool, type PoolConfig } from "pg";
import { databaseFor } from "./access-layer/connection";
import env from "./env/vars";

const config: PoolConfig = {
  connectionString: env.databaseUrl,
};

const pool = new Pool(config);

export const database = databaseFor(pool);
