# Lifestyle Image Generation Prompts

Each slot has two prompts:
- **Claude brief** — built dynamically at runtime by `buildSlotContext(slot, ai)` and sent to Claude, which analyses the product cutout(s) and writes the final KIE-AI prompt
- **Fallback prompt** — hardcoded prompt sent directly to KIE-AI if Claude fails or returns nothing

`{placeholders}` are filled at runtime from Akeneo product data, SSM product data, and style preset overrides.

## How the Claude brief is built (dynamic)

`buildSlotContext(slot, ai)` generates a tailored brief for each product using its live Akeneo attributes.
It assembles a `knownAttrs` sentence from whichever fields are present:

| Akeneo field | Example injected text |
|---|---|
| `mountType` | `mount: wall-hung` |
| `fascia` | `fascia: gloss` |
| `noDoors` / `noDrawers` | `2 doors`, `3 drawers` |
| `handleType` + `handleFinish` | `handles: brushed brass bar` |
| `basinType` + `noTapholes` | `basin: inset (1-hole)` |
| `material` | `material: MDF` |
| `width` × `height` | `810×840mm` |

This sentence is injected into the Claude brief so Claude knows what attributes to confirm from the cutout images.

**Multiple cutout images:** Claude receives up to 3 product images (cutout_1 + cutout_2 + 1 extra, when available) so it can understand the product from multiple angles before writing the prompt.

---

## LS1 — Wide Room Scene (4:3 landscape)

### Claude Brief (`buildSlotContext("ls1", ai)`)

```
Write a KIE-AI image generation prompt for a lifestyle bathroom photograph (4:3 landscape).
The FIXED ROOM SPECIFICATION below must be reproduced exactly in your output.
Your primary task: examine ALL provided reference cutout images of the hero product, then lead the prompt
with a precise description of it — exact colour, finish, surface texture, door/drawer count and layout,
handle style and finish, basin shape, and every distinguishing visual detail.
[knownAttrs — e.g. "The following product attributes are confirmed: mount: wall-hung, fascia: gloss, 2 doors, handles: brushed brass bar, basin: inset (1-hole), 810×840mm."]
This product description must be specific enough that KIE-AI renders THIS exact product, not a generic one.
The hero product sits on the LEFT WALL, correctly mounted and plumbed.

FIXED ROOM SPECIFICATION (reproduce exactly):
Camera: Canon 24mm tilt-shift lens, f/8 aperture, ISO 200, tripod-mounted, from the doorway corner looking diagonally into the room. Perfectly corrected verticals and horizontals.
Room: rectangular, approximately 2.4m wide × 1.8m deep × 2.4m ceiling height.
Back wall: frameless 10mm glass shower enclosure occupying the far left corner, brushed brass hinges and channel, round 300mm rainfall shower head and matching thermostatic bar valve.
Ceiling: white-painted plaster with four 90mm recessed LED downlights at 3000K warm white.
Tiles: large-format 600×1200mm light grey Calacatta marble-effect porcelain wall tiles laid vertically to half height (1.2m), white matte paint above; matching 600×600mm porcelain floor tiles in a grid lay. (Override with style preset if provided.)
Styling: chrome ladder heated towel rail 600mm wide between the vanity and the door; small obscure-glazed casement window centred on the back wall admitting soft north light; two folded white cotton towels on the rail; one small potted fern on the vanity top beside the tap. No clutter.
Lighting: balanced mix of 3000K downlight fill and soft diffuse natural daylight through the window; no harsh shadows, no blown highlights.
Quality: colour-accurate, photorealistic, professional property photography. Ultra-sharp focus on all product surfaces. No lens distortion. No vignetting.
```

**Claude also receives:**
- Up to 3 product cutout images (cutout_1, cutout_2, extra — analysed for multi-angle product description)
- Product attributes (dimensions, mount type, fascia, handles, doors, drawers, basin, material, range)
- Style preset overrides (room style, tile style, extra styling, custom notes) — if set
- Companion product placements (reference image positions for mirror, WC unit, tall storage ×2, toilet, toilet seat)

### Fallback Prompt (`buildLS1Prompt`)

