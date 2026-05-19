/**
 * pipeline-submit-slot
 * Step Functions: SubmitLS1, SubmitLS2, SubmitLS3
 * Reused for all three slots — reads `slot` from event to determine behaviour.
 */
import { SSMClient, GetParameterCommand } from "@aws-sdk/client-ssm";
import { createTask } from "../../kie-ai/api.js";
import { getPreset, getExtrasForSlot } from "../../styles/presets.js";
import { getToken, getProduct, getProductModel, getValue, getFirstAssetCode, getAssetMediaUrl } from "../../akeneo/api.js";
import type { SlotExtras } from "../../types/index.js";
import {
  applyKieTemplate,
  buildKieTemplateVars,
  buildLs1RefIndexVars,
  buildLs1SmallHeroRefVars,
  buildLs2HeroRefVar,
  type KieTemplateSlot,
  type Ls1IncludedCompanion,
  mergeKieTemplatesFromSsm,
} from "./kie-manual-prompts.js";
import { COMPANION_SLOTS, lookupDynamicCompanions } from "./companion-lookup.js";

const ssm = new SSMClient({ region: process.env.AWS_REGION ?? "eu-west-2" });
const SSM_STYLE_PARAM = "/roxor/lifestyle/active-style";
const SSM_PRODUCT_DATA_PARAM = "/roxor/lifestyle/product-data";
const SSM_OVERRIDES_PARAM = "/roxor/lifestyle/prompt-overrides";
const SSM_KIE_TEMPLATES_PARAM = "/roxor/lifestyle/kie-prompt-templates";

async function getActiveStyle(): Promise<string> {
  try {
    const res = await ssm.send(new GetParameterCommand({ Name: SSM_STYLE_PARAM }));
    return (res.Parameter?.Value ?? "modern").trim().toLowerCase();
  } catch {
    return "modern";
  }
}

type ProductData = typeof FALLBACK_PRODUCT_DATA;

const FALLBACK_PRODUCT_DATA = {
  hero_desc: "dark grey gloss floor-standing 2-door vanity unit with brushed brass bar handles and white ceramic basin",
  hero_width: 810,
  hero_height: 840,
  mirror_desc: "a dark grey wall-hung mirror cabinet",
  mirror_width: 600,
  tall_desc: "the dark grey wall-hung tall storage unit",
  tall_width: 356,
  tall_height: 1392,
  wc_desc: "dark grey flat-front concealed cistern WC unit with chrome flush button",
  wc_width: 550,
  wc_height: 800,
  toilet_desc: "white close-coupled toilet",
};

const CACHE_TTL_MS = 5 * 60 * 1000;
let cachedProductData: ProductData | null = null;
let cachedProductDataAt = 0;
let cachedOverrides: Record<string, Record<string, string>> | null = null;
let cachedOverridesAt = 0;
let cachedKieTemplates: Record<KieTemplateSlot, string> | null = null;
let cachedKieTemplatesAt = 0;

async function getKiePromptTemplates(): Promise<Record<KieTemplateSlot, string>> {
  if (cachedKieTemplates && Date.now() - cachedKieTemplatesAt < CACHE_TTL_MS) {
    return cachedKieTemplates;
  }
  try {
    const res = await ssm.send(new GetParameterCommand({ Name: SSM_KIE_TEMPLATES_PARAM }));
    cachedKieTemplates = mergeKieTemplatesFromSsm(JSON.parse(res.Parameter?.Value ?? "{}"));
    console.info("Loaded KIE prompt templates from SSM");
  } catch (e) {
    console.warn(`KIE templates SSM miss or error, using code defaults: ${String(e)}`);
    cachedKieTemplates = mergeKieTemplatesFromSsm({});
  }
  cachedKieTemplatesAt = Date.now();
  return cachedKieTemplates;
}

function kieTemplateKey(slot: string, small: boolean): KieTemplateSlot {
  if (small) {
    if (slot === "ls1") return "ls1_small";
    if (slot === "ls2") return "ls2_small";
    return "ls3_small";
  }
  return slot as KieTemplateSlot;
}

