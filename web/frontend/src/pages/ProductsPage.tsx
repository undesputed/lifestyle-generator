import { useState, useEffect, useCallback, useRef } from "react";
import { api, setTokenProvider } from "../api/client";
import { useAuth } from "../context/AuthContext";
import {
  GenerateProgressModal,
  type GenerateProgressCloseDetail,
} from "../components/GenerateProgressModal";
import { GenerateWithPromptModal, type PerSlotExtras } from "../components/GenerateWithPromptModal";

interface ProductVariant {
  variantId: string;
  stockCode?: string;
  brand: string;
  colour: string;
  hasCutout: boolean;
  cutoutUrl?: string;
  excluded?: boolean;
  hasLifestyle1?: boolean;
  hasLifestyle2?: boolean;
  hasLifestyle3?: boolean;
}

interface SkuGenState {
  status?: string;
  hasLifestyle1?: boolean;
  hasLifestyle2?: boolean;
  hasLifestyle3?: boolean;
  ls1ResultUrl?: string;
  ls2ResultUrl?: string;
  ls3ResultUrl?: string;
}

interface Product {
  productId: string;
  stockCode?: string;
  variants?: ProductVariant[];
  skuGenerations?: Record<string, SkuGenState>;
  title: string;
  brand: string;
  family: string;
  range: string;
  colour: string;
  status: "PENDING" | "GENERATING" | "GENERATED" | "FAILED";
  hasCutout: boolean;
  cutoutUrl?: string;
  hasLifestyle1: boolean;
  hasLifestyle2: boolean;
  hasLifestyle3: boolean;
  ls1ResultUrl?: string;
  ls2ResultUrl?: string;
  ls3ResultUrl?: string;
  failureReason?: string;
}

interface ProductsResponse {
  products: Product[];
  nextCursor: string | null;
  jobId: string | null;
  total: number | null;
}

const PAGE_LIMIT = 50;

/** True if the model row, any variant row, or any skuGenerations entry has LS output for `slot`. */
function aggregateSlotFilled(p: Product, slot: 1 | 2 | 3): boolean {
  const urlKey = slot === 1 ? "ls1ResultUrl" : slot === 2 ? "ls2ResultUrl" : "ls3ResultUrl";
  const hasFlag = slot === 1 ? p.hasLifestyle1 : slot === 2 ? p.hasLifestyle2 : p.hasLifestyle3;
  if (hasFlag || (p[urlKey] && String(p[urlKey]).trim())) return true;
  const vFlag =
    slot === 1 ? "hasLifestyle1" : slot === 2 ? "hasLifestyle2" : "hasLifestyle3";
  for (const v of p.variants ?? []) {
    if (v[vFlag as keyof ProductVariant]) return true;
  }
  const sgMap = p.skuGenerations;
  if (!sgMap) return false;
  const sgUrlKey = urlKey as keyof SkuGenState;
  const sgFlagKey =
    slot === 1 ? "hasLifestyle1" : slot === 2 ? "hasLifestyle2" : "hasLifestyle3";
  for (const sg of Object.values(sgMap)) {
    if (!sg) continue;
    if (sg[sgFlagKey]) return true;
    const u = sg[sgUrlKey];
    if (typeof u === "string" && u.trim()) return true;
  }
  return false;
}

type LsSlotFilter = "any" | "has" | "missing";
type RequireLsFilter = { ls1: LsSlotFilter; ls2: LsSlotFilter; ls3: LsSlotFilter };

function lifestyleFilterSummary(ls: RequireLsFilter): string {
  const parts: string[] = [];
  if (ls.ls1 !== "any") parts.push(`LS1 ${ls.ls1 === "has" ? "✓" : "✗"}`);
  if (ls.ls2 !== "any") parts.push(`LS2 ${ls.ls2 === "has" ? "✓" : "✗"}`);
  if (ls.ls3 !== "any") parts.push(`LS3 ${ls.ls3 === "has" ? "✓" : "✗"}`);
  return parts.length ? parts.join(" · ") : "Any slot";
}

type BatchTarget =
  | { type: "selected"; codes: string[] }
  | { type: "missing-lifestyle" }
  | { type: "all-with-cutout" };

