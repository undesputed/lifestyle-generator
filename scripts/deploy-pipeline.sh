#!/usr/bin/env bash
# Deploy all pipeline Lambda functions + Step Functions state machine.
# Run from the repo root: bash scripts/deploy-pipeline.sh
set -euo pipefail

PROFILE=lifestyle-generator
REGION=eu-west-2
ACCOUNT_ID=781856668016
LAMBDA_ROLE_ARN="arn:aws:iam::${ACCOUNT_ID}:role/roxor-api-lambda-role"
SFN_ROLE_NAME="lifestyle-sfn-execution-role"
SFN_ROLE_ARN="arn:aws:iam::${ACCOUNT_ID}:role/${SFN_ROLE_NAME}"
STATE_MACHINE_NAME="lifestyle-image-pipeline"
SQS_QUEUE_ARN="arn:aws:sqs:${REGION}:${ACCOUNT_ID}:lifestyle-generator-queue"
API_LAMBDA="lifestyle-generator-api"

# Load env vars for Lambda configuration (handles spaces around = and quoted values)
while IFS= read -r line || [ -n "$line" ]; do
  # Skip comments and blank lines
  [[ "$line" =~ ^[[:space:]]*# ]] && continue
  [[ -z "${line// }" ]] && continue
  # Normalise: strip spaces around =, remove surrounding quotes
  key=$(echo "$line" | sed 's/[[:space:]]*=[[:space:]]*/=/' | cut -d= -f1)
  val=$(echo "$line" | sed 's/[[:space:]]*=[[:space:]]*/=/' | cut -d= -f2- | sed 's/^["'"'"']\(.*\)["'"'"']$/\1/')
  [[ -n "$key" ]] && export "$key=$val" 2>/dev/null || true
done < .env

echo "==> Building all Lambda functions..."
node scripts/build-lambdas.js

# ── Helper: create or update a Lambda function ───────────────────────────────
deploy_lambda() {
  local name=$1
  local src_file=$2
  local handler=$3
  local timeout=${4:-30}
  local memory=${5:-256}
  shift 5
  local env_vars="$*"

  local zip_path="dist/zips/${name}.zip"
  mkdir -p dist/zips

  # Build zip with file at root (handler uses basename without .js)
  local basename
  basename=$(basename "$src_file")
  (cd "$(dirname "$src_file")" && zip -q "../zips/${name}.zip" "$basename")

  if aws lambda get-function --function-name "$name" --region "$REGION" --profile "$PROFILE" > /dev/null 2>&1; then
    echo "  Updating: $name"
    aws lambda update-function-code \
      --function-name "$name" \
      --zip-file "fileb://${zip_path}" \
      --region "$REGION" \
      --profile "$PROFILE" > /dev/null
    aws lambda wait function-updated \
      --function-name "$name" \
      --region "$REGION" \
      --profile "$PROFILE"
    aws lambda update-function-configuration \
      --function-name "$name" \
      --handler "$handler" \
      --timeout "$timeout" \
      --memory-size "$memory" \
      --environment "Variables={${env_vars}}" \
      --region "$REGION" \
      --profile "$PROFILE" > /dev/null
  else
    echo "  Creating: $name"
    aws lambda create-function \
      --function-name "$name" \
      --runtime nodejs20.x \
      --role "$LAMBDA_ROLE_ARN" \
      --handler "$handler" \
      --zip-file "fileb://${zip_path}" \
      --timeout "$timeout" \
      --memory-size "$memory" \
      --environment "Variables={${env_vars}}" \
      --region "$REGION" \
      --profile "$PROFILE" > /dev/null
    echo "    Waiting for $name to become active..."
    aws lambda wait function-active \
      --function-name "$name" \
      --region "$REGION" \
      --profile "$PROFILE"
  fi
}

# ── Pipeline Lambdas ──────────────────────────────────────────────────────────
echo ""
echo "==> Deploying pipeline Lambda functions..."

DYNAMO_PRODUCTS="DYNAMO_PRODUCTS_TABLE=${DYNAMO_PRODUCTS_TABLE:-lifestyle_generation_products}"
DYNAMO_JOBS="DYNAMO_JOBS_TABLE=${DYNAMO_JOBS_TABLE:-lifestyle_generation_job}"
AKENEO_ENV="AKENEO_API_URL=${AKENEO_API_URL},AKENEO_CLIENT_ID=${AKENEO_CLIENT_ID},AKENEO_CLIENT_SECRET=${AKENEO_CLIENT_SECRET},AKENEO_USERNAME=${AKENEO_USERNAME},AKENEO_PASSWORD=${AKENEO_PASSWORD}"
KIE_ENV="KIE_AI_API_KEY=${KIE_AI_API_KEY},KIE_AI_MODEL=${KIE_AI_MODEL:-nano-banana-pro},KIE_AI_API_URL=${KIE_AI_API_URL:-https://api.kie.ai/api/v1/jobs/createTask},ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY},${AKENEO_ENV}"
COMPANION_PIPELINE_ENV="COMPANION_MAX_SLOTS=${COMPANION_MAX_SLOTS:-3}"

deploy_lambda \
  lifestyle-pipeline-update-status \
  dist/lambda/pipeline-update-status.js \
  pipeline-update-status.handler \
  30 256 \
  "${DYNAMO_PRODUCTS}"

deploy_lambda \
  lifestyle-pipeline-submit-slot \
  dist/lambda/pipeline-submit-slot.js \
  pipeline-submit-slot.handler \
  60 256 \
  "${KIE_ENV},KIE_PIPELINE_ASPECT=${KIE_PIPELINE_ASPECT:-4:3},LS1_COMPOSITION_BENCHMARK_URL=${LS1_COMPOSITION_BENCHMARK_URL:-https://files.roxorgroup.com/ARN3013R_ls1.jpg},${COMPANION_PIPELINE_ENV},${DYNAMO_PRODUCTS}"

deploy_lambda \
  lifestyle-pipeline-check-status \
  dist/lambda/pipeline-check-status.js \
  pipeline-check-status.handler \
  30 256 \
  "${KIE_ENV}"

deploy_lambda \
  lifestyle-pipeline-submit-companions \
  dist/lambda/pipeline-submit-companions.js \
  pipeline-submit-companions.handler \
  60 256 \
  "${KIE_ENV},${COMPANION_PIPELINE_ENV},${DYNAMO_PRODUCTS}"

deploy_lambda \
  lifestyle-pipeline-check-companions \
  dist/lambda/pipeline-check-companions.js \
  pipeline-check-companions.handler \
  30 256 \
  "${KIE_ENV}"

deploy_lambda \
  lifestyle-pipeline-mark-complete \
  dist/lambda/pipeline-mark-complete.js \
  pipeline-mark-complete.handler \
  30 256 \
  "${DYNAMO_PRODUCTS}"

deploy_lambda \
  lifestyle-pipeline-notify-failure \
  dist/lambda/pipeline-notify-failure.js \
  pipeline-notify-failure.handler \
  30 256 \
  "${DYNAMO_PRODUCTS}"

# ── Sync Lambdas ──────────────────────────────────────────────────────────────
echo ""
echo "==> Deploying sync Lambda functions..."

AKENEO_ENV="AKENEO_API_URL=${AKENEO_API_URL},AKENEO_CLIENT_ID=${AKENEO_CLIENT_ID},AKENEO_CLIENT_SECRET=${AKENEO_CLIENT_SECRET},AKENEO_USERNAME=${AKENEO_USERNAME},AKENEO_PASSWORD=${AKENEO_PASSWORD}"

deploy_lambda \
  lifestyle-sync-run \
  dist/lambda/sync-run.js \
  sync-run.handler \
  900 512 \
  "${DYNAMO_JOBS},${DYNAMO_PRODUCTS},${AKENEO_ENV}${EXCLUDED_SKU_BRANDS:+,EXCLUDED_SKU_BRANDS=${EXCLUDED_SKU_BRANDS}}"

deploy_lambda \
  lifestyle-sync-mark-complete \
  dist/lambda/sync-mark-complete.js \
  sync-mark-complete.handler \
  30 256 \
  "${DYNAMO_JOBS}"

deploy_lambda \
  lifestyle-sync-mark-failed \
  dist/lambda/sync-mark-failed.js \
  sync-mark-failed.handler \
  30 256 \
  "${DYNAMO_JOBS}"

deploy_lambda \
  lifestyle-sync-trigger \
  dist/lambda/sync-trigger.js \
  sync-trigger.handler \
  30 256 \
  "${DYNAMO_JOBS},SQS_QUEUE_URL=${SQS_QUEUE_URL}"

# ── Step Functions IAM role ───────────────────────────────────────────────────
echo ""
echo "==> Ensuring Step Functions IAM role..."

TRUST_POLICY=$(cat <<'EOF'
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Service": "states.amazonaws.com" },
    "Action": "sts:AssumeRole"
  }]
}
EOF
)

