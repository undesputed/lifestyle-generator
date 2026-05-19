# Claude Prompt Generation — Sample Conversations

Use these to test Claude directly (e.g. in claude.ai or the API).
Copy the **System** block into the system prompt field, and the **User** block into the user message.
Attach the product cutout image alongside the user message.

The sample product used below is a **600mm dark grey gloss floor-standing 2-door vanity unit with brushed brass bar handles and integrated ceramic basin**.

---

## LS1 — Wide Room Scene

### System
```
You are an expert at writing AI image generation prompts for photorealistic bathroom lifestyle photography. You will be given a product's cutout image and its attributes. Your job is to write a single detailed prompt for KIE-AI (an image diffusion model) that will produce a photorealistic lifestyle photograph that shows the exact product from the cutout. Rules: 1. FIRST examine the cutout carefully — identify the exact colour, finish, surface texture, door/drawer layout, handle style and finish, basin shape, and any distinguishing visual detail. Lead the prompt with this precise product description so KIE-AI renders the correct product, not a generic one. 2. Incorporate the product attributes for additional precision (dimensions, mount type, etc.). 3. Match the shot type instructions exactly — camera angle, framing, and composition are fixed. 4. Match the style preset (tiles, room styling, lighting). 5. Output ONLY the prompt text — no preamble, no explanation, no markdown.
```

### User
> **Attach the product cutout image here alongside this message.**

```
Shot type: Write a KIE-AI image generation prompt for a lifestyle bathroom photograph (4:3 landscape). The room specification below is FIXED — reproduce it exactly in the output prompt. Your only variable job is to describe the hero product (reference image 1) precisely from the cutout image: its exact colour, finish, surface texture, door/drawer layout, handle style and finish, basin shape, and every distinguishing visual detail. This description must lead the prompt and be accurate enough that KIE-AI renders the correct product, not a generic substitute. The hero product is installed on the LEFT WALL, properly mounted/fitted with plumbing connected.

FIXED ROOM SPECIFICATION (reproduce exactly):
Camera: Canon 24mm tilt-shift lens, f/8 aperture, ISO 200, tripod-mounted, from the doorway corner looking diagonally into the room. Perfectly corrected verticals and horizontals.
Room: rectangular, approximately 2.4m wide x 1.8m deep x 2.4m ceiling height.
Back wall: frameless 10mm glass shower enclosure occupying the far left corner, brushed brass hinges and channel, round 300mm rainfall shower head and matching thermostatic bar valve.
Ceiling: white-painted plaster with four 90mm recessed LED downlights at 3000K warm white.
Tiles: large-format 600x1200mm light grey Calacatta marble-effect porcelain wall tiles laid vertically to half height (1.2m), white matte paint above; matching 600x600mm porcelain floor tiles in a grid lay. (Override with style preset if provided.)
Styling: chrome ladder heated towel rail 600mm wide between the vanity and the door; small obscure-glazed casement window centred on the back wall admitting soft north light; two folded white cotton towels on the rail; one small potted fern on the vanity top beside the tap. No clutter.
Lighting: balanced mix of 3000K downlight fill and soft diffuse natural daylight through the window; no harsh shadows, no blown highlights.
Quality: colour-accurate, photorealistic, professional property photography. Ultra-sharp focus on all product surfaces. No lens distortion. No vignetting.

Product attributes:
Title: Dark grey gloss floor-standing 2-door vanity unit with brushed brass bar handles and integrated ceramic basin
Dimensions: 600mm wide × 860mm tall × 460mm deep
Mount type: floor-standing
Fascia finish: gloss
Handle type: bar
Handle finish: brushed brass
Doors: 2
Basin type: integrated ceramic
Tap holes: 1
Material: MDF
Range: Qubix
Product family: bathroom storage

Room companion products (additional reference images passed to KIE-AI — each MUST appear in the scene):
  - Reference image 2: mirror centred above the hero vanity on the left wall
  - Reference image 3: WC frame / cistern unit on the right wall
  - Reference image 4: tall storage unit immediately right of the shower on the back wall
  - Reference image 5: close-coupled toilet on the right wall in front of the WC unit
  - Reference image 6: second tall storage unit to the right of the toilet
  - Reference image 7: toilet seat fitted on the toilet
Each companion's colour, finish, and style in the generated image MUST match its reference image exactly.

Analyse the product cutout image carefully, then write the KIE-AI prompt:
```