```
{stylePrefix}Architectural interior photograph of a real modern UK bathroom.
Shot on a Canon 24mm tilt-shift lens, f/8 aperture, ISO 200, from the doorway corner looking diagonally into the room. Perfectly corrected verticals and horizontals.
Rectangular room approximately 2.4m wide x 1.8m deep x 2.4m ceiling height.
Use the provided reference product images and place them around the room on different walls, respecting their exact real-world dimensions and proportions.
Left wall: {hero_desc} (reference image 1), exactly {hero_width}mm wide x {hero_height}mm tall, {mountNote}. {materialNote}{rangeNote}
Centred directly above the vanity: {mirror_desc} (reference image 2), {mirror_width}mm wide — visibly narrower than the vanity, mounted at eye level.
Back wall: frameless 10mm glass shower enclosure occupying the far left corner, brushed brass hinges and channel, round 300mm rainfall shower head and matching thermostatic bar valve.
Immediately right of the shower: {tall_desc} (reference image 5), very slender at {tall_width}mm wide x {tall_height}mm tall, floor to near-ceiling.
Right wall: {wc_desc} (reference image 3), {wc_width}mm wide x {wc_height}mm tall, wall-hung with no visible fixings, with the {toilet_desc} (reference image 4) positioned in front.
Room finishes: white-painted plaster ceiling with four 90mm recessed LED downlights at 3000K warm white. {tileDesc}.
Chrome ladder heated towel rail 600mm wide between the vanity and the door.
Small obscure-glazed casement window centred on the back wall, admitting soft north light.
Minimal lifestyle styling: two folded white cotton towels on the rail, one small potted fern on the vanity top beside the tap. No clutter. {extraStyling}
Lighting: balanced mix of 3000K downlight fill and soft diffuse natural daylight through the window; no harsh shadows, no blown highlights.
Colour-accurate, photorealistic, professional property photography. Ultra-sharp focus on all product surfaces. No lens distortion. No vignetting. {customNotes}
```

**Reference images sent to KIE-AI:**
1. Hero product cutout (cutout_1)
2. cutout_2 (if available)
3–4. Extra product images (premium_asset / nuie_web_cutout, if available)
5. Mirror (BALARN1405AH017) — centred above the hero vanity on the left wall
6. WC frame / cistern unit (BFDT1417) — right wall
7. Tall storage unit (BFAC1441) — immediately right of the shower on the back wall
8. Close-coupled toilet (BB23701P2) — right wall in front of the WC unit
9. Second tall storage unit (BFAC1462) — to the right of the toilet
10. Toilet seat (BFCL1499) — fitted on the toilet

---

## LS2 — Close-up Straight-on (3:4 portrait)

### Claude Brief (`buildSlotContext("ls2", ai)`)

Structured 7-section brief. Claude must output a single flowing paragraph in this order:

```
Write a KIE-AI image generation prompt for a close-up straight-on hero product photograph (3:4 portrait).
Reference image 1 = LS1 wide room shot (background context only). Reference image 2+ = product cutouts — examine all carefully.

Write a single flowing paragraph structured in this exact order:

① PRODUCT DESCRIPTION — must be the longest, most detailed part and must lead the prompt. Include:
  - Exact colour and finish (e.g. 'dark grey gloss', 'matt white')
  - Mount type (wall-hung / floor-standing)
  - Door and drawer count (e.g. '2-door', '3-drawer')
  - Handle type, finish, and texture — be specific (e.g. 'brushed brass bar handles, visible grain and warmth in the finish')
  - Basin shape, colour, and tap-hole count
  - Exact dimensions in mm
  - [knownAttrs — confirmed Akeneo attributes injected here]
  Detailed enough that KIE-AI cannot mistake this for any other product.

② CAMERA & FRAMING — reproduce verbatim:
  'Canon 85mm f/2.8, ISO 100, tripod-mounted. Camera dead centre at eye level (1.6m), 0.9m back,
  facing perfectly straight on — no tilt, no keystoning, corrected verticals.
  The entire product is fully visible with clear space around all edges — nothing cropped.'

③ SHARP FOCUS & SURFACE DETAIL — include all of the following:
  - '[handle description] in tack-sharp focus, visible [finish] texture and grain clearly rendered. [Basin] critically sharp.'
  - 'Cabinet doors show crisp shadow lines along their edges.'
  - 'The bottom of the unit sits cleanly on the tiled floor with no gap exaggeration.'

④ STYLING — include both of the following:
  - 'The lower edge of the mirror cabinet above is just visible at the very top of the frame (from the wide scene in reference image 1), softly out of focus.'
  - 'One small potted fern on the vanity surface to the left of the basin, sharp in foreground.'

⑤ BACKGROUND — reproduce verbatim:
  'Background: room from reference image 1 — light grey Calacatta marble-effect porcelain tiles to 1.2m height,
  white painted walls above, matching floor tiles, rendered at approximately 30% blur (f/2.8 bokeh).'

⑥ LIGHTING — reproduce verbatim:
  'Soft box from upper left at 3000K providing gentle fill; recessed LED downlight above creating a highlight
  along the top of the unit; no harsh shadows, no reflections obscuring product surfaces.'

⑦ QUALITY — reproduce verbatim:
  'Colour-accurate, photorealistic, commercial product photography.
  Ultra-sharp on all product surfaces. No lens distortion. No chromatic aberration.'
```

