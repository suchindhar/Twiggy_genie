import { createApp } from "./http/app.js";
import { TwiggyService } from "./domain/service.js";
import { Store } from "./domain/store.js";
import { InMemoryRepository } from "./domain/repository.js";
import { PgRepository } from "./db/pgRepository.js";

// Local development retains registered accounts. Production uses PostgreSQL when configured.
// With DATABASE_URL -> PostgreSQL (run `npm run migrate` first).
const repository = process.env.DATABASE_URL ? PgRepository.fromDatabaseUrl(process.env.DATABASE_URL)
  : new InMemoryRepository(process.env.NODE_ENV === "production" ? undefined : ".twiggy/accounts.json");
const svc = new TwiggyService(Store.fromDataset(), { repository, enforceOpenHours: process.env.ENFORCE_OPEN_HOURS !== "false" });
const port = Number(process.env.PORT ?? 3001);
const server = createApp(svc).listen(port, () => console.log(`Twiggy API on http://localhost:${port}  (MCP at /mcp)`));

let closing = false;
const shutdown = (signal: string) => {
  if (closing) return;
  closing = true;
  console.log(`${signal} received; shutting down.`);
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  server.close(async () => { await repository.close().catch(() => {}); process.exit(0); });
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
