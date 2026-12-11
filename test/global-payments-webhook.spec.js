import { describe, it, expect, vi, beforeEach } from "vitest";
vi.mock("../src/payments/reconciliation.js", () => ({ reconcileCapturedPayment: vi.fn() }));
import { handleGlobalPaymentsWebhook } from "../src/payments/global-payments-webhook.js";
import { reconcileCapturedPayment } from "../src/payments/reconciliation.js";
const reference = "order-1e39b66c-7331-49c5-991b-c4efdb32ec90";
const transactionId = "TRN_p9mQZJeE4E6vjv41j3FuUvb7WLGIAw";
describe("Global Payments sandbox webhook", () => {
  let env, order;
  const onPaymentConfirmed = vi.fn();
  const send = async (body, options = {}) => { const raw = typeof body === "string" ? body : JSON.stringify(body); const headers = { "Content-Type": "application/json" }; if (!options.omitSignature && raw !== "{invalid") { const digest = await crypto.subtle.digest("SHA-512", new TextEncoder().encode(JSON.stringify(JSON.parse(raw)) + env.GP_APP_KEY)); headers["X-GP-Signature"] = options.signature || Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join(""); } return handleGlobalPaymentsWebhook(new Request("https://example.com/api/webhooks/global-payments", { method: "POST", headers, body: raw }), env, onPaymentConfirmed); };
  beforeEach(() => { vi.resetAllMocks(); onPaymentConfirmed.mockResolvedValue(undefined); order = { id: 25, order_reference: reference, total: 3781, currency: "USD", payment_status: "PENDING", transaction_id: null }; env = { APP_ENV: "sandbox", PAYMENT_ENV: "sandbox", GP_APP_KEY: "test-only-global-payments-app-key", DB: { prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first: vi.fn(async () => order) })) })) } }; reconcileCapturedPayment.mockResolvedValue({ action: "MARKED_PAID", transactionId }); });
  it('initiates post-payment processing for a verified production payment', async () => {
    env.APP_ENV = 'production';
    env.PAYMENT_ENV = 'production';
    expect((await send({ id: transactionId, reference })).status).toBe(200);
    expect(onPaymentConfirmed).toHaveBeenCalledTimes(1);
    expect(onPaymentConfirmed).toHaveBeenCalledWith(order.id);
  });
  it('initiates post-payment processing for an already paid order', async () => {
    reconcileCapturedPayment.mockResolvedValue({ action: 'ALREADY_PAID' });
    expect((await send({ id: transactionId, reference })).status).toBe(200);
    expect(onPaymentConfirmed).toHaveBeenCalledTimes(1);
    expect(onPaymentConfirmed).toHaveBeenCalledWith(order.id);
  });
  it('does not initiate post-payment processing for an invalid signature', async () => {
    expect((await send({ id: transactionId, reference }, { signature: '0'.repeat(128) })).status).toBe(401);
    expect(onPaymentConfirmed).not.toHaveBeenCalled();
  });
  it.each([['REJECT', 409], ['UNVERIFIED', 503], ['STATE_CONFLICT', 409]])('does not initiate post-payment processing for %s', async (action, status) => {
    reconcileCapturedPayment.mockResolvedValue({ action });
    expect((await send({ id: transactionId, reference })).status).toBe(status);
    expect(onPaymentConfirmed).not.toHaveBeenCalled();
  });
  it('returns a retryable response when the post-payment callback fails', async () => {
    onPaymentConfirmed.mockRejectedValue(new Error('Test callback failure'));
    expect((await send({ id: transactionId, reference })).status).toBe(503);
    expect(onPaymentConfirmed).toHaveBeenCalledTimes(1);
  });
  it("accepts a verified payment reconciliation", async () => { const response = await send({ id: transactionId, reference }); expect(response.status).toBe(200); expect((await response.json()).action).toBe("MARKED_PAID"); expect(reconcileCapturedPayment).toHaveBeenCalledWith(env, { order, transactionId }); });
  it("accepts an already reconciled payment", async () => { reconcileCapturedPayment.mockResolvedValue({ action: "ALREADY_PAID" }); expect((await send({ id: transactionId, reference })).status).toBe(200); });
  it("rejects malformed JSON", async () => { expect((await send("{invalid")).status).toBe(400); expect(reconcileCapturedPayment).not.toHaveBeenCalled(); });
  it("rejects invalid transaction identifiers", async () => { expect((await send({ id: "invalid", reference })).status).toBe(400); expect(env.DB.prepare).not.toHaveBeenCalled(); });
  it("accepts a valid signed production notification", async () => { env.APP_ENV = "production"; env.PAYMENT_ENV = "production"; const response = await send({ id: transactionId, reference }); expect(response.status).toBe(200); expect((await response.json()).action).toBe("MARKED_PAID"); expect(reconcileCapturedPayment).toHaveBeenCalledWith(env, { order, transactionId }); });
  it("rejects production environments", async () => { env.APP_ENV = "production"; expect((await send({ id: transactionId, reference })).status).toBe(404); expect(env.DB.prepare).not.toHaveBeenCalled(); });
  it("rejects production payment configuration", async () => { env.PAYMENT_ENV = "production"; expect((await send({ id: transactionId, reference })).status).toBe(404); });
  it("rejects mismatched or unverified payments", async () => { reconcileCapturedPayment.mockResolvedValue({ action: "REJECT" }); expect((await send({ id: transactionId, reference })).status).toBe(409); });
  it("returns a retryable error when verification is unavailable", async () => { reconcileCapturedPayment.mockResolvedValue({ action: "UNVERIFIED" }); expect((await send({ id: transactionId, reference })).status).toBe(503); });
  it("does not expose internal errors", async () => { const spy = vi.spyOn(console, "error").mockImplementation(() => {}); try { reconcileCapturedPayment.mockRejectedValue(new Error("Private provider credentials")); const response = await send({ id: transactionId, reference }); expect(response.status).toBe(503); expect(JSON.stringify(await response.json())).not.toContain("Private provider credentials"); } finally { spy.mockRestore(); } });
  it("rejects a missing Global Payments signature", async () => { const response = await send({ id: transactionId, reference }, { omitSignature: true }); expect(response.status).toBe(401); expect(env.DB.prepare).not.toHaveBeenCalled(); });
  it("rejects an incorrect Global Payments signature", async () => { const response = await send({ id: transactionId, reference }, { signature: "0".repeat(128) }); expect(response.status).toBe(401); expect(env.DB.prepare).not.toHaveBeenCalled(); });
  it("rejects a tampered payment payload", async () => { const original = { id: transactionId, reference, amount: "3781" }; const digest = await crypto.subtle.digest("SHA-512", new TextEncoder().encode(JSON.stringify(original) + env.GP_APP_KEY)); const signature = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join(""); const response = await send({ ...original, amount: "9999" }, { signature }); expect(response.status).toBe(401); expect(env.DB.prepare).not.toHaveBeenCalled(); });
  it("rejects notifications when the application key is missing", async () => { const body = { id: transactionId, reference }; const digest = await crypto.subtle.digest("SHA-512", new TextEncoder().encode(JSON.stringify(body) + env.GP_APP_KEY)); const signature = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join(""); delete env.GP_APP_KEY; const response = await send(body, { signature }); expect(response.status).toBe(401); expect(env.DB.prepare).not.toHaveBeenCalled(); });
});
