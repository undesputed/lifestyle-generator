/**
 * sync-mark-complete
 * Step Functions terminal task — marks job DISCOVERY_COMPLETE.
 * Input: { jobId: string, totalFetched: number }
 */
import { DynamoDBClient, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";

const client = new DynamoDBClient({ region: process.env.AWS_REGION ?? "eu-west-2" });
const TABLE = process.env.DYNAMO_JOBS_TABLE ?? "lifestyle_generation_job";

export async function handler(event: { jobId: string; totalFetched?: number }) {
  const { jobId, totalFetched = 0 } = event;
  console.info(`MarkComplete: job=${jobId} totalProducts=${totalFetched}`);

  try {
    await client.send(new UpdateItemCommand({
      TableName: TABLE,
      Key: marshall({ jobId }),
      UpdateExpression: "SET #s = :s, totalProducts = :tp, lastUpdatedAt = :ts",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: marshall({
        ":s": "DISCOVERY_COMPLETE",
        ":tp": totalFetched,
        ":ts": new Date().toISOString(),
      }),
    }));
    console.info(`Job ${jobId} marked DISCOVERY_COMPLETE (${totalFetched} products)`);
  } catch (err) {
    console.error(`Failed to mark job ${jobId} DISCOVERY_COMPLETE (products already written):`, err);
  }

  return { jobId, status: "DISCOVERY_COMPLETE", totalProducts: totalFetched };
}