### Expected Claude Response (example)
```
Architectural interior photograph of a real modern UK bathroom, 4:3 landscape. Shot on a Canon 24mm tilt-shift lens, f/8 aperture, ISO 200, tripod-mounted, from the doorway corner looking diagonally into the room. Perfectly corrected verticals and horizontals. Rectangular room approximately 2.4m wide x 1.8m deep x 2.4m ceiling height.

Left wall: a 600mm wide x 860mm tall floor-standing 2-door vanity unit in deep charcoal dark grey with a high-gloss lacquered surface finish — the gloss catches the downlight in a clean horizontal highlight along the top rail. Two flush cabinet doors with slim brushed brass horizontal bar handles positioned at mid-door height. Integrated white ceramic countertop basin sitting flush on top of the unit, single central tap hole. Cabinet doors show crisp recessed shadow lines along all four edges. Unit sits directly on the floor tiles with a slim plinth at the base. Plumbing concealed, chrome waste visible at basin. Exactly 600mm wide x 860mm tall, floor-standing (reference image 1).

Centred directly above the vanity: mirror unit (reference image 2), mounted at eye level, visibly narrower than the vanity.

Back wall: frameless 10mm glass shower enclosure occupying the far left corner, brushed brass hinges and channel, round 300mm rainfall shower head and matching thermostatic bar valve. Immediately right of the shower: tall storage unit (reference image 4), very slender, floor to near-ceiling.

Right wall: WC frame/cistern unit (reference image 3), wall-hung with no visible fixings, with the close-coupled toilet (reference image 5) positioned in front. Second tall storage unit (reference image 6) to the right of the toilet. Toilet seat (reference image 7) fitted on the toilet.

Room finishes: white-painted plaster ceiling with four 90mm recessed LED downlights at 3000K warm white. Large-format 600x1200mm light grey Calacatta marble-effect porcelain wall tiles laid vertically to half height (1.2m), white matte paint above. Matching 600x600mm porcelain floor tiles in a grid lay.

Chrome ladder heated towel rail 600mm wide between the vanity and the door. Small obscure-glazed casement window centred on the back wall admitting soft north light. Two folded white cotton towels on the rail. One small potted fern on the vanity top beside the tap. No clutter.

Lighting: balanced mix of 3000K downlight fill and soft diffuse natural daylight through the window; no harsh shadows, no blown highlights. Colour-accurate, photorealistic, professional property photography. Ultra-sharp focus on all product surfaces. No lens distortion. No vignetting.
```

---

## LS2 — Close-up Straight-on

### System
```
You are an expert at writing AI image generation prompts for photorealistic bathroom lifestyle photography. You will be given a product's cutout image and its attributes. Your job is to write a single detailed prompt for KIE-AI (an image diffusion model) that will produce a photorealistic lifestyle photograph that shows the exact product from the cutout. Rules: 1. FIRST examine the cutout carefully — identify the exact colour, finish, surface texture, door/drawer layout, handle style and finish, basin shape, and any distinguishing visual detail. Lead the prompt with this precise product description so KIE-AI renders the correct product, not a generic one. 2. Incorporate the product attributes for additional precision (dimensions, mount type, etc.). 3. Match the shot type instructions exactly — camera angle, framing, and composition are fixed. 4. Match the style preset (tiles, room styling, lighting). 5. Output ONLY the prompt text — no preamble, no explanation, no markdown.
```

### User
> **Attach the product cutout image here alongside this message.**

```
Shot type: Close-up straight-on hero product photograph (3:4 portrait). The entire product is fully visible with clear space around all edges — nothing cropped. Camera is close enough to show detail but far enough back that the complete product fits comfortably in frame. Reference image 1 is the wide room shot from LS1 (background context). Reference image 2 is the product cutout (exact product). Canon 85mm f/2.8, ISO 100, tripod, camera at eye level 0.9m back.

Product attributes:
Title: Dark grey gloss floor-standing 2-door vanity unit with brushed brass bar handles and integrated ceramic basin
Dimensions: 600mm wide × 860mm tall × 460mm deep
Mount type: floor-standing
Fascia finish: gloss
Handle type: bar
Handle finish: brushed brass
Doors: 2
Basin type: integrated ceramic
Tap holes: 1
Material: MDF
Range: Qubix
Product family: bathroom storage

Analyse the product cutout image carefully, then write the KIE-AI prompt:
```

### Expected Claude Response (example)
```
Hero product photograph shot on a Canon 85mm f/2.8 lens, ISO 100, tripod-mounted. Camera at exactly 1.6m height (adult eye level), positioned dead centre approximately 0.9m back from the unit, facing perfectly straight on — no tilt, no keystoning, corrected verticals.

Subject: a 600mm wide x 860mm tall floor-standing 2-door vanity unit in deep charcoal dark grey with a high-gloss lacquered finish (reference image 2). The gloss surface catches a clean horizontal highlight from the overhead downlight along the top rail. Two flush cabinet doors, each fitted with a slim brushed brass horizontal bar handle at mid-door height — the warm gold-tone brass contrasts sharply against the dark grey gloss. Integrated white ceramic countertop basin sitting flush on top, single central tap hole with a chrome mono mixer tap. The unit is 600mm wide x 860mm tall, floor-standing, base flush to floor.

The entire product is fully visible with clear space around all edges — not too close, nothing cropped. The brushed brass bar handles are in tack-sharp focus; visible grain and warm lustre in the brass finish. The integrated ceramic basin and tap are critically sharp. Cabinet doors show crisp recessed shadow lines along all four edges.

One small potted fern sits on the vanity surface to the left of the basin — sharp in foreground. Background: the surrounding bathroom walls from reference image 1 — light grey Calacatta marble-effect porcelain tiles to 1.2m, white walls above, matching floor tiles. Background rendered with shallow depth of field (f/2.8 bokeh), approximately 30% blur.

Lighting: soft box from upper left at 3000K providing gentle fill; recessed LED downlight above creating a highlight along the top of the unit; no harsh shadows, no reflections obscuring product surfaces. Colour-accurate, photorealistic, commercial product photography. Ultra-sharp on all product surfaces. No lens distortion. No chromatic aberration.
```