INVOKE_POLICY=$(cat <<EOF
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": "lambda:InvokeFunction",
    "Resource": [
      "arn:aws:lambda:${REGION}:${ACCOUNT_ID}:function:lifestyle-pipeline-*",
      "arn:aws:lambda:${REGION}:${ACCOUNT_ID}:function:lifestyle-sync-*"
    ]
  }]
}
EOF
)

if aws iam get-role --role-name "$SFN_ROLE_NAME" --profile "$PROFILE" > /dev/null 2>&1; then
  echo "  Role exists: ${SFN_ROLE_NAME}"
else
  echo "  Creating role: ${SFN_ROLE_NAME}"
  aws iam create-role \
    --role-name "$SFN_ROLE_NAME" \
    --assume-role-policy-document "$TRUST_POLICY" \
    --profile "$PROFILE" > /dev/null
fi

aws iam put-role-policy \
  --role-name "$SFN_ROLE_NAME" \
  --policy-name "invoke-lifestyle-lambdas" \
  --policy-document "$INVOKE_POLICY" \
  --profile "$PROFILE"
echo "  Permissions updated."

# ── Step Functions state machine ──────────────────────────────────────────────
echo ""
echo "==> Deploying state machine: ${STATE_MACHINE_NAME}..."

DEFINITION=$(cat scripts/state-machine.asl.json)

