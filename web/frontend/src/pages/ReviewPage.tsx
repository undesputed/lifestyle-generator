import { useState, useEffect, useCallback } from "react";
import { api, setTokenProvider } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { GenerateWithPromptModal } from "../components/GenerateWithPromptModal";
import type { PerSlotExtras } from "../components/GenerateWithPromptModal";

interface CompanionCutout {
  salesCode: string;
  resultUrl: string;
}

interface SkuGenEntry {
  status?: string;
  updatedAt?: string;
  jobCreatedAt?: string;
  hasLifestyle1?: boolean;
  hasLifestyle2?: boolean;
  hasLifestyle3?: boolean;
  ls1ResultUrl?: string;
  ls2ResultUrl?: string;
  ls3ResultUrl?: string;
  ls1DamUrl?: string;
  ls2DamUrl?: string;
  ls3DamUrl?: string;
  companionCutouts?: CompanionCutout[];
}

interface ReviewVariant {
  variantId: string;
  stockCode?: string;
  cutoutUrl?: string;
  brand?: string;
}

interface ReviewProduct {
  productId: string;
  stockCode?: string;
  title: string;
  brand: string;
  family: string;
  range: string;
  colour: string;
  cutoutUrl?: string;
  hasLifestyle1?: boolean;
  hasLifestyle2?: boolean;
  hasLifestyle3?: boolean;
  ls1ResultUrl?: string;
  ls2ResultUrl?: string;
  ls3ResultUrl?: string;
  ls1DamUrl?: string;
  ls2DamUrl?: string;
  ls3DamUrl?: string;
  companionCutouts?: CompanionCutout[];
  reviewStatus?: "APPROVED" | "REJECTED" | "PENDING";
  reviewedAt?: string;
  reviewedBy?: string;
  jobCreatedAt?: string;
  updatedAt?: string;
  skuGenerations?: Record<string, SkuGenEntry>;
  variants?: ReviewVariant[];
}

interface ProductsResponse {
  products: ReviewProduct[];
  nextCursor: string | null;
  total: number | null;
  sortRecentTruncated?: boolean;
  sortRecentLimit?: number;
}

// One row = one lifestyle image
interface ReviewLifestyle {
  productId: string;
  /** Sellable SKU when this row is from `skuGenerations[variantId]`; empty for legacy model-level lifestyles. */
  sku?: string;
  slot: "ls1" | "ls2" | "ls3";
  url: string;
  cutoutUrl?: string;
  title: string;
  brand: string;
  family: string;
  jobCreatedAt?: string;
  updatedAt?: string;
  reviewStatus?: "APPROVED" | "REJECTED" | "PENDING";
  reviewedAt?: string;
  /** Set when the lifestyle row comes from `skuGenerations[variantId]`. */
  variantId?: string;
  // Retained for DAM upload
  ls1ResultUrl?: string;
  ls2ResultUrl?: string;
  ls3ResultUrl?: string;
  ls1DamUrl?: string;
  ls2DamUrl?: string;
  ls3DamUrl?: string;
  companionCutouts?: CompanionCutout[];
}

