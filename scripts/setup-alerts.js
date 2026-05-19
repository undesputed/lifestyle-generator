/**
 * One-time setup: creates an SNS topic and CloudWatch alarm on the DLQ.
 * Run once after infrastructure is created:
 *   node scripts/setup-alerts.js
 */
import { SNSClient, CreateTopicCommand, SubscribeCommand } from "@aws-sdk/client-sns";
import { CloudWatchClient, PutMetricAlarmCommand } from "@aws-sdk/client-cloudwatch";
import { config } from "dotenv";

config();

const REGION = "eu-west-2";
const DLQ_NAME = "lifestyle-generator-dlq";
const ALERT_EMAIL = process.env.ALERT_EMAIL;

if (!ALERT_EMAIL) {
  console.error("ALERT_EMAIL not set in .env");
  process.exit(1);
}

const sns = new SNSClient({ region: REGION });
const cw = new CloudWatchClient({ region: REGION });

async function setup() {
  const topic = await sns.send(new CreateTopicCommand({ Name: "lifestyle-generator-alerts" }));
  const topicArn = topic.TopicArn;
  console.log("SNS topic:", topicArn);

  await sns.send(new SubscribeCommand({ TopicArn: topicArn, Protocol: "email", Endpoint: ALERT_EMAIL }));
  console.log(`Subscription confirmation sent to ${ALERT_EMAIL}`);

  await cw.send(new PutMetricAlarmCommand({
    AlarmName: "lifestyle-generator-dlq-not-empty",
    AlarmDescription: "Messages in DLQ — processing failures need attention",
    Namespace: "AWS/SQS",
    MetricName: "ApproximateNumberOfMessagesVisible",
    Dimensions: [{ Name: "QueueName", Value: DLQ_NAME }],
    Statistic: "Sum",
    Period: 300,
    EvaluationPeriods: 1,
    Threshold: 1,
    ComparisonOperator: "GreaterThanOrEqualToThreshold",
    AlarmActions: [topicArn],
    TreatMissingData: "notBreaching",
  }));
  console.log("CloudWatch alarm created.");
}

setup().catch((e) => { console.error(e); process.exit(1); });
