/**
 * sync-run
 * Invoked asynchronously by sync-start. Fetches Akeneo product-models (canonical
 * catalogue keyed by model `code`), enriches from variant payloads where needed,
 * converts to DynamoDB schema, batch-writes, then marks job DISCOVERY_COMPLETE
 * (or FAILED on error).
 *
 * Generation data … is carried over from the previous job so a re-sync does not reset it.
 * Child SKUs (Akeneo variants under each model code) live in `variants`;
 * lifestyle state per SKU in `skuGenerations[variantId]`.
 *
 * Lambda config: Timeout 900s, Memory 1024 MB
 * Input: { jobId: string }
 */

import "../../utils/env.js";
import { DynamoDBClient, QueryCommand } from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import {
  getToken,
  paginateProductModels,
  paginateAllProducts,
  hasAsset,
  getFirstAssetCode,
} from "../../akeneo/api.js";
import {
  updateJob,
  batchPutProducts,
  getJob,
  getLatestJob,
} from "../../db/dynamodb.js";
import type {
  CompanionCutout,
  Product,
  ProductVariant,
  SkuGenerationRecord,
} from "../../types/index.js";
const REGION = process.env.AWS_REGION ?? "eu-west-2";
const PRODUCTS_TABLE =
  process.env.DYNAMO_PRODUCTS_TABLE ?? "lifestyle_generation_products";

const dynamo = new DynamoDBClient({ region: REGION });

/** Comma-separated raw Akeneo `brand` option codes (case-insensitive); matching SKUs get `excluded: true`. */
function parseExcludedBrandCodes(): Set<string> {
  const raw = process.env.EXCLUDED_SKU_BRANDS ?? "";
  return new Set(
    raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
  );
}
const AKENEO_SCOPE = "ecommerce";
const AKENEO_LOCALE = "en_GB";

type AkeneoValues = Record<
  string,
  Array<{ data?: unknown; scope?: string; locale?: string }>
>;

type AkeneoModelItem = {
  code?: string;
  family?: string;
  values?: AkeneoValues;
};

type AkeneoVariantItem = {
  identifier?: string;
  parent?: string | null;
  family?: string;
  values?: AkeneoValues;
};

// Returns the first string value for an attribute.
// Priority 1: ecommerce scope + en_GB locale (or global attributes with no scope/locale).
// Priority 2: any non-empty value regardless of scope/locale (fallback for model-level attrs).
function scopedGet(
  values: AkeneoValues,
  attr: string,
  defaultVal = "",
): string {
  const all = values[attr] ?? [];

  const scoped = all.filter(
    (e) =>
      (e.scope == null || e.scope === AKENEO_SCOPE) &&
      (e.locale == null || e.locale === AKENEO_LOCALE),
  );
  for (const e of scoped) {
    if (e.data !== undefined && e.data !== "") return String(e.data);
  }

  for (const e of all) {
    if (e.data !== undefined && e.data !== "") return String(e.data);
  }

  return defaultVal;
}

/** Business-facing code for display: Akeneo `sku` first, then `stock_code`. */
function stockCodeFromValues(values: AkeneoValues): string {
  const sku = scopedGet(values, "sku").trim();
  if (sku) return sku;
  return scopedGet(values, "stock_code").trim();
}

// Fields carried over from the previous sync.
// Enrichment fields (brand/range/title/cutout) allow skipping Akeneo Pass 2 for known products.
// Generation/review fields survive a re-sync so we don't reset generation state.
type GenerationSnapshot = {
  brand?: string;
  stockCode?: string;
  range?: string;
  title?: string;
  colour?: string;
  hasCutout?: boolean;
  cutoutUrl?: string;
  status?: string;
  hasLifestyle1?: boolean;
  hasLifestyle2?: boolean;
  hasLifestyle3?: boolean;
  ls1ResultUrl?: string;
  ls2ResultUrl?: string;
  ls3ResultUrl?: string;
  executionArn?: string;
  jobSetId?: string;
  jobCreatedAt?: string;
  resolution?: string;
  companionCutouts?: CompanionCutout[];
  failureReason?: string;
  reviewStatus?: string;
  reviewedAt?: string;
  reviewedBy?: string;
  ls1DamUrl?: string;
  ls2DamUrl?: string;
  ls3DamUrl?: string;
  skuGenerations?: Record<string, SkuGenerationRecord>;
};

