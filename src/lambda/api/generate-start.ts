/**
 * generate-start
 * POST /generate/single
 * Starts one Step Functions execution and returns 202 immediately.
 */
import { SFNClient, StartExecutionCommand, ListExecutionsCommand } from "@aws-sdk/client-sfn";
import { DynamoDBClient, ScanCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";
import { randomUUID } from "crypto";

const REGION = process.env.AWS_REGION ?? "eu-west-2";
const STATE_MACHINE_ARN = process.env.STATE_MACHINE_ARN ?? "";
const JOBS_TABLE = process.env.DYNAMO_JOBS_TABLE ?? "lifestyle_generation_job";
const PRODUCTS_TABLE = process.env.DYNAMO_PRODUCTS_TABLE ?? "lifestyle_generation_products";

const sfn = new SFNClient({ region: REGION });
const dynamo = new DynamoDBClient({ region: REGION });

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Content-Type": "application/json",
};

function resp(status: number, body: unknown): APIGatewayProxyResultV2 {
  return { statusCode: status, headers: CORS, body: JSON.stringify(body) };
}

async function getLatestDiscoveryJobId(): Promise<string | null> {
  try {
    const res = await dynamo.send(new ScanCommand({
      TableName: JOBS_TABLE,
      FilterExpression: "#s = :s",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: marshall({ ":s": "DISCOVERY_COMPLETE" }),
      ProjectionExpression: "jobId, createdAt",
    }));
    const items = (res.Items ?? []).map((i) => unmarshall(i) as { jobId: string; createdAt: string });
    if (!items.length) return null;
    return items.reduce((a, b) => (a.createdAt > b.createdAt ? a : b)).jobId;
  } catch {
    return null;
  }
}

async function isExecutionRunning(salesCode: string): Promise<[boolean, string | null]> {
  try {
    const res = await sfn.send(new ListExecutionsCommand({
      stateMachineArn: STATE_MACHINE_ARN,
      statusFilter: "RUNNING",
    }));
    for (const ex of res.executions ?? []) {
      if (ex.name?.startsWith(`${salesCode}-`)) return [true, ex.executionArn ?? null];
    }
  } catch { /* non-fatal */ }
  return [false, null];
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(event.body ?? "{}");
  } catch {
    return resp(400, { detail: "Request body must be valid JSON" });
  }

  const salesCode = ((body.salesCode as string) ?? "").trim().toUpperCase();
  const resolution = (body.resolution as string) ?? "2K";
  const extras = body.extras ?? {};

  if (!salesCode) return resp(400, { detail: "salesCode is required" });
  if (!["1K", "2K", "4K"].includes(resolution)) {
    return resp(400, { detail: `resolution must be 1K, 2K, or 4K — got ${resolution}` });
  }

  const [running, existingArn] = await isExecutionRunning(salesCode);
  if (running) {
    return resp(409, { detail: `An execution is already running for ${salesCode}`, executionArn: existingArn });
  }

  const dynamoJobId = await getLatestDiscoveryJobId();
  const jobSetId = randomUUID();
  const executionName = `${salesCode}-${jobSetId}`;
  const sfInput = { salesCode, jobSetId, resolution, extras, jobId: dynamoJobId };

  let executionArn: string;
  try {
    const res = await sfn.send(new StartExecutionCommand({
      stateMachineArn: STATE_MACHINE_ARN,
      name: executionName,
      input: JSON.stringify(sfInput),
    }));
    executionArn = res.executionArn!;
  } catch (err: unknown) {
    if ((err as { name?: string }).name === "ExecutionAlreadyExists") {
      return resp(409, { detail: `An execution already exists for ${salesCode}` });
    }
    console.error("Failed to start Step Functions execution:", err);
    return resp(500, { detail: `Failed to start generation: ${err}` });
  }

  const createdAt = new Date().toISOString();

  if (dynamoJobId) {
    try {
      await dynamo.send(new UpdateItemCommand({
        TableName: PRODUCTS_TABLE,
        Key: marshall({ jobId: dynamoJobId, productId: salesCode }),
        UpdateExpression:
          "SET executionArn = :arn, jobSetId = :jid, jobCreatedAt = :ts, resolution = :res, #st = :st",
        ExpressionAttributeNames: { "#st": "status" },
        ExpressionAttributeValues: marshall({
          ":arn": executionArn, ":jid": jobSetId,
          ":ts": createdAt, ":res": resolution, ":st": "GENERATING",
        }),
      }));
    } catch (err) {
      console.warn("Failed to save job metadata to products table:", err);
    }
  }

  console.info(`Execution started: salesCode=${salesCode} jobSetId=${jobSetId} arn=${executionArn}`);
  return resp(202, { salesCode, jobSetId, executionArn, createdAt });
}
