/**
 * pipeline-submit-companions
 * Step Functions: SubmitCompanions (Branch 3)
 * Submits white-background cutout jobs for companion products resolved dynamically
 * from DynamoDB (matching hero brand/range) with hardcoded fallbacks.
 * Best-effort — failures are recorded but never raise.
 */
import { createTask } from "../../kie-ai/api.js";
import { lookupDynamicCompanions } from "./companion-lookup.js";
import type { Companion } from "../../types/index.js";

function canonicalSku(productIdOrCode: string): string {
  return productIdOrCode.replace(/-[A-Z]$/, "").trim().toUpperCase();
}

function buildCutoutPrompt(sku: string): string {
  return (
    `Professional studio product photograph of the item shown in the reference image ` +
    `(product code: ${sku}). ` +
    "Pure white background (#FFFFFF), perfectly seamless, no shadows, no reflections. " +
    "Product centred in frame, fully visible with all edges sharp. " +
    "Straight-on camera angle, no perspective distortion. " +
    "Soft, even diffuse studio lighting — no harsh highlights. " +
    "Colour-accurate, ultra-sharp on all surfaces, handles, and details. " +
    "No props, no styling accessories, no text or overlays. " +
    "Commercial product photography, white background cutout style."
  );
}

async function submitOne(code: string, refUrl: string, productId: string, resolution: string): Promise<Companion> {
  const sku = canonicalSku(code);
  try {
    const taskId = await createTask(buildCutoutPrompt(sku), [refUrl], "1:1", resolution);
    console.info(`Companion submitted: ${sku} → taskId=${taskId}`);
    return { salesCode: sku, productId, taskId, status: "submitted" };
  } catch (err) {
    console.warn(`Companion submission failed for ${sku}:`, err);
    return { salesCode: sku, productId, taskId: null, status: "failed", error: String(err) };
  }
}

export async function handler(event: Record<string, unknown>) {
  const salesCode = (event.salesCode as string).toUpperCase();
  const resolution = (event.resolution as string) ?? "2K";
  const brand  = (event.brand  as string | undefined) ?? "";
  const range  = (event.range  as string | undefined) ?? "";
  const jobId  = (event.jobId  as string | undefined) ?? "";

  const resolvedCompanions = await lookupDynamicCompanions(brand, range, jobId, salesCode);
  const companions = resolvedCompanions.map(c => ({ code: c.code, url: c.url, productId: c.productId }));
  console.info(`SubmitCompanions: ${salesCode} — submitting ${companions.length} companions`);

  const results = await Promise.all(
    companions.map(({ code, url, productId }) => submitOne(code, url, productId, resolution)),
  );
  results.sort((a, b) => a.salesCode.localeCompare(b.salesCode));

  const submitted = results.filter((r) => r.status === "submitted").length;
  const failed = results.filter((r) => r.status === "failed").length;
  console.info(`SubmitCompanions: ${salesCode} — ${submitted} submitted, ${failed} failed`);

  return { ...event, companions: results };
}
