/**
 * Manual KIE-AI prompt templates (SSM-editable; placeholders filled at generation time).
 * Claude/Anthropic is not used when building prompts from these templates.
 */
import type { SlotExtras } from "../../types/index.js";

export type KieTemplateSlot = "ls1" | "ls2" | "ls3" | "ls1_small" | "ls2_small" | "ls3_small";

/** Mirrors SSM / pipeline product placeholders (see docs/prompts.md). */
export type KiePromptProductData = {
  hero_desc: string;
  hero_width: number;
  hero_height: number;
  mirror_desc: string;
  mirror_width: number;
  tall_desc: string;
  tall_width: number;
  tall_height: number;
  wc_desc: string;
  wc_width: number;
  wc_height: number;
  toilet_desc: string;
};

export type KiePromptAkeneoInfo = {
  mountType?: string;
  handleType?: string;
  handleFinish?: string;
  basinType?: string;
  material?: string;
  range?: string;
  width?: number;
  height?: number;
  heroDesc: string;
};

export function buildKieTemplateVars(
  pd: KiePromptProductData,
  extras: SlotExtras,
  ai: KiePromptAkeneoInfo,
): Record<string, string> {
  const tileDesc =
    extras.tileStyle ??
    "Large-format 600x1200mm light grey Calacatta marble-effect porcelain wall tiles " +
      "laid vertically to half height (1.2m), white matte paint above. " +
      "Matching 600x600mm porcelain floor tiles in a grid lay";
  const stylePrefix = extras.roomStyle ? `Style: ${extras.roomStyle}. ` : "";
  const extraStyling = extras.extraStyling ? ` ${extras.extraStyling}.` : "";
  const customNotes = extras.customNotes ? ` ${extras.customNotes}` : "";

  const mountLs1 =
    ai.mountType === "wall-hung"
      ? "wall-hung with no visible fixings"
      : ai.mountType === "floor-standing"
        ? "floor-standing on plinth"
        : "flush to the wall";
  const mountLs2 =
    ai.mountType === "wall-hung"
      ? "wall-mounted, clear floor space below"
      : "floor-standing, base flush to floor";
  const mountLs3 =
    ai.mountType === "wall-hung"
      ? "wall-hung, clear floor space below"
      : "floor-standing, complete unit fully visible from plinth to basin rim";

  const materialNote = ai.material ? ` Vanity cabinet material: ${ai.material}.` : "";
  const rangeNote = ai.range ? ` Product range: ${ai.range}.` : "";

  const handleDetail =
    ai.handleType && ai.handleFinish
      ? `The ${ai.handleFinish} ${ai.handleType} handles are in tack-sharp focus; visible grain and texture in the ${ai.handleFinish} finish. `
      : ai.handleType
        ? `The ${ai.handleType} handles are in tack-sharp focus. `
        : "The handles are in tack-sharp focus; visible grain in the finish. ";

  const basinDetail = ai.basinType
    ? `The ${ai.basinType} and tap are critically sharp. `
    : "The basin and tap are critically sharp. ";

  const handleSurfaceNote =
    ai.handleType && ai.handleFinish
      ? `${ai.handleFinish} ${ai.handleType} handles and cabinet door surfaces`
      : "handles and cabinet door surfaces";

  const sizeNote = ai.width && ai.height ? ` ${ai.width}mm wide x ${ai.height}mm tall.` : "";
  const materialNoteSmall = ai.material ? ` Material: ${ai.material}.` : "";

  return {
    hero_desc: pd.hero_desc,
    hero_width: String(pd.hero_width),
    hero_height: String(pd.hero_height),
    mirror_desc: pd.mirror_desc,
    mirror_width: String(pd.mirror_width),
    tall_desc: pd.tall_desc,
    tall_width: String(pd.tall_width),
    tall_height: String(pd.tall_height),
    wc_desc: pd.wc_desc,
    wc_width: String(pd.wc_width),
    wc_height: String(pd.wc_height),
    toilet_desc: pd.toilet_desc,
    style_prefix: stylePrefix,
    tile_desc: tileDesc,
    extra_styling: extraStyling,
    custom_notes: customNotes,
    mount_note_ls1: mountLs1,
    mount_note_ls2: mountLs2,
    mount_note_ls3: mountLs3,
    material_note: materialNote,
    range_note: rangeNote,
    handle_detail: handleDetail,
    basin_detail: basinDetail,
    handle_surface_note: handleSurfaceNote,
    size_note: sizeNote,
    material_note_small: materialNoteSmall,
    hero_desc_ai: ai.heroDesc || "the product",
  };
}

