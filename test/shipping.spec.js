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
    ["enabled", { ENABLE_FREE_SHIPPING: "true" }, 0],
    ["disabled", { ENABLE_FREE_SHIPPING: "false" }, 899],
    ["not configured", {}, 899]
  ])("returns correct shipping when %s", async (_, env, expected) => {
    const result = await calculateShipping(env, customer, items);
    expect(result.amount).toBe(expected);
    expect(result.provider).toBe("printify");
    expect(result.method).toBe("standard");
    expect(result.availableMethods.standard).toBe(899);
    expect(calculatePrintifyShipping).toHaveBeenCalledWith(env, customer, expect.any(Array));
  });

  it("rejects empty carts even with free shipping enabled", async () => {
    await expect(calculateShipping({ ENABLE_FREE_SHIPPING: "true" }, customer, [])).rejects.toThrow("Cart is empty.");
  });

  it("rejects invalid Printify quotes even with free shipping enabled", async () => {
    calculatePrintifyShipping.mockResolvedValueOnce({ standard: -1 });
    await expect(calculateShipping({ ENABLE_FREE_SHIPPING: "true" }, customer, items)).rejects.toThrow("Printify did not return a valid standard shipping rate.");
  });
});
