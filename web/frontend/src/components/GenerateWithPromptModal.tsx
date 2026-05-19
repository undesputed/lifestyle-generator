import { useState, useEffect } from "react";
import { api } from "../api/client";

interface SlotFields {
  roomStyle: string;
  tileStyle: string;
  extraStyling: string;
  customNotes: string;
}

export interface PerSlotExtras {
  ls1?: Partial<SlotFields>;
  ls2?: Partial<SlotFields>;
  ls3?: Partial<SlotFields>;
}

interface Props {
  /** Shown under title (single product: stock code or model id; batch: summary line). */
  codeLabel: string;
  /** Slots already present in Akeneo — locked here (does not use AI pipeline outputs). */
  existingLs1?: boolean;
  existingLs2?: boolean;
  existingLs3?: boolean;
  onConfirm: (extras: PerSlotExtras, resolution: string, slots: string[]) => void;
  onCancel: () => void;
}

interface PresetData {
  ls1_roomStyle: string;
  ls1_tileStyle: string;
  ls1_extraStyling: string;
  ls1_customNotes: string | null;
  ls2_extraStyling: string;
  ls2_customNotes: string | null;
  ls3_extraStyling: string;
  ls3_customNotes: string | null;
  description: string;
  name: string;
}

interface SettingsData {
  activeStyle: string;
  presets: Record<string, PresetData>;
  overrides: unknown;
}

const RESOLUTIONS = ["1K", "2K", "4K"];
type SlotKey = "ls1" | "ls2" | "ls3";

const SLOT_LABELS: Record<SlotKey, string> = {
  ls1: "LS1 — Wide room scene",
  ls2: "LS2 — Straight hero (same pixel size)",
  ls3: "LS3 — Angled (same pixel size)",
};

function extrasFromPreset(preset: PresetData, slot: SlotKey): Partial<SlotFields> {
  if (slot === "ls1") {
    return {
      roomStyle: preset.ls1_roomStyle,
      tileStyle: preset.ls1_tileStyle,
      extraStyling: preset.ls1_extraStyling,
      customNotes: preset.ls1_customNotes ?? "",
    };
  }
  if (slot === "ls2") {
    return {
      extraStyling: preset.ls2_extraStyling,
      customNotes: preset.ls2_customNotes ?? "",
    };
  }
  return {
    extraStyling: preset.ls3_extraStyling,
    customNotes: preset.ls3_customNotes ?? "",
  };
}

