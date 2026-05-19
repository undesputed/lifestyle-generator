import { useState, useEffect } from "react";
import { api, setTokenProvider } from "../api/client";
import { useAuth } from "../context/AuthContext";

interface StylePreset {
  name: string;
  description: string;
  ls1_roomStyle: string;
  ls1_tileStyle: string;
  ls1_extraStyling: string;
  ls1_customNotes: string | null;
  ls2_extraStyling: string;
  ls2_customNotes: string | null;
  ls3_extraStyling: string;
  ls3_customNotes: string | null;
}

interface SlotFields {
  roomStyle: string;
  tileStyle: string;
  extraStyling: string;
  customNotes: string;
}

interface PerSlotOverrides {
  ls1: SlotFields;
  ls2: SlotFields;
  ls3: SlotFields;
}

const EMPTY_SLOT: SlotFields = { roomStyle: "", tileStyle: "", extraStyling: "", customNotes: "" };
const EMPTY_OVERRIDES: PerSlotOverrides = {
  ls1: { ...EMPTY_SLOT },
  ls2: { ...EMPTY_SLOT },
  ls3: { ...EMPTY_SLOT },
};

function normalizeOverrides(raw: unknown): PerSlotOverrides {
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    const isPerSlot = r.ls1 !== undefined || r.ls2 !== undefined || r.ls3 !== undefined;
    if (isPerSlot) {
      return {
        ls1: { ...EMPTY_SLOT, ...(r.ls1 as Partial<SlotFields> ?? {}) },
        ls2: { ...EMPTY_SLOT, ...(r.ls2 as Partial<SlotFields> ?? {}) },
        ls3: { ...EMPTY_SLOT, ...(r.ls3 as Partial<SlotFields> ?? {}) },
      };
    }
    // Legacy flat format — migrate to ls1
    return {
      ls1: {
        roomStyle: (r.roomStyle as string) ?? "",
        tileStyle: (r.tileStyle as string) ?? "",
        extraStyling: (r.extraStyling as string) ?? "",
        customNotes: (r.customNotes as string) ?? "",
      },
      ls2: { ...EMPTY_SLOT },
      ls3: { ...EMPTY_SLOT },
    };
  }
  return { ...EMPTY_OVERRIDES };
}

interface SettingsData {
  activeStyle: string;
  presets: Record<string, StylePreset>;
  overrides: unknown;
  kiePromptTemplates?: KiePromptTemplates;
}

type KieTemplateKey = "ls1" | "ls2" | "ls3" | "ls1_small" | "ls2_small" | "ls3_small";

type KiePromptTemplates = Record<KieTemplateKey, string>;

const EMPTY_KIE_TEMPLATES: KiePromptTemplates = {
  ls1: "",
  ls2: "",
  ls3: "",
  ls1_small: "",
  ls2_small: "",
  ls3_small: "",
};

const KIE_TEMPLATE_LABELS: Record<KieTemplateKey, string> = {
  ls1: "LS1 — Wide room scene (same Kie aspect_ratio as LS2/LS3)",
  ls2: "LS2 — Straight-on hero — uses LS1 as ref — same Kie aspect_ratio as LS1/LS3",
  ls3: "LS3 — Angled lifestyle — same Kie aspect_ratio as LS1/LS2",
  ls1_small: "LS1 small families — same Kie aspect_ratio as other LS",
  ls2_small: "LS2 small families — same Kie aspect_ratio",
  ls3_small: "LS3 small families — same Kie aspect_ratio",
};

type SlotKey = "ls1" | "ls2" | "ls3";