export function applyKieTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => vars[key] ?? "");
}

/** Companions attached to Kie after URL filter + image cap; drives `{companion_ref_guide}`. */
export type Ls1IncludedCompanion = {
  refIndex: number;
  slotLabel: string;
  code: string;
  /** Dynamo product id (often with Akeneo suffix); match Kie companion cutouts if code casing differs */
  productId?: string;
  placement: string;
  title?: string;
  colour?: string;
};

/**
 * LS1 refs: optional benchmark → hero → up to COMPANION_MAX_SLOTS companions → extras.
 */
export function buildLs1RefIndexVars(
  heroCutoutCount: number,
  extraImageCount: number,
  compositionLeadRefs = 0,
  includedCompanions: Ls1IncludedCompanion[] = [],
): Record<string, string> {
  const l = Math.max(0, compositionLeadRefs);
  const h = Math.max(1, heroCutoutCount);
  const firstHeroIdx = l + 1;
  const cCount = includedCompanions.length;

  const hero_refs =
    h <= 1
      ? `reference image ${firstHeroIdx}`
      : `reference images ${firstHeroIdx} and ${firstHeroIdx + 1} (both supplied views of the same hero product)`;

  const extrasStart = l + h + cCount + 1;
  const extras_ref_note =
    extraImageCount > 0
      ? ` Images ${extrasStart}+ are extra hero product shots — finishes and materials only, not a different fixture or SKU.`
      : "";

  const ls1_style_benchmark_note =
    l >= 1
      ? "Image 1 = framing/mood only — do **not** copy its furniture type if it clashes with hero cutouts; hero silhouette always follows later refs. "
      : "";

  const companion_ref_guide =
    includedCompanions.length === 0
      ? "Only hero cutout refs (and any extras) define product geometry — you may invent a generic mirror or pendant only if they stay secondary and do not contradict hero type. "
      : includedCompanions
          .map((x) => {
            const meta = [x.title, x.colour].filter(Boolean).join(" · ");
            const metaBit = meta ? ` **Product copy (match cutout + text):** ${meta}.` : "";
            return (
              `Reference image ${x.refIndex}: **${x.slotLabel}** (SKU ${x.code}).${metaBit} Placement: ${x.placement}` +
              " Reproduce **this** cutout exactly; honour finish/colour cues above. "
            );
          })
          .join("");

  return {
    ls1_style_benchmark_note,
    hero_refs,
    extras_ref_note,
    companion_ref_guide,
  };
}

/**
 * LS2 (non-small): LS1 result is always image 1, hero starts at image 2.
 * If two cutouts were sent, tell KIE both images show the same hero product.
 */
export function buildLs2HeroRefVar(heroCutoutCount: number): Record<string, string> {
  const h = Math.max(1, heroCutoutCount);
  const hero_refs_ls2 =
    h <= 1
      ? "reference image 2"
      : "reference images 2 and 3 (both views of the same hero product — same SKU, different angle)";
  return { hero_refs_ls2 };
}

/** LS1 small: optional leading composition ref shifts hero reference numbers. */
export function buildLs1SmallHeroRefVars(heroCutoutCount: number, compositionLeadRefs = 0): Record<string, string> {
  const l = Math.max(0, compositionLeadRefs);
  const h = Math.max(1, heroCutoutCount);
  const firstHeroIdx = l + 1;
  const hero_refs_small =
    h <= 1
      ? `reference image ${firstHeroIdx}`
      : `reference images ${firstHeroIdx} and ${firstHeroIdx + 1} (both supplied views of the same hero product)`;
  const ls1_style_benchmark_note =
    l >= 1
      ? "Image 1 = framing/mood only (distance, centre weight, warm light). **Do not** copy its furniture type if it conflicts with later hero refs — hero shape always comes from cutout refs, not from image 1. "
      : "";
  return { hero_refs_small, ls1_style_benchmark_note };
}

