import { drizzle } from "drizzle-orm/mysql2";
import { env } from "../lib/env";
import * as schema from "@db/schema";
import * as relations from "@db/relations";

const fullSchema = { ...schema, ...relations };

let instance: ReturnType<typeof drizzle<typeof fullSchema>>;

export function getDb() {
  // Validate before creating a driver pool so bad DATABASE_URL formats fail fast with a
  // plain-language message (caught by store.ts circuit breaker -> memory fallback).
  if (!env.databaseUrl) {
    throw new Error("DATABASE_URL is not set on the server. Add a MySQL/TiDB URL (starting mysql://) in Render Environment.");
  }
  if (!/^(mysql|mariadb):\/\//i.test(env.databaseUrl)) {
    throw new Error("DATABASE_URL must start with mysql:// or mariadb:// (MySQL/TiDB). Postgres or other URL formats are not supported by this driver.");
  }
  if (!instance) {
    instance = drizzle(env.databaseUrl, {
      mode: "planetscale",
      schema: fullSchema,
    });
  }
  return instance;
}