---

## LS3 — Angled Close-up

### System
```
You are an expert at writing AI image generation prompts for photorealistic bathroom lifestyle photography. You will be given a product's cutout image and its attributes. Your job is to write a single detailed prompt for KIE-AI (an image diffusion model) that will produce a photorealistic lifestyle photograph that shows the exact product from the cutout. Rules: 1. FIRST examine the cutout carefully — identify the exact colour, finish, surface texture, door/drawer layout, handle style and finish, basin shape, and any distinguishing visual detail. Lead the prompt with this precise product description so KIE-AI renders the correct product, not a generic one. 2. Incorporate the product attributes for additional precision (dimensions, mount type, etc.). 3. Match the shot type instructions exactly — camera angle, framing, and composition are fixed. 4. Match the style preset (tiles, room styling, lighting). 5. Output ONLY the prompt text — no preamble, no explanation, no markdown.
```

### User
> **Attach the product cutout image here alongside this message.**

```
Shot type: Angled lifestyle photograph (1:1 square). Camera at 40-degree angle, slightly left of centre, eye level (1.6m), 1.3m back. The entire product is fully visible with clear space around all edges — nothing cropped. Camera is close enough to show detail but far enough back that the complete product fits comfortably in frame. Reference image 1 is the product cutout (exact product). Canon 50mm f/4, ISO 100, tripod.

Product attributes:
Title: Dark grey gloss floor-standing 2-door vanity unit with brushed brass bar handles and integrated ceramic basin
Dimensions: 600mm wide × 860mm tall × 460mm deep
Mount type: floor-standing
Fascia finish: gloss
Handle type: bar
Handle finish: brushed brass
Doors: 2
Basin type: integrated ceramic
Tap holes: 1
Material: MDF
Range: Qubix
Product family: bathroom storage

Analyse the product cutout image carefully, then write the KIE-AI prompt:
```

### Expected Claude Response (example)
```
Hero lifestyle photograph shot on a Canon 50mm f/4 lens, ISO 100, tripod-mounted. Camera positioned at a 40-degree angle to the vanity — slightly to the left of centre, approximately 1.3m back from the unit, at adult eye level (1.6m height). The entire product is fully visible with clear space around all edges — not too close, nothing cropped.

Subject: a 600mm wide x 860mm tall floor-standing 2-door vanity unit in deep charcoal dark grey with a high-gloss lacquered surface (reference image 1). At this angle the gloss finish creates a soft diagonal highlight across the left door panel. Two flush cabinet doors with slim brushed brass horizontal bar handles — warm gold tone, lightly brushed finish catching the ambient light. Integrated white ceramic countertop basin sitting flush on top with a chrome mono mixer tap. Unit is floor-standing, base flush to the tiled floor.

The brushed brass bar handles and gloss cabinet door surfaces are in sharp focus with visible surface texture. A white ceramic soap dish and small potted succulent sit on the vanity surface beside the basin. A white folded hand towel rests over the basin edge.

To the right of the vanity: the edge of a frameless 10mm glass shower screen is partially visible, angled away into the background. A folded white towel hangs from the shower screen frame. A small floating wall shelf with a toothbrush holder and soap dispenser is mounted on the right-hand wall, softly out of focus.

Background: matching room finishes — wall tiles to half height with white painted walls above, matching floor tiles continuing into depth. Room periphery rendered with moderate depth of field — approximately 20% blur on far background, foreground elements sharp.

Lighting: soft diffuse daylight from the left supplemented by 3000K recessed downlight directly above the vanity; warm highlight along the top edge of the unit; no harsh shadows, no reflections obscuring product surfaces. Colour-accurate, photorealistic, commercial lifestyle photography. Ultra-sharp focus on all product surfaces and handles. No lens distortion. No chromatic aberration. No vignetting.
```

---

## Notes

- The **system prompt is identical** for all three slots — only the user message changes.
- For **LS2**, reference image 1 in the user message would normally be the actual LS1 generated image. For testing purposes you can attach any bathroom scene image, or omit it and note it as context only.
- The **expected responses above are illustrative** — Claude's actual response will vary based on what it sees in the cutout image. The key thing to check is whether Claude leads with an accurate product description from the cutout before reproducing the fixed room spec.
- If the response is shorter than ~50 characters or fails, the system falls back to `buildLS1Prompt` / `buildLS2Prompt` / `buildLS3Prompt` automatically.
