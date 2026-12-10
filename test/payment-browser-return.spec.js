import { it, expect, beforeAll } from "vitest";
import { env, createExecutionContext, applyD1Migrations } from "cloudflare:test";
import worker from "../src";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

const testEnv = () => ({ ...env, APP_ENV: "sandbox", PAYMENT_ENV: "sandbox" });

async function browserReturn(reference, bindings = testEnv()) {
  const url = new URL("http://example.com/api/payment-return");
  if (reference) url.searchParams.set("reference", reference);
  return worker.fetch(new Request(url), bindings, createExecutionContext());
}

it.each([
  ["PENDING", "/checkout/processing/"],
  ["PAID", "/checkout/processing/"],
  ["FAILED", "/checkout/failed/"]
])("routes %s browser returns correctly without exposing the customer token", async (status, destination) => {
  const reference = "TEST-BROWSER-RETURN-" + status;
  const token = "test-private-customer-status-token-" + status;
  await env.DB.prepare("INSERT INTO orders (order_reference,email,subtotal,total,currency,payment_status,customer_status_token) VALUES (?,?,?,?,?,?,?)").bind(reference,"test@example.com",2500,2500,"USD",status,token).run();
  const response = await browserReturn(reference);
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain(destination);
  expect(html).not.toContain(token);
  expect(html).not.toContain("token=");
  if (status === "FAILED") {
    expect(html).toContain("reason=declined");
  } else {
    expect(html).toContain("order=" + reference);
    expect(html).not.toContain("/checkout/failed/");
  }
  const order = await env.DB.prepare("SELECT payment_status,customer_status_token FROM orders WHERE order_reference = ?").bind(reference).first();
  expect(order.payment_status).toBe(status);
  expect(order.customer_status_token).toBe(token);
});

it.each([null, "UNKNOWN-BROWSER-RETURN"])("handles missing or unknown reference %s safely", async (reference) => {
  const response = await browserReturn(reference);
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain("/checkout/failed/");
  expect(html).toContain("reason=error");
  expect(html).not.toContain("token=");
});

it("handles database lookup errors without claiming a declined payment", async () => {
  const bindings = { ...testEnv(), DB: { prepare() { throw new Error("Simulated database failure"); } } };
  const response = await browserReturn("TEST-DB-ERROR", bindings);
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain("reason=error");
  expect(html).not.toContain("reason=declined");
});

it("does not accept a supplied token as proof of payment", async () => {
  const request = new Request("http://example.com/api/payment-return?reference=UNKNOWN-ORDER&token=untrusted-token");
  const response = await worker.fetch(request, testEnv(), createExecutionContext());
  const html = await response.text();
  expect(response.status).toBe(200);
  expect(html).toContain("reason=error");
  expect(html).not.toContain("untrusted-token");
  expect(html).not.toContain("/checkout/success/");
});
