/**
 * Lambda handler for Lifestyle Generator API.
 *
 * Routes:
 *   GET    /auth/me                              — Current user info
 *   GET    /system/dlq                           — DLQ approximate message count
 *   GET    /users                                — List Cognito users (admin only)
 *   POST   /users                                — Create Cognito user (admin only)
 *   DELETE /users/:email                         — Disable Cognito user (admin only)
 *   POST   /sync/akeneo                          — Start Akeneo → DynamoDB sync
 *   GET    /sync/status/:jobId                   — Poll sync job status
 *   GET    /products/list                        — Paginated product list (limit, cursor, optional sort=recent; optional anyLs1|anyLs2|anyLs3=true|false aggregates root + skuGenerations)
 *   GET    /products/candidates                  — Dark-grey cutout products ready for generation
 *   GET    /products/missing-lifestyle           — Products with cutout but no lifestyle images
 *   POST   /generate/single                      — Start Step Functions pipeline for one product
 *   POST   /generate/batch                       — Start pipelines for multiple products (salesCodes[] or filter)
 *   GET    /generate/execution-status/:arn       — Poll Step Functions execution status
 *   GET    /generate/style                       — Get active style preset
 *   PUT    /generate/style                       — Update active style in SSM
 *   PUT    /review/:salesCode                    — Update review approval status (APPROVED/REJECTED/PENDING)
 *   GET    /stats                                — Aggregated analytics counts
 *   POST   /upload                               — Upload image to Scaleflex DAM
 */