### Fallback Prompt (`buildLS2Prompt`)

```
Hero product photograph shot on a Canon 85mm f/2.8 lens, ISO 100, tripod-mounted.
Camera at exactly 1.6m height (adult eye level), positioned dead centre, approximately 0.9m back from the unit, facing perfectly straight on — no tilt, no keystoning, corrected verticals.
Subject: {hero_desc} (reference image 2).
The complete unit is {hero_width}mm wide x {hero_height}mm tall, {mountNote}.
The entire product is fully visible with clear space around all edges — not too close, nothing cropped.
{handleDetail}
{basinDetail}
Cabinet doors show crisp shadow lines along their edges.
The bottom of the unit sits cleanly on the tiled floor with no gap exaggeration.
The lower edge of {mirror_desc} (reference image 2) is just visible at the very top of the frame, softly out of focus.
One small potted fern sits on the vanity surface to the left of the basin — sharp in foreground. {extraStyling}
Background: the surrounding bathroom walls from reference image 1 — light grey Calacatta marble-effect porcelain tiles to 1.2m, white walls above, matching floor tiles. Background rendered with shallow depth of field (f/2.8 bokeh), approximately 30% blur.
Lighting: soft box from upper left at 3000K providing gentle fill; recessed LED downlight above creating a highlight along the top of the unit; no harsh shadows, no reflections obscuring product surfaces.
Colour-accurate, photorealistic, commercial product photography. Ultra-sharp on all product surfaces. No lens distortion. No chromatic aberration. {customNotes}
```

**Reference images sent to KIE-AI:**
1. LS1 result image (wide room shot — background context)
2. Hero product cutout (cutout_1)
3. cutout_2 (if available)
4. Extra product images (if available)

---

## LS3 — Angled Close-up (1:1 square)

### Claude Brief (`buildSlotContext("ls3", ai)`)

Structured 7-section brief. Claude must output a single flowing paragraph in this order:

```
Write a KIE-AI image generation prompt for an angled lifestyle bathroom photograph (1:1 square).
Reference image 1+ = product cutouts — examine all carefully.

Write a single flowing paragraph structured in this exact order:

① PRODUCT DESCRIPTION — must be the longest, most detailed part and must lead the prompt. Include:
  - Exact colour and finish
  - Mount type (wall-hung / floor-standing)
  - Door and drawer count
  - Handle type, finish, and texture — be specific (e.g. 'brushed brass bar handles with visible grain in the finish')
  - Exact dimensions in mm
  - [knownAttrs — confirmed Akeneo attributes injected here]
  Detailed enough that KIE-AI cannot mistake this for any other product.

② CAMERA & FRAMING — reproduce verbatim:
  'Canon 50mm f/4, ISO 100, tripod-mounted. Camera at 40-degree angle slightly left of centre,
  eye level (1.6m), 1.3m back. The entire product is fully visible with clear space around all edges — nothing cropped.'

③ SHARP FOCUS CALLOUT — name handles and door surfaces as sharp-focus elements:
  '[handle description] and cabinet door surfaces in sharp focus, visible [material/finish] texture and grain clearly rendered.'

④ ACCESSORIES — include all of the following:
  - Matching mirror cabinet directly above the vanity, centred and fully in frame, sharp
  - White ceramic soap dish and small potted succulent on the vanity surface beside the basin
  - White folded hand towel draped over the basin edge
  - A folded white towel hanging from the shower screen frame to the right
  - A small floating wall shelf on the right-hand wall with a toothbrush holder and soap dispenser, softly out of focus

⑤ BACKGROUND — reproduce verbatim:
  'Matching room finishes — wall tiles to half height, white painted walls above, floor tiles continuing into depth.
  Room periphery at approximately 20% blur on far background, foreground sharp.
  Edge of frameless glass shower screen partially visible to the right, angled away.'

⑥ LIGHTING — reproduce verbatim:
  'Soft diffuse daylight from the left supplemented by 3000K recessed downlight directly above the vanity;
  warm highlight along the top edge of the unit; no harsh shadows, no reflections obscuring product surfaces.'

⑦ QUALITY — reproduce verbatim:
  'Colour-accurate, photorealistic, commercial lifestyle photography.
  Ultra-sharp focus on all product surfaces and handles. No lens distortion. No chromatic aberration. No vignetting.'
```