function toLifestyleRows(products: ReviewProduct[]): ReviewLifestyle[] {
  const rows: ReviewLifestyle[] = [];
  for (const p of products) {
    const rootSlots = [
      { slot: "ls1" as const, url: p.ls1ResultUrl },
      { slot: "ls2" as const, url: p.ls2ResultUrl },
      { slot: "ls3" as const, url: p.ls3ResultUrl },
    ];
    const hasRootUrls = rootSlots.some(({ url }) => !!url);

    if (hasRootUrls) {
      for (const { slot, url } of rootSlots) {
        if (!url) continue;
        rows.push({
          productId: p.productId,
          slot,
          url,
          cutoutUrl: p.cutoutUrl,
          title: p.title,
          brand: p.brand,
          family: p.family,
          jobCreatedAt: p.jobCreatedAt,
          updatedAt: p.updatedAt,
          reviewStatus: p.reviewStatus,
          reviewedAt: p.reviewedAt,
          ls1ResultUrl: p.ls1ResultUrl,
          ls2ResultUrl: p.ls2ResultUrl,
          ls3ResultUrl: p.ls3ResultUrl,
          ls1DamUrl: p.ls1DamUrl,
          ls2DamUrl: p.ls2DamUrl,
          ls3DamUrl: p.ls3DamUrl,
          companionCutouts: p.companionCutouts,
        });
      }
    }

    // Per-variant completions (may coexist with legacy root-level URLs on the same model row)
    if (p.skuGenerations) {
      const variants = p.variants ?? [];
      const byVid = new Map(variants.map((v) => [String(v.variantId), v]));
      for (const [variantId, sg] of Object.entries(p.skuGenerations)) {
        if (sg.status !== "GENERATED") continue;
        const vr = byVid.get(variantId);
        const skuCode = (vr?.stockCode ?? "").trim() || variantId;
        const skuCutout = vr?.cutoutUrl ?? p.cutoutUrl;
        const skuSlots = [
          { slot: "ls1" as const, url: sg.ls1ResultUrl },
          { slot: "ls2" as const, url: sg.ls2ResultUrl },
          { slot: "ls3" as const, url: sg.ls3ResultUrl },
        ];
        for (const { slot, url } of skuSlots) {
          if (!url) continue;
          rows.push({
            productId: p.productId,
            variantId,
            sku: skuCode,
            slot,
            url,
            cutoutUrl: skuCutout,
            title: p.title,
            brand: vr?.brand ?? p.brand,
            family: p.family,
            jobCreatedAt: sg.jobCreatedAt ?? p.jobCreatedAt,
            updatedAt: sg.updatedAt ?? p.updatedAt,
            reviewStatus: p.reviewStatus,
            reviewedAt: p.reviewedAt,
            ls1ResultUrl: sg.ls1ResultUrl,
            ls2ResultUrl: sg.ls2ResultUrl,
            ls3ResultUrl: sg.ls3ResultUrl,
            ls1DamUrl: sg.ls1DamUrl,
            ls2DamUrl: sg.ls2DamUrl,
            ls3DamUrl: sg.ls3DamUrl,
            companionCutouts: sg.companionCutouts,
          });
        }
      }
    }
  }
  return rows;
}

function reviewRowKey(row: ReviewLifestyle): string {
  if (row.variantId) return `${row.productId}__${row.variantId}__${row.slot}`;
  return `${row.productId}-${row.slot}`;
}

function generatingKey(productId: string, variantId?: string): string {
  return variantId ? `${productId}__${variantId}` : productId;
}

type StatusFilter = "ALL" | "PENDING" | "APPROVED" | "REJECTED";
type SlotFilter = "ALL" | "LS1" | "LS2" | "LS3";

/** Matches API cap for sort=recent (backend max 3000). */
const REVIEW_FETCH_LIMIT = 2500;