export function GenerateWithPromptModal({
  codeLabel,
  existingLs1 = false,
  existingLs2 = false,
  existingLs3 = false,
  onConfirm,
  onCancel,
}: Props) {
  const [activeStyle, setActiveStyle] = useState("modern");
  const [presets, setPresets] = useState<Record<string, PresetData>>({});
  const [slotStyle, setSlotStyle] = useState<Record<SlotKey, string>>({
    ls1: "modern", ls2: "modern", ls3: "modern",
  });
  const [customNotes, setCustomNotes] = useState<Record<SlotKey, string>>({
    ls1: "", ls2: "", ls3: "",
  });
  const [resolution, setResolution] = useState("2K");
  const [activeSlot, setActiveSlot] = useState<SlotKey>("ls1");
  const [loading, setLoading] = useState(true);

  // Only non-existing slots can be selected; existing slots are locked
  const [selectedSlots, setSelectedSlots] = useState<Set<SlotKey>>(() => {
    const defaults = new Set<SlotKey>();
    if (!existingLs1) defaults.add("ls1");
    if (!existingLs2) defaults.add("ls2");
    if (!existingLs3) defaults.add("ls3");
    return defaults;
  });

  useEffect(() => {
    api.get("/settings/prompts")
      .then((data: SettingsData) => {
        setActiveStyle(data.activeStyle);
        setPresets(data.presets);
        setSlotStyle({ ls1: data.activeStyle, ls2: data.activeStyle, ls3: data.activeStyle });
      })
      .catch(() => { /* use defaults */ })
      .finally(() => setLoading(false));
  }, []);

  function toggleSlot(slot: SlotKey) {
    // Locked slots cannot be toggled
    if (slot === "ls1" && existingLs1) return;
    if (slot === "ls2" && existingLs2) return;
    if (slot === "ls3" && existingLs3) return;
    setSelectedSlots((prev) => {
      const next = new Set(prev);
      if (next.has(slot)) {
        // Don't allow deselecting the last slot
        if (next.size === 1) return prev;
        next.delete(slot);
      } else {
        next.add(slot);
        // LS2 requires LS1 — if LS2 is selected and LS1 is not locked and not yet selected, auto-add LS1
        if (slot === "ls2" && !existingLs1 && !next.has("ls1")) {
          next.add("ls1");
        }
      }
      return next;
    });
  }

  function handleConfirm() {
    const slots = Array.from(selectedSlots);
    // If LS2 is selected and LS1 is not selected but has no existing URL, force-add LS1
    if (slots.includes("ls2") && !existingLs1 && !slots.includes("ls1")) {
      slots.push("ls1");
    }

    const extras: PerSlotExtras = {};
    for (const slot of slots as SlotKey[]) {
      const preset = presets[slotStyle[slot]];
      if (preset) {
        const base = extrasFromPreset(preset, slot);
        const note = customNotes[slot].trim();
        extras[slot] = { ...base, ...(note ? { customNotes: note } : {}) };
      }
    }
    onConfirm(extras, resolution, slots);
  }

  const presetKeys = Object.keys(presets);

  // Warn if LS2 is selected, LS1 is not locked (no existing), and LS1 is not selected
  const ls2NeedsLs1 = selectedSlots.has("ls2") && !existingLs1 && !selectedSlots.has("ls1");

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal-content gen-prompt-modal">
        <h3>Generate Lifestyle Images</h3>
        <p className="gen-prompt-code">{codeLabel}</p>

        {/* Slot selection */}
        <div className="form-group" style={{ marginBottom: 16 }}>
          <label>Slots to generate</label>
          <div className="slot-select-row">
            {(["ls1", "ls2", "ls3"] as SlotKey[]).map((slot) => {
              const locked = slot === "ls1" ? existingLs1 : slot === "ls2" ? existingLs2 : existingLs3;
              const selected = selectedSlots.has(slot);
              return (
                <button
                  key={slot}
                  type="button"
                  className={`slot-select-btn ${locked ? "slot-select-btn-locked" : selected ? "slot-select-btn-active" : ""}`}
                  onClick={() => toggleSlot(slot)}
                  disabled={locked}
                  title={locked ? "Already present in Akeneo — not selectable here" : undefined}
                >
                  <span className="slot-select-check">{locked ? "🔒" : selected ? "✓" : ""}</span>
                  {SLOT_LABELS[slot]}
                  {locked && <span className="slot-select-existing">exists</span>}
                </button>
              );
            })}
          </div>
          {ls2NeedsLs1 && (
            <p style={{ fontSize: "0.78rem", color: "var(--warning)", marginTop: 6 }}>
              LS1 will also be generated because LS2 requires it as a reference.
            </p>
          )}
        </div>

        {/* Resolution */}
        <div className="form-group" style={{ marginBottom: 16 }}>
          <label>Resolution</label>
          <div className="resolution-group">
            {RESOLUTIONS.map((r) => (
              <button
                key={r}
                type="button"
                className={`resolution-btn ${resolution === r ? "resolution-btn-active" : ""}`}
                onClick={() => setResolution(r)}
              >
                {r}
              </button>
            ))}
          </div>
        </div>

        {/* Per-slot prompt customisation — only show for selected slots */}
        <div className="prompt-panel">
          <div className="slot-tabs slot-tabs-compact">
            {(["ls1", "ls2", "ls3"] as SlotKey[]).map((slot) => {
              const differs = slotStyle[slot] !== activeStyle || customNotes[slot].trim();
              const isSelected = selectedSlots.has(slot);
              return (
                <button
                  key={slot}
                  type="button"
                  className={`slot-tab ${activeSlot === slot ? "slot-tab-active" : ""} ${!isSelected ? "slot-tab-disabled" : ""}`}
                  onClick={() => setActiveSlot(slot)}
                  title={!isSelected ? "This slot is not selected" : undefined}
                >
                  {slot.toUpperCase()}
                  {differs && isSelected && <span className="slot-tab-dot" />}
                </button>
              );
            })}
          </div>

          {loading ? (
            <div style={{ textAlign: "center", padding: 16 }}><span className="spinner-small" /></div>
          ) : (
            <div className="slot-form">
              {!selectedSlots.has(activeSlot) ? (
                <p style={{ fontSize: "0.85rem", color: "var(--text-muted)", padding: "8px 0" }}>
                  This slot is not selected and will be skipped.
                </p>
              ) : (
                <>
                  <div className="form-group" style={{ marginBottom: 12 }}>
                    <label>Style</label>
                    <div className="style-chip-row">
                      {presetKeys.map((key) => {
                        const p = presets[key];
                        const isSelected = slotStyle[activeSlot] === key;
                        const isGlobal = key === activeStyle;
                        return (
                          <button
                            key={key}
                            type="button"
                            className={`style-chip ${isSelected ? "style-chip-active" : ""}`}
                            onClick={() => setSlotStyle((s) => ({ ...s, [activeSlot]: key }))}
                            title={p.description}
                          >
                            {p.name}
                            {isGlobal && !isSelected && <span className="style-chip-tag">default</span>}
                            {isSelected && <span className="style-chip-tag selected">✓</span>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>Additional Notes <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>(optional)</span></label>
                    <textarea
                      rows={2}
                      placeholder="Any extra instructions appended to the prompt…"
                      value={customNotes[activeSlot]}
                      onChange={(e) => setCustomNotes((n) => ({ ...n, [activeSlot]: e.target.value }))}
                    />
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        <div className="modal-actions">
          <button className="btn-secondary" onClick={onCancel}>Cancel</button>
          <button className="btn-primary" onClick={handleConfirm} disabled={selectedSlots.size === 0}>
            Generate {`(${Array.from(selectedSlots).map((s) => s.toUpperCase()).join(", ") || "none"})`}
          </button>
        </div>
      </div>
    </div>
  );
}
