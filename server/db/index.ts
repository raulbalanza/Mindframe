import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema.ts";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema, ExtractTablesWithRelations<typeof schema>>;

export interface Connection {
  db: Db;
  close: () => Promise<void>;
}

function migrationsFolder(): string {
  // Next to the source in development, next to the bundle in production.
  const candidates = ["./migrations", "../migrations"].map((path) => fileURLToPath(new URL(path, import.meta.url)));
  const found = candidates.find((path) => existsSync(path));
  if (!found) throw new Error("The database migrations are missing from this build.");
  return found;
}

/** Connect and bring the schema up to date. "memory:" gives a throwaway database for tests. */
export async function connect(url: string): Promise<Connection> {
  if (url === "memory:") {
    const [{ PGlite }, { drizzle }, { migrate }] = await Promise.all([
      import("@electric-sql/pglite"),
      import("drizzle-orm/pglite"),
      import("drizzle-orm/pglite/migrator"),
    ]);
    const client = new PGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: migrationsFolder() });
    return { db: db as unknown as Db, close: () => client.close() };
  }
  const [{ default: pg }, { drizzle }, { migrate }] = await Promise.all([
    import("pg"),
    import("drizzle-orm/node-postgres"),
    import("drizzle-orm/node-postgres/migrator"),
  ]);
  const pool = new pg.Pool({ connectionString: url, max: 20 });
  // An idle connection can drop when the database restarts; the pool replaces it.
  pool.on("error", (error) => console.error("Database connection lost:", error.message));
  const db = drizzle(pool, { schema });
  await migrate(db, { migrationsFolder: migrationsFolder() });
  return { db: db as unknown as Db, close: () => pool.end() };
}

export * from "./schema.ts";
