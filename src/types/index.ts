// ── Job ───────────────────────────────────────────────────────────────────────

export type JobStatus = "DISCOVERY_RUNNING" | "DISCOVERY_COMPLETE" | "FAILED";

export interface Job {
  jobId: string;
  status: JobStatus;
  createdAt: string;
  lastUpdatedAt: string;
  totalProducts?: number;
  statusReason?: string;
  requestedBy?: string;
}

// ── Product ───────────────────────────────────────────────────────────────────

export type ProductStatus = "PENDING" | "GENERATING" | "GENERATED" | "FAILED";

/** Sellable SKU (Akeneo product variant) stored on the parent product-model row. */
export interface ProductVariant {
  /** Akeneo product `identifier` — passed as `variantId` when generating. */
  variantId: string;
  /** Akeneo `sku` when present (sync falls back to `stock_code` if unset). */
  stockCode?: string;
  /** Human-readable brand axis value (underscores spaced). */
  brand: string;
  /** Raw brand option code from Akeneo (`brand` attribute) — used for exclusion matching. */
  brandCode?: string;
  colour: string;
  hasCutout: boolean;
  cutoutUrl?: string;
  hasLifestyle1: boolean;
  hasLifestyle2: boolean;
  hasLifestyle3: boolean;
  /** Derived at sync — excluded SKU brands (see EXCLUDED_SKU_BRANDS). */
  excluded?: boolean;
}

export interface CompanionCutout {
  salesCode: string;
  resultUrl: string;
}

/** Per-SKU lifecycle / lifestyle results on the parent row (`skuGenerations[variantId]`). */
export interface SkuGenerationRecord {
  status: ProductStatus;
  updatedAt?: string;
  executionArn?: string;
  jobSetId?: string;
  jobCreatedAt?: string;
  resolution?: string;
  ls1ResultUrl?: string;
  ls2ResultUrl?: string;
  ls3ResultUrl?: string;
  hasLifestyle1?: boolean;
  hasLifestyle2?: boolean;
  hasLifestyle3?: boolean;
  companionCutouts?: CompanionCutout[];
  failureReason?: string;
}

export interface Product {
  jobId: string;
  /** Akeneo product-model `code` — Dynamo partition sort key / pipeline identifier. */
  productId: string;
  /** Business-facing code: Akeneo `sku`, else `stock_code` on model/variant values. */
  stockCode?: string;
  family: string;
  brand: string;
  range: string;
  title: string;
  colour: string;
  style: string;
  hasCutout: boolean;
  cutoutUrl?: string;
  hasLifestyle1: boolean;
  hasLifestyle2: boolean;
  hasLifestyle3: boolean;
  status: ProductStatus;
  statusReason?: string;
  failureReason?: string;
  attemptCount: number;
  createdAt: string;
  updatedAt: string;
  // Generation results
  executionArn?: string;
  jobSetId?: string;
  jobCreatedAt?: string;
  resolution?: string;
  ls1ResultUrl?: string;
  ls2ResultUrl?: string;
  ls3ResultUrl?: string;
  companionCutouts?: CompanionCutout[];
  reviewStatus?: "APPROVED" | "REJECTED" | "PENDING";
  reviewedAt?: string;
  reviewedBy?: string;
  ls1DamUrl?: string;
  ls2DamUrl?: string;
  ls3DamUrl?: string;
  /** Child SKUs (Akeneo variants under this product model). */
  variants?: ProductVariant[];
  /** Lifestyle / execution state keyed by `ProductVariant.variantId`. */
  skuGenerations?: Record<string, SkuGenerationRecord>;
}

// ── Companion (pipeline state) ─────────────────────────────────────────────

export type CompanionStatus = "submitted" | "success" | "failed";

export interface Companion {
  salesCode: string;
  productId?: string;  // full DynamoDB productId (may have Akeneo suffix e.g. BFDT1417-A)
  taskId: string | null;
  status: CompanionStatus;
  resultUrl?: string;
  error?: string;
}

// ── Style presets ─────────────────────────────────────────────────────────────

export interface StylePreset {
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

export interface SlotExtras {
  roomStyle?: string | null;
  tileStyle?: string | null;
  extraStyling?: string | null;
  customNotes?: string | null;
  heroColour?: string;
  heroWidth?: number;
  heroHeight?: number;
}