import { CognitoJwtVerifier } from "aws-jwt-verify";
import { STYLE_PRESETS } from "../../../src/styles/presets.js";
import {
  mergeKieTemplatesFromSsm,
  DEFAULT_KIE_PROMPT_TEMPLATES,
} from "../../../src/lambda/pipeline/kie-manual-prompts.js";
import { uploadFromUrl } from "../../../src/scaleflex/api.js";
import {
  CognitoIdentityProviderClient,
  ListUsersCommand,
  AdminCreateUserCommand,
  AdminAddUserToGroupCommand,
  AdminDisableUserCommand,
  AdminListGroupsForUserCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import {
  BatchGetItemCommand,
  DynamoDBClient,
  ScanCommand,
  QueryCommand,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { SQSClient, GetQueueAttributesCommand, SendMessageCommand } from "@aws-sdk/client-sqs";
import { SFNClient, StartExecutionCommand, ListExecutionsCommand, DescribeExecutionCommand } from "@aws-sdk/client-sfn";
import { SSMClient, GetParameterCommand, PutParameterCommand } from "@aws-sdk/client-ssm";
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";
import { randomUUID } from "crypto";
import { skuGenerationMapAliases } from "./sku-generation-dynamo.js";

// ── Config ────────────────────────────────────────────────────────────────────

const COGNITO_POOL_ID = process.env.COGNITO_POOL_ID!;
const COGNITO_CLIENT_ID = process.env.COGNITO_CLIENT_ID!;
const SQS_DLQ_URL = process.env.SQS_DLQ_URL ?? "";
const SQS_QUEUE_URL = process.env.SQS_QUEUE_URL ?? "";
/** Comma-separated origins (e.g. CloudFront prod + http://localhost:3000). Echo request Origin only when listed. */
const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGIN ?? "http://localhost:3000";
const AWS_REGION = "eu-west-2";
const JOBS_TABLE = process.env.DYNAMO_JOBS_TABLE ?? "lifestyle_generation_job";
const PRODUCTS_TABLE = process.env.DYNAMO_PRODUCTS_TABLE ?? "lifestyle_generation_products";
const STATE_MACHINE_ARN = process.env.STATE_MACHINE_ARN ?? "";
const SSM_STYLE_PARAM    = "/roxor/lifestyle/active-style";
const SSM_OVERRIDES_PARAM = "/roxor/lifestyle/prompt-overrides";
const SSM_KIE_TEMPLATES_PARAM = "/roxor/lifestyle/kie-prompt-templates";

// ── Clients ───────────────────────────────────────────────────────────────────

const jwtVerifier = CognitoJwtVerifier.create({
  userPoolId: COGNITO_POOL_ID,
  tokenUse: "id",
  clientId: COGNITO_CLIENT_ID,
});

const cognito = new CognitoIdentityProviderClient({ region: AWS_REGION });
const dynamo = new DynamoDBClient({ region: AWS_REGION });
const sqs = new SQSClient({ region: AWS_REGION });

/** Full product row shape for GET /products/list (BatchGet + Query projection). */
const LIST_PROJECTION_ATTR_NAMES: Record<string, string> = {
  "#p_title": "title",
  "#p_brand": "brand",
  "#p_family": "family",
  "#p_range": "range",
  "#p_colour": "colour",
  "#p_status": "status",
};
const LIST_PROJECTION_EXPR =
  "jobId, productId, stockCode, variants, skuGenerations, #p_title, #p_brand, #p_family, #p_range, #p_colour, #p_status, hasCutout, cutoutUrl, hasLifestyle1, hasLifestyle2, hasLifestyle3, ls1ResultUrl, ls2ResultUrl, ls3ResultUrl, ls1DamUrl, ls2DamUrl, ls3DamUrl, companionCutouts, reviewStatus, reviewedAt, reviewedBy, jobCreatedAt, updatedAt, failureReason";

/** Minimal projection when counting rows that match aggregate LS filters (root + skuGenerations). */
const AGG_LS_COUNT_PROJECTION =
  "hasLifestyle1, hasLifestyle2, hasLifestyle3, ls1ResultUrl, ls2ResultUrl, ls3ResultUrl, variants, skuGenerations";

type AggregateLsTriState = true | false | undefined;

function parseAggregateLsTri(q: string | undefined): AggregateLsTriState {
  const v = (q ?? "").trim().toLowerCase();
  if (v === "true") return true;
  if (v === "false") return false;
  return undefined;
}

type AggregateLsFilters = {
  ls1?: AggregateLsTriState;
  ls2?: AggregateLsTriState;
  ls3?: AggregateLsTriState;
};

function aggregateLifestylePresence(item: Record<string, unknown>): { ls1: boolean; ls2: boolean; ls3: boolean } {
  const hasUrl = (u: unknown) => typeof u === "string" && u.trim().length > 0;
  let ls1 = item.hasLifestyle1 === true || hasUrl(item.ls1ResultUrl);
  let ls2 = item.hasLifestyle2 === true || hasUrl(item.ls2ResultUrl);
  let ls3 = item.hasLifestyle3 === true || hasUrl(item.ls3ResultUrl);

  const variantsRaw = item.variants;
  if (Array.isArray(variantsRaw)) {
    for (const v of variantsRaw) {
      if (!v || typeof v !== "object") continue;
      const vr = v as Record<string, unknown>;
      if (vr.hasLifestyle1 === true) ls1 = true;
      if (vr.hasLifestyle2 === true) ls2 = true;
      if (vr.hasLifestyle3 === true) ls3 = true;
    }
  }

  const sgRaw = item.skuGenerations;
  if (sgRaw && typeof sgRaw === "object" && !Array.isArray(sgRaw)) {
    for (const entry of Object.values(sgRaw as Record<string, unknown>)) {
      if (!entry || typeof entry !== "object") continue;
      const e = entry as Record<string, unknown>;
      if (e.hasLifestyle1 === true || hasUrl(e.ls1ResultUrl)) ls1 = true;
      if (e.hasLifestyle2 === true || hasUrl(e.ls2ResultUrl)) ls2 = true;
      if (e.hasLifestyle3 === true || hasUrl(e.ls3ResultUrl)) ls3 = true;
    }
  }

  return { ls1, ls2, ls3 };
}

function matchesAggregateLsFilters(item: Record<string, unknown>, f: AggregateLsFilters): boolean {
  const agg = aggregateLifestylePresence(item);
  if (f.ls1 === true && !agg.ls1) return false;
  if (f.ls1 === false && agg.ls1) return false;
  if (f.ls2 === true && !agg.ls2) return false;
  if (f.ls2 === false && agg.ls2) return false;
  if (f.ls3 === true && !agg.ls3) return false;
  if (f.ls3 === false && agg.ls3) return false;
  return true;
}

function buildExecutionSlug(modelCode: string, variantId?: string): string {
  const m = modelCode.trim().toUpperCase();
  const v = variantId?.trim();
  if (!v) return m;
  const safe = v.replace(/[^A-Za-z0-9_-]/g, "_");
  return `${m}__${safe}`;
}

type BatchVariantLite = {
  variantId?: string;
  brand?: string;
  colour?: string;
  cutoutUrl?: string;
  excluded?: boolean;
  hasCutout?: boolean;
  hasLifestyle1?: boolean;
};

type BatchPrep = {
  variantId?: string;
  cutoutUrl: string;
  brand: string;
  range: string;
  hero?: string;
  existingLs1: string;
  existingLs2: string;
  existingLs3: string;
  hasLifestyle1: boolean;
};

function batchPrepFromProductRow(item: Record<string, unknown>): BatchPrep {
  const variants = Array.isArray(item.variants)
    ? (item.variants as BatchVariantLite[])
    : [];
  const skuGen = (item.skuGenerations ?? {}) as Record<string, {
    ls1ResultUrl?: string;
    ls2ResultUrl?: string;
    ls3ResultUrl?: string;
    hasLifestyle1?: boolean;
  }>;
  const eligible = variants.filter((v) => v.hasCutout && !v.excluded);
  const pick = eligible[0] ?? null;

  if (pick?.variantId) {
    const vid = String(pick.variantId);
    const sg = skuGen[vid] ?? {};
    const skuColour = (pick.colour ?? "").trim();
    const desc = [
      skuColour || (item.colour as string | undefined),
      item.title as string | undefined,
    ].filter(Boolean).join(" ");
    return {
      variantId: vid,
      cutoutUrl: (pick.cutoutUrl ?? (item.cutoutUrl as string | undefined)) ?? "",
      brand: ((pick.brand ?? item.brand) as string ?? "").replace(/_/g, " "),
      range: (item.range as string | undefined) ?? "",
      ...(desc ? { hero: desc.slice(0, 200) } : {}),
      existingLs1: sg.ls1ResultUrl ?? "",
      existingLs2: sg.ls2ResultUrl ?? "",
      existingLs3: sg.ls3ResultUrl ?? "",
      hasLifestyle1: !!(sg.hasLifestyle1 ?? pick.hasLifestyle1),
    };
  }

  const desc = [item.colour as string | undefined, item.title as string | undefined]
    .filter(Boolean).join(" ");
  return {
    cutoutUrl: (item.cutoutUrl as string | undefined) ?? "",
    brand: (item.brand as string | undefined) ?? "",
    range: (item.range as string | undefined) ?? "",
    ...(desc ? { hero: desc.slice(0, 200) } : {}),
    existingLs1: (item.ls1ResultUrl as string | undefined) ?? "",
    existingLs2: (item.ls2ResultUrl as string | undefined) ?? "",
    existingLs3: (item.ls3ResultUrl as string | undefined) ?? "",
    hasLifestyle1: !!(item.hasLifestyle1 as boolean | undefined),
  };
}
function sortKeyFromProductTimestamps(p: { updatedAt?: string; jobCreatedAt?: string }): number {
  const s = ((p.updatedAt ?? p.jobCreatedAt) ?? "").trim();
  const t = s ? Date.parse(s) : NaN;
  return Number.isFinite(t) ? t : 0;
}

/** Batch-get full rows in caller-specified productId order (chunks of 100). */
async function batchGetProductsOrdered(jobId: string, orderedProductIds: string[]): Promise<Record<string, unknown>[]> {
  const keys = orderedProductIds.map((productId) => ({ jobId, productId }));
  return batchGetProductsMultiJobOrdered(keys);
}

async function batchGetProductsMultiJobOrdered(
  orderedKeys: Array<{ jobId: string; productId: string }>
): Promise<Record<string, unknown>[]> {
  const byPid = new Map<string, Record<string, unknown>>();
  const chunkSize = 100;

  for (let i = 0; i < orderedKeys.length; i += chunkSize) {
    const chunk = orderedKeys.slice(i, i + chunkSize);
    let keysToFetch = chunk.map((k) => marshall({ jobId: k.jobId, productId: k.productId }));
    let backoff = 0;
    while (keysToFetch.length > 0) {
      const res = await dynamo.send(new BatchGetItemCommand({
        RequestItems: {
          [PRODUCTS_TABLE]: {
            Keys: keysToFetch,
            ConsistentRead: false,
            ExpressionAttributeNames: LIST_PROJECTION_ATTR_NAMES,
            ProjectionExpression: LIST_PROJECTION_EXPR,
          },
        },
      }));
      const items = res.Responses?.[PRODUCTS_TABLE] ?? [];
      for (const it of items) {
        const row = unmarshall(it) as Record<string, unknown> & { productId: string };
        byPid.set(String(row.productId), row);
      }
      const unproc = res.UnprocessedKeys?.[PRODUCTS_TABLE]?.Keys ?? [];
      if (unproc.length === 0) break;
      keysToFetch = unproc;
      await new Promise((r) => setTimeout(r, 25 * ++backoff));
    }
  }

  return orderedKeys.map((k) => byPid.get(k.productId)).filter((row): row is Record<string, unknown> => !!row);
}
const sfn = new SFNClient({ region: AWS_REGION });
const ssm = new SSMClient({ region: AWS_REGION });

// ── Helpers ───────────────────────────────────────────────────────────────────

interface UserClaims {
  email: string;
  name: string;
  groups: string[];
}

async function verifyToken(event: APIGatewayProxyEventV2): Promise<UserClaims | null> {
  const auth = event.headers?.authorization ?? event.headers?.Authorization ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) return null;
  try {
    const claims = await jwtVerifier.verify(token);
    return {
      email: (claims.email as string) ?? "",
      name: (claims.name as string) ?? "",
      groups: (claims["cognito:groups"] as string[]) ?? [],
    };
  } catch {
    return null;
  }
}

function accessControlAllowOrigin(requestOrigin: string): string {
  if (ALLOWED_ORIGINS.length === 0) return "null";
  if (requestOrigin && ALLOWED_ORIGINS.includes(requestOrigin)) return requestOrigin;
  if (!requestOrigin) return ALLOWED_ORIGINS[0]!;
  return "null";
}

function corsHeaders(origin: string) {
  return {
    "Access-Control-Allow-Origin": accessControlAllowOrigin(origin),
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
  };
}

function ok(body: unknown, origin: string): APIGatewayProxyResultV2 {
  return { statusCode: 200, headers: { "Content-Type": "application/json", ...corsHeaders(origin) }, body: JSON.stringify(body) };
}
function created(body: unknown, origin: string): APIGatewayProxyResultV2 {
  return { statusCode: 202, headers: { "Content-Type": "application/json", ...corsHeaders(origin) }, body: JSON.stringify(body) };
}
function err(status: number, message: string, origin: string): APIGatewayProxyResultV2 {
  return { statusCode: status, headers: { "Content-Type": "application/json", ...corsHeaders(origin) }, body: JSON.stringify({ error: message }) };
}

function parseBody(event: APIGatewayProxyEventV2): Record<string, unknown> {
  try { return JSON.parse(event.body ?? "{}"); } catch { return {}; }
}

// ── Handler ───────────────────────────────────────────────────────────────────

export async function handler(event: APIGatewayProxyEventV2 & { httpMethod?: string; path?: string }): Promise<APIGatewayProxyResultV2> {
  const origin = event.headers?.origin ?? event.headers?.Origin ?? "";
  const method = event.requestContext?.http?.method ?? event.httpMethod ?? "";
  const path = event.rawPath ?? event.path ?? "";

  if (method === "OPTIONS") {
    return { statusCode: 204, headers: corsHeaders(origin), body: "" };
  }

  // ── Auth/Me ───────────────────────────────────────────────────────────────
  if (method === "GET" && path === "/auth/me") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);
    return ok({ email: claims.email, name: claims.name, role: claims.groups.includes("admin") ? "admin" : "user" }, origin);
  }

  // ── System/DLQ ────────────────────────────────────────────────────────────
  if (method === "GET" && path === "/system/dlq") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);
    try {
      if (!SQS_DLQ_URL) return ok({ approximateMessageCount: 0 }, origin);
      const res = await sqs.send(new GetQueueAttributesCommand({
        QueueUrl: SQS_DLQ_URL,
        AttributeNames: ["ApproximateNumberOfMessages"],
      }));
      return ok({ approximateMessageCount: parseInt(res.Attributes?.ApproximateNumberOfMessages ?? "0", 10) }, origin);
    } catch {
      return ok({ approximateMessageCount: 0 }, origin);
    }
  }

  // ── Users: List ───────────────────────────────────────────────────────────
  if (method === "GET" && path === "/users") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);
    if (!claims.groups.includes("admin")) return err(403, "Forbidden", origin);

    const paginationToken = (event.queryStringParameters ?? {}).paginationToken ?? undefined;
    const res = await cognito.send(new ListUsersCommand({
      UserPoolId: COGNITO_POOL_ID,
      Limit: 60,
      ...(paginationToken ? { PaginationToken: paginationToken } : {}),
    }));
    const users = await Promise.all((res.Users ?? []).map(async (u) => {
      const attr = (key: string) => u.Attributes?.find((a) => a.Name === key)?.Value ?? "";
      const groupsRes = await cognito.send(new AdminListGroupsForUserCommand({
        UserPoolId: COGNITO_POOL_ID, Username: u.Username!,
      }));
      const groups = groupsRes.Groups?.map((g) => g.GroupName) ?? [];
      return { email: attr("email"), name: attr("name"), role: groups.includes("admin") ? "admin" : "user", status: u.Enabled ? "ACTIVE" : "DISABLED" };
    }));
    return ok({ users, nextPaginationToken: res.PaginationToken ?? null }, origin);
  }

  // ── Users: Create ─────────────────────────────────────────────────────────
  if (method === "POST" && path === "/users") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);
    if (!claims.groups.includes("admin")) return err(403, "Forbidden", origin);

    const body = parseBody(event);
    const { email, name, role } = body as { email?: string; name?: string; role?: string };
    if (!email || !name) return err(400, "email and name are required", origin);

    await cognito.send(new AdminCreateUserCommand({
      UserPoolId: COGNITO_POOL_ID,
      Username: email,
      UserAttributes: [
        { Name: "email", Value: email },
        { Name: "email_verified", Value: "true" },
        { Name: "name", Value: name },
      ],
    }));
    await cognito.send(new AdminAddUserToGroupCommand({
      UserPoolId: COGNITO_POOL_ID, Username: email, GroupName: role === "admin" ? "admin" : "user",
    }));
    return ok({ created: true }, origin);
  }

  // ── Users: Disable ────────────────────────────────────────────────────────
  if (method === "DELETE" && path.startsWith("/users/")) {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);
    if (!claims.groups.includes("admin")) return err(403, "Forbidden", origin);

    const email = decodeURIComponent(path.slice("/users/".length));
    await cognito.send(new AdminDisableUserCommand({ UserPoolId: COGNITO_POOL_ID, Username: email }));
    return ok({ disabled: true }, origin);
  }

  // ── Sync: Start ───────────────────────────────────────────────────────────
  if (method === "POST" && path === "/sync/akeneo") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);

    // Concurrent sync guard
    const runningRes = await dynamo.send(new ScanCommand({
      TableName: JOBS_TABLE,
      FilterExpression: "#s = :s",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: marshall({ ":s": "DISCOVERY_RUNNING" }),
    }));
    if ((runningRes.Items ?? []).length > 0) {
      const existing = unmarshall(runningRes.Items![0]) as { jobId: string };
      return ok({ jobId: existing.jobId, status: "DISCOVERY_RUNNING", totalProducts: 0, alreadyRunning: true }, origin);
    }

    const jobId = randomUUID();
    const now = new Date().toISOString();
    await dynamo.send(new UpdateItemCommand({
      TableName: JOBS_TABLE,
      Key: marshall({ jobId }),
      UpdateExpression: "SET createdAt = :ca, lastUpdatedAt = :lu, #s = :s, totalProducts = :tp, requestedBy = :rb",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: marshall({ ":ca": now, ":lu": now, ":s": "DISCOVERY_RUNNING", ":tp": 0, ":rb": "api-gateway" }),
    }));

    // Trigger sync via SQS → async Lambda invoke pattern
    if (SQS_QUEUE_URL) {
      await sqs.send(new SendMessageCommand({
        QueueUrl: SQS_QUEUE_URL,
        MessageBody: JSON.stringify({ type: "SYNC_RUN", jobId, hardReset: false }),
      }));
    }

    return created({ jobId, status: "DISCOVERY_RUNNING", totalProducts: 0 }, origin);
  }

  // ── Sync: Hard Reset (admin only) ─────────────────────────────────────────
  if (method === "POST" && path === "/sync/akeneo/hard-reset") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);
    if (!claims.groups.includes("admin")) return err(403, "Admin only", origin);

    // Concurrent sync guard
    const runningRes2 = await dynamo.send(new ScanCommand({
      TableName: JOBS_TABLE,
      FilterExpression: "#s = :s",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: marshall({ ":s": "DISCOVERY_RUNNING" }),
    }));
    if ((runningRes2.Items ?? []).length > 0) {
      const existing = unmarshall(runningRes2.Items![0]) as { jobId: string };
      return ok({ jobId: existing.jobId, status: "DISCOVERY_RUNNING", totalProducts: 0, alreadyRunning: true }, origin);
    }

    const jobId = randomUUID();
    const now = new Date().toISOString();
    await dynamo.send(new UpdateItemCommand({
      TableName: JOBS_TABLE,
      Key: marshall({ jobId }),
      UpdateExpression: "SET createdAt = :ca, lastUpdatedAt = :lu, #s = :s, totalProducts = :tp, requestedBy = :rb",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: marshall({ ":ca": now, ":lu": now, ":s": "DISCOVERY_RUNNING", ":tp": 0, ":rb": "api-gateway-hard-reset" }),
    }));

    if (SQS_QUEUE_URL) {
      await sqs.send(new SendMessageCommand({
        QueueUrl: SQS_QUEUE_URL,
        MessageBody: JSON.stringify({ type: "SYNC_RUN", jobId, hardReset: true }),
      }));
    }

    return created({ jobId, status: "DISCOVERY_RUNNING", totalProducts: 0 }, origin);
  }

  // ── Sync: Status ──────────────────────────────────────────────────────────
  if (method === "GET" && path.startsWith("/sync/status/")) {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);

    const jobId = path.slice("/sync/status/".length);
    if (!jobId) return err(400, "jobId is required", origin);

    const res = await dynamo.send(new ScanCommand({
      TableName: JOBS_TABLE,
      FilterExpression: "jobId = :jid",
      ExpressionAttributeValues: marshall({ ":jid": jobId }),
    }));
    if (!res.Items?.length) return err(404, `Job ${jobId} not found`, origin);

    const job = unmarshall(res.Items[0]) as { jobId: string; status: string; totalProducts?: number; statusReason?: string };
    return ok({ jobId: job.jobId, status: job.status, totalProducts: job.totalProducts ?? 0, statusReason: job.statusReason ?? "" }, origin);
  }

  // ── Products: Paginated List ──────────────────────────────────────────────
  if (method === "GET" && path === "/products/list") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);

    const qs = event.queryStringParameters ?? {};
    const sortRecent = (qs.sort ?? "").trim().toLowerCase() === "recent";
    let cursorParsed: Record<string, unknown> | undefined;
    try {
      cursorParsed = qs.cursor ? JSON.parse(Buffer.from(qs.cursor, "base64").toString("utf-8")) : undefined;
    } catch {
      return err(400, "Invalid cursor", origin);
    }
    const limit = sortRecent
      ? Math.min(Math.max(parseInt(qs.limit ?? "2000", 10) || 2000, 1), 3000)
      : Math.min(Math.max(parseInt(qs.limit ?? "50", 10) || 50, 1), 100);

    const jobsRes = await dynamo.send(new ScanCommand({
      TableName: JOBS_TABLE,
      FilterExpression: "#s = :s",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: marshall({ ":s": "DISCOVERY_COMPLETE" }),
    }));
    if (!jobsRes.Items?.length) return ok({ products: [], nextCursor: null, jobId: null, total: null }, origin);

    const jobs = jobsRes.Items.map((i) => unmarshall(i) as { jobId: string; createdAt: string; totalProducts?: number; hasGenerated?: boolean });
    const latestJob = jobs.reduce((a, b) => (a.createdAt > b.createdAt ? a : b));

    // ── Build expressions ──────────────────────────────────────────────────
    const fProductId = (qs.productId ?? "").trim();
    const fTitle     = (qs.title    ?? "").trim();
    const fBrand     = (qs.brand    ?? "").trim();
    const fFamily    = (qs.family   ?? "").trim();
    const fRange     = (qs.range    ?? "").trim();
    const fColour    = (qs.colour   ?? "").trim();
    const fStatus    = (qs.status   ?? "").trim();
    const fCutout = qs.hasCutout ?? "";
    const fLS1    = qs.ls1 ?? "";
    const fLS2    = qs.ls2 ?? "";
    const fLS3    = qs.ls3 ?? "";

    const aggLsFilters: AggregateLsFilters = {
      ls1: parseAggregateLsTri(qs.anyLs1),
      ls2: parseAggregateLsTri(qs.anyLs2),
      ls3: parseAggregateLsTri(qs.anyLs3),
    };
    const hasAggLsFilter =
      aggLsFilters.ls1 !== undefined ||
      aggLsFilters.ls2 !== undefined ||
      aggLsFilters.ls3 !== undefined;

    let keyExpr = "jobId = :jid";
    const exprValues: Record<string, unknown> = { ":jid": latestJob.jobId };
    const exprNames: Record<string, string> = {};
    const filterParts: string[] = [];

    if (fProductId) {
      keyExpr += " AND begins_with(productId, :pid)";
      exprValues[":pid"] = fProductId.toUpperCase();
    }
    if (fTitle)  { filterParts.push("contains(#title, :title)");   exprNames["#title"]  = "title";  exprValues[":title"]  = fTitle; }
    if (fBrand)  { filterParts.push("#brand = :brand");   exprNames["#brand"]  = "brand";  exprValues[":brand"]  = fBrand; }
    if (fFamily) { filterParts.push("#family = :family"); exprNames["#family"] = "family"; exprValues[":family"] = fFamily; }
    if (fRange)  { filterParts.push("#range = :range");   exprNames["#range"]  = "range";  exprValues[":range"]  = fRange; }
    if (fColour) { filterParts.push("#colour = :colour"); exprNames["#colour"] = "colour"; exprValues[":colour"] = fColour; }
    if (fStatus) { filterParts.push("#sts = :sts");                 exprNames["#sts"]    = "status"; exprValues[":sts"]    = fStatus; }
    if (fCutout === "true")  { filterParts.push("hasCutout = :cutval"); exprValues[":cutval"] = true; }
    if (fCutout === "false") { filterParts.push("hasCutout = :cutval"); exprValues[":cutval"] = false; }
    if (fLS1 === "true")  { filterParts.push("hasLifestyle1 = :hl1"); exprValues[":hl1"] = true; }
    if (fLS1 === "false") { filterParts.push("hasLifestyle1 = :hl1"); exprValues[":hl1"] = false; }
    if (fLS2 === "true")  { filterParts.push("hasLifestyle2 = :hl2"); exprValues[":hl2"] = true; }
    if (fLS2 === "false") { filterParts.push("hasLifestyle2 = :hl2"); exprValues[":hl2"] = false; }
    if (fLS3 === "true")  { filterParts.push("hasLifestyle3 = :hl3"); exprValues[":hl3"] = true; }
    if (fLS3 === "false") { filterParts.push("hasLifestyle3 = :hl3"); exprValues[":hl3"] = false; }

    const filterExpr = filterParts.length > 0 ? filterParts.join(" AND ") : undefined;
    const hasNames   = Object.keys(exprNames).length > 0;

    // ── sort=recent: full partition read, sort by updatedAt/jobCreatedAt, cap by limit ──
    if (sortRecent) {
      if (qs.cursor) return err(400, "cursor is not supported with sort=recent", origin);

      type Stub = { jobId: string; productId: string; updatedAt?: string; jobCreatedAt?: string; brand?: string };
      const stubs: Stub[] = [];
      const seenPids = new Set<string>();
      const stubProj = hasAggLsFilter
        ? "productId, updatedAt, jobCreatedAt, brand, hasLifestyle1, hasLifestyle2, hasLifestyle3, ls1ResultUrl, ls2ResultUrl, ls3ResultUrl, variants, skuGenerations"
        : "productId, updatedAt, jobCreatedAt, brand";

      // When filtering for GENERATED, only scan partitions flagged hasGenerated=true in the jobs
      // table (mark-complete.ts sets this flag). Falls back to full scan if no flags exist yet
      // (legacy data before this flag was introduced).
      const generatedPartitions = fStatus === "GENERATED"
        ? jobs.filter((j) => j.hasGenerated)
        : [];
      const partitionsToScan = fStatus === "GENERATED"
        ? (generatedPartitions.length > 0 ? generatedPartitions : jobs).sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1))
        : [latestJob];

      for (const partition of partitionsToScan) {
        const partExprValues = { ...exprValues, ":jid": partition.jobId };
        let qLast: Record<string, unknown> | undefined;
        do {
          const qres = await dynamo.send(new QueryCommand({
            TableName: PRODUCTS_TABLE,
            KeyConditionExpression: keyExpr,
            ...(filterExpr ? { FilterExpression: filterExpr } : {}),
            ExpressionAttributeValues: marshall(partExprValues),
            ...(hasNames ? { ExpressionAttributeNames: exprNames } : {}),
            ProjectionExpression: stubProj,
            Limit: 1000,
            ...(qLast ? { ExclusiveStartKey: marshall(qLast) } : {}),
          }));
          for (const item of qres.Items ?? []) {
            const u = unmarshall(item) as Record<string, unknown>;
            if (hasAggLsFilter && !matchesAggregateLsFilters(u, aggLsFilters)) continue;
            const pid = String(u.productId ?? "");
            if (seenPids.has(pid)) continue; // same product may exist in multiple partitions
            seenPids.add(pid);
            stubs.push({
              jobId: partition.jobId,
              productId: pid,
              updatedAt: u.updatedAt as string | undefined,
              jobCreatedAt: u.jobCreatedAt as string | undefined,
              brand: u.brand as string | undefined,
            });
          }
          qLast = qres.LastEvaluatedKey ? unmarshall(qres.LastEvaluatedKey) : undefined;
        } while (qLast);
      }

      stubs.sort((a, b) => sortKeyFromProductTimestamps(b) - sortKeyFromProductTimestamps(a));
      const total = stubs.length;
      const cappedKeys = stubs.slice(0, limit).map((s) => ({ jobId: s.jobId, productId: s.productId }));
      const page = await batchGetProductsMultiJobOrdered(cappedKeys);
      return ok({
        products: page,
        nextCursor: null,
        jobId: latestJob.jobId,
        total,
        sortRecentTruncated: total > limit,
        sortRecentLimit: limit,
      }, origin);
    }

    // ── Default: Dynamo key-order pagination ─────────────────────────────────
    // Post-filter (`hasAggLsFilter`) cannot skip unread rows inside a Dynamo page: use a small page size
    // and never short-circuit the inner loop, or keyed items after the early break are lost.
    const SCAN_BATCH = hasAggLsFilter
      ? Math.min(Math.max(limit, 1), 50)
      : Math.max(limit * 6, 300);
    const results: Record<string, unknown>[] = [];
    let lastKey: Record<string, unknown> | undefined = cursorParsed;
    let exhausted = false;

    while (results.length < limit) {
      const listExprNames = {
        ...exprNames,
        ...LIST_PROJECTION_ATTR_NAMES,
      };
      const res = await dynamo.send(new QueryCommand({
        TableName: PRODUCTS_TABLE,
        KeyConditionExpression: keyExpr,
        ...(filterExpr ? { FilterExpression: filterExpr } : {}),
        ExpressionAttributeValues: marshall(exprValues),
        ExpressionAttributeNames: listExprNames,
        ProjectionExpression: LIST_PROJECTION_EXPR,
        Limit: SCAN_BATCH,
        ...(lastKey ? { ExclusiveStartKey: marshall(lastKey) } : {}),
      }));

      for (const raw of res.Items ?? []) {
        const item = unmarshall(raw);
        if (hasAggLsFilter && !matchesAggregateLsFilters(item as Record<string, unknown>, aggLsFilters)) continue;
        if (results.length < limit) results.push(item);
      }

      if (!res.LastEvaluatedKey) { exhausted = true; break; }
      lastKey = unmarshall(res.LastEvaluatedKey);
    }

    const page = results.slice(0, limit);
    let nextCursor: string | null = null;
    if (page.length === limit && (!exhausted || results.length > limit)) {
      const last = page[page.length - 1] as { jobId: string; productId: string };
      nextCursor = Buffer.from(JSON.stringify({ jobId: last.jobId, productId: last.productId })).toString("base64");
    }

    let total: number | null = latestJob.totalProducts ?? null;
    if (filterExpr || hasAggLsFilter) {
      let countTotal = 0;
      let countKey: Record<string, unknown> | undefined;
      do {
        const countRes = await dynamo.send(new QueryCommand({
          TableName: PRODUCTS_TABLE,
          KeyConditionExpression: keyExpr,
          ...(filterExpr ? { FilterExpression: filterExpr } : {}),
          ExpressionAttributeValues: marshall(exprValues),
          ...(hasNames ? { ExpressionAttributeNames: exprNames } : {}),
          ...(hasAggLsFilter
            ? { ProjectionExpression: AGG_LS_COUNT_PROJECTION, Limit: 1000 }
            : { Select: "COUNT" }),
          ...(countKey ? { ExclusiveStartKey: marshall(countKey) } : {}),
        }));
        if (hasAggLsFilter) {
          for (const raw of countRes.Items ?? []) {
            const row = unmarshall(raw);
            if (!matchesAggregateLsFilters(row as Record<string, unknown>, aggLsFilters)) continue;
            countTotal++;
          }
        } else {
          countTotal += countRes.Count ?? 0;
        }
        countKey = countRes.LastEvaluatedKey ? unmarshall(countRes.LastEvaluatedKey) : undefined;
      } while (countKey);
      total = countTotal;
    }

    return ok({ products: page, nextCursor, jobId: latestJob.jobId, total }, origin);
  }

  // ── Products: Filter Options ──────────────────────────────────────────────
  if (method === "GET" && path === "/products/filter-options") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);

    const jobsRes = await dynamo.send(new ScanCommand({
      TableName: JOBS_TABLE,
      FilterExpression: "#s = :s",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: marshall({ ":s": "DISCOVERY_COMPLETE" }),
    }));
    if (!jobsRes.Items?.length) return ok({ brands: [], families: [], ranges: [], colours: [] }, origin);

    const jobs = jobsRes.Items.map((i) => unmarshall(i) as { jobId: string; createdAt: string });
    const latestJob = jobs.reduce((a, b) => (a.createdAt > b.createdAt ? a : b));

    const brands = new Set<string>();
    const families = new Set<string>();
    const ranges = new Set<string>();
    const colours = new Set<string>();

    let lastKey: Record<string, unknown> | undefined;
    do {
      const res = await dynamo.send(new QueryCommand({
        TableName: PRODUCTS_TABLE,
        KeyConditionExpression: "jobId = :jid",
        ExpressionAttributeValues: marshall({ ":jid": latestJob.jobId }),
        ProjectionExpression: "#fo_brand, #fo_family, #fo_range, #fo_colour",
        ExpressionAttributeNames: { "#fo_brand": "brand", "#fo_family": "family", "#fo_range": "range", "#fo_colour": "colour" },
        Limit: 1000,
        ...(lastKey ? { ExclusiveStartKey: marshall(lastKey) } : {}),
      }));
      for (const item of (res.Items ?? []).map((i) => unmarshall(i) as { brand?: string; family?: string; range?: string; colour?: string })) {
        if (item.brand) brands.add(item.brand);
        if (item.family) families.add(item.family);
        if (item.range)  ranges.add(item.range);
        if (item.colour) colours.add(item.colour);
      }
      lastKey = res.LastEvaluatedKey ? unmarshall(res.LastEvaluatedKey) : undefined;
    } while (lastKey);

    return ok({
      brands:   [...brands].sort(),
      families: [...families].sort(),
      ranges:   [...ranges].sort(),
      colours:  [...colours].sort(),
    }, origin);
  }

  // ── Products: Candidates ──────────────────────────────────────────────────
  if (method === "GET" && path === "/products/candidates") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);

    // Get latest DISCOVERY_COMPLETE job
    const jobsRes = await dynamo.send(new ScanCommand({
      TableName: JOBS_TABLE,
      FilterExpression: "#s = :s",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: marshall({ ":s": "DISCOVERY_COMPLETE" }),
    }));
    if (!jobsRes.Items?.length) return ok({ products: [], total: 0 }, origin);

    const jobs = jobsRes.Items.map((i) => unmarshall(i) as { jobId: string; createdAt: string });
    const latestJobId = jobs.reduce((a, b) => (a.createdAt > b.createdAt ? a : b)).jobId;

    const qs2 = event.queryStringParameters ?? {};
    const candLimit = Math.min(Math.max(parseInt(qs2.limit ?? "500", 10) || 500, 1), 1000);
    const candCursor = qs2.cursor ? JSON.parse(Buffer.from(qs2.cursor, "base64").toString("utf-8")) : undefined;
    const SCAN_BATCH2 = Math.max(candLimit * 4, 500);
    const candResults: Record<string, unknown>[] = [];
    let candLastKey: Record<string, unknown> | undefined = candCursor;
    let candExhausted = false;
    while (candResults.length < candLimit) {
      const res = await dynamo.send(new QueryCommand({
        TableName: PRODUCTS_TABLE,
        KeyConditionExpression: "jobId = :jid",
        FilterExpression: "hasCutout = :t",
        ExpressionAttributeValues: marshall({ ":jid": latestJobId, ":t": true }),
        Limit: SCAN_BATCH2,
        ...(candLastKey ? { ExclusiveStartKey: marshall(candLastKey) } : {}),
      }));
      candResults.push(...(res.Items ?? []).map((i) => unmarshall(i)));
      if (!res.LastEvaluatedKey) { candExhausted = true; break; }
      candLastKey = unmarshall(res.LastEvaluatedKey);
    }
    const candPage = candResults.slice(0, candLimit);
    let candNextCursor: string | null = null;
    if (candPage.length === candLimit && (!candExhausted || candResults.length > candLimit)) {
      const last = candPage[candPage.length - 1] as { jobId: string; productId: string };
      candNextCursor = Buffer.from(JSON.stringify({ jobId: last.jobId, productId: last.productId })).toString("base64");
    }
    return ok({ products: candPage, total: candPage.length, nextCursor: candNextCursor, jobId: latestJobId }, origin);
  }

  // ── Products: Missing Lifestyle ───────────────────────────────────────────
  if (method === "GET" && path === "/products/missing-lifestyle") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);

    const jobsRes = await dynamo.send(new ScanCommand({
      TableName: JOBS_TABLE,
      FilterExpression: "#s = :s",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: marshall({ ":s": "DISCOVERY_COMPLETE" }),
    }));
    if (!jobsRes.Items?.length) return ok({ products: [], total: 0 }, origin);

    const jobs = jobsRes.Items.map((i) => unmarshall(i) as { jobId: string; createdAt: string });
    const latestJobId = jobs.reduce((a, b) => (a.createdAt > b.createdAt ? a : b)).jobId;

    const qs3 = event.queryStringParameters ?? {};
    const mlLimit = Math.min(Math.max(parseInt(qs3.limit ?? "500", 10) || 500, 1), 1000);
    const mlCursor = qs3.cursor ? JSON.parse(Buffer.from(qs3.cursor, "base64").toString("utf-8")) : undefined;
    const SCAN_BATCH3 = Math.max(mlLimit * 4, 500);
    const mlResults: Record<string, unknown>[] = [];
    let mlLastKey: Record<string, unknown> | undefined = mlCursor;
    let mlExhausted = false;
    while (mlResults.length < mlLimit) {
      const res = await dynamo.send(new QueryCommand({
        TableName: PRODUCTS_TABLE,
        KeyConditionExpression: "jobId = :jid",
        FilterExpression: "hasCutout = :t",
        ExpressionAttributeValues: marshall({ ":jid": latestJobId, ":t": true }),
        Limit: SCAN_BATCH3,
        ...(mlLastKey ? { ExclusiveStartKey: marshall(mlLastKey) } : {}),
      }));
      for (const raw of (res.Items ?? []).map((i) => unmarshall(i))) {
        if (!aggregateLifestylePresence(raw).ls1) mlResults.push(raw);
      }
      if (!res.LastEvaluatedKey) { mlExhausted = true; break; }
      mlLastKey = unmarshall(res.LastEvaluatedKey);
    }
    const mlPage = mlResults.slice(0, mlLimit);
    let mlNextCursor: string | null = null;
    if (mlPage.length === mlLimit && (!mlExhausted || mlResults.length > mlLimit)) {
      const last = mlPage[mlPage.length - 1] as { jobId: string; productId: string };
      mlNextCursor = Buffer.from(JSON.stringify({ jobId: last.jobId, productId: last.productId })).toString("base64");
    }
    return ok({ products: mlPage, total: mlPage.length, nextCursor: mlNextCursor, jobId: latestJobId }, origin);
  }

  // ── Generate: Start single ────────────────────────────────────────────────
  if (method === "POST" && path === "/generate/single") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);
    if (!STATE_MACHINE_ARN) return err(500, "STATE_MACHINE_ARN not configured", origin);

    const body = parseBody(event);
    const salesCode = ((body.salesCode as string) ?? "").trim().toUpperCase();
    const variantIdRaw = ((body.variantId as string) ?? "").trim();
    const resolution = (body.resolution as string) ?? "2K";
    const extras = body.extras ?? {};
    const rawSlots = body.slots as unknown;
    const slots: string[] = Array.isArray(rawSlots)
      ? (rawSlots as string[]).filter((s) => ["ls1", "ls2", "ls3"].includes(s))
      : ["ls1", "ls2", "ls3"];

    if (!salesCode) return err(400, "salesCode is required", origin);
    if (!/^[A-Z0-9\-_]+$/.test(salesCode)) return err(400, "salesCode must be alphanumeric (letters, digits, hyphens, underscores only)", origin);
    if (variantIdRaw && !/^[\w.\-]+$/.test(variantIdRaw)) return err(400, "variantId contains invalid characters", origin);
    if (!["1K", "2K", "4K"].includes(resolution)) return err(400, `resolution must be 1K, 2K, or 4K`, origin);
    if (slots.length === 0) return err(400, "At least one slot (ls1, ls2, ls3) must be selected", origin);

    // Get latest discovery jobId for DynamoDB tracking
    let dynamoJobId: string | null = null;
    try {
      const jobsRes = await dynamo.send(new ScanCommand({
        TableName: JOBS_TABLE,
        FilterExpression: "#s = :s",
        ExpressionAttributeNames: { "#s": "status" },
        ExpressionAttributeValues: marshall({ ":s": "DISCOVERY_COMPLETE" }),
        ProjectionExpression: "jobId, createdAt",
      }));
      const jobs = (jobsRes.Items ?? []).map((i) => unmarshall(i) as { jobId: string; createdAt: string });
      if (jobs.length) dynamoJobId = jobs.reduce((a, b) => (a.createdAt > b.createdAt ? a : b)).jobId;
    } catch { /* non-fatal */ }

    let cutoutUrl = "";
    let productHeroColour: string | undefined;
    let productBrand = "";
    let productRange = "";
    let existingLs1Url = "";
    let existingLs2Url = "";
    let existingLs3Url = "";
    let hasLifestyle1 = false;
    type VarRow = {
      variantId?: string;
      brand?: string;
      colour?: string;
      cutoutUrl?: string;
      excluded?: boolean;
      hasCutout?: boolean;
    };
    let variantsArr: VarRow[] = [];

    if (dynamoJobId) {
      try {
        const pRes = await dynamo.send(new QueryCommand({
          TableName: PRODUCTS_TABLE,
          KeyConditionExpression: "jobId = :jid AND productId = :pid",
          ExpressionAttributeValues: marshall({ ":jid": dynamoJobId, ":pid": salesCode }),
          ProjectionExpression: "cutoutUrl, colour, variants, skuGenerations, #p_title, #p_brand, #p_range, ls1ResultUrl, ls2ResultUrl, ls3ResultUrl, hasLifestyle1",
          ExpressionAttributeNames: { "#p_title": "title", "#p_brand": "brand", "#p_range": "range" },
          Limit: 1,
        }));
        if (pRes.Items?.length) {
          const p = unmarshall(pRes.Items[0]) as {
            cutoutUrl?: string;
            colour?: string;
            title?: string;
            brand?: string;
            range?: string;
            variants?: VarRow[];
            skuGenerations?: Record<string, {
              ls1ResultUrl?: string;
              ls2ResultUrl?: string;
              ls3ResultUrl?: string;
              hasLifestyle1?: boolean;
            }>;
            ls1ResultUrl?: string;
            ls2ResultUrl?: string;
            ls3ResultUrl?: string;
            hasLifestyle1?: boolean;
          };
          variantsArr = Array.isArray(p.variants) ? p.variants : [];

          let chosen: VarRow | undefined;
          const hasVariants = variantsArr.length > 0;

          if (hasVariants && !variantIdRaw) {
            return err(400, "variantId is required — this model has SKU variants configured", origin);
          }
          if (!hasVariants && variantIdRaw) {
            return err(400, "This product has no SKU variants synced; omit variantId or run a catalogue sync", origin);
          }

          if (hasVariants && variantIdRaw) {
            chosen = variantsArr.find((v) => String(v.variantId ?? "") === variantIdRaw);
            if (!chosen) return err(404, "Unknown variantId for this model", origin);
            if (chosen.excluded) return err(403, "This SKU brand is excluded from generation", origin);
            if (!chosen.hasCutout) return err(400, "This SKU has no cutout asset — cannot generate", origin);
            const sg = p.skuGenerations?.[variantIdRaw];
            existingLs1Url = sg?.ls1ResultUrl ?? "";
            existingLs2Url = sg?.ls2ResultUrl ?? "";
            existingLs3Url = sg?.ls3ResultUrl ?? "";
            hasLifestyle1 = sg?.hasLifestyle1 ?? false;
            cutoutUrl = chosen.cutoutUrl ?? "";
            productBrand = (chosen.brand ?? "").replace(/_/g, " ");
            productRange = p.range ?? "";
            const skuColour = (chosen.colour ?? "").trim();
            const desc = [skuColour || p.colour, p.title].filter(Boolean).join(" ");
            if (desc) productHeroColour = desc.slice(0, 200);
          } else {
            if (p.cutoutUrl) cutoutUrl = p.cutoutUrl;
            const desc = [p.colour, p.title].filter(Boolean).join(" ");
            if (desc) productHeroColour = desc.slice(0, 200);
            if (p.brand) productBrand = p.brand;
            if (p.range) productRange = p.range;
            existingLs1Url = p.ls1ResultUrl ?? "";
            existingLs2Url = p.ls2ResultUrl ?? "";
            existingLs3Url = p.ls3ResultUrl ?? "";
            hasLifestyle1 = p.hasLifestyle1 ?? false;
          }
        }
      } catch { /* non-fatal — submit-slot will derive URLs */ }
    }

    const execSlug = buildExecutionSlug(salesCode, variantIdRaw || undefined);

    // Duplicate execution guard (per parent+SKU slug)
    try {
      const runningExecs = await sfn.send(new ListExecutionsCommand({
        stateMachineArn: STATE_MACHINE_ARN,
        statusFilter: "RUNNING",
      }));
      const existing = (runningExecs.executions ?? []).find((e) => {
        const n = e.name ?? "";
        return n.startsWith(`${execSlug}-`);
      });
      if (existing) return err(409, `An execution is already running for ${execSlug}`, origin);
    } catch { /* non-fatal */ }

    const mergedExtras = productHeroColour && !(extras as Record<string, unknown>).heroColour
      ? { ...(extras as Record<string, unknown>), heroColour: productHeroColour }
      : extras;

    const jobSetId = randomUUID();
    const executionName = `${execSlug}-${jobSetId}`;
    const sfInput: Record<string, unknown> = {
      salesCode,
      ...(variantIdRaw ? { variantId: variantIdRaw } : {}),
      jobSetId,
      resolution,
      extras: mergedExtras,
      jobId: dynamoJobId,
      cutoutUrl,
      brand: productBrand,
      range: productRange,
      slots,
      existingLs1Url,
      existingLs2Url,
      existingLs3Url,
      hasLifestyle1,
    };
    const createdAt = new Date().toISOString();

    let executionArn: string;
    try {
      const res = await sfn.send(new StartExecutionCommand({
        stateMachineArn: STATE_MACHINE_ARN,
        name: executionName,
        input: JSON.stringify(sfInput),
      }));
      executionArn = res.executionArn!;
    } catch (e: unknown) {
      if ((e as { name?: string }).name === "ExecutionAlreadyExists") {
        return err(409, `Execution already exists for ${execSlug}`, origin);
      }
      return err(500, `Failed to start generation: ${e}`, origin);
    }

    if (dynamoJobId) {
      if (variantIdRaw) {
        const mapAl = skuGenerationMapAliases(variantIdRaw);
        await dynamo.send(new UpdateItemCommand({
          TableName: PRODUCTS_TABLE,
          Key: marshall({ jobId: dynamoJobId, productId: salesCode }),
          UpdateExpression:
            "SET #sg.#vk.#ea = :arn, #sg.#vk.#js = :jid, #sg.#vk.#jc = :ts, #sg.#vk.#rn = :res, #sg.#vk.#st = :st, #sg.#vk.#sgu = :u, #ps = :st, #pu = :u",
          ExpressionAttributeNames: {
            ...mapAl,
            "#ea": "executionArn",
            "#js": "jobSetId",
            "#jc": "jobCreatedAt",
            "#rn": "resolution",
            "#st": "status",
            "#sgu": "updatedAt",
            "#ps": "status",
            "#pu": "updatedAt",
          },
          ExpressionAttributeValues: marshall({
            ":arn": executionArn,
            ":jid": jobSetId,
            ":ts": createdAt,
            ":res": resolution,
            ":st": "GENERATING",
            ":u": createdAt,
          }),
        })).catch(() => {});
      } else {
        await dynamo.send(new UpdateItemCommand({
          TableName: PRODUCTS_TABLE,
          Key: marshall({ jobId: dynamoJobId, productId: salesCode }),
          UpdateExpression: "SET executionArn = :arn, jobSetId = :jid, jobCreatedAt = :ts, resolution = :res, #st = :st",
          ExpressionAttributeNames: { "#st": "status" },
          ExpressionAttributeValues: marshall({ ":arn": executionArn, ":jid": jobSetId, ":ts": createdAt, ":res": resolution, ":st": "GENERATING" }),
        })).catch(() => {});
      }
    }

    return created({
      salesCode,
      ...(variantIdRaw ? { variantId: variantIdRaw } : {}),
      jobSetId,
      executionArn,
      createdAt,
    }, origin);
  }

  // ── Generate: Batch ──────────────────────────────────────────────────────
  if (method === "POST" && path === "/generate/batch") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);
    if (!STATE_MACHINE_ARN) return err(500, "STATE_MACHINE_ARN not configured", origin);

    const body = parseBody(event);
    const salesCodes = body.salesCodes as string[] | undefined;
    const filter = body.filter as string | undefined;
    const resolution = (body.resolution as string) ?? "2K";
    const extras = body.extras ?? {};

    if (!["1K", "2K", "4K"].includes(resolution)) return err(400, "resolution must be 1K, 2K, or 4K", origin);
    if (!salesCodes?.length && !filter) return err(400, "Either salesCodes or filter is required", origin);

    // Get latest discovery jobId
    let dynamoJobId: string | null = null;
    try {
      const jobsRes = await dynamo.send(new ScanCommand({
        TableName: JOBS_TABLE,
        FilterExpression: "#s = :s",
        ExpressionAttributeNames: { "#s": "status" },
        ExpressionAttributeValues: marshall({ ":s": "DISCOVERY_COMPLETE" }),
        ProjectionExpression: "jobId, createdAt",
      }));
      const jobs = (jobsRes.Items ?? []).map((i) => unmarshall(i) as { jobId: string; createdAt: string });
      if (jobs.length) dynamoJobId = jobs.reduce((a, b) => (a.createdAt > b.createdAt ? a : b)).jobId;
    } catch { /* non-fatal */ }

    if (!dynamoJobId) return err(400, "No product sync found — run a sync first", origin);

    let targetCodes: string[] = [];

    if (salesCodes?.length) {
      targetCodes = salesCodes.map((s) => s.trim().toUpperCase()).filter(Boolean);
    } else if (filter === "missing-lifestyle" || filter === "all-with-cutout") {
      const filterExpr = filter === "missing-lifestyle"
        ? "hasCutout = :t AND hasLifestyle1 = :f"
        : "hasCutout = :t";
      const exprValues = filter === "missing-lifestyle"
        ? marshall({ ":jid": dynamoJobId, ":t": true, ":f": false })
        : marshall({ ":jid": dynamoJobId, ":t": true });

      let lastKey: Record<string, unknown> | undefined;
      do {
        const res = await dynamo.send(new QueryCommand({
          TableName: PRODUCTS_TABLE,
          KeyConditionExpression: "jobId = :jid",
          FilterExpression: filterExpr,
          ExpressionAttributeValues: exprValues,
          ProjectionExpression: "productId, #b_brand",
          ExpressionAttributeNames: { "#b_brand": "brand" },
          Limit: 1000,
          ...(lastKey ? { ExclusiveStartKey: marshall(lastKey) } : {}),
        }));
        for (const item of (res.Items ?? []).map((i) => unmarshall(i) as { productId: string; brand?: string })) {
          targetCodes.push(item.productId);
        }
        lastKey = res.LastEvaluatedKey ? unmarshall(res.LastEvaluatedKey) : undefined;
      } while (lastKey);
    }

    if (!targetCodes.length) return ok({ started: [], skipped: [], failed: [], total: 0 }, origin);

    const batchPrepByPid = new Map<string, BatchPrep>();
    try {
      let ckLastKey: Record<string, unknown> | undefined;
      do {
        const ckRes = await dynamo.send(new QueryCommand({
          TableName: PRODUCTS_TABLE,
          KeyConditionExpression: "jobId = :jid",
          ExpressionAttributeValues: marshall({ ":jid": dynamoJobId }),
          ProjectionExpression: "productId, cutoutUrl, colour, variants, skuGenerations, #p_title, #p_brand, #p_range, ls1ResultUrl, ls2ResultUrl, ls3ResultUrl, hasLifestyle1",
          ExpressionAttributeNames: { "#p_title": "title", "#p_brand": "brand", "#p_range": "range" },
          Limit: 1000,
          ...(ckLastKey ? { ExclusiveStartKey: marshall(ckLastKey) } : {}),
        }));
        for (const raw of ckRes.Items ?? []) {
          const item = unmarshall(raw) as Record<string, unknown>;
          const pid = item.productId as string;
          if (pid) batchPrepByPid.set(pid, batchPrepFromProductRow(item));
        }
        ckLastKey = ckRes.LastEvaluatedKey ? unmarshall(ckRes.LastEvaluatedKey) : undefined;
      } while (ckLastKey);
    } catch { /* non-fatal — submit-slot derives URL from Akeneo */ }

    let runningPrefixes: string[] = [];
    try {
      const runningExecs = await sfn.send(new ListExecutionsCommand({
        stateMachineArn: STATE_MACHINE_ARN,
        statusFilter: "RUNNING",
      }));
      runningPrefixes = (runningExecs.executions ?? []).map((e) => e.name ?? "");
    } catch { /* non-fatal */ }

    const started: string[] = [];
    const skipped: string[] = [];
    const failed: string[] = [];

    for (const salesCode of targetCodes) {
      const prep = batchPrepByPid.get(salesCode);
      const execSlug = buildExecutionSlug(salesCode, prep?.variantId);
      const busy = runningPrefixes.some((name) => name.startsWith(`${execSlug}-`));
      if (busy) { skipped.push(salesCode); continue; }

      const jobSetId = randomUUID();
      const executionName = `${execSlug}-${jobSetId}`;
      const batchExtras =
        prep?.hero && !(extras as Record<string, unknown>).heroColour
          ? { ...(extras as Record<string, unknown>), heroColour: prep.hero }
          : extras;

      const sfInput: Record<string, unknown> = {
        salesCode,
        ...(prep?.variantId ? { variantId: prep.variantId } : {}),
        jobSetId,
        resolution,
        extras: batchExtras,
        jobId: dynamoJobId,
        cutoutUrl: prep?.cutoutUrl ?? "",
        brand: prep?.brand ?? "",
        range: prep?.range ?? "",
        slots: ["ls1", "ls2", "ls3"],
        existingLs1Url: prep?.existingLs1 ?? "",
        existingLs2Url: prep?.existingLs2 ?? "",
        existingLs3Url: prep?.existingLs3 ?? "",
        hasLifestyle1: !!(prep?.hasLifestyle1),
      };
      const createdAt = new Date().toISOString();

      try {
        const res = await sfn.send(new StartExecutionCommand({
          stateMachineArn: STATE_MACHINE_ARN,
          name: executionName,
          input: JSON.stringify(sfInput),
        }));
        const executionArn = res.executionArn!;
        started.push(salesCode);
        if (prep?.variantId) {
          const mapAl = skuGenerationMapAliases(prep.variantId);
          dynamo.send(new UpdateItemCommand({
            TableName: PRODUCTS_TABLE,
            Key: marshall({ jobId: dynamoJobId, productId: salesCode }),
            UpdateExpression:
              "SET #sg.#vk.#ea = :arn, #sg.#vk.#js = :jid, #sg.#vk.#jc = :ts, #sg.#vk.#rn = :res, #sg.#vk.#st = :st, #sg.#vk.#sgu = :u, #ps = :st, #pu = :u",
            ExpressionAttributeNames: {
              ...mapAl,
              "#ea": "executionArn",
              "#js": "jobSetId",
              "#jc": "jobCreatedAt",
              "#rn": "resolution",
              "#st": "status",
              "#sgu": "updatedAt",
              "#ps": "status",
              "#pu": "updatedAt",
            },
            ExpressionAttributeValues: marshall({
              ":arn": executionArn,
              ":jid": jobSetId,
              ":ts": createdAt,
              ":res": resolution,
              ":st": "GENERATING",
              ":u": createdAt,
            }),
          })).catch(() => {});
        } else {
          dynamo.send(new UpdateItemCommand({
            TableName: PRODUCTS_TABLE,
            Key: marshall({ jobId: dynamoJobId, productId: salesCode }),
            UpdateExpression: "SET executionArn = :arn, jobSetId = :jid, jobCreatedAt = :ts, resolution = :res, #st = :st",
            ExpressionAttributeNames: { "#st": "status" },
            ExpressionAttributeValues: marshall({
              ":arn": executionArn,
              ":jid": jobSetId,
              ":ts": createdAt,
              ":res": resolution,
              ":st": "GENERATING",
            }),
          })).catch(() => {});
        }
      } catch (e: unknown) {
        if ((e as { name?: string }).name === "ExecutionAlreadyExists") {
          skipped.push(salesCode);
        } else {
          failed.push(salesCode);
        }
      }
    }

    return created({ started, skipped, failed, total: targetCodes.length }, origin);
  }

  // ── Generate: Execution Status ────────────────────────────────────────────
  if (method === "GET" && path.startsWith("/generate/execution-status/")) {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);

    const rawArn = decodeURIComponent(path.slice("/generate/execution-status/".length));
    if (!rawArn) return err(400, "executionArn is required", origin);

    let execution;
    try {
      execution = await sfn.send(new DescribeExecutionCommand({ executionArn: rawArn }));
    } catch (e: unknown) {
      if ((e as { name?: string }).name === "ExecutionDoesNotExist") return err(404, `Execution not found: ${rawArn}`, origin);
      return err(500, `Failed to query execution: ${e}`, origin);
    }

    const execName = execution.name ?? "";
    const lh = execName.lastIndexOf("-");
    const slug = lh > 0 ? execName.slice(0, lh) : execName;
    const jobSetId = lh > 0 ? execName.slice(lh + 1) : "unknown";

    let salesCode = slug.toUpperCase();
    let variantId: string | undefined;
    if (slug.includes("__")) {
      const parts = slug.split("__");
      salesCode = (parts[0] ?? "").trim().toUpperCase();
      variantId = parts.slice(1).join("__")?.trim() || undefined;
      if (!variantId) variantId = undefined;
    }

    const sfStatus = execution.status ?? "UNKNOWN";
    const pendingSlots = { ls1: { status: "pending" }, ls2: { status: "pending" }, ls3: { status: "pending" } };

    if (sfStatus === "RUNNING") {
      return ok({ salesCode, ...(variantId ? { variantId } : {}), jobSetId, executionArn: rawArn, executionStatus: "RUNNING", slots: pendingSlots }, origin);
    }

    if (sfStatus === "SUCCEEDED") {
      let output: Record<string, unknown> = {};
      try { output = JSON.parse(execution.output ?? "{}"); } catch { /* ignore */ }
      return ok({
        salesCode, ...(variantId ? { variantId } : {}),
        jobSetId,
        executionArn: rawArn,
        executionStatus: "SUCCEEDED",
        slots: {
          ls1: { status: "success", resultUrl: output.ls1ResultUrl ?? "" },
          ls2: { status: "success", resultUrl: output.ls2ResultUrl ?? "" },
          ls3: { status: "success", resultUrl: output.ls3ResultUrl ?? "" },
        },
        companionCutouts: output.companionCutouts ?? [],
      }, origin);
    }

    return ok({
      salesCode, ...(variantId ? { variantId } : {}),
      jobSetId,
      executionArn: rawArn,
      executionStatus: "FAILED",
      error: execution.error ?? "UnknownError",
      cause: execution.cause ?? "No details available",
      slots: { ls1: { status: "failed" }, ls2: { status: "failed" }, ls3: { status: "failed" } },
    }, origin);
  }

  // ── Generate: Style (GET) ─────────────────────────────────────────────────
  if (method === "GET" && path === "/generate/style") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);

    let activeStyle = "modern";
    try {
      const res = await ssm.send(new GetParameterCommand({ Name: SSM_STYLE_PARAM }));
      activeStyle = (res.Parameter?.Value ?? "modern").trim().toLowerCase();
    } catch { /* use default */ }

    return ok({ activeStyle, presets: STYLE_PRESETS }, origin);
  }

  // ── Generate: Style (PUT) ─────────────────────────────────────────────────
  if (method === "PUT" && path === "/generate/style") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);
    if (!claims.groups.includes("admin")) return err(403, "Forbidden", origin);

    const body = parseBody(event);
    const style = ((body.style as string) ?? "").trim().toLowerCase();
    if (!style) return err(400, "style is required", origin);

    await ssm.send(new PutParameterCommand({ Name: SSM_STYLE_PARAM, Value: style, Type: "String", Overwrite: true }));
    return ok({ activeStyle: style }, origin);
  }

  // ── Settings: Prompts (GET) ───────────────────────────────────────────────
  if (method === "GET" && path === "/settings/prompts") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);

    let activeStyle = "modern";
    let overrides: Record<string, string> = {};
    let kiePromptTemplates = { ...DEFAULT_KIE_PROMPT_TEMPLATES };
    try {
      const [styleRes, overridesRes, kieRes] = await Promise.allSettled([
        ssm.send(new GetParameterCommand({ Name: SSM_STYLE_PARAM })),
        ssm.send(new GetParameterCommand({ Name: SSM_OVERRIDES_PARAM })),
        ssm.send(new GetParameterCommand({ Name: SSM_KIE_TEMPLATES_PARAM })),
      ]);
      if (styleRes.status === "fulfilled") activeStyle = (styleRes.value.Parameter?.Value ?? "modern").trim().toLowerCase();
      if (overridesRes.status === "fulfilled" && overridesRes.value.Parameter?.Value) {
        try { overrides = JSON.parse(overridesRes.value.Parameter.Value); } catch { /* ignore */ }
      }
      if (kieRes.status === "fulfilled" && kieRes.value.Parameter?.Value) {
        try {
          kiePromptTemplates = mergeKieTemplatesFromSsm(JSON.parse(kieRes.value.Parameter.Value));
        } catch { /* keep defaults */ }
      }
    } catch { /* use defaults */ }

    return ok({ activeStyle, presets: STYLE_PRESETS, overrides, kiePromptTemplates }, origin);
  }

  // ── Settings: Prompts (PUT) ───────────────────────────────────────────────
  if (method === "PUT" && path === "/settings/prompts") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);
    if (!claims.groups.includes("admin")) return err(403, "Forbidden", origin);

    const body = parseBody(event);
    const updates: Promise<unknown>[] = [];

    if (body.activeStyle) {
      const style = ((body.activeStyle as string) ?? "").trim().toLowerCase();
      if (style) updates.push(ssm.send(new PutParameterCommand({ Name: SSM_STYLE_PARAM, Value: style, Type: "String", Overwrite: true })));
    }
    if (body.overrides !== undefined) {
      updates.push(ssm.send(new PutParameterCommand({ Name: SSM_OVERRIDES_PARAM, Value: JSON.stringify(body.overrides), Type: "String", Overwrite: true })));
    }
    if (body.kiePromptTemplates !== undefined) {
      const merged = mergeKieTemplatesFromSsm(body.kiePromptTemplates);
      updates.push(
        ssm.send(
          new PutParameterCommand({
            Name: SSM_KIE_TEMPLATES_PARAM,
            Value: JSON.stringify(merged),
            Type: "String",
            Overwrite: true,
          }),
        ),
      );
    }

    await Promise.all(updates);
    return ok({ saved: true }, origin);
  }

  // ── Review: Update approval status ───────────────────────────────────────
  if (method === "PUT" && path.startsWith("/review/")) {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);

    const salesCode = decodeURIComponent(path.slice("/review/".length)).toUpperCase();
    if (!salesCode) return err(400, "salesCode is required", origin);

    const body = parseBody(event);
    const reviewStatus = (body.reviewStatus as string ?? "").toUpperCase();
    if (!["APPROVED", "REJECTED", "PENDING"].includes(reviewStatus)) {
      return err(400, "reviewStatus must be APPROVED, REJECTED, or PENDING", origin);
    }

    // Get latest discovery jobId
    let dynamoJobId: string | null = null;
    try {
      const jobsRes = await dynamo.send(new ScanCommand({
        TableName: JOBS_TABLE,
        FilterExpression: "#s = :s",
        ExpressionAttributeNames: { "#s": "status" },
        ExpressionAttributeValues: marshall({ ":s": "DISCOVERY_COMPLETE" }),
        ProjectionExpression: "jobId, createdAt",
      }));
      const jobs = (jobsRes.Items ?? []).map((i) => unmarshall(i) as { jobId: string; createdAt: string });
      if (jobs.length) dynamoJobId = jobs.reduce((a, b) => (a.createdAt > b.createdAt ? a : b)).jobId;
    } catch { /* non-fatal */ }

    if (!dynamoJobId) return err(404, "No product sync found", origin);

    const damUrls = (body.damUrls ?? {}) as { ls1?: string; ls2?: string; ls3?: string };
    for (const [slot, url] of Object.entries(damUrls)) {
      if (url && !/^https?:\/\/.+/.test(url)) {
        return err(400, `damUrls.${slot} must be a valid HTTP/HTTPS URL`, origin);
      }
    }
    const exprParts = ["reviewStatus = :rs", "reviewedAt = :ra", "reviewedBy = :rb"];
    const exprValues: Record<string, unknown> = {
      ":rs": reviewStatus,
      ":ra": new Date().toISOString(),
      ":rb": claims.email,
    };
    if (damUrls.ls1) { exprParts.push("ls1DamUrl = :d1"); exprValues[":d1"] = damUrls.ls1; }
    if (damUrls.ls2) { exprParts.push("ls2DamUrl = :d2"); exprValues[":d2"] = damUrls.ls2; }
    if (damUrls.ls3) { exprParts.push("ls3DamUrl = :d3"); exprValues[":d3"] = damUrls.ls3; }

    await dynamo.send(new UpdateItemCommand({
      TableName: PRODUCTS_TABLE,
      Key: marshall({ jobId: dynamoJobId, productId: salesCode }),
      UpdateExpression: `SET ${exprParts.join(", ")}`,
      ExpressionAttributeValues: marshall(exprValues),
    }));

    return ok({ salesCode, reviewStatus, damUrls }, origin);
  }

  // ── Stats ─────────────────────────────────────────────────────────────────
  if (method === "GET" && path === "/stats") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);

    // Find latest DISCOVERY_COMPLETE job
    const jobsRes = await dynamo.send(new ScanCommand({
      TableName: JOBS_TABLE,
      FilterExpression: "#s = :s",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: marshall({ ":s": "DISCOVERY_COMPLETE" }),
    }));
    if (!jobsRes.Items?.length) {
      return ok({ total: 0, withCutout: 0, withoutCutout: 0, generation: { pending: 0, generating: 0, generated: 0, failed: 0 }, review: { approved: 0, rejected: 0, pending: 0, notGenerated: 0 } }, origin);
    }

    const jobs = jobsRes.Items.map((i) => unmarshall(i) as { jobId: string; createdAt: string });
    const latestJobId = jobs.reduce((a, b) => (a.createdAt > b.createdAt ? a : b)).jobId;

    // Fetch all products for latest job (projection only — no image data)
    const allItems: Array<{ status?: string; hasCutout?: boolean; reviewStatus?: string }> = [];
    let lastKey: Record<string, unknown> | undefined;
    do {
      const res = await dynamo.send(new QueryCommand({
        TableName: PRODUCTS_TABLE,
        KeyConditionExpression: "jobId = :jid",
        ExpressionAttributeValues: marshall({ ":jid": latestJobId }),
        ProjectionExpression: "#s, hasCutout, reviewStatus",
        ExpressionAttributeNames: { "#s": "status" },
        ExclusiveStartKey: lastKey ? marshall(lastKey) : undefined,
      }));
      (res.Items ?? []).forEach((i) => allItems.push(unmarshall(i) as any));
      lastKey = res.LastEvaluatedKey ? unmarshall(res.LastEvaluatedKey) : undefined;
    } while (lastKey);

    const total = allItems.length;
    const withCutout = allItems.filter((p) => p.hasCutout).length;
    const withoutCutout = total - withCutout;

    const generation = { pending: 0, generating: 0, generated: 0, failed: 0 };
    const review = { approved: 0, rejected: 0, pending: 0, notGenerated: 0 };

    for (const p of allItems) {
      const st = (p.status ?? "PENDING").toUpperCase();
      if (st === "GENERATING") generation.generating++;
      else if (st === "GENERATED") generation.generated++;
      else if (st === "FAILED") generation.failed++;
      else generation.pending++;

      if (st !== "GENERATED") {
        review.notGenerated++;
      } else {
        const rs = (p.reviewStatus ?? "").toUpperCase();
        if (rs === "APPROVED") review.approved++;
        else if (rs === "REJECTED") review.rejected++;
        else review.pending++;
      }
    }

    return ok({ total, withCutout, withoutCutout, generation, review }, origin);
  }

  // ── Upload ────────────────────────────────────────────────────────────────
  if (method === "POST" && path === "/upload") {
    const claims = await verifyToken(event);
    if (!claims) return err(401, "Unauthorized", origin);

    const body = parseBody(event);
    const salesCode = ((body.salesCode as string) ?? "").toUpperCase();
    const slot = (body.slot as string) ?? "ls1";
    const sourceUrl = (body.sourceUrl as string) ?? "";
    const folder = (body.folder as string) ?? "/";
    const brand = body.brand as string | undefined;
    const family = body.family as string | undefined;

    if (!salesCode || !sourceUrl) return err(400, "salesCode and sourceUrl are required", origin);
    if (!sourceUrl.startsWith("http")) return err(400, "sourceUrl must be a valid HTTP URL", origin);

    try {
      const result = await uploadFromUrl({ salesCode, slot, sourceUrl, folder, brand, family });
      return ok(result, origin);
    } catch (e) {
      return err(502, `Upload failed: ${e}`, origin);
    }
  }

  return err(404, "Not found", origin);
}