// Load ALL products from the previous sync job (not just those with generation data).
// Enrichment fields are included so re-syncs can skip Pass 2 for known products.
async function loadPrevGenerationData(): Promise<
  Map<string, GenerationSnapshot>
> {
  const map = new Map<string, GenerationSnapshot>();
  try {
    const prevJob = await getLatestJob();
    if (!prevJob) return map;

    let lastKey: Record<string, unknown> | undefined;
    do {
      const res = await dynamo.send(
        new QueryCommand({
          TableName: PRODUCTS_TABLE,
          KeyConditionExpression: "jobId = :jid",
          ExpressionAttributeValues: marshall({ ":jid": prevJob.jobId }),
          ProjectionExpression: [
            "productId",
            "#st",
            "hasLifestyle1",
            "hasLifestyle2",
            "hasLifestyle3",
            "ls1ResultUrl",
            "ls2ResultUrl",
            "ls3ResultUrl",
            "executionArn",
            "jobSetId",
            "jobCreatedAt",
            "resolution",
            "companionCutouts",
            "failureReason",
            "reviewStatus",
            "reviewedAt",
            "reviewedBy",
            "ls1DamUrl",
            "ls2DamUrl",
            "ls3DamUrl",
            "#br",
            "#rng",
            "#ttl",
            "colour",
            "hasCutout",
            "cutoutUrl",
            "stockCode",
            "skuGenerations",
          ].join(", "),
          ExpressionAttributeNames: {
            "#st": "status",
            "#br": "brand",
            "#rng": "range",
            "#ttl": "title",
          },
          Limit: 1000,
          ...(lastKey ? { ExclusiveStartKey: marshall(lastKey) } : {}),
        }),
      );

      for (const raw of res.Items ?? []) {
        const item = unmarshall(raw) as GenerationSnapshot & {
          productId: string;
        };
        const snap: GenerationSnapshot = {};

        if (item.brand !== undefined && item.brand !== "")
          snap.brand = item.brand;
        if (item.range !== undefined) snap.range = item.range;
        if (item.title !== undefined) snap.title = item.title;
        if (item.stockCode !== undefined && item.stockCode !== "")
          snap.stockCode = item.stockCode;
        if (item.colour !== undefined) snap.colour = item.colour;
        if (item.hasCutout !== undefined) snap.hasCutout = item.hasCutout;
        if (item.cutoutUrl !== undefined) snap.cutoutUrl = item.cutoutUrl;

        const status = item.status ?? "PENDING";
        if (status !== "PENDING") snap.status = status;
        if (item.hasLifestyle1) snap.hasLifestyle1 = true;
        if (item.hasLifestyle2) snap.hasLifestyle2 = true;
        if (item.hasLifestyle3) snap.hasLifestyle3 = true;
        if (item.ls1ResultUrl) snap.ls1ResultUrl = item.ls1ResultUrl;
        if (item.ls2ResultUrl) snap.ls2ResultUrl = item.ls2ResultUrl;
        if (item.ls3ResultUrl) snap.ls3ResultUrl = item.ls3ResultUrl;
        if (item.executionArn) snap.executionArn = item.executionArn;
        if (item.jobSetId) snap.jobSetId = item.jobSetId;
        if (item.jobCreatedAt) snap.jobCreatedAt = item.jobCreatedAt;
        if (item.resolution) snap.resolution = item.resolution;
        if (item.companionCutouts)
          snap.companionCutouts = item.companionCutouts;
        if (item.failureReason) snap.failureReason = item.failureReason;
        if (item.reviewStatus) snap.reviewStatus = item.reviewStatus;
        if (item.reviewedAt) snap.reviewedAt = item.reviewedAt;
        if (item.reviewedBy) snap.reviewedBy = item.reviewedBy;
        if (item.ls1DamUrl) snap.ls1DamUrl = item.ls1DamUrl;
        if (item.ls2DamUrl) snap.ls2DamUrl = item.ls2DamUrl;
        if (item.ls3DamUrl) snap.ls3DamUrl = item.ls3DamUrl;
        if (
          item.skuGenerations &&
          typeof item.skuGenerations === "object" &&
          !Array.isArray(item.skuGenerations)
        )
          snap.skuGenerations = item.skuGenerations as Record<
            string,
            SkuGenerationRecord
          >;

        map.set(item.productId, snap);
      }

      lastKey = res.LastEvaluatedKey
        ? unmarshall(res.LastEvaluatedKey)
        : undefined;
    } while (lastKey);

    console.info(
      `Loaded snapshot for ${map.size} products from previous job ${prevJob.jobId}`,
    );
  } catch (e) {
    console.warn(
      `Could not load previous snapshot (continuing without): ${String(e)}`,
    );
  }
  return map;
}