async function getProductData(): Promise<ProductData> {
  if (cachedProductData && Date.now() - cachedProductDataAt < CACHE_TTL_MS) return cachedProductData;
  try {
    const res = await ssm.send(new GetParameterCommand({ Name: SSM_PRODUCT_DATA_PARAM }));
    cachedProductData = { ...FALLBACK_PRODUCT_DATA, ...(JSON.parse(res.Parameter?.Value ?? "{}") as Partial<ProductData>) };
    console.info("Loaded product data from SSM");
  } catch (e) {
    console.warn(`Failed to load product data from SSM, using fallback: ${String(e)}`);
    cachedProductData = FALLBACK_PRODUCT_DATA;
  }
  cachedProductDataAt = Date.now();
  return cachedProductData;
}

async function getSlotOverrides(slot: "ls1" | "ls2" | "ls3"): Promise<Partial<SlotExtras>> {
  if (!cachedOverrides || Date.now() - cachedOverridesAt >= CACHE_TTL_MS) {
    try {
      const res = await ssm.send(new GetParameterCommand({ Name: SSM_OVERRIDES_PARAM }));
      cachedOverrides = JSON.parse(res.Parameter?.Value ?? "{}") as Record<string, Record<string, string>>;
    } catch {
      cachedOverrides = {};
    }
    cachedOverridesAt = Date.now();
  }
  // Support both per-slot format { ls1: {...}, ls2: {...} } and legacy flat format
  const isPerSlot = cachedOverrides.ls1 !== undefined || cachedOverrides.ls2 !== undefined || cachedOverrides.ls3 !== undefined;
  if (isPerSlot) {
    return (cachedOverrides[slot] ?? {}) as Partial<SlotExtras>;
  }
  // Legacy flat format — apply to LS1 only
  if (slot === "ls1") return cachedOverrides as unknown as Partial<SlotExtras>;
  return {};
}

const CDN_BASE = "https://files.roxorgroup.com";

/** Per-slot aspect ratios sent to KIE. Companion cutouts remain 1:1 in submit-companions. */
const KIE_SLOT_ASPECTS: Record<string, string> = { ls1: "4:3", ls2: "3:4", ls3: "1:1" };

const LS1_COMPANION_SLOT_LABEL: Record<string, string> = {
  mirror: "Mirror",
  wc_unit: "WC / cistern unit",
  toilet: "Toilet",
  tall_1: "Tall storage (1)",
  tall_2: "Tall storage (2)",
  toilet_seat: "Toilet seat",
};

/** Kie `createTask` rejects `image_input` longer than this (HTTP 422). */
const KIE_MAX_IMAGE_INPUT = 8;

type AssembledKieRefs = {
  refs: string[];
  companionsKept: number;
  extrasKept: number;
};

/**
 * Kie accepts at most {@link KIE_MAX_IMAGE_INPUT} URLs. Preserves order; trims from the tail —
 * marketing extras first, then companions — never dropping lead or hero cutouts.
 */
function assembleKieImageRefs(parts: {
  lead?: string[];
  hero: string[];
  companions?: string[];
  extras?: string[];
}): AssembledKieRefs {
  const lead = parts.lead ?? [];
  const companions = [...(parts.companions ?? [])];
  const extras = [...(parts.extras ?? [])];
  const { hero } = parts;
  const merged = [...lead, ...hero, ...companions, ...extras];
  if (merged.length <= KIE_MAX_IMAGE_INPUT) {
    return { refs: merged, companionsKept: companions.length, extrasKept: extras.length };
  }

  console.warn(
    `kie image_input has ${merged.length} URLs (max ${KIE_MAX_IMAGE_INPUT}); trimming extras, then companions`,
  );
  let e = extras;
  let c = companions;
  const floor = lead.length + hero.length;
  if (floor > KIE_MAX_IMAGE_INPUT) {
    console.warn(`kie image_input: unexpected lead+hero length ${floor}; hard-capping`);
    return {
      refs: merged.slice(0, KIE_MAX_IMAGE_INPUT),
      companionsKept: 0,
      extrasKept: 0,
    };
  }
  while (floor + c.length + e.length > KIE_MAX_IMAGE_INPUT && e.length) {
    e.pop();
  }
  while (floor + c.length + e.length > KIE_MAX_IMAGE_INPUT && c.length) {
    c.pop();
  }
  const out = [...lead, ...hero, ...c, ...e];
  const refs = out.length <= KIE_MAX_IMAGE_INPUT ? out : out.slice(0, KIE_MAX_IMAGE_INPUT);
  return { refs, companionsKept: c.length, extrasKept: e.length };
}

