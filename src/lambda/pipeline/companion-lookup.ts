/**
 * Dynamic companion product lookup.
 * Queries DynamoDB for companion products by family + job sync, then selects
 * deterministically: same range+brand → same range → same brand → any candidate
 * (stable productId sort).
 *
 * `COMPANION_MAX_SLOTS` caps how many companions apply (default **3**: mirror, WC unit,
 * toilet in slot order). Set `all` or `6` for every slot including tall storage ×2 + seat.
 *
 * There are **no CDN fallbacks** — if a slot has no Dynamo match for this job, it is omitted.
 */
import { DynamoDBClient, QueryCommand } from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";

const CDN_BASE = "https://files.roxorgroup.com";
const PRODUCTS_TABLE = process.env.DYNAMO_PRODUCTS_TABLE ?? "lifestyle_generation_products";
const dynamo = new DynamoDBClient({ region: process.env.AWS_REGION ?? "eu-west-2" });

type CompanionSlot = {
  id: string;
  family: string;
  placement: string;
};

export type ResolvedCompanion = {
  slotId: string;
  url: string;
  placement: string;
  code: string; // sales code (without Akeneo suffix) — used for CDN and KIE-AI
  productId: string; // full DynamoDB productId (may have Akeneo suffix e.g. BFDT1417-A)
  /** From Dynamo — drives LS1 verbal description alongside cutout ref */
  title?: string;
  colour?: string;
};

/**
 * Max companions (slot order mirror → WC → toilet → tall ×2 → seat). Default 3.
 * Set `all` or `6` for full list (up to {@link COMPANION_SLOTS}.length).
 */
function companionMaxSlotsEffective(): number {
  const raw = (process.env.COMPANION_MAX_SLOTS ?? "3").trim().toLowerCase();
  if (raw === "all") return COMPANION_SLOTS.length;
  const n = parseInt(raw || "3", 10);
  if (!Number.isFinite(n) || n < 1) return 3;
  return Math.min(n, COMPANION_SLOTS.length);
}

/** Slot order for LS1 refs after hero — only slots with a Dynamo pick are returned. */
export const COMPANION_SLOTS: CompanionSlot[] = [
  {
    id: "mirror",
    family: "mirrors",
    placement:
      "Wall mirror in the scene—typically centred above the hero if the hero has a basin; otherwise on the same wall as the hero or slightly offset. Must match this ref’s frame shape and proportions.",
  },
  {
    id: "wc_unit",
    family: "wc_units",
    placement:
      "WC concealment / cistern furniture unit—visible in the vignette to one side or rear, clearly secondary to the hero; match this ref exactly.",
  },
  {
    id: "toilet",
    family: "toilets",
    placement:
      "Toilet bowl / pan placed believably with the WC unit ref; secondary in frame; match this ref’s bowl shape and height.",
  },
  {
    id: "tall_1",
    family: "bathroom_storage",
    placement:
      "First tall bathroom storage cabinet—placed off-centre or to one side so the hero stays dominant; match this ref’s door style and proportions.",
  },
  {
    id: "tall_2",
    family: "bathroom_storage",
    placement:
      "Second tall bathroom storage unit—distinct from tall (1); keep smaller in frame presence than hero; match this ref exactly.",
  },
  {
    id: "toilet_seat",
    family: "toilet_seats",
    placement:
      "Toilet seat appearance applied to the toilet from the toilet reference; match hinge profile and lid shape.",
  },
];

type ProductRow = {
  productId: string;
  brand: string;
  range: string;
  title?: string;
  colour?: string;
  cutoutUrl?: string;
  aiCutoutUrl?: string;
};

function salesCode(productId: string): string {
  const base = productId.replace(/-[A-Z]$/, "").trim();
  return base.toUpperCase();
}

function toCdnUrl(productId: string): string {
  return `${CDN_BASE}/${salesCode(productId)}_co1.jpg`;
}

function normSegment(s: string | undefined): string {
  return (s ?? "").toLowerCase().trim();
}

