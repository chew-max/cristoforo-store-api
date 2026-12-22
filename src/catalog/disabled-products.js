// Intentionally disabled storefront products.
// Retain catalog records and fulfillment mappings.
const disabledProductIds = new Set([
  "SCT-015",
  "SCT-016",
  "SCT-020",
  "SCT-021",
  "SCT-026",
  "SCT-027",
  "SCT-029",
]);

export function isProductDisabled(productId) {
  return disabledProductIds.has(productId);
}
