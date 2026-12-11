import { describe, it, expect, beforeAll, vi } from "vitest";
import { env, applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import worker from "../src";
import { buildSkuCatalog, buildFulfillmentCatalog } from "../src/catalog/helpers.js";
beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });
describe("Checkout payment link persistence", () => {
  it.each([["valid expiration", "LNK_checkout_test", "2030-01-01T12:00:00Z", "2030-01-01T12:00:00.000Z", true], ["missing expiration", "LNK_checkout_test", undefined, null, true], ["invalid expiration", "LNK_checkout_test", "invalid", null, true], ["missing link ID", undefined, undefined, null, false], ["database write failure", "LNK_checkout_test", undefined, null, false, "writeFailure"], ["existing link protection", "LNK_checkout_test", undefined, null, false, "existingLink"]])("handles %s", async (_, linkId, expiration, expectedExpiration, success, scenario) => {
    const catalog = buildSkuCatalog();
    const mappings = buildFulfillmentCatalog();
    const sku = Object.keys(mappings).find(key => mappings[key].provider === "printify" && catalog[key]);
    expect(sku).toBeTruthy();
    const testEnv = {...env, APP_ENV:"sandbox", PAYMENT_ENV:"sandbox", GP_APP_ID:"test-app", GP_APP_KEY:"test-key", PRINTIFY_API_TOKEN:"test-token", PRINTIFY_SHOP_ID:"test-shop", ENABLE_FREE_SHIPPING:"false"};
    if (scenario === "writeFailure") testEnv.DB = {prepare(sql) { if (sql.startsWith("UPDATE orders SET payment_link_id")) throw new Error("Simulated database write failure"); return env.DB.prepare(sql); }, batch(statements) { return env.DB.batch(statements); }};
    let reference;
    const unexpected = [];
    const spy = vi.spyOn(globalThis,"fetch").mockImplementation(async (input, options = {}) => {
      const url = String(input);
      if (url.includes("/orders/shipping.json")) return Response.json({standard:535});
      if (url.includes("/accesstoken")) return Response.json({token:"mock-token"});
      if (url.endsWith("/links") && options.method === "POST") {
        reference = JSON.parse(options.body).reference;
        if (scenario === "existingLink") await env.DB.prepare("UPDATE orders SET payment_link_id = ? WHERE order_reference = ?").bind("LNK_existing", reference).run();
        return Response.json({id:linkId, reference, url:"https://example.com/mock-payment", expiration_date:expiration});
      }
      unexpected.push(url);
      throw new Error("Unexpected network request: " + url);
    });
    try {
      const ctx = createExecutionContext();
      const response = await worker.fetch(new Request("https://example.com/api/checkout",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:"checkout@example.com",customer:{name:"Test Customer",phone:"5555550100",shipping:{address1:"100 Test Street",city:"Atlanta",state:"GA",postalCode:"30301",country:"US"}},items:[{sku,productId:catalog[sku].productId,quantity:1}]})}),testEnv,ctx);
      await waitOnExecutionContext(ctx);
      const result = await response.json();
      expect(unexpected).toEqual([]);
      expect(reference).toBeTruthy();
      const saved = await env.DB.prepare("SELECT payment_link_id,payment_link_expires_at,payment_status FROM orders WHERE order_reference = ?").bind(reference).first();
      expect(saved.payment_status).toBe("PENDING");
      if (success) {
        expect(response.status).toBe(200);
        expect(result.checkoutUrl).toBe("https://example.com/mock-payment");
        expect(result.orderReference).toBe(reference);
        expect(saved.payment_link_id).toBe(linkId);
        expect(saved.payment_link_expires_at).toBe(expectedExpiration);
      } else {
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(result.checkoutUrl).toBeUndefined();
        expect(saved.payment_link_id).toBe(scenario === "existingLink" ? "LNK_existing" : null);
      }
    } finally { spy.mockRestore(); }
  });
});
