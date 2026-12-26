import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { PgRepository } from "./pgRepository.js";

/** Applies versioned .sql migrations in filename order. Each file runs in one transaction. */
export async function runMigrations(pool: pg.Pool, dir: string): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
    const { rows } = await client.query<{ version: string }>("SELECT version FROM schema_migrations");
    const done = new Set(rows.map(r => r.version));
    const files = readdirSync(dir).filter(f => f.endsWith(".sql")).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      await client.query("BEGIN");
      try {
        await client.query(readFileSync(join(dir, file), "utf8"));
        await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [file]);
        await client.query("COMMIT");
        applied.push(file);
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      }
    }
    return applied;
  } finally {
    client.release();
  }
}

export function migrationsDir(): string {
  return process.env.MIGRATIONS_DIR ?? join(dirname(fileURLToPath(import.meta.url)), "../../migrations");
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const url = process.env.DATABASE_URL;
  if (!url) { console.error("DATABASE_URL is required to run migrations."); process.exit(1); }
  const repo = PgRepository.fromDatabaseUrl(url);
  try {
    const applied = await runMigrations(repo.pool, migrationsDir());
    console.log(applied.length ? `Applied migrations: ${applied.join(", ")}` : "Database already up to date.");
  } finally {
    await repo.close();
  }
}
