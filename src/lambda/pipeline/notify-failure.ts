/**
 * pipeline-notify-failure
 * Step Functions: NotifyFailure (Catch handler)
 * Marks FAILED — root row or skuGenerations[variantId]. Never raises.
 */
import { DynamoDBClient, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { SNSClient, PublishCommand } from "@aws-sdk/client-sns";
import { marshall } from "@aws-sdk/util-dynamodb";
import { skuGenerationMapAliases } from "./sku-generation-dynamo.js";

const REGION = process.env.AWS_REGION ?? "eu-west-2";
const TABLE = process.env.DYNAMO_PRODUCTS_TABLE ?? "lifestyle_generation_products";
const SNS_TOPIC_ARN = process.env.SNS_FAILURE_TOPIC_ARN ?? "";

const dynamo = new DynamoDBClient({ region: REGION });
const sns = new SNSClient({ region: REGION });

async function markSkuFailed(
  jobId: string,
  salesCode: string,
  variantId: string,
  reason: string,
): Promise<void> {
  try {
    const mapAl = skuGenerationMapAliases(variantId);
    await dynamo.send(new UpdateItemCommand({
      TableName: TABLE,
      Key: marshall({ jobId, productId: salesCode }),
      UpdateExpression:
        "SET #sg.#vk.#skt = :f, #sg.#vk.#sgr = :r, #sg.#vk.#sgu = :u, #ps = :f, #pu = :u",
      ExpressionAttributeNames: {
        ...mapAl,
        "#skt": "status",
        "#sgr": "failureReason",
        "#sgu": "updatedAt",
        "#ps": "status",
        "#pu": "updatedAt",
      },
      ExpressionAttributeValues: marshall({
        ":f": "FAILED",
        ":r": reason.slice(0, 1000),
        ":u": new Date().toISOString(),
      }),
    }));
    console.info(`Marked ${salesCode} variant ${variantId} FAILED job ${jobId}`);
  } catch (err) {
    console.warn(`Could not mark ${salesCode}/${variantId} FAILED:`, err);
  }
}

async function markProductFailed(jobId: string, salesCode: string, reason: string): Promise<void> {
  try {
    await dynamo.send(new UpdateItemCommand({
      TableName: TABLE,
      Key: marshall({ jobId, productId: salesCode }),
      UpdateExpression: "SET #s = :s, #u = :u, #r = :r",
      ExpressionAttributeNames: { "#s": "status", "#u": "updatedAt", "#r": "failureReason" },
      ExpressionAttributeValues: marshall({
        ":s": "FAILED",
        ":u": new Date().toISOString(),
        ":r": reason.slice(0, 1000),
      }),
    }));
    console.info(`Marked ${salesCode} FAILED under job ${jobId}`);
  } catch (err) {
    console.warn(`Could not mark ${salesCode} FAILED (job=${jobId}):`, err);
  }
}

async function publishSns(
  salesCode: string,
  jobId: string,
  variantId: string | undefined,
  errorType: string,
  cause: string,
): Promise<void> {
  if (!SNS_TOPIC_ARN) return;
  const label = variantId ? `${salesCode} / variant ${variantId}` : salesCode;
  try {
    await sns.send(new PublishCommand({
      TopicArn: SNS_TOPIC_ARN,
      Subject: `[Lifestyle Generator] Image pipeline FAILED — ${label}`,
      Message: JSON.stringify({
        subject: `Lifestyle Generator Pipeline Failure — ${label}`,
        salesCode,
        variantId,
        jobId,
        errorType,
        cause,
        timestamp: new Date().toISOString(),
        runbook:
          "1. Check Step Functions execution history in AWS Console.\n" +
          "2. Look for the failed state and inspect input/output.\n" +
          "3. Common causes: kie.ai rate limit, DynamoDB write error, invalid product data.",
      }, null, 2),
    }));
    console.info(`SNS failure notification sent for ${label}`);
  } catch (err) {
    console.error(`SNS publish failed for ${label}:`, err);
  }
}

export async function handler(event: Record<string, unknown>) {
  const salesCode = ((event.salesCode as string) ?? "UNKNOWN").toUpperCase();
  const jobId = event.jobId as string | undefined;
  const variantIdRaw = event.variantId as string | undefined;
  const variantId = variantIdRaw?.trim();

  const errorInfo = event.errorInfo as Record<string, string | undefined> | undefined;
  const errorType =
    typeof errorInfo?.Error === "string" ? errorInfo.Error : "UnknownError";
  const causeRaw = errorInfo?.Cause;
  let cause =
    typeof causeRaw === "string" ? causeRaw : "No cause details available";

  if (cause.length > 3500 && cause.includes("States.TaskFailed")) {
    try {
      const parsed = JSON.parse(cause);
      cause = typeof parsed === "object" ? JSON.stringify(parsed) : String(parsed);
      if (cause.length > 4500) cause = cause.slice(0, 4500) + "…";
    } catch {
      cause = cause.slice(0, 3500);
    }
  }

  console.error(
    `Pipeline failure: salesCode=${salesCode} variantId=${variantId ?? "(none)"} jobId=${jobId} error=${errorType}`,
  );

  const reasonStr = `${errorType}: ${cause}`;
  if (jobId && variantId) {
    await markSkuFailed(jobId, salesCode, variantId, reasonStr);
  } else if (jobId) {
    await markProductFailed(jobId, salesCode, reasonStr);
  } else {
    console.warn(`No jobId for ${salesCode} — skipping DynamoDB update`);
  }

  await publishSns(salesCode, jobId ?? "unknown", variantId, errorType, cause);

  return {
    notified: true,
    salesCode,
    variantId,
    errorType,
    cause: typeof cause === "string" ? cause.slice(0, 500) : "",
  };
}
