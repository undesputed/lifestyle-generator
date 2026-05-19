import { DynamoDBClient, ScanCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import { marshall } from "@aws-sdk/util-dynamodb";
import { randomUUID } from "crypto";

const dynamo = new DynamoDBClient({ region: process.env.AWS_REGION ?? "eu-west-2" });
const sqs    = new SQSClient({ region: process.env.AWS_REGION ?? "eu-west-2" });

const JOBS_TABLE    = process.env.DYNAMO_JOBS_TABLE ?? "lifestyle_generation_job";
const SQS_QUEUE_URL = process.env.SQS_QUEUE_URL    ?? "";

export async function handler() {
  const runningRes = await dynamo.send(new ScanCommand({
    TableName: JOBS_TABLE,
    FilterExpression: "#s = :s",
    ExpressionAttributeNames: { "#s": "status" },
    ExpressionAttributeValues: marshall({ ":s": "DISCOVERY_RUNNING" }),
  }));

  if ((runningRes.Items ?? []).length > 0) {
    console.info("Scheduled sync skipped — a sync is already running.");
    return;
  }

  const jobId = randomUUID();
  const now   = new Date().toISOString();

  await dynamo.send(new UpdateItemCommand({
    TableName: JOBS_TABLE,
    Key: marshall({ jobId }),
    UpdateExpression: "SET createdAt = :ca, lastUpdatedAt = :lu, #s = :s, totalProducts = :tp, requestedBy = :rb",
    ExpressionAttributeNames: { "#s": "status" },
    ExpressionAttributeValues: marshall({
      ":ca": now, ":lu": now, ":s": "DISCOVERY_RUNNING", ":tp": 0, ":rb": "scheduler",
    }),
  }));

  await sqs.send(new SendMessageCommand({
    QueueUrl: SQS_QUEUE_URL,
    MessageBody: JSON.stringify({ type: "SYNC_RUN", jobId, hardReset: false }),
  }));

  console.info(`Scheduled sync started: jobId=${jobId}`);
}
