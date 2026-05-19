/**
 * pipeline-update-status
 * Step Functions: UpdateStatusGenerating
 * Marks GENERATING — root product row when no variantId, else nested skuGenerations[variantId].
 */
import { DynamoDBClient, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";
import { skuGenerationMapAliases } from "./sku-generation-dynamo.js";

const client = new DynamoDBClient({ region: process.env.AWS_REGION ?? "eu-west-2" });
const TABLE = process.env.DYNAMO_PRODUCTS_TABLE ?? "lifestyle_generation_products";

export async function handler(event: Record<string, unknown>) {
  const salesCode = (event.salesCode as string).toUpperCase();
  const jobId = event.jobId as string | undefined;
  const variantIdRaw = event.variantId as string | undefined;
  const variantId = variantIdRaw?.trim();

  if (!jobId) {
    console.warn(`Missing jobId — skipping DynamoDB update for ${salesCode}`);
    return { ...event, salesCode, jobId };
  }

  const now = new Date().toISOString();

  try {
    if (variantId) {
      const mapAl = skuGenerationMapAliases(variantId);
      // Step 1: ensure skuGenerations map exists (DynamoDB can't navigate into a missing attribute)
      await client.send(new UpdateItemCommand({
        TableName: TABLE,
        Key: marshall({ jobId, productId: salesCode }),
        UpdateExpression: "SET #sg = if_not_exists(#sg, :emptyMap), #ps = :g, #pu = :u",
        ExpressionAttributeNames: { "#sg": "skuGenerations", "#ps": "status", "#pu": "updatedAt" },
        ExpressionAttributeValues: marshall({ ":emptyMap": {}, ":g": "GENERATING", ":u": now }),
      }));
      // Step 2: write variant entry (skuGenerations map now guaranteed to exist)
      await client.send(new UpdateItemCommand({
        TableName: TABLE,
        Key: marshall({ jobId, productId: salesCode }),
        UpdateExpression: "SET #sg.#vk = if_not_exists(#sg.#vk, :init)",
        ExpressionAttributeNames: { ...mapAl },
        ExpressionAttributeValues: marshall({ ":init": { status: "GENERATING", updatedAt: now } }),
      }));
      console.info(
        `UpdateStatusGenerating: ${salesCode} variant ${variantId} → GENERATING jobId=${jobId}`,
      );
    } else {
      await client.send(
        new UpdateItemCommand({
          TableName: TABLE,
          Key: marshall({ jobId, productId: salesCode }),
          UpdateExpression: "SET #s = :s, #u = :u",
          ExpressionAttributeNames: { "#s": "status", "#u": "updatedAt" },
          ExpressionAttributeValues: marshall({
            ":s": "GENERATING",
            ":u": now,
          }),
        }),
      );
      console.info(`UpdateStatusGenerating: ${salesCode} → GENERATING jobId=${jobId}`);
    }
  } catch (err) {
    console.warn(`Could not update GENERATING for ${salesCode} (pipeline continues):`, err);
  }

  return { ...event, salesCode, jobId };
}
