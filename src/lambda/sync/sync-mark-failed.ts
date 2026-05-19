/**
 * sync-mark-failed
 * Step Functions Catch terminal — marks job FAILED.
 * Input: { jobId: string, error: { Error: string, Cause: string } }
 */
import { DynamoDBClient, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";

const client = new DynamoDBClient({ region: process.env.AWS_REGION ?? "eu-west-2" });
const TABLE = process.env.DYNAMO_JOBS_TABLE ?? "lifestyle_generation_job";

export async function handler(event: {
  jobId?: string;
  error?: { Error?: string; Cause?: string };
}) {
  const jobId = event.jobId ?? "unknown";
  const errorInfo = event.error ?? {};
  const errorType = errorInfo.Error ?? "UnknownError";
  const cause = errorInfo.Cause ?? "No cause provided";
  const statusReason = `${errorType}: ${cause}`.slice(0, 1000);

  console.error(`MarkFailed: job=${jobId} error=${errorType} cause=${cause.slice(0, 200)}`);

  try {
    await client.send(new UpdateItemCommand({
      TableName: TABLE,
      Key: marshall({ jobId }),
      UpdateExpression: "SET #s = :s, statusReason = :r, lastUpdatedAt = :ts",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: marshall({
        ":s": "FAILED",
        ":r": statusReason,
        ":ts": new Date().toISOString(),
      }),
    }));
    console.info(`Job ${jobId} marked FAILED`);
  } catch (err) {
    console.warn(`Could not mark job ${jobId} FAILED in DynamoDB:`, err);
  }

  return { jobId, status: "FAILED", statusReason };
}