EXISTING_ARN=$(aws stepfunctions list-state-machines \
  --region "$REGION" \
  --profile "$PROFILE" \
  --query "stateMachines[?name=='${STATE_MACHINE_NAME}'].stateMachineArn | [0]" \
  --output text 2>/dev/null)

if [ "$EXISTING_ARN" != "None" ] && [ -n "$EXISTING_ARN" ]; then
  echo "  Updating existing state machine..."
  aws stepfunctions update-state-machine \
    --state-machine-arn "$EXISTING_ARN" \
    --definition "$DEFINITION" \
    --role-arn "$SFN_ROLE_ARN" \
    --region "$REGION" \
    --profile "$PROFILE" > /dev/null
  STATE_MACHINE_ARN="$EXISTING_ARN"
else
  echo "  Creating new state machine..."
  STATE_MACHINE_ARN=$(aws stepfunctions create-state-machine \
    --name "$STATE_MACHINE_NAME" \
    --definition "$DEFINITION" \
    --role-arn "$SFN_ROLE_ARN" \
    --type STANDARD \
    --region "$REGION" \
    --profile "$PROFILE" \
    --query stateMachineArn \
    --output text)
fi

echo "  State machine ARN: ${STATE_MACHINE_ARN}"

# ── Update API Lambda with state machine ARN ──────────────────────────────────
echo ""
echo "==> Updating API Lambda environment with STATE_MACHINE_ARN..."

CURRENT_VARS=$(aws lambda get-function-configuration \
  --function-name "$API_LAMBDA" \
  --region "$REGION" \
  --profile "$PROFILE" \
  --query 'Environment.Variables' \
  --output json)