/** Pass 1: model-level skeleton (productId = Akeneo product-model `code`). */
function formatModelForDynamo(item: AkeneoModelItem, jobId: string): Product {
  const values = item.values ?? {};
  const now = new Date().toISOString();
  const sc = stockCodeFromValues(values);
  return {
    jobId,
    productId: item.code ?? "",
    family: (item.family ?? "").replace(/_/g, " "),
    brand: "",
    range: "",
    title: "",
    colour: scopedGet(values, "colour_marketing")
      .replace(/^colour_marketing_/, "")
      .replace(/_/g, " "),
    ...(sc ? { stockCode: sc } : {}),
    style: scopedGet(values, "style"),
    hasCutout: false,
    cutoutUrl: "",
    hasLifestyle1: false,
    hasLifestyle2: false,
    hasLifestyle3: false,
    status: "PENDING",
    statusReason: "",
    attemptCount: 0,
    createdAt: now,
    updatedAt: now,
  };
}

/** Pass 2: merge variant-level `values` (first matching variant per model). */
function enrichFromVariant(base: Product, values: AkeneoValues): Product {
  const vSc = stockCodeFromValues(values);
  return {
    ...base,
    brand: scopedGet(values, "brand").replace(/_/g, " "),
    range: scopedGet(values, "range"),
    title: scopedGet(values, "title"),
    colour:
      scopedGet(values, "colour_marketing")
        .replace(/^colour_marketing_/, "")
        .replace(/_/g, " ") || base.colour,
    hasCutout: hasAsset(values, "cutout_1"),
    cutoutUrl: (() => {
      const code = getFirstAssetCode(values, "cutout_1");
      return code ? `https://files.roxorgroup.com/${code}_co1.jpg` : "";
    })(),
    hasLifestyle1: hasAsset(values, "lifestyle_1"),
    hasLifestyle2: hasAsset(values, "lifestyle_2"),
    hasLifestyle3: hasAsset(values, "lifestyle_3"),
    ...(vSc ? { stockCode: vSc } : {}),
  };
}

function variantRecordFromAkeneo(
  item: AkeneoVariantItem,
  excludedBrands: Set<string>,
): ProductVariant | null {
  const variantId = (item.identifier ?? "").trim();
  if (!variantId) return null;
  const values = item.values ?? {};
  const brandCode = scopedGet(values, "brand").trim();
  const stock = stockCodeFromValues(values);
  const excluded =
    brandCode.length > 0 && excludedBrands.has(brandCode.toLowerCase());
  const cutCode = getFirstAssetCode(values, "cutout_1");
  const cutoutUrl = cutCode
    ? `https://files.roxorgroup.com/${cutCode}_co1.jpg`
    : "";
  return {
    variantId,
    ...(stock ? { stockCode: stock } : {}),
    brand: brandCode.replace(/_/g, " "),
    ...(brandCode ? { brandCode } : {}),
    colour:
      scopedGet(values, "colour_marketing")
        .replace(/^colour_marketing_/, "")
        .replace(/_/g, " ") || "",
    hasCutout: hasAsset(values, "cutout_1"),
    ...(cutoutUrl ? { cutoutUrl } : {}),
    hasLifestyle1: hasAsset(values, "lifestyle_1"),
    hasLifestyle2: hasAsset(values, "lifestyle_2"),
    hasLifestyle3: hasAsset(values, "lifestyle_3"),
    ...(excluded ? { excluded: true } : {}),
  };
}

/** Keep only SKU generation keys still present after sync (or all keys when model has no variant list). */
function pruneSkuGenerations(
  variants: ProductVariant[],
  sg?: Record<string, SkuGenerationRecord>,
): Record<string, SkuGenerationRecord> | undefined {
  if (!sg || Object.keys(sg).length === 0) return undefined;
  if (!variants.length) return { ...sg };
  const allow = new Set(variants.map((v) => v.variantId));
  const next: Record<string, SkuGenerationRecord> = {};
  for (const [k, v] of Object.entries(sg)) {
    if (allow.has(k)) next[k] = v;
  }
  return Object.keys(next).length ? next : undefined;
}