// Returns only the URLs that respond with HTTP 2xx — prevents KIE-AI 422s from dead CDN paths.
async function filterAccessibleUrls(urls: string[]): Promise<string[]> {
  const results = await Promise.allSettled(
    urls.map(async (url) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const res = await fetch(url, { method: "HEAD", signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return url;
      } finally {
        clearTimeout(timer);
      }
    })
  );
  const accessible = results
    .map((r, i) => (r.status === "fulfilled" ? urls[i] : null))
    .filter((url): url is string => url !== null);
  const failed = results
    .map((r, i) => (r.status === "rejected" ? urls[i] : null))
    .filter((url): url is string => url !== null);
  if (failed.length > 0) {
    console.warn(`Filtered out ${failed.length} inaccessible companion URL(s): ${failed.join(", ")}`);
  }
  return accessible;
}

// Families where a full bathroom room scene makes no sense — use a styled surface vignette instead.
const SMALL_PRODUCT_FAMILIES = new Set([
  "accessories",
  "taps",
  "toilet_seats",
  "pumps_mascerators",
]);

function isSmallProduct(family: string): boolean {
  return SMALL_PRODUCT_FAMILIES.has(family.toLowerCase().replace(/ /g, "_"));
}


type AkeneoValues = Record<string, Array<{ data?: unknown; locale?: string; scope?: string }>>;

const AKENEO_SCOPE  = "ecommerce";
const AKENEO_LOCALE = "en_GB";

// Returns entries that belong to the ecommerce channel + en_GB locale.
// Global attributes (scope/locale = null/undefined) are always included.
function scopedEntries(values: AkeneoValues, attr: string) {
  return (values[attr] ?? []).filter(e =>
    (e.scope  == null || e.scope  === AKENEO_SCOPE) &&
    (e.locale == null || e.locale === AKENEO_LOCALE),
  );
}

type AkeneoProductInfo = {
  family: string;
  heroDesc: string;
  cutoutUrl: string;
  cutout2Url: string;         // cutout_2 asset — second angle/view of the product
  extraImageUrls: string[];   // additional product images from premium_asset / nuie_web_cutout
  width?: number;
  height?: number;
  depth?: number;
  mountType?: string;
  fascia?: string;
  handleType?: string;
  handleFinish?: string;
  noDrawers: number;
  noDoors: number;
  basinType?: string;
  noTapholes?: number;
  range?: string;
  style?: string;
  material?: string;
  productDescription?: string;
};

function getMetricValue(values: AkeneoValues, attr: string): number | undefined {
  const entry = scopedEntries(values, attr)[0]?.data as { amount?: string } | undefined;
  if (!entry?.amount) return undefined;
  const n = parseFloat(entry.amount);
  return isNaN(n) ? undefined : Math.round(n);
}

function getSelectValue(values: AkeneoValues, attr: string): string {
  const data = scopedEntries(values, attr)[0]?.data;
  return typeof data === "string" ? data : "";
}

function getMultiSelectValues(values: AkeneoValues, attr: string): string[] {
  const data = scopedEntries(values, attr)[0]?.data;
  if (Array.isArray(data)) return data.map(String);
  if (typeof data === "string") return [data];
  return [];
}

