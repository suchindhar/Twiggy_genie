import { createApp } from "./http/app.js";
import { TwiggyService } from "./domain/service.js";
import { Store } from "./domain/store.js";
import { InMemoryRepository } from "./domain/repository.js";
import { PgRepository } from "./db/pgRepository.js";
import { sessionSecret } from "./genie/sessionSecret.js";

sessionSecret(); // fail at startup, not on the first chat

// Local development retains registered accounts. Production uses PostgreSQL when configured.
// With DATABASE_URL -> PostgreSQL (run `npm run migrate` first).
const repository = process.env.DATABASE_URL ? PgRepository.fromDatabaseUrl(process.env.DATABASE_URL)
  : new InMemoryRepository(process.env.NODE_ENV === "production" ? undefined : ".twiggy/accounts.json");
// Kitchens flagged is_open:false never take orders. Scheduled hours are opt-in: with them on, nothing can
// be ordered from 02:00 to 10:00 IST.
const svc = new TwiggyService(Store.fromDataset(), { repository, enforceOpenHours: process.env.ENFORCE_OPEN_HOURS === "true" });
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