export function ReviewPage() {
  const { getAccessToken } = useAuth();
  const [products, setProducts] = useState<ReviewProduct[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [sortTruncated, setSortTruncated] = useState(false);
  const [sortLimitHit, setSortLimitHit] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [lightbox, setLightbox] = useState<ReviewLifestyle | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("PENDING");
  const [slotFilter, setSlotFilter] = useState<SlotFilter>("ALL");
  const [updating, setUpdating] = useState<Record<string, boolean>>({});
  const [uploadingDAM, setUploadingDAM] = useState<Record<string, boolean>>({});
  const [generateModal, setGenerateModal] = useState<{ product: ReviewProduct; variantId?: string } | null>(null);
  const [generating, setGenerating] = useState<Record<string, boolean>>({});
  const [viewMode, setViewMode] = useState<"table" | "slideshow">("table");
  const [slideIndex, setSlideIndex] = useState(0);

  useEffect(() => { setTokenProvider(getAccessToken); }, [getAccessToken]);
  useEffect(() => { setSlideIndex(0); }, [statusFilter, slotFilter]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({
        limit: String(REVIEW_FETCH_LIMIT),
        status: "GENERATED",
        sort: "recent",
      });
      const data: ProductsResponse = await api.get(`/products/list?${params}`);
      setProducts(data.products);
      if (data.total !== null) setTotal(data.total);
      setSortTruncated(!!data.sortRecentTruncated);
      setSortLimitHit(data.sortRecentLimit ?? null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to load products");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function setReviewStatus(row: ReviewLifestyle, reviewStatus: "APPROVED" | "REJECTED" | "PENDING") {
    const { productId } = row;
    const key = reviewRowKey(row);
    setUpdating((u) => ({ ...u, [key]: true }));
    try {
      await api.put(`/review/${encodeURIComponent(productId)}`, { reviewStatus });
      setProducts((prev) =>
        prev.map((p) => p.productId === productId
          ? { ...p, reviewStatus, reviewedAt: new Date().toISOString() }
          : p
        )
      );

      if (reviewStatus === "APPROVED") {
        setUpdating((u) => ({ ...u, [key]: false }));
        setUploadingDAM((u) => ({ ...u, [key]: true }));
        try {
          const folder = "/" + [row.brand, row.family].filter(Boolean).join("/");
          // Upload only this slot
          const sourceUrl = row[`${row.slot}ResultUrl`];
          if (sourceUrl) {
            const result = await api.post("/upload", {
              salesCode: productId,
              slot: row.slot,
              sourceUrl,
              folder,
              ...(row.brand  ? { brand:  row.brand  } : {}),
              ...(row.family ? { family: row.family } : {}),
            });
            const damUrls: Record<string, string> = {};
            if (result.cdnUrl) damUrls[row.slot] = result.cdnUrl;
            if (Object.keys(damUrls).length > 0) {
              await api.put(`/review/${encodeURIComponent(productId)}`, { reviewStatus: "APPROVED", damUrls });
              setProducts((prev) =>
                prev.map((p) => p.productId === productId
                  ? {
                      ...p,
                      ls1DamUrl: damUrls.ls1 ?? p.ls1DamUrl,
                      ls2DamUrl: damUrls.ls2 ?? p.ls2DamUrl,
                      ls3DamUrl: damUrls.ls3 ?? p.ls3DamUrl,
                    }
                  : p
                )
              );
            }
          }
        } catch (e: any) {
          alert(`Approved, but Scaleflex upload failed: ${e.message}`);
        } finally {
          setUploadingDAM((u) => ({ ...u, [key]: false }));
        }
        return;
      }
    } catch (e: any) {
      alert(e.message || "Failed to update review status");
    } finally {
      setUpdating((u) => ({ ...u, [key]: false }));
    }
  }

  async function handleConfirmRegenerate(extras: PerSlotExtras, resolution: string, slots: string[]) {
    const { product, variantId } = generateModal!;
    setGenerateModal(null);
    const gk = generatingKey(product.productId, variantId);
    setGenerating((g) => ({ ...g, [gk]: true }));
    try {
      const hasExtras = Object.keys(extras).length > 0;
      await api.post("/generate/single", {
        salesCode: product.productId,
        ...(variantId ? { variantId } : {}),
        resolution,
        slots,
        ...(hasExtras ? { extras } : {}),
      });
    } catch (err: any) {
      alert(err.message || "Failed to start regeneration");
    } finally {
      setGenerating((g) => ({ ...g, [gk]: false }));
    }
  }

  // Explode products into per-lifestyle rows
  const allRows = toLifestyleRows(products);

  // Status filter counts (by row)
  const counts = {
    ALL:      allRows.length,
    PENDING:  allRows.filter((r) => !r.reviewStatus || r.reviewStatus === "PENDING").length,
    APPROVED: allRows.filter((r) => r.reviewStatus === "APPROVED").length,
    REJECTED: allRows.filter((r) => r.reviewStatus === "REJECTED").length,
  };

  const filtered = allRows
    .filter((r) => statusFilter === "ALL" || (r.reviewStatus ?? "PENDING") === statusFilter)
    .filter((r) => slotFilter === "ALL" || r.slot === slotFilter.toLowerCase());

  return (
    <div>
      <div className="page-header">
        <h2>Review</h2>
        <div className="page-header-actions">
          {total !== null && (
            <span className="text-muted">
              {total.toLocaleString()} generated
              {sortTruncated && sortLimitHit != null && (
                <span title={`Only the ${sortLimitHit.toLocaleString()} most recent items are loaded. Increase limit or refine filters in the API if needed.`}>
                  {" "}· newest {sortLimitHit.toLocaleString()} loaded
                </span>
              )}
            </span>
          )}
          <div className="view-toggle">
            <button
              className={`view-toggle-btn ${viewMode === "table" ? "active" : ""}`}
              onClick={() => setViewMode("table")}
              title="Table view"
            >☰ Table</button>
            <button
              className={`view-toggle-btn ${viewMode === "slideshow" ? "active" : ""}`}
              onClick={() => { setViewMode("slideshow"); setSlideIndex(0); }}
              title="Slideshow view"
            >⊡ Slideshow</button>
          </div>
        </div>
      </div>

      {error && <div className="error-message">{error}</div>}
      {!loading && sortTruncated && sortLimitHit != null && (
        <div className="error-message" style={{ background: "var(--warning-bg, #fff8e1)", borderColor: "var(--warning, #F57F17)", color: "var(--text-primary)" }}>
          Showing the {sortLimitHit.toLocaleString()} most recently generated products. Refresh after generating more if you exceed this cap.
        </div>
      )}

      {/* Status filter tabs */}
      <div className="review-filter-tabs">
        {(["ALL", "PENDING", "APPROVED", "REJECTED"] as StatusFilter[]).map((f) => (
          <button
            key={f}
            className={`review-filter-tab ${statusFilter === f ? "active" : ""}`}
            onClick={() => setStatusFilter(f)}
          >
            {f}
            <span className="review-filter-count">{counts[f]}</span>
          </button>
        ))}
      </div>

      {/* Slot filter tabs */}
      <div className="review-slot-tabs">
        {(["ALL", "LS1", "LS2", "LS3"] as SlotFilter[]).map((s) => (
          <button
            key={s}
            className={`review-slot-tab ${slotFilter === s ? "active" : ""}`}
            onClick={() => setSlotFilter(s)}
          >
            {s === "ALL" ? "All Slots" : s}
          </button>
        ))}
      </div>

      {viewMode === "slideshow" ? (
        <SlideshowView
          rows={filtered}
          index={Math.min(slideIndex, Math.max(0, filtered.length - 1))}
          onIndexChange={setSlideIndex}
          loading={loading}
          updating={updating}
          uploadingDAM={uploadingDAM}
          generating={generating}
          onApprove={(row) => setReviewStatus(row, "APPROVED")}
          onReject={(row) => setReviewStatus(row, "REJECTED")}
          onReset={(row) => setReviewStatus(row, "PENDING")}
          onRegenerate={(row) => {
            const product = products.find((p) => p.productId === row.productId);
            if (product) setGenerateModal({ product, variantId: row.variantId });
          }}
          onOpenLightbox={(row) => setLightbox(row)}
        />
      ) : (
        <>
          {/* Table */}
          <div className="table-wrapper">
            <table className="data-table review-table">
              <thead>
                <tr>
                  <th className="col-thumb">Preview</th>
                  <th className="col-thumb">Cutout</th>
                  <th>Model code</th>
                  <th>SKU</th>
                  <th>Slot</th>
                  <th>Title / Brand</th>
                  <th>Generated</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  Array.from({ length: 8 }).map((_, i) => (
                    <tr key={i} className="skeleton-row">
                      <td><span className="skeleton skeleton-block" style={{ width: 72, height: 54, display: "block", borderRadius: 4 }} /></td>
                      <td><span className="skeleton skeleton-block" style={{ width: 48, height: 48, display: "block", borderRadius: 4 }} /></td>
                      <td><span className="skeleton skeleton-text" style={{ width: 90 }} /></td>
                      <td><span className="skeleton skeleton-text" style={{ width: 80 }} /></td>
                      <td><span className="skeleton skeleton-text" style={{ width: 36 }} /></td>
                      <td><span className="skeleton skeleton-text" style={{ width: `${60 + i * 15}px` }} /></td>
                      <td><span className="skeleton skeleton-text" style={{ width: 70 }} /></td>
                      <td><span className="skeleton skeleton-block" style={{ width: 70, height: 22, display: "block", borderRadius: 12 }} /></td>
                      <td><span className="skeleton skeleton-block" style={{ width: 130, height: 28, display: "block", borderRadius: 6 }} /></td>
                    </tr>
                  ))
                ) : filtered.length === 0 ? (
                  <tr>
                    <td colSpan={9} style={{ textAlign: "center", padding: "40px", color: "var(--text-muted)" }}>
                      No lifestyle images to review.
                    </td>
                  </tr>
                ) : (
                  filtered.map((row) => {
                    const key = reviewRowKey(row);
                    const status = row.reviewStatus ?? "PENDING";
                    const isUpdating = updating[key];
                    const isUploadingDAM = uploadingDAM[key];
                    const isGenerating = generating[generatingKey(row.productId, row.variantId)];
                    const isBusy = isUpdating || isUploadingDAM || isGenerating;
                    const damUrl = row[`${row.slot}DamUrl` as "ls1DamUrl" | "ls2DamUrl" | "ls3DamUrl"];
                    const aspectClass = "thumb-4-3";

                    return (
                      <tr key={key} className={`review-row-${status.toLowerCase()}`}>
                        <td className="col-thumb">
                          <div
                            className={`thumb-wrap ${aspectClass}`}
                            onClick={() => setLightbox(row)}
                            title="Click to enlarge"
                            style={{ cursor: "zoom-in" }}
                          >
                            <img src={row.url} alt={row.slot} className="thumb-img" loading="lazy" />
                            {row.slot === "ls1" && (row.companionCutouts?.length ?? 0) > 0 && (
                              <span className="thumb-companion-badge" title="Has LS1 Kie reference companions">+</span>
                            )}
                          </div>
                          {damUrl && (
                            <a href={damUrl} target="_blank" rel="noreferrer" className="dam-link">DAM ↗</a>
                          )}
                        </td>
                        <td className="col-thumb">
                          {row.cutoutUrl
                            ? <img src={row.cutoutUrl} alt={row.productId} className="product-thumb" style={{ width: 48, height: 48 }} />
                            : <span className="thumb-placeholder">—</span>
                          }
                        </td>
                        <td className="col-mono">{row.productId}</td>
                        <td className="col-mono">{((row.sku ?? "").trim() || "—")}</td>
                        <td>
                          <span className={`slot-badge slot-badge-${row.slot}`}>{row.slot.toUpperCase()}</span>
                        </td>
                        <td>
                          <div style={{ fontSize: "0.88rem" }}>{row.title || "—"}</div>
                          <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                            {[row.brand, row.family].filter(Boolean).join(" / ") || "—"}
                          </div>
                        </td>
                        <td style={{ fontSize: "0.78rem", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                          {formatDate((row.updatedAt || row.jobCreatedAt) ?? "")}
                        </td>
                        <td>
                          <span className={`review-status-badge review-status-${status.toLowerCase()}`}>
                            {status === "APPROVED" ? "✓ Approved" : status === "REJECTED" ? "✗ Rejected" : "Pending"}
                          </span>
                        </td>
                        <td className="col-action">
                          <div className="review-actions">
                            {status !== "APPROVED" && (
                              <button className="btn-small btn-approve" disabled={isBusy} onClick={() => setReviewStatus(row, "APPROVED")} title="Approve and upload to Scaleflex DAM">
                                {isUploadingDAM ? <><span className="spinner-small" /> Uploading…</> : isUpdating ? <span className="spinner-small" /> : "✓ Approve"}
                              </button>
                            )}
                            {status !== "REJECTED" && (
                              <button className="btn-small btn-reject" disabled={isBusy} onClick={() => setReviewStatus(row, "REJECTED")}>
                                {isUpdating ? <span className="spinner-small" /> : "✗ Reject"}
                              </button>
                            )}
                            {status !== "PENDING" && (
                              <button className="btn-small btn-secondary" disabled={isBusy} onClick={() => setReviewStatus(row, "PENDING")}>Reset</button>
                            )}
                            <button className="btn-small btn-secondary" disabled={isBusy} title="Regenerate"
                              onClick={() => { const product = products.find((p) => p.productId === row.productId); if (product) setGenerateModal({ product, variantId: row.variantId }); }}>
                              {isGenerating ? <span className="spinner-small" /> : "↺"}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {!loading && products.length > 0 && (
            <div className="pagination" style={{ justifyContent: "center" }}>
              <span className="pagination-info">
                {filtered.length.toLocaleString()} image{filtered.length === 1 ? "" : "s"} in view
                {total !== null ? ` (${total.toLocaleString()} products loaded)` : ""}
              </span>
            </div>
          )}
        </>
      )}

      {/* Lightbox */}
      {lightbox && (
        <LifestyleLightbox row={lightbox} onClose={() => setLightbox(null)} />
      )}

      {generateModal && (() => {
        const { product, variantId } = generateModal;
        const vr = variantId
          ? product.variants?.find((x) => x.variantId === variantId)
          : undefined;
        const codeLabel = variantId
          ? (((vr?.stockCode ?? "").trim()) || variantId)
          : ((product.stockCode ?? "").trim() || product.productId);
        return (
          <GenerateWithPromptModal
            codeLabel={codeLabel}
            existingLs1={variantId ? !!vr?.hasLifestyle1 : !!product.hasLifestyle1}
            existingLs2={variantId ? !!vr?.hasLifestyle2 : !!product.hasLifestyle2}
            existingLs3={variantId ? !!vr?.hasLifestyle3 : !!product.hasLifestyle3}
            onConfirm={handleConfirmRegenerate}
            onCancel={() => setGenerateModal(null)}
          />
        );
      })()}
    </div>
  );
}

// ── Slideshow View ────────────────────────────────────────────────────────────

interface SlideshowViewProps {
  rows: ReviewLifestyle[];
  index: number;
  onIndexChange: (i: number) => void;
  loading: boolean;
  updating: Record<string, boolean>;
  uploadingDAM: Record<string, boolean>;
  generating: Record<string, boolean>;
  onApprove: (row: ReviewLifestyle) => void;
  onReject: (row: ReviewLifestyle) => void;
  onReset: (row: ReviewLifestyle) => void;
  onRegenerate: (row: ReviewLifestyle) => void;
  onOpenLightbox: (row: ReviewLifestyle) => void;
}

function SlideshowView({
  rows, index, onIndexChange, loading,
  updating, uploadingDAM, generating,
  onApprove, onReject, onReset, onRegenerate, onOpenLightbox,
}: SlideshowViewProps) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "ArrowLeft")  onIndexChange(Math.max(0, index - 1));
      if (e.key === "ArrowRight") onIndexChange(Math.min(rows.length - 1, index + 1));
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, rows.length, onIndexChange]);

  if (loading) {
    return (
      <div className="slideshow-panel">
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <span className="spinner" />
        </div>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="slideshow-panel">
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: "0.95rem" }}>
          No lifestyle images to review.
        </div>
      </div>
    );
  }

  const row = rows[index];
  const key = reviewRowKey(row);
  const status = row.reviewStatus ?? "PENDING";
  const isUpdating = updating[key];
  const isUploadingDAM = uploadingDAM[key];
  const isGenerating = generating[generatingKey(row.productId, row.variantId)];
  const isBusy = isUpdating || isUploadingDAM || isGenerating;
  const damUrl = row[`${row.slot}DamUrl` as "ls1DamUrl" | "ls2DamUrl" | "ls3DamUrl"];
  const companions = row.slot === "ls1" ? (row.companionCutouts ?? []) : [];

  const isFirst = index === 0;
  const isLast = index === rows.length - 1;

  function goPrev() {
    if (index > 0) onIndexChange(index - 1);
  }
  function goNext() {
    if (index < rows.length - 1) onIndexChange(index + 1);
  }

  return (
    <div className="slideshow-panel">
      {/* Header */}
      <div className="slideshow-header">
        <div className="slideshow-product-info">
          <span className="slideshow-product-code" title="Model code">{row.productId}</span>
          {((row.sku ?? "").trim()) ? (
            <span title="SKU" style={{ marginLeft: 10, fontSize: "0.92em", opacity: 0.95 }}>
              <span style={{ color: "var(--text-muted)", fontWeight: 500 }}>SKU </span>
              <span className="col-mono" style={{ fontWeight: 600 }}>{(row.sku ?? "").trim()}</span>
            </span>
          ) : null}
          <span className={`slot-badge slot-badge-${row.slot}`}>{row.slot.toUpperCase()}</span>
          {row.title && <span className="slideshow-product-title">{row.title}</span>}
          {(row.brand || row.family) && (
            <span className="slideshow-product-meta">
              {[row.brand, row.family].filter(Boolean).join(" / ")}
            </span>
          )}
        </div>
        <div className="slideshow-header-right">
          <span className={`review-status-badge review-status-${status.toLowerCase()}`}>
            {status === "APPROVED" ? "✓ Approved" : status === "REJECTED" ? "✗ Rejected" : "Pending"}
          </span>
          {damUrl && <a href={damUrl} target="_blank" rel="noreferrer" className="dam-link" style={{ marginTop: 0 }}>DAM ↗</a>}
        </div>
      </div>

      {/* Images */}
      <div className="slideshow-images">
        {/* Main lifestyle image */}
        <div
          className="slideshow-img-slot"
          style={{
            flex: "4 1 0",
            maxWidth: undefined,
          }}
        >
          <div className="slideshow-img-label">{row.slot.toUpperCase()}</div>
          <div className="slideshow-img-inner" style={{ cursor: "zoom-in" }} onClick={() => onOpenLightbox(row)}>
            <img src={row.url} alt={row.slot} className="slideshow-img" />
            <span className="slideshow-img-open">Open full size ↗</span>
          </div>
        </div>

        {/* Cutout */}
        {row.cutoutUrl && (
          <div className="slideshow-img-slot" style={{ flex: "0 0 160px" }}>
            <div className="slideshow-img-label">Cutout</div>
            <div className="slideshow-img-inner">
              <img src={row.cutoutUrl} alt="cutout" className="slideshow-img" />
            </div>
          </div>
        )}
      </div>

      {/* Companions */}
      {companions.length > 0 && (
        <div className="slideshow-companions">
          <span
            className="slideshow-companions-label"
            title="SKUs attached as Kie reference images for LS1. The rendered scene may omit or soften some listings."
          >
            LS1 reference companions
          </span>
          {companions.map((c) => (
            <div key={c.salesCode} className="slideshow-companion">
              {c.resultUrl
                ? <img src={c.resultUrl} alt={c.salesCode} className="slideshow-companion-img" />
                : <div className="slideshow-companion-empty" />
              }
              <span className="slideshow-companion-code">{c.salesCode}</span>
            </div>
          ))}
        </div>
      )}

      {/* Footer */}
      <div className="slideshow-footer">
        <div className="slideshow-nav">
          <button className="btn-small btn-secondary" disabled={isFirst} onClick={goPrev}>← Prev</button>
          <span className="slideshow-counter">
            {index + 1} of {rows.length}
          </span>
          <button className="btn-small btn-secondary" disabled={isLast} onClick={goNext}>Next →</button>
        </div>
        <div className="slideshow-actions">
          {status !== "APPROVED" && (
            <button className="btn-small btn-approve" disabled={isBusy} onClick={() => onApprove(row)}>
              {isUploadingDAM ? <><span className="spinner-small" /> Uploading…</> : isUpdating ? <span className="spinner-small" /> : "✓ Approve"}
            </button>
          )}
          {status !== "REJECTED" && (
            <button className="btn-small btn-reject" disabled={isBusy} onClick={() => onReject(row)}>
              {isUpdating ? <span className="spinner-small" /> : "✗ Reject"}
            </button>
          )}
          {status !== "PENDING" && (
            <button className="btn-small btn-secondary" disabled={isBusy} onClick={() => onReset(row)}>Reset</button>
          )}
          <button className="btn-small btn-secondary" disabled={isBusy} onClick={() => onRegenerate(row)} title="Regenerate">
            {isGenerating ? <span className="spinner-small" /> : "↺ Regen"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Lightbox ──────────────────────────────────────────────────────────────────

function LifestyleLightbox({ row, onClose }: { row: ReviewLifestyle; onClose: () => void }) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") onClose(); }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const displayModel = row.productId;
  const skuPart = ((row.sku ?? "").trim());
  const label = skuPart
    ? `${displayModel} · ${skuPart} — ${row.slot.toUpperCase()}`
    : `${displayModel} — ${row.slot.toUpperCase()}`;
  const companions = row.slot === "ls1" ? (row.companionCutouts ?? []) : [];

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className={`review-lightbox-panel ${companions.length > 0 ? "with-companions" : ""}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="review-lb-main">
          <div className="review-lb-header">
            <span className="review-lb-label">{label}</span>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <a href={row.url} target="_blank" rel="noreferrer" className="review-lb-open">
                Open full size ↗
              </a>
              <button className="review-lightbox-close" onClick={onClose}>✕</button>
            </div>
          </div>
          <div className="review-lb-img-wrap">
            <img src={row.url} alt={label} className="review-lb-img" />
          </div>
        </div>

        {companions.length > 0 && (
          <div className="review-lb-companions">
            <div className="review-lb-companions-title">LS1 Kie reference SKUs</div>
            <p className="review-lb-companions-hint">
              Companion cutouts supplied as references for LS1. The AI may omit or loosely match geometry in the final image.
            </p>
            <div className="review-lb-companions-list">
              {companions.map((c) => (
                <div key={c.salesCode} className="review-lb-companion">
                  <div className="review-lb-companion-img-wrap">
                    {c.resultUrl
                      ? <img src={c.resultUrl} alt={c.salesCode} className="review-lb-companion-img" />
                      : <div className="review-lb-companion-no-img">No image</div>
                    }
                  </div>
                  <div className="review-lb-companion-code">{c.salesCode}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatDate(iso: string) {
  try {
    if (!iso.trim()) return "—";
    return new Date(iso).toLocaleString("en-GB", {
      day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
    });
  } catch { return "—"; }
}