/** Random pick within the best available tier: same brand+range → range → brand → any */
function pickRandom(
  candidates: ProductRow[],
  brand: string,
  range: string,
  exclude: Set<string>,
): ProductRow | null {
  const eligible = candidates.filter((p) => !exclude.has(p.productId));
  if (eligible.length === 0) return null;

  const bl = normSegment(brand);
  const rn = normSegment(range);
  const sameBrand = (p: ProductRow) => bl.length > 0 && normSegment(p.brand) === bl;
  const sameRange = (p: ProductRow) => rn.length > 0 && normSegment(p.range) === rn;

  let pool: ProductRow[] = [];
  if (bl.length > 0 && rn.length > 0) pool = eligible.filter((p) => sameBrand(p) && sameRange(p));
  if (pool.length === 0 && rn.length > 0) pool = eligible.filter(sameRange);
  if (pool.length === 0 && bl.length > 0) pool = eligible.filter(sameBrand);
  if (pool.length === 0) pool = eligible;

  return pool[Math.floor(Math.random() * pool.length)] ?? null;
}

export async function lookupDynamicCompanions(
  brand: string,
  range: string,
  jobId: string,
  heroProductId: string,
  heroFamily?: string,
): Promise<ResolvedCompanion[]> {
  if (!jobId) {
    console.info("companion-lookup: no jobId → no companions");
    return [];
  }

  const uniqueFamilies = [...new Set(COMPANION_SLOTS.map((s) => s.family))];
  const familyMap = new Map<string, ProductRow[]>();
  const heroCode = heroProductId.toUpperCase();

  // Fetch candidates for each unique family in parallel
  await Promise.all(
    uniqueFamilies.map(async (family) => {
      const rows: ProductRow[] = [];
      let lastKey: Record<string, unknown> | undefined;
      do {
        const res = await dynamo.send(new QueryCommand({
          TableName: PRODUCTS_TABLE,
          KeyConditionExpression: "jobId = :jid",
          FilterExpression: "#fam = :fam AND hasCutout = :t",
          ExpressionAttributeNames: { "#fam": "family", "#br": "brand", "#rn": "range", "#ttl": "title" },
          ExpressionAttributeValues: marshall({ ":jid": jobId, ":fam": family, ":t": true }),
          ProjectionExpression: "productId, #br, #rn, #ttl, colour, cutoutUrl, aiCutoutUrl",
          Limit: 500,
          ...(lastKey ? { ExclusiveStartKey: marshall(lastKey) } : {}),
        }));
        for (const item of (res.Items ?? []).map((i) => unmarshall(i) as ProductRow)) {
          if (item.productId.toUpperCase() !== heroCode) rows.push(item);
        }
        lastKey = res.LastEvaluatedKey ? unmarshall(res.LastEvaluatedKey) : undefined;
      } while (lastKey);
      familyMap.set(family, rows);
    }),
  );

  const maxSlots = companionMaxSlotsEffective();
  const slotsToFill = COMPANION_SLOTS.slice(0, maxSlots);

  const usedProductIds = new Set<string>();
  const result: ResolvedCompanion[] = [];

  const heroFamilyNorm = normSegment(heroFamily);

  for (const slot of slotsToFill) {
    // Skip toilet companion unless the hero product is itself a toilet
    if (slot.id === "toilet" && heroFamilyNorm !== "toilets") continue;

    const candidates = familyMap.get(slot.family) ?? [];
    const picked = pickRandom(candidates, brand, range, usedProductIds);

    if (picked) {
      usedProductIds.add(picked.productId);
      result.push({
        slotId: slot.id,
        url: picked.aiCutoutUrl ?? picked.cutoutUrl ?? toCdnUrl(picked.productId),
        placement: slot.placement,
        code: salesCode(picked.productId),
        productId: picked.productId,
        title: picked.title?.trim() || undefined,
        colour: picked.colour?.trim() || undefined,
      });
    }
  }

  const familyCounts = uniqueFamilies.map((f) => `${f}:${familyMap.get(f)?.length ?? 0}`).join(", ");
  const summary = result.map((r, i) => `[${i + 1}] ${r.code}`).join(", ");
  console.info(`companion-lookup brand="${brand}" range="${range}" maxSlots=${maxSlots} candidates(${familyCounts}) → ${summary}`);

  return result;
}
