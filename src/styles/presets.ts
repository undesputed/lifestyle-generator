import type { StylePreset, SlotExtras } from "../types/index.js";

export const DEFAULT_STYLE = "modern";

export const STYLE_PRESETS: Record<string, StylePreset> = {
  modern: {
    name: "Modern Minimal",
    description:
      "Clean, contemporary bathroom with a minimalist aesthetic. " +
      "Large-format concrete-effect tiles, matte black accessories, " +
      "and restrained styling create a calm, editorial feel.",
    ls1_roomStyle: "Contemporary minimalist",
    ls1_tileStyle:
      "Large-format 600×1200 mm concrete-effect porcelain in light warm grey, " +
      "seamless thin grout lines, matching floor tiles in running-bond layout",
    ls1_extraStyling:
      "Matte black towel rail with a single neatly folded white towel, " +
      "small potted succulent on the vanity top, no clutter",
    ls1_customNotes: null,
    ls2_extraStyling:
      "Single white ceramic soap dish, clean vanity surface, " +
      "soft shadows from diffused natural light",
    ls2_customNotes: null,
    ls3_extraStyling:
      "Minimalist shelf with one folded towel and a small potted plant, " +
      "matte black accessories throughout",
    ls3_customNotes: null,
  },

  classic: {
    name: "Classic Heritage",
    description:
      "Timeless bathroom with warm marble tones, brass fixtures, " +
      "and traditional detailing. Rich materials and layered styling " +
      "evoke a sense of luxury and permanence.",
    ls1_roomStyle: "Classic heritage",
    ls1_tileStyle:
      "Marble-veined 300×600 mm subway wall tiles in a brick-bond pattern " +
      "with aged brass grout lines, matching 300×300 mm herringbone floor tiles " +
      "in the same marble-effect finish",
    ls1_extraStyling:
      "Brushed brass towel ring with a white waffle-weave towel, " +
      "a small vase of white tulips on the vanity top, " +
      "framed botanical print on the wall",
    ls1_customNotes: null,
    ls2_extraStyling:
      "Brass soap dispenser and matching tumbler on the vanity surface, " +
      "soft warm-toned lighting enhancing the marble finish",
    ls2_customNotes: null,
    ls3_extraStyling:
      "Open shelf with neatly stacked white towels tied with twine, " +
      "small marble trinket tray, brass wall hook with a robe",
    ls3_customNotes: null,
  },

  spa: {
    name: "Spa Retreat",
    description:
      "Biophilic spa-inspired bathroom with warm stone tones, " +
      "lush greenery, and natural textures. Candlelight and " +
      "organic materials create a serene, restorative atmosphere.",
    ls1_roomStyle: "Spa retreat, biophilic",
    ls1_tileStyle:
      "Large-format 600×1200 mm textured stone-look porcelain in warm sand tones, " +
      "seamless grout lines, matching floor tiles in a continuous layout",
    ls1_extraStyling:
      "Large tropical monstera leaf in a terracotta pot beside the vanity, " +
      "woven rattan bath mat, two lit pillar candles on the window ledge, " +
      "rolled linen towels in a wicker basket",
    ls1_customNotes:
      "The overall mood should feel warm, calm, and resort-like — " +
      "similar to a high-end boutique hotel spa",
    ls2_extraStyling:
      "Small bamboo tray on vanity top holding a candle, a stone soap dish, " +
      "and a sprig of eucalyptus — warm amber lighting",
    ls2_customNotes: null,
    ls3_extraStyling:
      "Hanging dried pampas grass in the background, " +
      "linen hand towel draped loosely over the vanity door, " +
      "small wooden stool with a folded towel and a candle",
    ls3_customNotes: null,
  },
};

export function getPreset(name: string): StylePreset {
  return STYLE_PRESETS[name.toLowerCase().trim()] ?? STYLE_PRESETS[DEFAULT_STYLE];
}

export function getExtrasForSlot(preset: StylePreset, slot: string): SlotExtras {
  const s = slot.toLowerCase();
  if (s === "ls1") {
    return {
      roomStyle: preset.ls1_roomStyle,
      tileStyle: preset.ls1_tileStyle,
      extraStyling: preset.ls1_extraStyling,
      customNotes: preset.ls1_customNotes,
    };
  }
  if (s === "ls2") {
    return {
      roomStyle: null,
      tileStyle: null,
      extraStyling: preset.ls2_extraStyling,
      customNotes: preset.ls2_customNotes,
    };
  }
  if (s === "ls3") {
    return {
      roomStyle: null,
      tileStyle: null,
      extraStyling: preset.ls3_extraStyling,
      customNotes: preset.ls3_customNotes,
    };
  }
  return { roomStyle: null, tileStyle: null, extraStyling: null, customNotes: null };
}