function humaniseSelect(raw: string, prefix: string): string {
  return raw.replace(new RegExp(`^${prefix}_?`), "").replace(/_/g, " ").trim();
}

async function fetchAkeneoProductInfo(
  akeneoKey: string,
  fallbackCutoutUrl?: string,
): Promise<AkeneoProductInfo> {
  try {
    const token = await getToken();
    // `family` is a top-level field on the Akeneo product object, not inside `values`
    const raw = await getProduct(token, akeneoKey) as {
      family?: string;
      values?: AkeneoValues;
    };
    const values = raw.values ?? {};
    const family = (raw.family ?? "").toLowerCase().trim();

    // ── Dimensions ────────────────────────────────────────────────
    const width  = getMetricValue(values, "product_width");
    const height = getMetricValue(values, "product_height");
    const depth  = getMetricValue(values, "product_depth");

    // ── Mount type (stored as array in Akeneo) ────────────────────
    const mountRaw = getMultiSelectValues(values, "mount_type")[0] ?? "";
    const mountType = mountRaw.includes("wall")  ? "wall-hung"
      : mountRaw.includes("floor") ? "floor-standing"
      : mountRaw.includes("deck")  ? "deck-mounted"
      : undefined;

    // ── Fascia finish ─────────────────────────────────────────────
    const fasciaRaw = getSelectValue(values, "fascia_finish");
    const fascia = fasciaRaw.includes("gloss") ? "gloss"
      : fasciaRaw.includes("matt")  ? "matt"
      : fasciaRaw ? humaniseSelect(fasciaRaw, "fascia_finish") : undefined;

    // ── Colour ────────────────────────────────────────────────────
    const colourRaw = getSelectValue(values, "colour");
    const colour = colourRaw ? humaniseSelect(colourRaw, "colour") : "";

    // ── Handles ───────────────────────────────────────────────────
    const handleTypeRaw   = getSelectValue(values, "handle_type");
    const handleType      = handleTypeRaw   ? humaniseSelect(handleTypeRaw,   "handle_type")   : undefined;
    const handleFinishRaw = getSelectValue(values, "handle_finish");
    const handleFinish    = handleFinishRaw ? humaniseSelect(handleFinishRaw, "handle_finish") : undefined;

    // ── Doors & drawers ───────────────────────────────────────────
    const noDrawers = parseInt(getSelectValue(values, "no_drawers").replace(/^no_drawers_/, "")) || 0;
    const noDoors   = parseInt(getSelectValue(values, "no_doors").replace(/^no_doors_/, ""))     || 0;

    // ── Basin ─────────────────────────────────────────────────────
    const basinTypeRaw = getSelectValue(values, "furniture_basin_type");
    const basinType    = basinTypeRaw ? humaniseSelect(basinTypeRaw, "furniture_basin_type") : undefined;
    const noTapholesRaw = getSelectValue(values, "no_tapholes");
    const noTapholes = noTapholesRaw
      ? parseInt(noTapholesRaw.replace(/^no_tapholes_/, "")) || undefined
      : undefined;

    // ── Range & style ─────────────────────────────────────────────
    const range = getSelectValue(values, "range");
    const style = getSelectValue(values, "style");

    // ── Material ──────────────────────────────────────────────────
    const materialCodes = getMultiSelectValues(values, "material");
    const material = materialCodes.length > 0
      ? materialCodes.map(m => humaniseSelect(m, "material")).join(", ")
      : undefined;

    // ── Description ───────────────────────────────────────────────
    const descEntry = scopedEntries(values, "description")[0];
    const productDescription = descEntry?.data
      ? String(descEntry.data).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 400)
      : undefined;

    // ── Title ──────────────────────────────────────────────────────
    const titleEntry = scopedEntries(values, "title")[0];
    const title = titleEntry?.data ? String(titleEntry.data) : "";

    // ── Build heroDesc from all attributes ────────────────────────
    const descParts: string[] = [];
    if (colour) descParts.push(colour);
    if (fascia && !colour.toLowerCase().includes(fascia.toLowerCase())) descParts.push(fascia);
    if (mountType) descParts.push(mountType);

    const storageParts: string[] = [];
    if (noDoors   > 0) storageParts.push(`${noDoors}-door`);
    if (noDrawers > 0) storageParts.push(`${noDrawers}-drawer`);
    if (storageParts.length > 0) descParts.push(storageParts.join(" "));

    if (title) descParts.push(title);

    if (handleType && handleType !== "handleless" && handleType !== "inset") {
      if (handleFinish) {
        descParts.push(`with ${handleFinish} ${handleType} handles`);
      } else {
        descParts.push(`with ${handleType} handles`);
      }
    } else if (handleType === "handleless" || handleType === "inset") {
      descParts.push("(handleless)");
    }

    if (basinType)   descParts.push(`with ${basinType}`);
    if (noTapholes !== undefined) descParts.push(`(${noTapholes}-tap-hole)`);

    const heroDesc = descParts.join(" ").slice(0, 400);

    const cdnSlug = akeneoKey.replace(/-[A-Z]$/, "").trim();

    // ── Cutout URLs (cutout_1 + cutout_2) ────────────────────────
    const assetCode1 = getFirstAssetCode(values, "cutout_1");
    let cutoutUrl =
      fallbackCutoutUrl ?? `${CDN_BASE}/${cdnSlug}_co1.jpg`;
    if (assetCode1) {
      const mediaUrl = await getAssetMediaUrl(token, "cutout_1", assetCode1);
      if (mediaUrl) cutoutUrl = mediaUrl;
    }

    const assetCode2 = getFirstAssetCode(values, "cutout_2");
    let cutout2Url = "";
    if (assetCode2) {
      const mediaUrl = await getAssetMediaUrl(token, "cutout_2", assetCode2);
      if (mediaUrl && mediaUrl !== cutoutUrl) cutout2Url = mediaUrl;
    }

    // ── Extra product images (premium_asset_1-3, nuie_web_cutout) ─
    // Only fetch families where the product actually has an asset code in its values
    const extraImageFamilies = ["nuie_web_cutout", "premium_asset_1", "premium_asset_2", "premium_asset_3"];
    const extraImageUrls: string[] = [];
    for (const fam of extraImageFamilies) {
      const code = getFirstAssetCode(values, fam);
      if (code) {
        const url = await getAssetMediaUrl(token, fam, code);
        if (url && url !== cutoutUrl && url !== cutout2Url) extraImageUrls.push(url);
      }
    }

    console.info(
      `Akeneo product info for ${akeneoKey}: family="${family}" heroDesc="${heroDesc}" ` +
      `dimensions=${width ?? "?"}x${height ?? "?"}x${depth ?? "?"}mm ` +
      `mount=${mountType ?? "?"} handles=${handleType ?? "?"} ${handleFinish ?? ""} ` +
      `style=${style ?? "?"} cutout="${cutoutUrl}" cutout2="${cutout2Url}" extraImages=${extraImageUrls.length}`
    );

    return {
      family, heroDesc, cutoutUrl, cutout2Url, extraImageUrls,
      width, height, depth,
      mountType, fascia, handleType, handleFinish,
      noDrawers, noDoors,
      basinType, noTapholes,
      range: range || undefined,
      style: style || undefined,
      material,
      productDescription,
    };
  } catch (e) {
    console.warn(`Could not fetch Akeneo product info for ${akeneoKey}: ${e}`);
    const cdnSlug = akeneoKey.replace(/-[A-Z]$/, "").trim();
    return {
      family: "",
      heroDesc: "",
      cutoutUrl: fallbackCutoutUrl ?? `${CDN_BASE}/${cdnSlug}_co1.jpg`,
      cutout2Url: "",
      extraImageUrls: [],
      noDrawers: 0,
      noDoors: 0,
    };
  }
}

