import { describe, it, expect, vi } from "vitest";
import { calculateShipping } from "../src/shipping.js";
import { calculatePrintifyShipping } from "../src/fulfillment/printify.js";

vi.mock("../src/fulfillment/providers.js", () => ({
  getFulfillmentProduct: () => ({ provider: "printify", productId: "test-product", variantId: 1 })
}));

vi.mock("../src/fulfillment/printify.js", () => ({
  calculatePrintifyShipping: vi.fn().mockResolvedValue({ standard: 899 })
}));

describe("Free shipping configuration", () => {
  const customer = {};
  const items = [{ sku: "TEST-SKU", quantity: 1 }];

  it.each([
    ["enabled", { ENABLE_FREE_SHIPPING: "true", FREE_SHIPPING_THRESHOLD_CENTS: "5000" }, 0],
    ["disabled", { ENABLE_FREE_SHIPPING: "false" }, 899],
    ["not configured", {}, 899]
  ])("returns correct shipping when %s", async (_, env, expected) => {
    const result = await calculateShipping(env, customer, items, 6000);
    expect(result.amount).toBe(expected);
    expect(result.provider).toBe("printify");
    expect(result.method).toBe("standard");
    expect(result.availableMethods.standard).toBe(899);
    expect(calculatePrintifyShipping).toHaveBeenCalledWith(env, customer, expect.any(Array));
  });

  it("rejects empty carts even with free shipping enabled", async () => {
    await expect(calculateShipping({ ENABLE_FREE_SHIPPING: "true", FREE_SHIPPING_THRESHOLD_CENTS: "5000" }, customer, [])).rejects.toThrow("Cart is empty.");
  });

  it("rejects invalid Printify quotes even with free shipping enabled", async () => {
    calculatePrintifyShipping.mockResolvedValueOnce({ standard: -1 });
    await expect(calculateShipping({ ENABLE_FREE_SHIPPING: "true", FREE_SHIPPING_THRESHOLD_CENTS: "5000" }, customer, items, 6000)).rejects.toThrow("Printify did not return a valid standard shipping rate.");
  });
});


describe("Free shipping threshold boundaries", () => {
  const env = { ENABLE_FREE_SHIPPING: "true", FREE_SHIPPING_THRESHOLD_CENTS: "5000" };
  const customer = { country: "US", state: "FL", postalCode: "33544" };
  const items = [{ sku: "TEST-SKU", quantity: 1 }];

  it.each([
    [2499, false],
    [4999, false],
    [5000, false],
    [5001, true],
    [7998, true],
    [10000, true]
  ])("applies threshold for subtotal %i", async (subtotal, free) => {
    calculatePrintifyShipping.mockResolvedValue({ standard: 599 });
    const result = await calculateShipping(env, customer, items, subtotal);
    expect(result.amount).toBe(free ? 0 : 599);
  });

  it.each([
    [{ ...env, ENABLE_FREE_SHIPPING: "false" }, 6000],
    [{ FREE_SHIPPING_THRESHOLD_CENTS: "5000" }, 6000],
    [{ ENABLE_FREE_SHIPPING: "true" }, 6000],
    [{ ...env, FREE_SHIPPING_THRESHOLD_CENTS: "" }, 6000],
    [{ ...env, FREE_SHIPPING_THRESHOLD_CENTS: "-1" }, 6000],
    [{ ...env, FREE_SHIPPING_THRESHOLD_CENTS: "invalid" }, 6000],
    [{ ...env, FREE_SHIPPING_THRESHOLD_CENTS: "5000.5" }, 6000],
    [env, undefined],
    [env, -1],
    [env, 6000.5],
    [env, NaN],
    [env, "6000"]
  ])("preserves standard shipping for invalid or disabled eligibility", async (config, subtotal) => {
    calculatePrintifyShipping.mockResolvedValue({ standard: 599 });
    const result = await calculateShipping(config, customer, items, subtotal);
    expect(result.amount).toBe(599);
  });
});