MERGED_VARS=$(echo "$CURRENT_VARS" | python3 -c "
import json, sys
d = json.load(sys.stdin)
d['STATE_MACHINE_ARN'] = '${STATE_MACHINE_ARN}'
pairs = ','.join(f\"{k}={v}\" for k,v in d.items())
print(pairs)
")

aws lambda update-function-configuration \
  --function-name "$API_LAMBDA" \
  --environment "Variables={${MERGED_VARS}}" \
  --region "$REGION" \
  --profile "$PROFILE" > /dev/null
echo "  Done."

# ── SQS → sync-run event source mapping ──────────────────────────────────────
echo ""
echo "==> Ensuring SQS trigger on lifestyle-sync-run..."

SYNC_LAMBDA_ARN="arn:aws:lambda:${REGION}:${ACCOUNT_ID}:function:lifestyle-sync-run"

EXISTING_MAPPING=$(aws lambda list-event-source-mappings \
  --function-name lifestyle-sync-run \
  --region "$REGION" \
  --profile "$PROFILE" \
  --query "EventSourceMappings[?EventSourceArn=='${SQS_QUEUE_ARN}'].UUID | [0]" \
  --output text 2>/dev/null)

if [ "$EXISTING_MAPPING" != "None" ] && [ -n "$EXISTING_MAPPING" ]; then
  echo "  SQS trigger already exists (UUID=${EXISTING_MAPPING})."
else
  echo "  Creating SQS event source mapping..."
  aws lambda create-event-source-mapping \
    --function-name lifestyle-sync-run \
    --event-source-arn "$SQS_QUEUE_ARN" \
    --batch-size 1 \
    --region "$REGION" \
    --profile "$PROFILE" > /dev/null
  echo "  Created."
fi

# ── EventBridge Scheduler — daily Akeneo sync at 06:00 Europe/London ─────────
echo ""
echo "==> Ensuring daily sync schedule (06:00 Europe/London)..."

SCHEDULER_ROLE_NAME="lifestyle-scheduler-role"
SCHEDULER_ROLE_ARN="arn:aws:iam::${ACCOUNT_ID}:role/${SCHEDULER_ROLE_NAME}"
SYNC_TRIGGER_ARN="arn:aws:lambda:${REGION}:${ACCOUNT_ID}:function:lifestyle-sync-trigger"
SCHEDULE_NAME="lifestyle-daily-sync"

SCHEDULER_TRUST=$(cat <<'EOF'
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Service": "scheduler.amazonaws.com" },
    "Action": "sts:AssumeRole"
  }]
}
EOF
)

SCHEDULER_POLICY=$(cat <<EOF
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": "lambda:InvokeFunction",
    "Resource": "${SYNC_TRIGGER_ARN}"
  }]
}
EOF
)

ROLE_CREATED=false
if aws iam get-role --role-name "$SCHEDULER_ROLE_NAME" --profile "$PROFILE" > /dev/null 2>&1; then
  echo "  Scheduler IAM role exists: ${SCHEDULER_ROLE_NAME}"
else
  echo "  Creating scheduler IAM role: ${SCHEDULER_ROLE_NAME}"
  aws iam create-role \
    --role-name "$SCHEDULER_ROLE_NAME" \
    --assume-role-policy-document "$SCHEDULER_TRUST" \
    --profile "$PROFILE" > /dev/null
  ROLE_CREATED=true
fi

aws iam put-role-policy \
  --role-name "$SCHEDULER_ROLE_NAME" \
  --policy-name "invoke-sync-trigger" \
  --policy-document "$SCHEDULER_POLICY" \
  --profile "$PROFILE"
echo "  Scheduler role permissions updated."

if [ "$ROLE_CREATED" = true ]; then
  echo "  Waiting 10s for IAM role to propagate..."
  sleep 10
fi

EXISTING_SCHEDULE=$(aws scheduler get-schedule \
  --name "$SCHEDULE_NAME" \
  --region "$REGION" \
  --profile "$PROFILE" \
  --query 'Name' --output text 2>/dev/null || echo "")

TARGET_JSON="{\"Arn\":\"${SYNC_TRIGGER_ARN}\",\"RoleArn\":\"${SCHEDULER_ROLE_ARN}\"}"

if [ -n "$EXISTING_SCHEDULE" ] && [ "$EXISTING_SCHEDULE" != "None" ]; then
  echo "  Updating existing schedule: ${SCHEDULE_NAME}"
  aws scheduler update-schedule \
    --name "$SCHEDULE_NAME" \
    --schedule-expression "cron(0 6 * * ? *)" \
    --schedule-expression-timezone "Europe/London" \
    --target "$TARGET_JSON" \
    --flexible-time-window '{"Mode":"OFF"}' \
    --region "$REGION" \
    --profile "$PROFILE" > /dev/null
else
  echo "  Creating schedule: ${SCHEDULE_NAME}"
  aws scheduler create-schedule \
    --name "$SCHEDULE_NAME" \
    --schedule-expression "cron(0 6 * * ? *)" \
    --schedule-expression-timezone "Europe/London" \
    --target "$TARGET_JSON" \
    --flexible-time-window '{"Mode":"OFF"}' \
    --region "$REGION" \
    --profile "$PROFILE" > /dev/null
fi
echo "  Schedule set: daily at 06:00 Europe/London → ${SYNC_TRIGGER_ARN}"

echo ""
echo "==> Pipeline deploy complete."
echo "    State machine: ${STATE_MACHINE_ARN}"