/** After Akeneo pass: merge enrichment + snapshot (root vs per-SKU). */
function mergeCarryOverSnapshot(
  base: Product,
  variants: ProductVariant[],
  snap: GenerationSnapshot | undefined,
): Product {
  let out: Product = { ...base, variants };

  if (snap) {
    if (snap.brand !== undefined && snap.brand !== "") out.brand = snap.brand;
    if (snap.range !== undefined) out.range = snap.range ?? "";
    if (snap.title !== undefined) out.title = snap.title ?? "";
    if (snap.colour !== undefined) out.colour = snap.colour || out.colour;
    if (snap.hasCutout !== undefined) out.hasCutout = snap.hasCutout;
    if (snap.cutoutUrl !== undefined) out.cutoutUrl = snap.cutoutUrl ?? "";
    if (snap.stockCode !== undefined && snap.stockCode !== "")
      out.stockCode = snap.stockCode;

    const prunedSg = pruneSkuGenerations(variants, snap.skuGenerations);
    if (prunedSg && Object.keys(prunedSg).length)
      out.skuGenerations = prunedSg;

    const hasVariants = variants.length > 0;
    if (!hasVariants) {
      if (snap.status && snap.status !== "PENDING")
        out.status = snap.status as Product["status"];
      out.hasLifestyle1 =
        out.hasLifestyle1 || (snap.hasLifestyle1 ?? false);
      out.hasLifestyle2 =
        out.hasLifestyle2 || (snap.hasLifestyle2 ?? false);
      out.hasLifestyle3 =
        out.hasLifestyle3 || (snap.hasLifestyle3 ?? false);
      if (snap.ls1ResultUrl) out.ls1ResultUrl = snap.ls1ResultUrl;
      if (snap.ls2ResultUrl) out.ls2ResultUrl = snap.ls2ResultUrl;
      if (snap.ls3ResultUrl) out.ls3ResultUrl = snap.ls3ResultUrl;
      if (snap.executionArn) out.executionArn = snap.executionArn;
      if (snap.jobSetId) out.jobSetId = snap.jobSetId;
      if (snap.jobCreatedAt) out.jobCreatedAt = snap.jobCreatedAt;
      if (snap.resolution) out.resolution = snap.resolution;
      if (snap.companionCutouts)
        out.companionCutouts = snap.companionCutouts;
      if (snap.failureReason) out.failureReason = snap.failureReason;
      const rs = snap.reviewStatus;
      if (rs)
        out.reviewStatus = rs as "APPROVED" | "REJECTED" | "PENDING";
      if (snap.reviewedAt) out.reviewedAt = snap.reviewedAt;
      if (snap.reviewedBy) out.reviewedBy = snap.reviewedBy;
      if (snap.ls1DamUrl) out.ls1DamUrl = snap.ls1DamUrl;
      if (snap.ls2DamUrl) out.ls2DamUrl = snap.ls2DamUrl;
      if (snap.ls3DamUrl) out.ls3DamUrl = snap.ls3DamUrl;
    }
  }

  return out;
}

type SQSEvent = { Records: Array<{ body: string }> };

