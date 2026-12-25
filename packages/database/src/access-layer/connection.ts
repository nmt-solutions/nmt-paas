import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import * as schema from "../schema";
import { relations } from "../relations";

// An ingress listener already has a trusted pool. Never select a second
// database from console environment variables when debiting that route.
export function databaseFor(client: Pool) {
  return drizzle({ client, schema, relations });
}
