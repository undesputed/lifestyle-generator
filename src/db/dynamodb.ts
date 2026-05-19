import {
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  UpdateItemCommand,
  QueryCommand,
  ScanCommand,
  BatchWriteItemCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import type { Job, Product } from "../types/index.js";

const REGION = process.env.AWS_REGION ?? "eu-west-2";
const JOBS_TABLE = process.env.DYNAMO_JOBS_TABLE ?? "lifestyle_generation_job";
const PRODUCTS_TABLE = process.env.DYNAMO_PRODUCTS_TABLE ?? "lifestyle_generation_products";

const client = new DynamoDBClient({ region: REGION });

function now(): string {
  return new Date().toISOString();
}

function buildUpdateExpr(fields: Record<string, unknown>): {
  UpdateExpression: string;
  ExpressionAttributeNames: Record<string, string>;
  ExpressionAttributeValues: Record<string, unknown>;
} {
  const allFields = { ...fields, lastUpdatedAt: now() };
  const parts: string[] = [];
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  Object.entries(allFields).forEach(([key, val], i) => {
    parts.push(`#f${i} = :v${i}`);
    names[`#f${i}`] = key;
    values[`:v${i}`] = val;
  });
  return {
    UpdateExpression: "SET " + parts.join(", "),
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: values,
  };
}

// ── Jobs table ────────────────────────────────────────────────────────────────

export async function putJob(item: Job): Promise<void> {
  await client.send(new PutItemCommand({
    TableName: JOBS_TABLE,
    Item: marshall(item, { removeUndefinedValues: true }),
  }));
}

export async function getJob(jobId: string): Promise<Job | null> {
  const res = await client.send(new GetItemCommand({
    TableName: JOBS_TABLE,
    Key: marshall({ jobId }),
  }));
  return res.Item ? (unmarshall(res.Item) as Job) : null;
}

export async function updateJob(jobId: string, fields: Record<string, unknown>): Promise<void> {
  const { UpdateExpression, ExpressionAttributeNames, ExpressionAttributeValues } =
    buildUpdateExpr(fields);
  await client.send(new UpdateItemCommand({
    TableName: JOBS_TABLE,
    Key: marshall({ jobId }),
    UpdateExpression,
    ExpressionAttributeNames,
    ExpressionAttributeValues: marshall(ExpressionAttributeValues, { removeUndefinedValues: true }),
  }));
}

export async function getLatestJob(): Promise<Job | null> {
  const res = await client.send(new ScanCommand({
    TableName: JOBS_TABLE,
    FilterExpression: "#s = :s",
    ExpressionAttributeNames: { "#s": "status" },
    ExpressionAttributeValues: marshall({ ":s": "DISCOVERY_COMPLETE" }),
  }));
  const items = (res.Items ?? []).map((i) => unmarshall(i) as Job);
  if (!items.length) return null;
  return items.reduce((a, b) => (a.createdAt > b.createdAt ? a : b));
}

export async function listRunningJobs(): Promise<Job[]> {
  const res = await client.send(new ScanCommand({
    TableName: JOBS_TABLE,
    FilterExpression: "#s = :s",
    ExpressionAttributeNames: { "#s": "status" },
    ExpressionAttributeValues: marshall({ ":s": "DISCOVERY_RUNNING" }),
  }));
  return (res.Items ?? []).map((i) => unmarshall(i) as Job);
}

// ── Products table ────────────────────────────────────────────────────────────

export async function putProduct(item: Product): Promise<void> {
  await client.send(new PutItemCommand({
    TableName: PRODUCTS_TABLE,
    Item: marshall(item, { removeUndefinedValues: true }),
  }));
}

export async function getProduct(jobId: string, productId: string): Promise<Product | null> {
  const res = await client.send(new GetItemCommand({
    TableName: PRODUCTS_TABLE,
    Key: marshall({ jobId, productId }),
  }));
  return res.Item ? (unmarshall(res.Item) as Product) : null;
}

export async function updateProduct(
  jobId: string,
  productId: string,
  fields: Record<string, unknown>,
): Promise<void> {
  const all = { ...fields, updatedAt: now() };
  const parts: string[] = [];
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  Object.entries(all).forEach(([key, val], i) => {
    parts.push(`#f${i} = :v${i}`);
    names[`#f${i}`] = key;
    values[`:v${i}`] = val;
  });
  await client.send(new UpdateItemCommand({
    TableName: PRODUCTS_TABLE,
    Key: marshall({ jobId, productId }),
    UpdateExpression: "SET " + parts.join(", "),
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: marshall(values, { removeUndefinedValues: true }),
  }));
}

export async function listProductsByJob(
  jobId: string,
  limit = 500,
  cursor?: Record<string, unknown>,
): Promise<{ items: Product[]; nextCursor: Record<string, unknown> | null }> {
  const results: Product[] = [];
  let lastKey: Record<string, unknown> | undefined = cursor;

  while (results.length < limit) {
    const res = await client.send(new QueryCommand({
      TableName: PRODUCTS_TABLE,
      KeyConditionExpression: "jobId = :jid",
      ExpressionAttributeValues: marshall({ ":jid": jobId }),
      Limit: Math.min(limit - results.length, 500),
      ...(lastKey ? { ExclusiveStartKey: marshall(lastKey) } : {}),
    }));
    results.push(...(res.Items ?? []).map((i) => unmarshall(i) as Product));
    if (!res.LastEvaluatedKey) { lastKey = undefined; break; }
    lastKey = unmarshall(res.LastEvaluatedKey);
  }

  return {
    items: results,
    nextCursor: lastKey ?? null,
  };
}

export async function batchPutProducts(items: Product[]): Promise<void> {
  const CHUNK = 25;
  for (let i = 0; i < items.length; i += CHUNK) {
    const chunk = items.slice(i, i + CHUNK);
    await client.send(new BatchWriteItemCommand({
      RequestItems: {
        [PRODUCTS_TABLE]: chunk.map((item) => ({
          PutRequest: { Item: marshall(item, { removeUndefinedValues: true }) },
        })),
      },
    }));
  }
}