export async function handler(
  event: { jobId: string } | SQSEvent,
): Promise<void> {
  let jobId: string;
  let hardReset = false;
  if ("Records" in event) {
    const body = JSON.parse(event.Records[0].body) as {
      jobId: string;
      hardReset?: boolean;
    };
    jobId = body.jobId;
    hardReset = body.hardReset === true;
  } else {
    jobId = event.jobId;
    hardReset =
      (event as unknown as { hardReset?: boolean }).hardReset === true;
  }

  console.info(`sync-run started: job=${jobId} hardReset=${hardReset}`);

  const existingJob = await getJob(jobId).catch(() => null);
  if (existingJob?.status === "DISCOVERY_COMPLETE") {
    console.info(`Job ${jobId} already DISCOVERY_COMPLETE — skipping`);
    return;
  }

  const prevGen = hardReset
    ? new Map<string, GenerationSnapshot>()
    : await loadPrevGenerationData();
  const CHUNK = 100;

  let token = "";
  try {
    token = await getToken();
  } catch (err) {
    console.error(`Akeneo auth failed: ${String(err)}`);
    await updateJob(jobId, {
      status: "FAILED",
      statusReason: "Akeneo authentication failed",
    }).catch(() => {});
    return;
  }

  // === PASS 1: product-models (canonical productId = model `code`) ===
  const t1start = Date.now();
  console.info("Pass 1: fetching product models...");
  const modelMap = new Map<string, Product>();
  try {
    for await (const page of paginateProductModels(token)) {
      for (const item of page as AkeneoModelItem[]) {
        const productId = item.code ?? "";
        if (!productId) continue;
        const base = formatModelForDynamo(item, jobId);
        modelMap.set(productId, base);
      }
    }
  } catch (err) {
    console.error(`Pass 1 failed: ${String(err)}`);
    await updateJob(jobId, {
      status: "FAILED",
      statusReason: `Pass 1 failed: ${String(err)}`.slice(0, 500),
    }).catch(() => {});
    return;
  }
  console.info(
    `Pass 1 complete: ${modelMap.size} product models in ${((Date.now() - t1start) / 1000).toFixed(1)}s`,
  );

  const excludedBrands = parseExcludedBrandCodes();

  const needsEnrichment = new Set<string>();
  for (const [productId, product] of modelMap) {
    const cached = prevGen.get(productId);
    if (cached?.brand !== undefined) {
      const enriched: Product = {
        ...product,
        brand: cached.brand,
        range: cached.range ?? "",
        title: cached.title ?? "",
        colour: cached.colour || product.colour,
        hasCutout: cached.hasCutout ?? false,
        cutoutUrl: cached.cutoutUrl ?? "",
        ...(cached.stockCode ? { stockCode: cached.stockCode } : {}),
      };
      modelMap.set(productId, enriched);
    } else {
      needsEnrichment.add(productId);
    }
  }
  const cachedCount = modelMap.size - needsEnrichment.size;
  console.info(
    `Cache enrichment: ${cachedCount} from cache, ${needsEnrichment.size} need Akeneo variant pass`,
  );

  // === PASS 2: scan all products — collect variants per parent + optional top-level enrichment ===
  const variantsByParent = new Map<string, ProductVariant[]>();
  const enrichmentFirstHit = new Set<string>();

  const t2start = Date.now();
  console.info(
    "Pass 2: scanning variants for SKU lists and model enrichment…",
  );
  try {
    for await (const page of paginateAllProducts(token)) {
      for (const item of page as AkeneoVariantItem[]) {
        const parentId = item.parent ?? "";
        if (!parentId || !modelMap.has(parentId)) continue;

        const rec = variantRecordFromAkeneo(item, excludedBrands);
        if (rec) {
          const arr = variantsByParent.get(parentId) ?? [];
          if (!arr.some((x) => x.variantId === rec.variantId)) {
            arr.push(rec);
            variantsByParent.set(parentId, arr);
          }
        }

        if (
          needsEnrichment.has(parentId) &&
          !enrichmentFirstHit.has(parentId)
        ) {
          enrichmentFirstHit.add(parentId);
          const base = modelMap.get(parentId);
          if (base)
            modelMap.set(
              parentId,
              enrichFromVariant(base, item.values ?? {}),
            );
        }
      }
    }
    console.info(
      `Pass 2 scan done in ${((Date.now() - t2start) / 1000).toFixed(1)}s; parents with ≥1 SKU: ${variantsByParent.size}`,
    );
  } catch (err) {
    console.error(`Pass 2 scan failed: ${String(err)}`);
    await updateJob(jobId, {
      status: "FAILED",
      statusReason: `Pass 2 variant scan failed: ${String(err)}`.slice(0, 500),
    }).catch(() => {});
    return;
  }

  try {
    for (const productId of modelMap.keys()) {
      const variants = [...(variantsByParent.get(productId) ?? [])].sort(
        (a, b) => a.variantId.localeCompare(b.variantId),
      );
      const base = modelMap.get(productId);
      if (!base) continue;
      modelMap.set(
        productId,
        mergeCarryOverSnapshot(base, variants, prevGen.get(productId)),
      );
    }

    const allProducts = [...modelMap.values()];
    for (let i = 0; i < allProducts.length; i += CHUNK) {
      await batchPutProducts(allProducts.slice(i, i + CHUNK));
    }
    console.info(`Written ${allProducts.length} products to DynamoDB`);
    await updateJob(jobId, {
      status: "DISCOVERY_COMPLETE",
      totalProducts: allProducts.length,
    });
    console.info(`Job ${jobId} marked DISCOVERY_COMPLETE`);
  } catch (err) {
    console.error(`Write failed: ${String(err)}`);
    await updateJob(jobId, {
      status: "FAILED",
      statusReason: `Write failed: ${String(err)}`.slice(0, 500),
    }).catch(() => {});
    return;
  }
}
