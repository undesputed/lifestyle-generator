/**
 * Helpers for DynamoDB map paths skuGenerations.<variantId>.<field>
 */

export type SkuGenMapAliases = Record<string, string>;

export function skuGenerationMapAliases(variantId: string): SkuGenMapAliases {
  return {
    "#sg": "skuGenerations",
    "#vk": variantId,
  };
}