### Fallback Prompt (`buildLS3Prompt`)

```
Hero lifestyle photograph shot on a Canon 50mm f/4 lens, ISO 100, tripod-mounted.
Camera positioned at a 40-degree angle to the vanity — slightly to the left of centre, approximately 1.3m back from the unit, at adult eye level (1.6m height).
The entire product is fully visible with clear space around all edges — not too close, nothing cropped.
Subject: {hero_desc} (reference image 1), {hero_width}mm wide x {hero_height}mm tall, {mountNote}.
Directly above: {mirror_desc} (reference image 2), {mirror_width}mm wide, centred above the vanity, mounted at eye level — sharp and fully in frame.
{handleSurfaceNote} are in sharp focus; visible material texture on cabinet doors.
A white ceramic soap dish and small potted succulent sit on the vanity surface beside the basin.
A white folded hand towel rests over the basin edge.
To the right of the vanity: the edge of a frameless 10mm glass shower screen is partially visible, angled away into the background. A folded white towel hangs from the shower screen frame.
A small floating wall shelf with a toothbrush holder and soap dispenser is mounted on the right-hand wall, softly out of focus.
Background: matching room finishes — wall tiles to half height with white painted walls above, matching floor tiles continuing into depth. Room periphery rendered with moderate depth of field — approximately 20% blur on far background, foreground elements sharp. {extraStyling}
Lighting: soft diffuse daylight from the left supplemented by 3000K recessed downlight directly above the vanity; warm highlight along the top edge of the unit; no harsh shadows, no reflections obscuring product surfaces.
Colour-accurate, photorealistic, commercial lifestyle photography. Ultra-sharp focus on all product surfaces and handles. No lens distortion. No chromatic aberration. No vignetting. {customNotes}
```

**Reference images sent to KIE-AI:**
1. Hero product cutout (cutout_1)
2. cutout_2 (if available)
3. Extra product images (if available)

---

## Small Products (accessories, taps, toilet_seats, pumps_mascerators)

Small product families use a different approach per slot.

### LS1 Small — Wide Room, Product Prominent (4:3 landscape)

**Claude Brief:**
```
Write a KIE-AI image generation prompt for a wide lifestyle bathroom photograph (4:3 landscape) featuring a small bathroom product.
[knownAttrs]
Examine ALL cutout images. Lead the prompt with a precise product description: exact colour, finish, surface texture, shape, and distinguishing details.
The product is installed in its natural position in the room (e.g. tap on basin, toilet seat on toilet, accessory mounted on wall).
Camera positioned so the hero product is the most prominent and sharpest element in the frame.
Full bathroom visible: coordinating sanitaryware, accessories, folded towels, soft ambient lighting.
Canon 35mm f/2.8, ISO 200, natural + warm ambient lighting. No people. Colour-accurate, photorealistic.
```

**Fallback Prompt:**
```
Architectural interior photograph of a real modern UK bathroom, 4:3 landscape.
Shot on a Canon 35mm f/2.8 lens, ISO 200, from the doorway corner looking diagonally into the room.
Subject: {heroDesc} (reference image 1). {sizeNote}{materialNote}
The product is installed in its natural position in the room and is the most prominent, sharpest element in the frame.
Full bathroom visible: coordinating sanitaryware, accessories, folded towels, soft ambient lighting.
Camera positioned to give a clear, unobstructed view of the hero product.
No people. Colour-accurate, photorealistic, professional property photography.
Ultra-sharp focus on the hero product. {extraStyling}{customNotes}
```

**Reference images sent to KIE-AI:** Hero product cutout(s) only (no companions).

---

### LS2 Small — Close-up In Use (3:4 portrait)