export function ProductsPage() {
  const { getAccessToken } = useAuth();
  const [products, setProducts] = useState<Product[]>([]);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [page, setPage] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // Per-row generate state
  /** Parent row GENERATING flag or SKU key `pid::vid` during run */
  const [generating, setGenerating] = useState<Record<string, boolean>>({});
  /** Parent productIds with expanded SKU sub-table */
  const [expandedSku, setExpandedSku] = useState<Set<string>>(new Set());

  function genBusyKey(productId: string, variantId?: string) {
    return variantId && variantId.length > 0 ? `${productId}::${variantId}` : productId;
  }

  function toggleSkuPanel(productId: string) {
    setExpandedSku((prev) => {
      const next = new Set(prev);
      if (next.has(productId)) next.delete(productId); else next.add(productId);
      return next;
    });
  }

  function productHasSelectableCutout(p: Product): boolean {
    if (p.variants?.some((v) => v.hasCutout && !v.excluded)) return true;
    return p.hasCutout;
  }

  const [promptModal, setPromptModal] = useState<{ product: Product; variant?: ProductVariant } | null>(null);
  const [genModal, setGenModal] = useState<{
    productId: string;
    variantId?: string;
    codeLabel: string;
    executionArn: string;
    slots: string[];
  } | null>(null);

  // Multi-select state
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batchTarget, setBatchTarget] = useState<BatchTarget | null>(null);
  const [batchGenerating, setBatchGenerating] = useState(false);
  const [batchResult, setBatchResult] = useState<{ started: number; skipped: number; failed: number } | null>(null);

  // Sync state
  const [syncing, setSyncing] = useState(false);
  const [syncStatus, setSyncStatus] = useState<{ total: number } | null>(null);
  const [syncModal, setSyncModal] = useState(false);
  const [syncBackground, setSyncBackground] = useState(false);
  const [syncElapsed, setSyncElapsed] = useState(0);
  const syncPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const syncTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const syncingRef = useRef(false);

  // Batch progress state
  const [batchProgress, setBatchProgress] = useState<string | null>(null);

  // Lightbox state
  const [lightbox, setLightbox] = useState<{ url: string; label: string } | null>(null);

  // Filter state
  const [filterProductId, setFilterProductId] = useState("");
  const [filterTitle, setFilterTitle] = useState("");
  const [filterBrand, setFilterBrand] = useState("");
  const [filterFamily, setFilterFamily] = useState("");
  const [filterRange, setFilterRange] = useState("");
  const [filterCutout, setFilterCutout] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  /** Per-slot lifestyle filter: "any" | "has" | "missing" — maps to anyLsN=true/false API param. */
  const [filterRequireLs, setFilterRequireLs] = useState<RequireLsFilter>({ ls1: "any", ls2: "any", ls3: "any" });
  const [filterOptions, setFilterOptions] = useState<{ brands: string[]; families: string[]; ranges: string[] }>({ brands: [], families: [], ranges: [] });

  useEffect(() => {
    setTokenProvider(getAccessToken);
  }, [getAccessToken]);

  useEffect(() => {
    api.get("/products/filter-options").then((d: any) => {
      setFilterOptions({ brands: d.brands ?? [], families: d.families ?? [], ranges: d.ranges ?? [] });
    }).catch(() => {});
  }, []);

  function applyFilter(setter: (v: string) => void, value: string) {
    setter(value);
    setPage(0);
    setCursors([null]);
  }

  function setLsSlot(key: keyof RequireLsFilter, value: LsSlotFilter) {
    setFilterRequireLs((prev) => ({ ...prev, [key]: value }));
    setPage(0);
    setCursors([null]);
  }

  function clearRequireLsFilter() {
    setFilterRequireLs({ ls1: "any", ls2: "any", ls3: "any" });
    setPage(0);
    setCursors([null]);
  }

  const fetchPage = useCallback(async (cursor: string | null) => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ limit: String(PAGE_LIMIT) });
      if (cursor) params.set("cursor", cursor);
      if (filterProductId) params.set("productId", filterProductId);
      if (filterTitle)     params.set("title", filterTitle);
      if (filterBrand)     params.set("brand", filterBrand);
      if (filterFamily)    params.set("family", filterFamily);
      if (filterRange)     params.set("range", filterRange);
      if (filterCutout)    params.set("hasCutout", filterCutout);
      if (filterStatus)    params.set("status", filterStatus);
      if (filterRequireLs.ls1 !== "any") params.set("anyLs1", filterRequireLs.ls1 === "has" ? "true" : "false");
      if (filterRequireLs.ls2 !== "any") params.set("anyLs2", filterRequireLs.ls2 === "has" ? "true" : "false");
      if (filterRequireLs.ls3 !== "any") params.set("anyLs3", filterRequireLs.ls3 === "has" ? "true" : "false");

      const data: ProductsResponse = await api.get(`/products/list?${params}`);
      const sorted = [...data.products].sort((a, b) => (b.hasCutout ? 1 : 0) - (a.hasCutout ? 1 : 0));
      setProducts(sorted);
      setNextCursor(data.nextCursor);
      if (data.total !== null) setTotal(data.total);
    } catch (err: any) {
      const msg = err.message || "";
      if (msg.includes("401") || msg.toLowerCase().includes("unauthorized")) {
        setError("Your session has expired. Please refresh the page and log in again.");
      } else if (msg.includes("403") || msg.toLowerCase().includes("forbidden")) {
        setError("You do not have permission to view products.");
      } else if (msg.includes("404")) {
        setError("No product sync found. Run a sync first to populate the product list.");
      } else if (msg.includes("5")) {
        setError("A server error occurred while loading products. Please try again in a moment.");
      } else {
        setError(msg || "Failed to load products. Check your connection and try again.");
      }
    } finally {
      setLoading(false);
    }
  }, [filterProductId, filterTitle, filterBrand, filterFamily, filterRange, filterCutout, filterStatus, filterRequireLs]);

  useEffect(() => {
    fetchPage(cursors[page]);
  }, [page, cursors, fetchPage]);

  // ── Sync ──────────────────────────────────────────────────────────────────

  function stopSyncTimer() {
    if (syncTimerRef.current) { clearInterval(syncTimerRef.current); syncTimerRef.current = null; }
  }

  function stopSyncPoll() {
    if (syncPollRef.current) { clearInterval(syncPollRef.current); syncPollRef.current = null; }
  }

  function finishSync(total?: number, error?: string) {
    stopSyncPoll();
    stopSyncTimer();
    syncingRef.current = false;
    setSyncing(false);
    setSyncModal(false);
    setSyncBackground(false);
    setSyncElapsed(0);
    if (error) {
      alert(`Sync failed: ${error}`);
    } else if (total !== undefined) {
      setSyncStatus({ total });
      setCursors([null]);
      setPage(0);
      setSelected(new Set());
    }
  }

  async function handleSync() {
    if (syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    setSyncStatus(null);
    setSyncElapsed(0);
    setSyncModal(true);
    setSyncBackground(false);
    try {
      const data = await api.post("/sync/akeneo", {});
      const jobId: string = data.jobId;

      syncTimerRef.current = setInterval(() => setSyncElapsed((e) => e + 1), 1000);

      syncPollRef.current = setInterval(async () => {
        try {
          const status = await api.get(`/sync/status/${jobId}`);
          if (status.status === "DISCOVERY_COMPLETE") {
            finishSync(status.totalProducts);
          } else if (status.status === "FAILED") {
            finishSync(undefined, status.statusReason || "Unknown error");
          }
        } catch {
          // keep polling on transient errors
        }
      }, 5000);
    } catch (err: any) {
      stopSyncTimer();
      syncingRef.current = false;
      setSyncing(false);
      setSyncModal(false);
      alert(err.message || "Failed to start sync");
    }
  }

  function handleSyncBackground() {
    setSyncModal(false);
    setSyncBackground(true);
  }

  function formatElapsed(secs: number) {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
  }

  // ── Per-row generate ───────────────────────────────────────────────────────

  function handleGenerateParent(product: Product) {
    setPromptModal({ product });
  }

  function handleGenerateSku(product: Product, variant: ProductVariant) {
    setPromptModal({ product, variant });
  }

  async function handleConfirmGenerate(extras: PerSlotExtras, resolution: string, slots: string[]) {
    const ctx = promptModal!;
    const { product, variant } = ctx;
    const salesCode = product.productId;
    const variantId = variant?.variantId;
    const busyKey = genBusyKey(salesCode, variantId);
    setPromptModal(null);
    setGenerating((g) => ({ ...g, [busyKey]: true }));
    try {
      const hasExtras = Object.keys(extras).length > 0;
      const data = await api.post("/generate/single", {
        salesCode,
        ...(variantId ? { variantId } : {}),
        resolution,
        slots,
        ...(hasExtras ? { extras } : {}),
      });
      const label = variant
        ? ((variant.stockCode ?? "").trim() || `${product.productId} · ${variant.brand}`)
        : ((product.stockCode ?? "").trim() || salesCode);
      setGenModal({
        productId: salesCode,
        variantId,
        codeLabel: label,
        executionArn: data.executionArn,
        slots,
      });
      setProducts((prev) =>
        prev.map((p) =>
          p.productId === salesCode ? { ...p, status: "GENERATING" as const } : p,
        ),
      );
    } catch (err: any) {
      alert(err.message || "Failed to start generation");
    } finally {
      setGenerating((g) => ({ ...g, [busyKey]: false }));
    }
  }

  function handleModalClose(detail: GenerateProgressCloseDetail) {
    const modal = genModal;
    setGenModal(null);
    if (!detail.succeeded || !modal) return;

    const urls = detail.slotUrls ?? {};
    const req = new Set(modal.slots);

    setProducts((prev) =>
      prev.map((p) => {
        if (p.productId !== modal.productId) return p;

        if (modal.variantId) {
          const vid = modal.variantId;
          const prevSg = p.skuGenerations?.[vid] ?? {};
          const sg: SkuGenState = {
            ...prevSg,
            status: "GENERATED",
          };
          if (urls.ls1 && req.has("ls1")) {
            sg.ls1ResultUrl = urls.ls1;
            sg.hasLifestyle1 = true;
          }
          if (urls.ls2 && req.has("ls2")) {
            sg.ls2ResultUrl = urls.ls2;
            sg.hasLifestyle2 = true;
          }
          if (urls.ls3 && req.has("ls3")) {
            sg.ls3ResultUrl = urls.ls3;
            sg.hasLifestyle3 = true;
          }
          return {
            ...p,
            status: "GENERATED",
            skuGenerations: { ...(p.skuGenerations ?? {}), [vid]: sg },
          };
        }

        const next: Product = { ...p, status: "GENERATED" };
        if (urls.ls1 && req.has("ls1")) {
          next.ls1ResultUrl = urls.ls1;
          next.hasLifestyle1 = true;
        }
        if (urls.ls2 && req.has("ls2")) {
          next.ls2ResultUrl = urls.ls2;
          next.hasLifestyle2 = true;
        }
        if (urls.ls3 && req.has("ls3")) {
          next.ls3ResultUrl = urls.ls3;
          next.hasLifestyle3 = true;
        }
        return next;
      }),
    );
  }

  // ── Batch generate ─────────────────────────────────────────────────────────

  function handleBatchGenerate(target: BatchTarget) {
    setBatchTarget(target);
    setBatchResult(null);
  }

  async function handleBatchConfirm(extras: PerSlotExtras, resolution: string) {
    if (!batchTarget) return;
    setBatchTarget(null);
    setBatchGenerating(true);
    setBatchResult(null);
    setBatchProgress("Submitting to generation pipeline…");
    try {
      const payload: Record<string, unknown> = { resolution };
      if (Object.keys(extras).length > 0) payload.extras = extras;

      if (batchTarget.type === "selected") {
        payload.salesCodes = batchTarget.codes;
        setBatchProgress(`Submitting ${batchTarget.codes.length} products…`);
      } else {
        payload.filter = batchTarget.type;
      }

      const data = await api.post("/generate/batch", payload);
      setBatchProgress(null);
      setBatchResult({ started: data.started.length, skipped: data.skipped.length, failed: data.failed.length });

      // Mark launched products as GENERATING in the local list
      const startedSet = new Set<string>(data.started as string[]);
      setProducts((prev) => prev.map((p) => startedSet.has(p.productId) ? { ...p, status: "GENERATING" } : p));
      setSelected(new Set());
    } catch (err: any) {
      setBatchProgress(null);
      alert(err.message || "Failed to start batch generation");
    } finally {
      setBatchGenerating(false);
    }
  }

  // ── Selection helpers ──────────────────────────────────────────────────────

  const selectableCodes = products.filter((p) => productHasSelectableCutout(p)).map((p) => p.productId);
  const allSelected = selectableCodes.length > 0 && selectableCodes.every((c) => selected.has(c));
  const someSelected = selectableCodes.some((c) => selected.has(c));

  function toggleSelectAll() {
    if (allSelected) {
      setSelected((prev) => { const n = new Set(prev); selectableCodes.forEach((c) => n.delete(c)); return n; });
    } else {
      setSelected((prev) => new Set([...prev, ...selectableCodes]));
    }
  }

  function toggleSelect(productId: string) {
    setSelected((prev) => {
      const n = new Set(prev);
      if (n.has(productId)) n.delete(productId); else n.add(productId);
      return n;
    });
  }

  // ── Pagination ─────────────────────────────────────────────────────────────

  function goNext() {
    if (!nextCursor) return;
    setCursors([...cursors.slice(0, page + 1), nextCursor]);
    setPage(page + 1);
  }

  function goPrev() {
    if (page === 0) return;
    setPage(page - 1);
  }

  const from = page * PAGE_LIMIT + 1;
  const to = page * PAGE_LIMIT + products.length;
  const selectedCount = selected.size;

  // Batch modal label
  const batchModalSalesCode =
    batchTarget?.type === "selected"
      ? `${selectedCount} selected product${selectedCount !== 1 ? "s" : ""}`
      : batchTarget?.type === "missing-lifestyle"
        ? "All missing lifestyle"
        : "All products with cutout";

  return (
    <div className="products-pg">
      <div className="page-header">
        <h2>Products</h2>
        <div className="page-header-actions">
          {total !== null && <span className="text-muted">{total.toLocaleString()} total</span>}
          <button
            className="btn-secondary btn-small"
            disabled={syncing}
            onClick={syncing ? () => setSyncModal(true) : handleSync}
          >
            {syncing ? <><span className="spinner-small" />Syncing…</> : "Sync Products"}
          </button>
          {selectedCount > 0 && (
            <button
              className="btn-primary btn-small"
              disabled={batchGenerating}
              onClick={() => handleBatchGenerate({ type: "selected", codes: [...selected] })}
            >
              {batchGenerating ? "Generating…" : `Generate Selected (${selectedCount})`}
            </button>
          )}
          <button
            className="btn-secondary btn-small"
            disabled={batchGenerating}
            onClick={() => handleBatchGenerate({ type: "missing-lifestyle" })}
          >
            Generate Missing
          </button>
          <button
            className="btn-secondary btn-small"
            disabled={batchGenerating}
            onClick={() => handleBatchGenerate({ type: "all-with-cutout" })}
          >
            Generate All
          </button>
        </div>
      </div>

      {error && <div className="error-message">{error}</div>}

      {syncStatus && (
        <div className="batch-result-banner">
          Sync complete — <strong>{syncStatus.total.toLocaleString()}</strong> products loaded.{" "}
          <button className="batch-result-dismiss" onClick={() => setSyncStatus(null)}>✕</button>
        </div>
      )}

      {syncBackground && syncing && (
        <div className="sync-bg-banner">
          <span className="spinner-small" />
          <span>Sync running in background ({formatElapsed(syncElapsed)})</span>
          <button className="sync-bg-view" onClick={() => { setSyncModal(true); setSyncBackground(false); }}>
            View Progress
          </button>
          <button className="batch-result-dismiss" onClick={() => setSyncBackground(false)}>✕</button>
        </div>
      )}

      {syncModal && (
        <div className="modal-overlay" onClick={() => { setSyncModal(false); setSyncBackground(true); }}>
          <div className="modal-content sync-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sync-modal-body">
              <span className="spinner sync-modal-spinner" />
              <div>
                <div className="sync-modal-title">Syncing products from Akeneo</div>
                <div className="sync-modal-sub">Fetching and writing product catalogue…</div>
                <div className="sync-modal-elapsed">Elapsed: {formatElapsed(syncElapsed)}</div>
              </div>
            </div>
            <div className="sync-modal-note">
              This usually takes 5–15 minutes. You can leave this running in the background
              and continue using the app — you'll see a banner when it's done.
            </div>
            <div className="modal-actions">
              <button className="btn-secondary btn-small" onClick={handleSyncBackground}>
                Run in Background
              </button>
            </div>
          </div>
        </div>
      )}

      {batchProgress && (
        <div className="batch-result-banner">
          <span className="spinner-small" />{batchProgress}
        </div>
      )}

      {batchResult && (
        <div className="batch-result-banner">
          Batch queued: <strong>{batchResult.started}</strong> started,{" "}
          <strong>{batchResult.skipped}</strong> skipped (already running),{" "}
          {batchResult.failed > 0 && <><strong>{batchResult.failed}</strong> failed,{" "}</>}
          <button className="batch-result-dismiss" onClick={() => setBatchResult(null)}>✕</button>
        </div>
      )}

      <div className="table-wrapper">
        <table className="data-table">
          <thead>
            <tr>
              <th className="col-checkbox">
                <input
                  type="checkbox"
                  checked={allSelected}
                  ref={(el) => { if (el) el.indeterminate = someSelected && !allSelected; }}
                  onChange={toggleSelectAll}
                  title="Select all with cutout on this page"
                />
              </th>
              <th>Model code</th>
              <th>Image</th>
              <th>Title</th>
              <th>Brand</th>
              <th>Family</th>
              <th>Range</th>
              <th title="Lifestyle slots present on model or any SKU">Lifestyle</th>
              <th>Cutout</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
            <tr className="filter-row">
              <th />
              <th>
                <input
                  type="text"
                  placeholder="Search code…"
                  value={filterProductId}
                  onChange={(e) => applyFilter(setFilterProductId, e.target.value)}
                />
              </th>
              <th />
              <th>
                <input
                  type="text"
                  placeholder="Search title…"
                  value={filterTitle}
                  onChange={(e) => applyFilter(setFilterTitle, e.target.value)}
                />
              </th>
              <th>
                <select value={filterBrand} onChange={(e) => applyFilter(setFilterBrand, e.target.value)}>
                  <option value="">All brands</option>
                  {filterOptions.brands.map((b) => <option key={b} value={b}>{b.replace(/_/g, " ")}</option>)}
                </select>
              </th>
              <th>
                <select value={filterFamily} onChange={(e) => applyFilter(setFilterFamily, e.target.value)}>
                  <option value="">All families</option>
                  {filterOptions.families.map((f) => <option key={f} value={f}>{f}</option>)}
                </select>
              </th>
              <th>
                <select value={filterRange} onChange={(e) => applyFilter(setFilterRange, e.target.value)}>
                  <option value="">All ranges</option>
                  {filterOptions.ranges.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </th>
              <th style={{ minWidth: 128 }}>
                <details className="products-ls-filter">
                  <summary
                    style={{ cursor: "pointer", fontSize: "0.78rem", fontWeight: 500, listStyle: "none" }}
                    title="Require products to have these slots filled (aggregate: model or any SKU)"
                  >
                    {lifestyleFilterSummary(filterRequireLs)} <span aria-hidden="true">▾</span>
                  </summary>
                  <div className="ls-filter-dropdown-panel" onClick={(e) => e.stopPropagation()}>
                    {(["ls1", "ls2", "ls3"] as const).map((slot, i) => (
                      <div key={slot} className="ls-filter-row">
                        <span className="ls-filter-slot-label">{["LS1", "LS2", "LS3"][i]}</span>
                        <div className="ls-filter-toggle">
                          {(["any", "has", "missing"] as const).map((val) => (
                            <button
                              key={val}
                              type="button"
                              className={`ls-filter-btn${filterRequireLs[slot] === val ? " ls-filter-btn-active" : ""}`}
                              onClick={() => setLsSlot(slot, val)}
                            >
                              {val === "any" ? "Any" : val === "has" ? "✓ Has" : "✗ Missing"}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                    {(filterRequireLs.ls1 !== "any" || filterRequireLs.ls2 !== "any" || filterRequireLs.ls3 !== "any") && (
                      <button type="button" className="ls-filter-clear" onClick={clearRequireLsFilter}>
                        Clear all
                      </button>
                    )}
                  </div>
                </details>
              </th>
              <th>
                <select value={filterCutout} onChange={(e) => applyFilter(setFilterCutout, e.target.value)}>
                  <option value="">All</option>
                  <option value="true">Yes</option>
                  <option value="false">No</option>
                </select>
              </th>
              <th>
                <select value={filterStatus} onChange={(e) => applyFilter(setFilterStatus, e.target.value)}>
                  <option value="">All</option>
                  <option value="PENDING">PENDING</option>
                  <option value="GENERATING">GENERATING</option>
                  <option value="GENERATED">GENERATED</option>
                  <option value="FAILED">FAILED</option>
                </select>
              </th>
              <th />
            </tr>
          </thead>
          <tbody>
            {loading ? (
              Array.from({ length: 8 }).map((_, i) => (
                <tr key={i} className="skeleton-row">
                  <td><span className="skeleton" style={{ width: 15, height: 15, display: "block" }} /></td>
                  <td><span className="skeleton skeleton-text" style={{ width: "80px" }} /></td>
                  <td><span className="skeleton skeleton-block" style={{ width: "48px", height: "48px", display: "block", borderRadius: "4px" }} /></td>
                  <td><span className="skeleton skeleton-text" style={{ width: `${60 + (i * 23) % 80}px` }} /></td>
                  <td><span className="skeleton skeleton-text" style={{ width: "55px" }} /></td>
                  <td><span className="skeleton skeleton-text" style={{ width: "60px" }} /></td>
                  <td><span className="skeleton skeleton-text" style={{ width: "50px" }} /></td>
                  <td style={{ textAlign: "center" }}>
                    <span className="skeleton skeleton-block" style={{ width: 56, height: 20, display: "inline-block", borderRadius: 6 }} />
                  </td>
                  <td><span className="skeleton skeleton-circle" style={{ width: 10, height: 10, display: "block" }} /></td>
                  <td><span className="skeleton skeleton-block" style={{ width: "64px", height: "22px", display: "block", borderRadius: "12px" }} /></td>
                  <td><span className="skeleton skeleton-block" style={{ width: "88px", height: "28px", display: "block", borderRadius: "6px" }} /></td>
                </tr>
              ))
            ) : products.length === 0 ? (
              <tr>
                <td colSpan={11} style={{ textAlign: "center", padding: "40px", color: "var(--text-muted)" }}>
                  No products found. Run a sync first.
                </td>
              </tr>
            ) : (
              products.flatMap((p) => {
                const variants = p.variants ?? [];
                const hasVariants = variants.length > 0;
                const skuBusy =
                  hasVariants && variants.some((v) => generating[genBusyKey(p.productId, v.variantId)]);
                const isGenerating =
                  generating[p.productId] ||
                  skuBusy ||
                  p.status === "GENERATING";
                const isSelected = selected.has(p.productId);
                const showSkuPanel = expandedSku.has(p.productId) && hasVariants;

                const mainRow = (
                  <tr key={p.productId} className={isSelected ? "row-selected" : ""}>
                    <td className="col-checkbox">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        disabled={!productHasSelectableCutout(p)}
                        onChange={() => toggleSelect(p.productId)}
                      />
                    </td>
                    <td className="col-mono">{p.productId}</td>
                    <td className="col-thumb">
                      {p.hasCutout ? (
                        <img
                          src={`https://files.roxorgroup.com/${p.productId.replace(/-[A-Z]$/, "")}_co1.jpg`}
                          alt={p.productId}
                          className="product-thumb product-thumb-clickable"
                          onClick={() =>
                            setLightbox({
                              url: `https://files.roxorgroup.com/${p.productId.replace(/-[A-Z]$/, "")}_co1.jpg`,
                              label: p.productId,
                            })
                          }
                        />
                      ) : (
                        <span className="thumb-placeholder">—</span>
                      )}
                    </td>
                    <td>{p.title || "—"}</td>
                    <td>{p.brand ? p.brand.replace(/_/g, " ") : "—"}</td>
                    <td>{p.family || "—"}</td>
                    <td>{p.range || "—"}</td>
                    <td style={{ textAlign: "center" }}>
                      <div style={{ display: "flex", gap: 3, justifyContent: "center" }}>
                        {([1, 2, 3] as const).map((slot) => {
                          const on = aggregateSlotFilled(p, slot);
                          return (
                            <span
                              key={slot}
                              className={`pp-ls-chip ${on ? "pp-ls-on" : "pp-ls-off"}`}
                              title={on ? `LS${slot} present (model or SKU)` : `LS${slot} missing`}
                            >
                              {slot}
                            </span>
                          );
                        })}
                      </div>
                    </td>
                    <td style={{ textAlign: "center" }}>
                      <span className={p.hasCutout ? "pp-cutout-yes" : "pp-cutout-no"}>
                        {p.hasCutout ? "✓" : "—"}
                      </span>
                    </td>
                    <td>
                      <span className={`status-badge ${statusClass(p.status)}`}>{p.status}</span>
                      {p.status === "FAILED" && p.failureReason && (() => {
                        const msg = parseFailureReason(p.failureReason);
                        return (
                          <div className="failure-reason" title={msg}>
                            {msg.length > 48 ? msg.slice(0, 48) + "…" : msg}
                          </div>
                        );
                      })()}
                    </td>
                    <td className="col-action">
                      {hasVariants ? (
                        <button
                          type="button"
                          className="btn-small btn-secondary btn-action-generate"
                          onClick={() => toggleSkuPanel(p.productId)}
                        >
                          {showSkuPanel ? "Hide SKU list" : `SKU list (${variants.length})`}
                        </button>
                      ) : (
                        <button
                          className="btn-small btn-primary btn-action-generate"
                          disabled={isGenerating || !p.hasCutout}
                          title={
                            !p.hasCutout
                              ? "No cutout image available"
                              : isGenerating
                                ? "Generation in progress"
                                : "Generate lifestyle images"
                          }
                          onClick={() => handleGenerateParent(p)}
                        >
                          {generating[p.productId] ? (
                            <>
                              <span className="spinner-small" />
                              Generating…
                            </>
                          ) : p.status === "GENERATED" ? (
                            "Regenerate"
                          ) : (
                            "Generate"
                          )}
                        </button>
                      )}
                    </td>
                  </tr>
                );

                if (!showSkuPanel) return [mainRow];

                const skuTable = (
                  <tr key={`${p.productId}-skus`} className="sku-sub-row">
                    <td colSpan={11}>
                      <div className="sku-body">
                      <div className="sku-panel-header">
                        Sellable SKUs for{" "}
                        <span className="col-mono">
                          {p.productId}
                        </span>
                        . Brand exclusions are set at sync (EXCLUDED_SKU_BRANDS).
                      </div>
                      <table className="sku-table">
                        <thead>
                          <tr>
                            <th style={{ textAlign: "left", padding: "4px 8px" }}>Stock code</th>
                            <th style={{ textAlign: "left", padding: "4px 8px" }}>Brand</th>
                            <th style={{ textAlign: "left", padding: "4px 8px" }}>Colour</th>
                            <th style={{ textAlign: "center", padding: "4px 8px" }}>Cutout</th>
                            <th style={{ textAlign: "left", padding: "4px 8px" }}>Lifestyle</th>
                            <th style={{ textAlign: "left", padding: "4px 8px" }}>Status</th>
                            <th style={{ textAlign: "right", padding: "4px 8px" }}></th>
                          </tr>
                        </thead>
                        <tbody>
                          {variants.map((v) => {
                            const sg = p.skuGenerations?.[v.variantId];
                            const st =
                              sg?.status && sg.status.trim() !== "" ? sg.status : "PENDING";
                            const bkey = genBusyKey(p.productId, v.variantId);
                            const gBusy =
                              generating[bkey] || st === "GENERATING";
                            const hasLs1 =
                              sg?.hasLifestyle1 ?? v.hasLifestyle1 ?? false;
                            const hasLs2 =
                              sg?.hasLifestyle2 ?? v.hasLifestyle2 ?? false;
                            const hasLs3 =
                              sg?.hasLifestyle3 ?? v.hasLifestyle3 ?? false;
                            /** Only Akeneo-sync flags — used to disable Generate when catalogue already has all slots (not our AI outputs). */
                            const akeneoHasAllLifestyles =
                              !!v.hasLifestyle1 &&
                              !!v.hasLifestyle2 &&
                              !!v.hasLifestyle3;

                            const showThumb = !!(v.hasCutout && v.cutoutUrl);
                            return (
                              <tr key={v.variantId}>
                                <td className="col-mono" style={{ padding: "6px 8px" }}>
                                  {(v.stockCode ?? "").trim() || v.variantId}
                                  {v.excluded && (
                                    <span style={{ marginLeft: 6, padding: "1px 4px", borderRadius: 4, background: "#555", color: "#fff", fontSize: "0.65rem" }}>
                                      Excluded brand
                                    </span>
                                  )}
                                </td>
                                <td style={{ padding: "6px 8px" }}>{v.brand ? v.brand.replace(/_/g, " ") : "—"}</td>
                                <td style={{ padding: "6px 8px" }}>{v.colour ? v.colour.replace(/_/g, " ") : "—"}</td>
                                <td style={{ textAlign: "center", padding: "6px 8px" }}>
                                  {showThumb ? (
                                    <img
                                      src={v.cutoutUrl ?? ""}
                                      alt=""
                                      className="product-thumb product-thumb-clickable"
                                      style={{ width: 40, height: 40 }}
                                      onClick={() =>
                                        v.cutoutUrl &&
                                        setLightbox({ url: v.cutoutUrl, label: v.variantId })
                                      }
                                    />
                                  ) : (
                                    <span className="thumb-placeholder">—</span>
                                  )}
                                </td>
                                <td style={{ padding: "6px 8px" }}>
                                  <span className="lifestyle-flags">
                                    {(["LS1", "LS2", "LS3"] as const).map((label, i) => {
                                      const has = [hasLs1, hasLs2, hasLs3][i];
                                      return (
                                        <span key={label} className={`lifestyle-flag ${has ? "flag-yes" : "flag-no"}`}>
                                          {label}
                                        </span>
                                      );
                                    })}
                                  </span>
                                </td>
                                <td style={{ padding: "6px 8px" }}>
                                  <span className={`status-badge ${statusClass(st)}`}>{st}</span>
                                </td>
                                <td style={{ padding: "6px 8px", textAlign: "right" }}>
                                  <button
                                    type="button"
                                    className="btn-small btn-primary"
                                    disabled={
                                      gBusy ||
                                      !v.hasCutout ||
                                      !!v.excluded ||
                                      akeneoHasAllLifestyles
                                    }
                                    title={
                                      v.excluded
                                        ? "SKU brand excluded from generation"
                                        : !v.hasCutout
                                          ? "No cutout asset for this SKU"
                                          : akeneoHasAllLifestyles
                                            ? "LS1, LS2, and LS3 already exist in Akeneo for this SKU"
                                            : gBusy
                                              ? "Generating…"
                                              : "Generate or regenerate lifestyles for this SKU"
                                    }
                                    onClick={() =>
                                      !(
                                        gBusy ||
                                        !v.hasCutout ||
                                        v.excluded ||
                                        akeneoHasAllLifestyles
                                      ) && handleGenerateSku(p, v)
                                    }
                                  >
                                    {gBusy ? (
                                      <>
                                        <span className="spinner-small" />…
                                      </>
                                    ) : akeneoHasAllLifestyles ? (
                                      "Complete"
                                    ) : st === "GENERATED" ? (
                                      "Regenerate"
                                    ) : (
                                      "Generate"
                                    )}
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                      </div>
                    </td>
                  </tr>
                );

                return [mainRow, skuTable];
              })
            )}
          </tbody>
        </table>
      </div>

      {!loading && products.length > 0 && (
        <div className="pagination">
          <button className="btn-secondary btn-small" onClick={goPrev} disabled={page === 0}>Previous</button>
          <span className="pagination-info">
            {from}–{to}{total !== null ? ` of ${total.toLocaleString()}` : ""}
          </span>
          <button className="btn-secondary btn-small" onClick={goNext} disabled={!nextCursor}>Next</button>
        </div>
      )}

      {/* Per-row generate modal */}
      {promptModal && (() => {
        const prod = promptModal.product;
        const v = promptModal.variant;
        return (
          <GenerateWithPromptModal
            codeLabel={
              v
                ? ((v.stockCode ?? "").trim() || `${prod.productId} · ${v.brand.replace(/_/g, " ")}`)
                : ((prod.stockCode ?? "").trim() || prod.productId)
            }
            existingLs1={v ? !!v.hasLifestyle1 : !!prod.hasLifestyle1}
            existingLs2={v ? !!v.hasLifestyle2 : !!prod.hasLifestyle2}
            existingLs3={v ? !!v.hasLifestyle3 : !!prod.hasLifestyle3}
            onConfirm={handleConfirmGenerate}
            onCancel={() => setPromptModal(null)}
          />
        );
      })()}

      {genModal && (
        <GenerateProgressModal
          codeLabel={genModal.codeLabel}
          executionArn={genModal.executionArn}
          slots={genModal.slots}
          onClose={handleModalClose}
        />
      )}

      {/* Batch generate modal */}
      {batchTarget && (
        <GenerateWithPromptModal
          codeLabel={batchModalSalesCode}
          onConfirm={handleBatchConfirm}
          onCancel={() => setBatchTarget(null)}
        />
      )}

      {/* Lightbox */}
      {lightbox && (
        <div className="lightbox-overlay" onClick={() => setLightbox(null)}>
          <button className="lightbox-close" onClick={() => setLightbox(null)}>✕</button>
          <div className="lightbox-content" onClick={(e) => e.stopPropagation()}>
            <img src={lightbox.url} alt={lightbox.label} className="lightbox-img" />
            <div className="lightbox-label">{lightbox.label}</div>
          </div>
        </div>
      )}
    </div>
  );
}

function statusClass(status: string) {
  switch (status) {
    case "GENERATED": return "status-active";
    case "FAILED": return "status-inactive";
    case "GENERATING": return "status-running";
    default: return "status-pending";
  }
}

// Extracts the human-readable error message from the raw DynamoDB failureReason string.
// The stored format is: "Error: {\"errorType\":\"...\",\"errorMessage\":\"...\",\"trace\":[...]}"
function parseFailureReason(raw: string): string {
  if (!raw) return "Unknown error";
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as { errorMessage?: string };
      if (parsed.errorMessage) return parsed.errorMessage;
    } catch { }
  }
  return raw;
}