export function SettingsPage() {
  const { getAccessToken, user } = useAuth();
  const [data, setData] = useState<SettingsData | null>(null);
  const [activeStyle, setActiveStyle] = useState("modern");
  const [overrides, setOverrides] = useState<PerSlotOverrides>(EMPTY_OVERRIDES);
  const [kiePromptTemplates, setKiePromptTemplates] = useState<KiePromptTemplates>(EMPTY_KIE_TEMPLATES);
  const [activeSlot, setActiveSlot] = useState<SlotKey>("ls1");
  const [activeKieTab, setActiveKieTab] = useState<KieTemplateKey>("ls1");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const isAdmin = user?.role === "admin";

  useEffect(() => {
    setTokenProvider(getAccessToken);
    api.get("/settings/prompts")
      .then((d: SettingsData) => {
        setData(d);
        setActiveStyle(d.activeStyle);
        setOverrides(normalizeOverrides(d.overrides));
        if (d.kiePromptTemplates && typeof d.kiePromptTemplates === "object") {
          setKiePromptTemplates({ ...EMPTY_KIE_TEMPLATES, ...d.kiePromptTemplates });
        }
      })
      .catch(() => setError("Failed to load settings"))
      .finally(() => setLoading(false));
  }, [getAccessToken]);

  async function handleSave() {
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      const cleanedOverrides: Partial<PerSlotOverrides> = {};
      for (const slot of ["ls1", "ls2", "ls3"] as SlotKey[]) {
        const cleaned: Partial<SlotFields> = {};
        for (const [k, v] of Object.entries(overrides[slot])) {
          if (v.trim()) cleaned[k as keyof SlotFields] = v.trim();
        }
        if (Object.keys(cleaned).length > 0) {
          cleanedOverrides[slot] = cleaned as SlotFields;
        }
      }
      await api.put("/settings/prompts", {
        activeStyle,
        overrides: cleanedOverrides,
        kiePromptTemplates,
      });
      setSuccess("Settings saved.");
      setTimeout(() => setSuccess(""), 3000);
    } catch (e: any) {
      setError(e.message || "Failed to save settings");
    } finally {
      setSaving(false);
    }
  }

  function setSlotField(slot: SlotKey, field: keyof SlotFields, value: string) {
    setOverrides((o) => ({ ...o, [slot]: { ...o[slot], [field]: value } }));
  }

  if (loading) return <div className="page-loading"><div className="spinner" /></div>;

  const activePreset = data?.presets[activeStyle];

  return (
    <div>
      <div className="page-header">
        <h2>Settings</h2>
        {isAdmin && (
          <button className="btn-primary" onClick={handleSave} disabled={saving}>
            {saving ? "Saving…" : "Save Changes"}
          </button>
        )}
      </div>

      {error   && <div className="error-message">{error}</div>}
      {success && <div className="success-message">{success}</div>}

      {/* ── Style Preset ── */}
      <div className="section-title">Active Style Preset</div>
      <div className="preset-grid">
        {data && Object.entries(data.presets).map(([key, preset]) => (
          <div
            key={key}
            className={`preset-card ${activeStyle === key ? "preset-card-active" : ""} ${!isAdmin ? "preset-card-readonly" : ""}`}
            onClick={() => isAdmin && setActiveStyle(key)}
          >
            <div className="preset-card-header">
              <span className="preset-card-name">{preset.name}</span>
              {activeStyle === key && <span className="preset-card-badge">Active</span>}
            </div>
            <p className="preset-card-desc">{preset.description}</p>
          </div>
        ))}
      </div>

      {/* ── Per-slot Prompt Overrides ── */}
      <div className="section-title" style={{ marginTop: 32 }}>Prompt Overrides</div>
      <p className="settings-hint">
        Overrides apply on top of the active preset for every generation. Leave a field blank to use the preset default.
        Per-product overrides (set when clicking Generate) take the highest priority.
      </p>

      {/* Slot tabs */}
      <div className="slot-tabs">
        {(["ls1", "ls2", "ls3"] as SlotKey[]).map((slot) => {
          const hasOverride = Object.values(overrides[slot]).some((v) => v.trim());
          return (
            <button
              key={slot}
              type="button"
              className={`slot-tab ${activeSlot === slot ? "slot-tab-active" : ""}`}
              onClick={() => setActiveSlot(slot)}
            >
              {slot.toUpperCase()}
              {hasOverride && <span className="slot-tab-dot" />}
            </button>
          );
        })}
      </div>

      <div className="settings-form slot-form">
        {activeSlot === "ls1" && (
          <>
            <div className="form-group">
              <label>
                Room Style
                {activePreset && <span className="settings-placeholder-hint">Preset: "{activePreset.ls1_roomStyle}"</span>}
              </label>
              <input
                type="text"
                value={overrides.ls1.roomStyle}
                onChange={(e) => setSlotField("ls1", "roomStyle", e.target.value)}
                placeholder={activePreset?.ls1_roomStyle ?? "e.g. Contemporary minimalist"}
                disabled={!isAdmin}
              />
            </div>
            <div className="form-group">
              <label>
                Tile Description
                {activePreset && <span className="settings-placeholder-hint">Preset default shown as placeholder</span>}
              </label>
              <textarea
                rows={4}
                value={overrides.ls1.tileStyle}
                onChange={(e) => setSlotField("ls1", "tileStyle", e.target.value)}
                placeholder={activePreset?.ls1_tileStyle ?? "Describe the tile style…"}
                disabled={!isAdmin}
              />
            </div>
            <div className="form-group">
              <label>Extra Styling</label>
              <textarea
                rows={3}
                value={overrides.ls1.extraStyling}
                onChange={(e) => setSlotField("ls1", "extraStyling", e.target.value)}
                placeholder={activePreset?.ls1_extraStyling ?? "Towels, plants, accessories…"}
                disabled={!isAdmin}
              />
            </div>
            <div className="form-group">
              <label>Custom Notes</label>
              <textarea
                rows={2}
                value={overrides.ls1.customNotes}
                onChange={(e) => setSlotField("ls1", "customNotes", e.target.value)}
                placeholder={activePreset?.ls1_customNotes ?? "Any additional directives…"}
                disabled={!isAdmin}
              />
            </div>
          </>
        )}

        {activeSlot === "ls2" && (
          <>
            <div className="form-group">
              <label>Extra Styling</label>
              <textarea
                rows={3}
                value={overrides.ls2.extraStyling}
                onChange={(e) => setSlotField("ls2", "extraStyling", e.target.value)}
                placeholder={activePreset?.ls2_extraStyling ?? "Accessories, props…"}
                disabled={!isAdmin}
              />
            </div>
            <div className="form-group">
              <label>Custom Notes</label>
              <textarea
                rows={2}
                value={overrides.ls2.customNotes}
                onChange={(e) => setSlotField("ls2", "customNotes", e.target.value)}
                placeholder={activePreset?.ls2_customNotes ?? "Any additional directives…"}
                disabled={!isAdmin}
              />
            </div>
          </>
        )}

        {activeSlot === "ls3" && (
          <>
            <div className="form-group">
              <label>Extra Styling</label>
              <textarea
                rows={3}
                value={overrides.ls3.extraStyling}
                onChange={(e) => setSlotField("ls3", "extraStyling", e.target.value)}
                placeholder={activePreset?.ls3_extraStyling ?? "Accessories, props…"}
                disabled={!isAdmin}
              />
            </div>
            <div className="form-group">
              <label>Custom Notes</label>
              <textarea
                rows={2}
                value={overrides.ls3.customNotes}
                onChange={(e) => setSlotField("ls3", "customNotes", e.target.value)}
                placeholder={activePreset?.ls3_customNotes ?? "Any additional directives…"}
                disabled={!isAdmin}
              />
            </div>
          </>
        )}

        {!isAdmin && (
          <p className="text-muted" style={{ marginTop: 8 }}>You need admin access to change these settings.</p>
        )}
      </div>

      <div className="section-title" style={{ marginTop: 40 }}>
        KIE-AI prompt templates
      </div>
      <p className="settings-hint">
        These full prompts are sent to KIE-AI for each slot (replacing the former Claude-generated prompts).
        Use placeholders in curly braces — they are filled from Akeneo/SSM at generation time. Leave a tab blank
        to keep the built-in default for that slot (defaults load on save).
      </p>
      <details className="settings-hint" style={{ marginBottom: 16 }}>
        <summary style={{ cursor: "pointer", fontWeight: 500 }}>Placeholder reference</summary>
        <ul style={{ marginTop: 8, lineHeight: 1.5 }}>
          <li><code>{"{hero_desc}"}</code>, <code>{"{hero_width}"}</code>, <code>{"{hero_height}"}</code> — hero vanity from PIM / overrides</li>
          <li><code>{"{mirror_desc}"}</code>, <code>{"{mirror_width}"}</code> — mirror cabinet</li>
          <li><code>{"{tall_desc}"}</code>, <code>{"{tall_width}"}</code>, <code>{"{tall_height}"}</code> — tall unit</li>
          <li><code>{"{wc_desc}"}</code>, <code>{"{wc_width}"}</code>, <code>{"{wc_height}"}</code>, <code>{"{toilet_desc}"}</code> — WC / toilet</li>
          <li><code>{"{style_prefix}"}</code> — optional room style line from preset overrides</li>
          <li><code>{"{tile_desc}"}</code> — tiles (override or default Calacatta description)</li>
          <li><code>{"{extra_styling}"}</code>, <code>{"{custom_notes}"}</code> — from preset / per-generation extras</li>
          <li><code>{"{mount_note_ls1}"}</code>, <code>{"{mount_note_ls2}"}</code>, <code>{"{mount_note_ls3}"}</code> — wall-hung vs floor-standing phrasing</li>
          <li><code>{"{material_note}"}</code>, <code>{"{range_note}"}</code> — PIM material and range</li>
          <li><code>{"{handle_detail}"}</code>, <code>{"{basin_detail}"}</code> — LS2 sharp-focus lines</li>
          <li><code>{"{handle_surface_note}"}</code> — LS3 handle/surface phrase</li>
          <li>Small-product slots: <code>{"{hero_desc_ai}"}</code>, <code>{"{size_note}"}</code>, <code>{"{material_note_small}"}</code> plus <code>{"{extra_styling}"}</code>, <code>{"{custom_notes}"}</code></li>
        </ul>
      </details>

      <div className="slot-tabs">
        {(Object.keys(KIE_TEMPLATE_LABELS) as KieTemplateKey[]).map((key) => (
          <button
            key={key}
            type="button"
            className={`slot-tab ${activeKieTab === key ? "slot-tab-active" : ""}`}
            onClick={() => setActiveKieTab(key)}
          >
            {key.replace(/_/g, " ").toUpperCase()}
          </button>
        ))}
      </div>
      <p className="settings-placeholder-hint" style={{ marginBottom: 8 }}>
        {KIE_TEMPLATE_LABELS[activeKieTab]}
      </p>
      <div className="settings-form">
        <div className="form-group">
          <label>Template text</label>
          <textarea
            rows={16}
            value={kiePromptTemplates[activeKieTab]}
            onChange={(e) =>
              setKiePromptTemplates((t) => ({ ...t, [activeKieTab]: e.target.value }))
            }
            placeholder="Leave empty to use the built-in default after save, or paste a full prompt with {placeholders}"
            disabled={!isAdmin}
            spellCheck={false}
            style={{ fontFamily: "ui-monospace, monospace", fontSize: 13 }}
          />
        </div>
        {!isAdmin && (
          <p className="text-muted" style={{ marginTop: 8 }}>
            You need admin access to edit KIE templates.
          </p>
        )}
      </div>
    </div>
  );
}
