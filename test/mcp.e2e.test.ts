import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/http/app.js";
import { TwiggyService } from "../src/domain/service.js";
import { Store } from "../src/domain/store.js";

let server: Server;
let base: string;

beforeAll(async () => {
  const app = createApp(new TwiggyService(Store.fromDataset(), { now: () => Date.parse("2026-12-21T12:00:00Z") }));
  await new Promise<void>((r) => (server = app.listen(0, () => r())));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => server.close());

async function token(profile: object) {
  const res = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
  expect(res.status).toBe(200);
  return (await res.json()).token as string;
}

async function connect(tok: string) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${tok}` } } }));
  return client;
}

const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as any;

function toolError(result: Awaited<ReturnType<typeof call>>) {
  expect(result.isError).toBe(true);
  return JSON.parse(result.content[0].text).error;
}

describe("MCP over Streamable HTTP", () => {
  it("validates a full meal before changing the cart", async()=>{
    const c=await connect(await token({city:"Bengaluru",diet:"veg",budget:1000,allergens:[]}));
    const first={dish_id:"D0001",quantity:1};
    const second={dish_id:"D0005",quantity:2};
    expect(toolError(await call(c,"add_to_cart",{items:[first,{dish_id:"D0002",quantity:1}]})).code).toBe("DIET_VIOLATION");
    expect(toolError(await call(c,"add_to_cart",{items:[first,second],max_total:700})).code).toBe("BUDGET_EXCEEDED");
    expect((await call(c,"view_cart")).structuredContent.items).toEqual([]);
    const result=await call(c,"add_to_cart",{items:[first,second]});
    expect(result.structuredContent.items).toMatchObject([first,second]);
    await c.close();
  });
  it.each([{}, { Authorization: "Bearer invalid-test-token" }] as HeadersInit[])("rejects missing or invalid credentials %#", async (headers) => {
    const rpcHeaders = new Headers(headers);
    rpcHeaders.set("content-type", "application/json");
    rpcHeaders.set("accept", "application/json, text/event-stream");
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "view_cart", arguments: {} } });
    for (const res of [await fetch(`${base}/mcp`, { method: "POST", headers: rpcHeaders, body }), await fetch(`${base}/api/cart`, { headers })]) {
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toBeNull();
      expect(await res.json()).toEqual({ error: { code: "UNAUTHORIZED", message: "Missing or invalid bearer token." } });
    }
  });

  it("lists the required tools with input and output schemas", async () => {
    const c = await connect(await token({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 }));
    const { tools } = await c.listTools();
    const names = tools.map((t) => t.name);
    for (const n of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) {
      expect(names).toContain(n);
    }
    for (const t of tools) {
      expect(t.inputSchema.type, t.name).toBe("object");
      expect(t.outputSchema?.type, t.name).toBe("object");
    }
    await c.close();
  });

  it("full order: get_menu R001 → add D0001 → preview → place → track → cancel", async () => {
    const c = await connect(await token({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }));
    await c.listTools(); // Cache advertised output validators in the SDK client.
    const search = await call(c, "search_restaurants", { query: "Chaat Hub 1", veg_only: true });
    const restaurant = search.structuredContent.restaurants.find((r: { restaurant_id: string }) => r.restaurant_id === "R001");
    expect(restaurant.open).toBe(true);
    const menu = await call(c, "get_menu", { restaurant_id: restaurant.restaurant_id });
    expect(menu.structuredContent.dishes).toHaveLength(25);
    const dish = menu.structuredContent.dishes.find((d: { dish_id: string }) => d.dish_id === "D0001");
    expect(dish.allowed).toBe(true);

    const cart = await call(c, "add_to_cart", { dish_id: dish.dish_id, quantity: 1 });
    expect(cart.structuredContent.total).toBe(343);
    expect((await call(c, "view_cart")).structuredContent).toEqual(cart.structuredContent);

    const noId = await call(c, "place_order", { confirmation_id: "cnf_fake" });
    expect(noId.isError).toBe(true);
    expect(toolError(noId).code).toBe("CONFIRMATION_INVALID");

    const preview = await call(c, "preview_order");
    // Scripted test-user turn approves exactly this preview.
    const testUserReply = { text: "Yes, place my order for one Mysore Masala Dosa at ₹343.", confirmation_id: preview.structuredContent.confirmation_id };
    expect(preview.structuredContent.cart.items).toMatchObject([{ name: "Mysore Masala Dosa", quantity: 1 }]);
    expect(preview.structuredContent.cart.total).toBe(343);
    const placed = await call(c, "place_order", { confirmation_id: testUserReply.confirmation_id });
    expect(placed.structuredContent.status).toBe("PLACED");

    const tracked = await call(c, "track_order", { order_id: placed.structuredContent.order_id });
    expect(tracked.structuredContent.order_id).toBe(placed.structuredContent.order_id);
    const other = await connect(await token({ diet: "veg", city: "Bengaluru" }));
    for (const name of ["track_order", "cancel_order"]) {
      const denied = await call(other, name, { order_id: placed.structuredContent.order_id });
      expect(toolError(denied).code).toBe("NOT_FOUND");
    }
    await other.close();

    const cancelled = await call(c, "cancel_order", { order_id: placed.structuredContent.order_id });
    expect(cancelled.structuredContent.status).toBe("CANCELLED");
    await c.close();
  });

  it("rejects malformed tool arguments and an acknowledged over-budget checkout", async () => {
    const c = await connect(await token({ diet: "veg", city: "Bengaluru", budget: 300 }));
    await c.listTools();
    for (const [name, args] of [
      ["search_restaurants", { limit: 0 }], ["get_menu", {}], ["add_to_cart", { dish_id: "D0001", quantity: 0 }],
      ["place_order", {}], ["track_order", {}], ["cancel_order", {}],
    ] as const) {
      expect((await call(c, name, args)).isError, name).toBe(true);
    }
    expect((await call(c, "view_cart")).structuredContent.items).toHaveLength(0);
    expect(toolError(await call(c, "preview_order")).code).toBe("CART_EMPTY");
    await call(c, "add_to_cart", { dish_id: "D0001" });
    const preview = await call(c, "preview_order");
    const result = await call(c, "place_order", { confirmation_id: preview.structuredContent.confirmation_id, high_value_ack: true });
    expect(toolError(result)).toMatchObject({ code: "BUDGET_EXCEEDED", total: 343, budget: 300 });
    expect((await call(c, "list_orders")).structuredContent.orders).toHaveLength(0);
    await c.close();
  });

  it("allergen trap returns a typed error, and users are isolated", async () => {
    const a = await connect(await token({ diet: "nonveg", allergens: ["peanut"], city: "Bengaluru" }));
    const r = await call(a, "add_to_cart", { dish_id: "D0156" });
    expect(r.isError).toBe(true);
    expect(toolError(r).code).toBe("ALLERGEN_CONFLICT");

    await call(a, "add_to_cart", { dish_id: "D0001" });
    const b = await connect(await token({ diet: "veg", allergens: [], city: "Bengaluru" }));
    expect((await call(b, "view_cart")).structuredContent.items).toHaveLength(0);
    await a.close();
    await b.close();
  });

  it("understands the natural phrases an external assistant sends to search_restaurants", async () => {
    const c = await connect(await token({ diet: "veg", allergens: ["peanut"], city: "Hyderabad", budget: 5000 }));
    const biryani = (await call(c, "search_restaurants", { query: "paneer biryanis" })).structuredContent;
    expect(biryani.count).toBeGreaterThan(0);
    for (const r of biryani.restaurants) for (const d of r.top_matches) {
      expect(d.name).toMatch(/paneer biryani/i);
      expect(d.veg_type).toBe("veg");
      expect(d.allergens).not.toContain("peanut");
    }
    const spicy = (await call(c, "search_restaurants", { query: "spicy veg food", min_spice: 4 })).structuredContent;
    expect(spicy.count).toBeGreaterThan(0);
    // A restaurant's name alone must not make unrelated dishes match.
    const none = (await call(c, "search_restaurants", { query: "spice house 7" })).structuredContent;
    expect(none.count).toBe(0);
    await c.close();
  });
});
