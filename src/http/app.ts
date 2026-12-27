import express, { type NextFunction, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { buildMcpServer } from "../mcp/server.js";
import type { TwiggyService } from "../domain/service.js";
import { TwiggyError } from "../domain/types.js";
import { genieRouter } from "../genie/router.js";
import type { Planner } from "../genie/planner.js";
import { rateLimit } from "./rateLimit.js";

const diet = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
const profileInput = z.object({
  diet,
  allergens: z.array(z.string()).default([]),
  city: z.string(),
  budget: z.number().positive().optional(),
  address: z.object({ line: z.string().optional(), lat: z.number().optional(), lng: z.number().optional() }).optional(),
});
// .partial() keeps defaults, so an omitted allergen list would become [] and erase the saved one.
const profilePatch = profileInput.extend({ allergens: z.array(z.string()) }).partial();
const searchQuery = z.object({
  query: z.string().optional(),
  cuisine: z.string().optional(),
  veg_only: z.enum(["true", "false"]).optional().transform((v) => v === "true"),
  max_price: z.coerce.number().positive().optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  max_eta_minutes: z.coerce.number().positive().optional(),
});
const quantity = z.number().int().max(50);
const cartItem = z.strictObject({ dish_id: z.string(), quantity: quantity.min(1).default(1) });
const placeInput = z.strictObject({ confirmation_id: z.string().optional(), high_value_ack: z.boolean().default(false) });

const STATUS: Partial<Record<TwiggyError["code"], number>> = {
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  BAD_REQUEST: 400,
  INVALID_QUANTITY: 400,
};

type Authed = Request & { userId?: string; user?: import("../domain/types.js").User };

export function createApp(svc: TwiggyService, planner?: Planner) {
  const app = express();
  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy !== undefined && trustProxy !== "")
    app.set("trust proxy", trustProxy === "true" ? true : trustProxy === "false" ? false : /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);
  app.use(express.json({ limit: "100kb" }));
  app.use((_req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "SAMEORIGIN",
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy": "camera=(), microphone=(self), geolocation=()",
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; base-uri 'self'; frame-ancestors 'self'",
    });
    if (_req.secure) res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    if (_req.path.startsWith("/api/") || _req.path === "/mcp") res.set("Cache-Control", "no-store");
    next();
  });
  app.use("/api/genie/session", rateLimit({ windowMs: 60_000, max: 60, prefix: "genie-session" }));
  app.use("/api/genie/account", rateLimit({ windowMs: 60_000, max: 20, prefix: "genie-account" }));
  app.use("/api/genie", rateLimit({ windowMs: 60_000, max: 180, prefix: "genie" }));
  app.use("/api/auth", rateLimit({ windowMs: 60_000, max: 20, prefix: "auth" }));
  app.use("/api/eval/token", rateLimit({ windowMs: 60_000, max: 60, prefix: "eval-token" }));
  app.use("/mcp", rateLimit({ windowMs: 60_000, max: 600, prefix: "mcp" }));
  app.use(genieRouter(svc, planner));

  const bearer = (req: Request) => req.header("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  const auth = async (req: Authed, _res: Response, next: NextFunction) => {
    try {
      req.user = await svc.userForToken(bearer(req));
      req.userId = req.user.id;
      next();
    } catch (e) {
      next(e);
    }
  };
  const h = (fn: (req: Authed) => unknown) => async (req: Authed, res: Response, next: NextFunction) => {
    try {
      res.json(await fn(req));
    } catch (e) {
      next(e);
    }
  };

  app.get("/health", (_req, res) => res.json({ ok: true, restaurants: svc.store.restaurants.size }));

  // ---- Required eval contract: fresh user with the given profile, token usable on /mcp ----
  // Disabled in production unless ALLOW_EVAL_TOKEN=true: it mints authenticated users unauthenticated.
  app.post("/api/eval/token", (req, res, next) => {
    if (process.env.ALLOW_EVAL_TOKEN !== "true" && process.env.NODE_ENV === "production")
      return res.status(404).json({ error: { code: "NOT_FOUND", message: "Not found." } });
    h(async (req) => {
      const p = profileInput.parse(req.body);
      const user = await svc.createUser(p);
      return { token: await svc.issueToken(user.id), user_id: user.id, profile: user.profile };
    })(req as Authed, res, next);
  });

  // ---- Auth & profile ----
  app.post(
    "/api/auth/signup",
    h(async (req) => {
      const body = profileInput.extend({ email: z.string().email(), password: z.string().min(8) }).parse(req.body);
      const user = await svc.createUser(body);
      return { token: await svc.issueToken(user.id), profile: user.profile };
    }),
  );
  app.post(
    "/api/auth/login",
    h(async (req) => {
      const { email, password } = z.object({ email: z.string(), password: z.string() }).parse(req.body);
      return { token: await svc.login(email, password) };
    }),
  );
  app.post("/api/auth/logout", auth, h(async (req) => {
    await svc.revokeToken(bearer(req));
    return { ok: true };
  }));
  app.get("/api/me", auth, h((req) => req.user!.profile));
  app.patch("/api/me", auth, h(async (req) => svc.updateProfile(req.userId!, profilePatch.parse(req.body))));

  // ---- Commerce REST: same service, so the same guardrails and confirmation flow as MCP ----
  app.get(
    "/api/restaurants",
    auth,
    h((req) => svc.searchRestaurants(req.userId!, searchQuery.parse(req.query))),
  );
  app.get("/api/restaurants/:id/menu", auth, h((req) => svc.getMenu(req.userId!, String(req.params.id))));
  app.get("/api/cart", auth, h((req) => svc.viewCart(req.userId!)));
  app.post("/api/cart/items", auth, h((req) => {
    const item = cartItem.parse(req.body);
    return svc.addToCart(req.userId!, item.dish_id, item.quantity);
  }));
  app.patch("/api/cart/items/:dishId", auth, h((req) =>
    svc.updateCartItem(req.userId!, String(req.params.dishId), z.strictObject({ quantity: quantity.min(0) }).parse(req.body).quantity)));
  app.delete("/api/cart", auth, h((req) => svc.clearCart(req.userId!)));
  app.post("/api/orders/preview", auth, h((req) => svc.previewOrder(req.userId!)));
  app.post("/api/orders", auth, h((req) => {
    const p = placeInput.parse(req.body ?? {});
    return svc.placeOrder(req.userId!, p.confirmation_id, p.high_value_ack);
  }));
  app.post("/api/orders/:id/cancel", auth, h((req) => svc.cancelOrder(req.userId!, String(req.params.id))));
  app.get("/api/orders", auth, h((req) => svc.listOrders(req.userId!)));
  app.get("/api/orders/:id", auth, h((req) => svc.trackOrder(req.userId!, String(req.params.id))));

  // ---- MCP: stateless Streamable HTTP, one server instance per request, bound to the token's user ----
  const mcpHandler = async (req: Authed, res: Response, next: NextFunction) => {
    try {
      const server = buildMcpServer(svc, req.userId!);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      next(e);
    }
  };
  app.post("/mcp", auth, mcpHandler);
  app.get("/mcp", (_req, res) => res.status(405).set("Allow", "POST").json({ error: "Use POST for stateless MCP." }));
  app.delete("/mcp", (_req, res) => res.status(405).set("Allow", "POST").end());

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof TwiggyError) {
      return res.status(STATUS[err.code] ?? 422).json({ error: { code: err.code, message: err.message, ...err.details } });
    }
    if (err instanceof z.ZodError) return res.status(400).json({ error: { code: "BAD_REQUEST", issues: err.issues } });
    // Body-parser and routing errors (malformed JSON, oversized body, bad URL encoding) are the caller's.
    const status = (err as { status?: unknown } | null)?.status;
    if (typeof status === "number" && status >= 400 && status < 500)
      return res.status(status).json({ error: { code: "BAD_REQUEST", message: status === 413 ? "Request body is too large." : "Malformed request." } });
    console.error(err);
    return res.status(500).json({ error: { code: "INTERNAL", message: "Something went wrong." } });
  });

  return app;
}