/** Shipped defaults — same structure as former programmatic prompts, editable via Settings. */
export const DEFAULT_KIE_PROMPT_TEMPLATES: Record<KieTemplateSlot, string> = {
  ls1:
    "{style_prefix}" +
    "{ls1_style_benchmark_note}" +
    "Fixed aspect ratio {pipeline_aspect_ratio}. Photoreal minimalist bathroom catalogue shot. " +
    "Straight-on, eye-level, symmetrical — hero product centred (~40–50mm lens feel); verticals straight, no wide doorway shot. " +
    "**The hero exists only in refs {hero_refs}** — ({hero_desc}; {hero_width}mm × {hero_height}mm; {mount_note_ls1}.{material_note}{range_note}) " +
    "Copy **silhouette and product type from those refs exactly**: same height/width proportion, door count, fluting or flat fronts, handle position, and whether there is **no basin, or a basin/top** — refs are decisive. **Forbidden**: replacing the hero with a different SKU, inventing a vanity with sink/tap where refs show slim tall storage only, swapping for a WC/toilet/unit from another category, merging two products into one. " +
    "If refs show **tall cabinet / column storage**, keep it as slim vertical furniture with **no countertop or tap added** unless visible in refs. If refs show **vanity**, keep bowl/tap/layout consistent with refs. " +
    "After-image-1 benchmarks (see note above): use them only for **camera distance** and calm room mood — **never** transplant the benchmark picture's vanity/basin/layout onto the SKU if it conflicts with {hero_refs}. " +
    "{companion_ref_guide}" +
    "Only the companion SKUs listed above are passed as extra refs — each must appear recognisably in the scene unless physically impossible at this framing. Companion reference images are real SKUs — place them per their lines, **smaller or off-centre** versus the hero. If a **mirror** companion ref exists, its geometry overrides generic round-mirror guesses. " +
    "Optional invented décor where not contradicted: woven pendant lamp; recess niches with generic toiletries; basket with towels — all clearly subordinate. " +
    "Warm matte beige/greige plaster or subtle tile; coordinated light-toned floor.{extras_ref_note} " +
    "Soft shadows, premium lighting.{tile_desc} No people. No watermark.{extra_styling}{custom_notes}",


  ls2:
    "Fixed aspect ratio {pipeline_aspect_ratio} — 3:4 portrait (taller than wide). " +
    "Hero product photograph shot on a Canon 85mm f/2.8 lens, ISO 100, tripod-mounted. " +
    "Camera at exactly 1.6m height (adult eye level), positioned dead centre, " +
    "approximately 1.5m back from the unit, facing perfectly straight on — no tilt, " +
    "no keystoning, corrected verticals. " +
    "Subject: {hero_desc} ({hero_refs_ls2}). " +
    "The complete unit is {hero_width}mm wide x {hero_height}mm tall, {mount_note_ls2}. " +
    "The entire product is fully visible with clear space around all edges — not too close, nothing cropped. " +
    "{handle_detail}" +
    "{basin_detail}" +
    "Cabinet doors show crisp shadow lines along their edges. " +
    "The bottom of the unit sits cleanly on the tiled floor with no gap exaggeration. " +
    "{mirror_desc} sits centred directly above the vanity, fully in frame and completely unclipped — " +
    "at least 50mm of clear wall visible above the mirror top edge; softly out of focus (f/2.8 bokeh). " +
    "One small potted fern sits on the vanity surface to the left of the basin — sharp in foreground.{extra_styling} " +
    "Background: the surrounding bathroom walls from reference image 1 — " +
    "light grey Calacatta marble-effect porcelain tiles to 1.2m, white walls above, " +
    "matching floor tiles. Background rendered with shallow depth of field (f/2.8 bokeh), " +
    "approximately 30% blur. " +
    "Lighting: soft box from upper left at 3000K providing gentle fill; " +
    "recessed LED downlight above creating a highlight along the top of the unit; " +
    "no harsh shadows, no reflections obscuring product surfaces. " +
    "Colour-accurate, photorealistic, commercial product photography. " +
    "Ultra-sharp on all product surfaces. No lens distortion. No chromatic aberration.{custom_notes}",

  ls3:
    "Fixed aspect ratio {pipeline_aspect_ratio} — 1:1 square. " +
    "Hero lifestyle photograph shot on a Canon 50mm f/4 lens, ISO 100, tripod-mounted. " +
    "Camera positioned at a 40-degree angle to the vanity — slightly to the left of centre, " +
    "approximately 1.3m back from the unit, at adult eye level (1.6m height). " +
    "The entire product is fully visible with clear space around all edges — not too close, nothing cropped. " +
    "Subject: {hero_desc} (reference image 1), " +
    "{hero_width}mm wide x {hero_height}mm tall, {mount_note_ls3}. " +
    "Directly above the vanity: {mirror_desc}, " +
    "{mirror_width}mm wide, centred, mounted at eye level — sharp and fully in frame. " +
    "{handle_surface_note} are in sharp focus; visible material texture on cabinet doors. " +
    "A white ceramic soap dish and small potted succulent sit on the vanity surface beside the basin. " +
    "A white folded hand towel rests over the basin edge. " +
    "To the right of the vanity: the edge of a frameless 10mm glass shower screen is partially visible, " +
    "angled away into the background. A folded white towel hangs from the shower screen frame. " +
    "A small floating wall shelf with a toothbrush holder and soap dispenser is mounted " +
    "on the right-hand wall, softly out of focus. " +
    "Background: matching room finishes — wall tiles to half height with white painted walls above, " +
    "matching floor tiles continuing into depth. Room periphery rendered with moderate depth of field " +
    "— approximately 20% blur on far background, foreground elements sharp.{extra_styling} " +
    "Lighting: soft diffuse daylight from the left supplemented by 3000K recessed downlight " +
    "directly above the vanity; warm highlight along the top edge of the unit; " +
    "no harsh shadows, no reflections obscuring product surfaces. " +
    "Colour-accurate, photorealistic, commercial lifestyle photography. " +
    "Ultra-sharp focus on all product surfaces and handles. " +
    "No lens distortion. No chromatic aberration. No vignetting.{custom_notes}",

  ls1_small:
    "{style_prefix}{ls1_style_benchmark_note}" +
    "Fixed aspect ratio {pipeline_aspect_ratio}. Photoreal bathroom lifestyle photograph — small product installed in a complete bathroom scene. " +
    "**Only** {hero_refs_small} define the hero product — copy its exact category, shape and finish from those images; do not substitute a different fixture or add basin/tap unless visible in refs.{size_note}{material_note_small} " +
    "The hero product is installed in its natural position (e.g. tap fitted to basin, toilet seat on pan, accessory wall-mounted) and is the sharpest, most prominent element in the frame. " +
    "Camera frontal, eye-level, hero centred. Full bathroom visible: coordinating sanitaryware, folded towels, soft ambient and natural window light. " +
    "Warm neutral bathroom shell — matching wall and floor tiles, white walls above tile line. " +
    "No people. Colour-accurate, photorealistic, professional property photography. Ultra-sharp focus on the hero product.{extra_styling}{custom_notes}",

  ls2_small:
    "Fixed aspect ratio {pipeline_aspect_ratio} — 3:4 portrait (taller than wide). " +
    "Close-up lifestyle photograph of a small bathroom product installed and in use. " +
    "Shot on a Canon 85mm f/2.8 lens, ISO 100, tripod-mounted. " +
    "Subject: {hero_desc_ai} (reference image 1).{size_note}{material_note_small} " +
    "The product is shown installed in its natural bathroom context. " +
    "The entire product is fully visible with clear space around all edges — not too close, nothing cropped. " +
    "The product is razor-sharp and is the clear hero of the image. " +
    "Surrounding bathroom provides natural context but rendered with shallow depth of field " +
    "(approximately 40% blur) — does not distract from the product. " +
    "No people. Soft diffuse daylight from the left, warm ambient downlight; no harsh shadows. " +
    "Colour-accurate, photorealistic, commercial lifestyle photography. " +
    "Ultra-sharp focus on all product surfaces and details.{extra_styling}{custom_notes}",

  ls3_small:
    "Fixed aspect ratio {pipeline_aspect_ratio} — 1:1 square. " +
    "Angled lifestyle photograph of a small bathroom product installed and in use. " +
    "Shot on a Canon 50mm f/4 lens, ISO 100, tripod-mounted. Camera at a slight angle — not dead-on. " +
    "Subject: {hero_desc_ai} (reference image 1).{size_note}{material_note_small} " +
    "The product is shown installed in its natural bathroom context. " +
    "The entire product is fully visible with clear space around all edges — not too close, nothing cropped. " +
    "The product is razor-sharp and is the clear hero of the image. " +
    "Surrounding bathroom provides natural context but rendered with shallow depth of field " +
    "(approximately 40% blur) — does not distract from the product. " +
    "No people. Soft diffuse daylight from the left, warm ambient downlight; no harsh shadows. " +
    "Colour-accurate, photorealistic, commercial lifestyle photography. " +
    "Ultra-sharp focus on all product surfaces and details.{extra_styling}{custom_notes}",
};

export function mergeKieTemplatesFromSsm(
  raw: unknown,
): Record<KieTemplateSlot, string> {
  const base = { ...DEFAULT_KIE_PROMPT_TEMPLATES };
  if (!raw || typeof raw !== "object") return base;
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(base) as KieTemplateSlot[]) {
    const v = o[k];
    if (typeof v === "string" && v.trim()) base[k] = v;
  }
  return base;
}
