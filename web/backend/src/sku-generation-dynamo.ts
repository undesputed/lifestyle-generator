/**
 * Shared SKU map path placeholders for DynamoDB UpdateItem (mirrors pipeline helper).
 */

export type SkuGenMapAliases = Record<string, string>;

export function skuGenerationMapAliases(variantId: string): SkuGenMapAliases {
  return {
    "#sg": "skuGenerations",
    "#vk": variantId,
  };
}