// KIE-AI prompts are built from manual templates (`kie-manual-prompts.ts` + SSM `/roxor/lifestyle/kie-prompt-templates`).
// Claude/Anthropic image-to-prompt generation was removed; templates are edited on the Settings page.

export async function handler(event: Record<string, unknown>) {
  const salesCode = (event.salesCode as string).toUpperCase();
  const variantIdRaw = event.variantId as string | undefined;
  const variantIdTrim = variantIdRaw?.trim();
  const akeneoKey =
    variantIdTrim && variantIdTrim.length > 0 ? variantIdTrim : salesCode;

  const slot      = event.slot as string;
  const resolution = (event.resolution as string) ?? "2K";
  const ls1Url    = event.ls1ResultUrl as string | undefined;
  const brand     = (event.brand as string | undefined) ?? "";
  const range     = (event.range as string | undefined) ?? "";
  const jobId     = (event.jobId as string | undefined) ?? "";

  // Slot skip: if this slot was not requested, return immediately with the existing URL
  const requestedSlots = (event.slots as string[] | undefined) ?? ["ls1", "ls2", "ls3"];
  if (!requestedSlots.includes(slot)) {
    const urlKey = `${slot}ResultUrl`;
    const existingKey = `existing${slot === "ls1" ? "Ls1" : slot === "ls2" ? "Ls2" : "Ls3"}Url`;
    let existingUrl = (event[existingKey] as string) ?? "";

    // LS1 only: if no existing URL but Akeneo has lifestyle_1, fetch it as reference for LS2
    if (slot === "ls1" && !existingUrl && event.hasLifestyle1 === true) {
      try {
        const token = await getToken();
        const model = await getProductModel(token, salesCode);
        if (model?.values) {
          const assetCode = getFirstAssetCode(model.values, "lifestyle_1");
          if (assetCode) {
            const mediaUrl = await getAssetMediaUrl(token, "lifestyle_1", assetCode);
            if (mediaUrl) {
              existingUrl = mediaUrl;
              console.info(`submit-slot: using Akeneo lifestyle_1 URL for ${salesCode}: ${mediaUrl}`);
            }
          }
        }
      } catch (e) {
        console.warn(`submit-slot: could not fetch Akeneo LS1 URL for ${salesCode}: ${e}`);
      }
    }

    // LS1 only: if LS2 is requested and we still have no LS1 URL to use as reference,
    // fall through and generate LS1 so LS2 has something to reference.
    if (slot === "ls1" && !existingUrl && requestedSlots.includes("ls2")) {
      console.info(`submit-slot: generating LS1 as reference for LS2 (no existing URL available) for ${salesCode}`);
      // Don't return — let execution continue to generate LS1 below
    } else {
      console.info(`submit-slot: skipping ${slot} (not in requested slots) for ${salesCode}`);
      return {
        ...event,
        taskId: "SKIP",
        [urlKey]: existingUrl,
        // null = LS1 not regenerated → MarkComplete skips rewriting companionCutouts in Dynamo.
        ...(slot === "ls1" ? { ls1IncludedCompanions: null } : {}),
      };
    }
  }

  if (slot === "ls2" && !ls1Url) {
    // LS1 was requested but produced no URL — genuine pipeline error
    throw new Error("ls1ResultUrl is required when slot == ls2");
  }

  // Parse extras — support both per-slot format { ls1:{}, ls2:{}, ls3:{} } and legacy flat format
  const extrasRaw = event.extras as Record<string, unknown> | null | undefined;
  const isPerSlot = !!(extrasRaw && (
    typeof extrasRaw.ls1 === "object" ||
    typeof extrasRaw.ls2 === "object" ||
    typeof extrasRaw.ls3 === "object"
  ));
  const callerExtras: Partial<SlotExtras> = isPerSlot
    ? ((extrasRaw![slot] as Partial<SlotExtras>) ?? {})
    : ((extrasRaw as Partial<SlotExtras>) ?? {});

  // Shared product-description overrides (not slot-specific)
  const sharedExtras: Partial<SlotExtras> = isPerSlot ? {
    heroColour: extrasRaw?.heroColour as string | undefined,
    heroWidth:  extrasRaw?.heroWidth  as number | undefined,
    heroHeight: extrasRaw?.heroHeight as number | undefined,
  } : {};

  // Fetch everything in parallel: Akeneo product info, SSM active style, product data, slot overrides
  const passedCutoutUrl = (event.cutoutUrl as string | undefined | null) || undefined;
  const [ssmStyle, akeneoInfo, pd, ssmOverrides] = await Promise.all([
    getActiveStyle(),
    fetchAkeneoProductInfo(akeneoKey, passedCutoutUrl),
    getProductData().then(d => ({ ...d })),
    getSlotOverrides(slot as "ls1" | "ls2" | "ls3"),
  ]);

  const preset      = getPreset(ssmStyle);
  const slotDefaults = getExtrasForSlot(preset, slot);

  // Merge: preset defaults → SSM overrides → caller (per-generation)
  const extras: SlotExtras = {
    ...slotDefaults,
    ...Object.fromEntries(Object.entries(ssmOverrides).filter(([, v]) => v != null && v !== "")),
    ...sharedExtras,
    ...Object.fromEntries(Object.entries(callerExtras).filter(([, v]) => v != null)),
  };

  // Override hero dimensions: caller explicit > Akeneo live > SSM product data
  if (extras.heroWidth) {
    pd.hero_width = Number(extras.heroWidth);
  } else if (akeneoInfo.width) {
    pd.hero_width = akeneoInfo.width;
  }

  if (extras.heroHeight) {
    pd.hero_height = Number(extras.heroHeight);
  } else if (akeneoInfo.height) {
    pd.hero_height = akeneoInfo.height;
  }

  // heroDesc priority: caller explicit override > live Akeneo data > SSM product data default
  if (extras.heroColour) {
    pd.hero_desc = extras.heroColour;
  } else if (akeneoInfo.heroDesc) {
    pd.hero_desc = akeneoInfo.heroDesc;
  }

  const cutoutUrl  = akeneoInfo.cutoutUrl;
  const cutout2Url = akeneoInfo.cutout2Url;

  // Build ordered cutout list: cutout_1 always first, cutout_2 appended if present
  const cutoutRefs = cutout2Url ? [cutoutUrl, cutout2Url] : [cutoutUrl];

  const validatedCutoutRefs = await filterAccessibleUrls(cutoutRefs);
  if (validatedCutoutRefs.length === 0) {
    throw new Error(`Hero cutout images inaccessible for ${salesCode}: ${cutoutRefs.join(", ")}`);
  }

  let prompt: string;
  let refs: string[];

  const aspectRatio = KIE_SLOT_ASPECTS[slot] ?? "4:3";

  // Extra product images inserted after the cutouts (up to 2)
  const extraImgs = akeneoInfo.extraImageUrls.slice(0, 2);

  const small = isSmallProduct(akeneoInfo.family);
  const kieTemplates = await getKiePromptTemplates();
  const tmplKey = kieTemplateKey(slot, small);

  let ls1CompositionLeadRefs = 0;
  let ls1IncludedCompanions: Ls1IncludedCompanion[] = [];
  let assembledExtrasKept = extraImgs.length;

  if (slot === "ls1") {
    const lead: string[] = [];
    ls1CompositionLeadRefs = 0;

    if (small) {
      const assembled = assembleKieImageRefs({ lead, hero: validatedCutoutRefs, extras: extraImgs });
      refs = assembled.refs;
    } else {
      const resolvedCompanions = await lookupDynamicCompanions(brand, range, jobId, salesCode, akeneoInfo.family);
      const heroUrlSet = new Set(validatedCutoutRefs);

      const uniqueCompanionUrls = [
        ...new Set(
          resolvedCompanions.map((c) => c.url).filter((u) => u && !heroUrlSet.has(u)),
        ),
      ];
      const okCompanionUrlSet = new Set(await filterAccessibleUrls(uniqueCompanionUrls));

      const companionEntries: {
        url: string;
        slotId: string;
        code: string;
        productId: string;
        placement: string;
        title?: string;
        colour?: string;
      }[] = [];
      const seenCompanionUrls = new Set<string>(validatedCutoutRefs);
      for (let i = 0; i < resolvedCompanions.length; i++) {
        const rc = resolvedCompanions[i]!;
        const slotMeta = COMPANION_SLOTS.find((s) => s.id === rc.slotId);
        if (!slotMeta) continue;
        if (seenCompanionUrls.has(rc.url)) continue;
        if (!okCompanionUrlSet.has(rc.url)) continue;
        seenCompanionUrls.add(rc.url);
        companionEntries.push({
          url: rc.url,
          slotId: slotMeta.id,
          code: rc.code,
          productId: rc.productId,
          placement: rc.placement,
          title: rc.title,
          colour: rc.colour,
        });
      }
      const companionsOrdered = companionEntries.map((e) => e.url);

      const assembled = assembleKieImageRefs({
        lead,
        hero: validatedCutoutRefs,
        companions: companionsOrdered,
        extras: extraImgs,
      });
      refs = assembled.refs;
      assembledExtrasKept = assembled.extrasKept;
      const companionsKept = assembled.companionsKept;
      ls1IncludedCompanions = companionEntries.slice(0, companionsKept).map((e, k) => ({
        refIndex: ls1CompositionLeadRefs + validatedCutoutRefs.length + 1 + k,
        slotLabel: LS1_COMPANION_SLOT_LABEL[e.slotId] ?? e.slotId,
        code: e.code,
        productId: e.productId,
        placement: e.placement,
        title: e.title,
        colour: e.colour,
      }));

      console.info(
        `ls1 companions for ${salesCode}: ${companionsOrdered.length} resolved URLs, ${companionsKept} kept after Kie cap`,
      );
    }
  } else if (slot === "ls2") {
    if (small) {
      refs = assembleKieImageRefs({ hero: validatedCutoutRefs, extras: extraImgs }).refs;
    } else {
      refs = assembleKieImageRefs({
        lead: [ls1Url!],
        hero: validatedCutoutRefs,
        extras: extraImgs,
      }).refs;
    }
  } else {
    refs = assembleKieImageRefs({ hero: validatedCutoutRefs, extras: extraImgs }).refs;
  }

  let templateVars: Record<string, string> = {
    ...buildKieTemplateVars(pd, extras, akeneoInfo),
    pipeline_aspect_ratio: aspectRatio,
  };
  if (slot === "ls1") {
    if (small) {
      templateVars = {
        ...templateVars,
        ...buildLs1SmallHeroRefVars(validatedCutoutRefs.length, ls1CompositionLeadRefs),
      };
    } else {
      templateVars = {
        ...templateVars,
        ...buildLs1RefIndexVars(
          validatedCutoutRefs.length,
          assembledExtrasKept,
          ls1CompositionLeadRefs,
          ls1IncludedCompanions,
        ),
      };
    }
  } else if (slot === "ls2" && !small) {
    // Tell KIE which reference images are both views of the same hero (LS1 result is image 1)
    templateVars = {
      ...templateVars,
      ...buildLs2HeroRefVar(validatedCutoutRefs.length),
    };
  }

  prompt = applyKieTemplate(kieTemplates[tmplKey], templateVars);

  let taskId: string;
  try {
    taskId = await createTask(prompt, refs, aspectRatio, resolution);
  } catch (err) {
    throw new Error(`kie.ai submission failed for ${slot} (${salesCode}): ${err}`);
  }

  console.info(`Submitted ${slot} for ${salesCode} → taskId=${taskId}`);
  /** Carried through branch 0 → MergeResults so MarkComplete aligns UI with Kie LS1 refs (after caps). */
  const ls1Meta =
    slot === "ls1"
      ? { ls1IncludedCompanions: ls1IncludedCompanions satisfies Ls1IncludedCompanion[] }
      : {};
  return { ...event, salesCode, taskId, ...ls1Meta };
}
