/**
 * pipeline-mark-complete
 * Step Functions: MarkGenerationComplete
 * Writes GENERATED + result URLs (+ companionCutouts): root row or nested skuGenerations[variantId].
 */
import { DynamoDBClient, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";
import type { Companion, CompanionCutout } from "../../types/index.js";
import { skuGenerationMapAliases } from "./sku-generation-dynamo.js";

const client = new DynamoDBClient({ region: process.env.AWS_REGION ?? "eu-west-2" });
const TABLE = process.env.DYNAMO_PRODUCTS_TABLE ?? "lifestyle_generation_products";
const JOBS_TABLE = process.env.DYNAMO_JOBS_TABLE ?? "lifestyle_generation_job";

type Ls1IncludedCompanionMeta = { code?: string; productId?: string };

function canonicalSku(productIdOrCode: string): string {
  return productIdOrCode.replace(/-[A-Z]$/, "").trim().toUpperCase();
}

export async function handler(event: Record<string, unknown>) {
  const salesCode = (event.salesCode as string).toUpperCase();
  const jobId = event.jobId as string | undefined;
  const variantId = (event.variantId as string | undefined)?.trim();
  const ls1 = (event.ls1ResultUrl as string) ?? "";
  const ls2 = (event.ls2ResultUrl as string) ?? "";
  const ls3 = (event.ls3ResultUrl as string) ?? "";

  const missing = [["ls1", ls1], ["ls2", ls2], ["ls3", ls3]]
    .filter(([, url]) => !url)
    .map(([slot]) => slot);

  if (missing.length === 3) {
    throw new Error(`MarkComplete: all result URLs missing for ${salesCode}`);
  }
  if (missing.length) {
    console.warn(`MarkComplete: partial results for ${salesCode} — missing: ${missing.join(", ")}`);
  }

  const rawCompanions = (event.companions as Companion[]) ?? [];
  const ls1IncludedMetaUnknown = event.ls1IncludedCompanions;

  const succeedCompanionCutouts: CompanionCutout[] = rawCompanions
    .filter((c) => c.status === "success" && c.resultUrl)
    .map((c) => ({ salesCode: canonicalSku(c.salesCode), resultUrl: c.resultUrl! }));

  let companionCutoutsToWrite: CompanionCutout[];

  if (!Array.isArray(ls1IncludedMetaUnknown)) {
    companionCutoutsToWrite = succeedCompanionCutouts;
  } else {
    const bySku = new Map<string, CompanionCutout>();
    const byCanonProduct = new Map<string, CompanionCutout>();
    for (const c of succeedCompanionCutouts) {
      bySku.set(c.salesCode, c);
    }
    for (const raw of rawCompanions) {
      if (raw.status !== "success" || !raw.resultUrl) continue;
      const cut: CompanionCutout = {
        salesCode: canonicalSku(raw.salesCode),
        resultUrl: raw.resultUrl,
      };
      if (raw.productId) byCanonProduct.set(canonicalSku(raw.productId), cut);
    }
    const picks: CompanionCutout[] = [];
    for (const x of ls1IncludedMetaUnknown as Ls1IncludedCompanionMeta[]) {
      if (!x || typeof x !== "object") continue;
      const codeKey = x.code ? canonicalSku(x.code) : "";
      const pidKey = x.productId ? canonicalSku(x.productId) : "";
      const cut =
        (codeKey && bySku.get(codeKey)) ||
        (pidKey && byCanonProduct.get(pidKey)) ||
        (codeKey && byCanonProduct.get(codeKey));
      if (cut) picks.push(cut);
    }
    companionCutoutsToWrite = picks;
  }

  const companionCutouts = companionCutoutsToWrite;

  if (!jobId) {
    console.warn(`MarkComplete: missing jobId — skipping DynamoDB for ${salesCode}`);
    return {
      salesCode,
      jobId,
      variantId,
      generationStatus: "GENERATED",
      ls1ResultUrl: ls1,
      ls2ResultUrl: ls2,
      ls3ResultUrl: ls3,
      companionCutouts,
    };
  }

  try {
    if (variantId) {
      const mapAl = skuGenerationMapAliases(variantId);
      const now = new Date().toISOString();
      const variantData: Record<string, unknown> = {
        status: "GENERATED",
        updatedAt: now,
        ls1ResultUrl: ls1,
        ls2ResultUrl: ls2,
        ls3ResultUrl: ls3,
        companionCutouts: companionCutoutsToWrite,
        ...(ls1 ? { hasLifestyle1: true } : {}),
        ...(ls2 ? { hasLifestyle2: true } : {}),
        ...(ls3 ? { hasLifestyle3: true } : {}),
      };

      // Step 1: ensure skuGenerations map exists + update root status
      // (DynamoDB cannot navigate into a missing attribute)
      await client.send(new UpdateItemCommand({
        TableName: TABLE,
        Key: marshall({ jobId, productId: salesCode }),
        UpdateExpression: "SET #sg = if_not_exists(#sg, :emptyMap), #ps = :gen, #pu = :u",
        ExpressionAttributeNames: { "#sg": "skuGenerations", "#ps": "status", "#pu": "updatedAt" },
        ExpressionAttributeValues: marshall({ ":emptyMap": {}, ":gen": "GENERATED", ":u": now }),
      }));
      // Step 2: write full variant data (skuGenerations map now guaranteed to exist)
      await client.send(new UpdateItemCommand({
        TableName: TABLE,
        Key: marshall({ jobId, productId: salesCode }),
        UpdateExpression: "SET #sg.#vk = :vd",
        ExpressionAttributeNames: { ...mapAl },
        ExpressionAttributeValues: marshall({ ":vd": variantData }),
      }));
      console.info(
        `MarkComplete: ${salesCode} variant ${variantId} → GENERATED job=${jobId} ` +
          `ls1=${!!ls1} ls2=${!!ls2} ls3=${!!ls3} companions=${companionCutouts.length}`,
      );
    } else {
      const exprParts = [
        "#s = :s", "#u = :u",
        "#r1 = :r1", "#r2 = :r2", "#r3 = :r3",
        "#co = :co",
      ];
      const exprNames: Record<string, string> = {
        "#s": "status", "#u": "updatedAt",
        "#r1": "ls1ResultUrl", "#r2": "ls2ResultUrl", "#r3": "ls3ResultUrl",
        "#co": "companionCutouts",
      };
      const exprValues: Record<string, unknown> = {
        ":s": "GENERATED",
        ":u": new Date().toISOString(),
        ":r1": ls1, ":r2": ls2, ":r3": ls3,
        ":co": companionCutoutsToWrite,
      };
      if (ls1) {
        exprParts.push("hasLifestyle1 = :hl1");
        exprValues[":hl1"] = true;
      }
      if (ls2) {
        exprParts.push("hasLifestyle2 = :hl2");
        exprValues[":hl2"] = true;
      }
      if (ls3) {
        exprParts.push("hasLifestyle3 = :hl3");
        exprValues[":hl3"] = true;
      }

      await client.send(new UpdateItemCommand({
        TableName: TABLE,
        Key: marshall({ jobId, productId: salesCode }),
        UpdateExpression: `SET ${exprParts.join(", ")}`,
        ExpressionAttributeNames: exprNames,
        ExpressionAttributeValues: marshall(exprValues),
      }));
      console.info(
        `MarkComplete: ${salesCode} → GENERATED job=${jobId} ` +
          `ls1=${!!ls1} ls2=${!!ls2} ls3=${!!ls3} companions=${companionCutouts.length}` +
          (Array.isArray(ls1IncludedMetaUnknown) ? " (filtered to LS1 refs)" : " (all successful cutouts)"),
      );
    }

    // Mark the job record so the API can quickly find partitions with GENERATED products
    await client.send(new UpdateItemCommand({
      TableName: JOBS_TABLE,
      Key: marshall({ jobId }),
      UpdateExpression: "SET hasGenerated = :t",
      ExpressionAttributeValues: marshall({ ":t": true }),
    }));

    const writebacks = rawCompanions.filter(
      (c) => c.status === "success" && c.resultUrl && c.productId,
    );
    if (writebacks.length > 0) {
      await Promise.allSettled(
        writebacks.map((c) =>
          client.send(new UpdateItemCommand({
            TableName: TABLE,
            Key: marshall({ jobId, productId: c.productId }),
            ConditionExpression: "attribute_exists(productId)",
            UpdateExpression: "SET aiCutoutUrl = :url",
            ExpressionAttributeValues: marshall({ ":url": c.resultUrl }),
          })),
        ),
      );
      console.info(`MarkComplete: wrote aiCutoutUrl for ${writebacks.length} companion(s)`);
    }
  } catch (err) {
    throw new Error(`DynamoDB update failed for ${salesCode} job=${jobId}: ${err}`);
  }

  return {
    salesCode,
    jobId,
    variantId,
    generationStatus: "GENERATED",
    ls1ResultUrl: ls1,
    ls2ResultUrl: ls2,
    ls3ResultUrl: ls3,
    companionCutouts,
  };
}