**Claude Brief:**
```
Write a KIE-AI image generation prompt for a close-up lifestyle photograph (3:4 portrait) showing a small bathroom product installed and in use.
[knownAttrs]
Examine ALL cutout images. Lead the prompt with a precise product description: exact colour, finish, surface texture, shape, and distinguishing details.
The entire product is fully visible — nothing cropped, clear space on all edges.
Background bathroom rendered at ~40% blur. Canon 85mm f/2.8, ISO 100, tripod.
No people. Colour-accurate, photorealistic, commercial lifestyle photography.
```

**Fallback Prompt:**
```
Photorealistic lifestyle bathroom photograph, 3:4 portrait format.
Shot on a Canon 85mm f/2.8 lens, ISO 100, tripod-mounted.
Subject: {heroDesc} (reference image 1). {sizeNote}{materialNote}
The product is shown installed and in use in its natural bathroom context.
The entire product is fully visible with clear space around all edges — not too close, nothing cropped.
The product is razor-sharp and is the clear hero of the image.
Surrounding bathroom environment provides natural context but is rendered with shallow depth of field (approximately 40% blur) so it does not distract from the product.
No people. Soft diffuse daylight from the left, warm ambient downlight; no harsh shadows.
Colour-accurate, photorealistic, commercial lifestyle photography.
Ultra-sharp focus on all product surfaces and details. {extraStyling}{customNotes}
```

---

### LS3 Small — Angled In Use (1:1 square)

**Claude Brief:**
```
Write a KIE-AI image generation prompt for a lifestyle photograph (1:1 square) showing a small bathroom product installed and in use at a slight angle.
[knownAttrs]
Examine ALL cutout images. Lead the prompt with a precise product description: exact colour, finish, surface texture, shape, and distinguishing details.
The entire product is fully visible — nothing cropped. Surrounding context minimal and softly blurred.
Canon 50mm f/4, ISO 100, soft natural lighting. No people. Colour-accurate, photorealistic.
```

**Fallback Prompt:**
```
Photorealistic lifestyle bathroom photograph, 1:1 square format.
Shot on a Canon 50mm f/2.8 lens, ISO 100, tripod-mounted.
Subject: {heroDesc} (reference image 1). {sizeNote}{materialNote}
The product is shown installed and in use in its natural bathroom context.
The entire product is fully visible with clear space around all edges — not too close, nothing cropped.
The product is razor-sharp and is the clear hero of the image.
Surrounding bathroom environment provides natural context but is rendered with shallow depth of field (approximately 40% blur) so it does not distract from the product.
No people. Soft diffuse daylight from the left, warm ambient downlight; no harsh shadows.
Colour-accurate, photorealistic, commercial lifestyle photography.
Ultra-sharp focus on all product surfaces and details. {extraStyling}{customNotes}
```

---

## Placeholder Reference

| Placeholder | Source | Description |
|---|---|---|
| `{hero_desc}` | SSM / Akeneo | Product description (colour, finish, mount, handles, basin) |
| `{hero_width}` | SSM / Akeneo | Hero product width in mm |
| `{hero_height}` | SSM / Akeneo | Hero product height in mm |
| `{mirror_desc}` | SSM | Mirror description |
| `{mirror_width}` | SSM | Mirror width in mm |
| `{tall_desc}` | SSM | Tall storage unit description |
| `{tall_width}` | SSM | Tall storage unit width in mm |
| `{tall_height}` | SSM | Tall storage unit height in mm |
| `{wc_desc}` | SSM | WC frame/cistern unit description |
| `{wc_width}` | SSM | WC unit width in mm |
| `{wc_height}` | SSM | WC unit height in mm |
| `{toilet_desc}` | SSM | Toilet description |
| `{mountNote}` | Akeneo | "wall-hung with no visible fixings" / "floor-standing on plinth" |
| `{materialNote}` | Akeneo | Vanity cabinet material (if available) |
| `{rangeNote}` | Akeneo | Product range name (if available) |
| `{handleDetail}` | Akeneo | Handle type and finish description |
| `{basinDetail}` | Akeneo | Basin type description |
| `{handleSurfaceNote}` | Akeneo | Handle and door surface description |
| `{tileDesc}` | Style preset / default | Tile specification |
| `{stylePrefix}` | Style preset | Room style prefix (if set) |
| `{extraStyling}` | Style preset | Extra styling notes |
| `{customNotes}` | Style preset | Custom notes appended at end |
| `[knownAttrs]` | Akeneo (dynamic) | Product attribute sentence injected into Claude brief at runtime |
