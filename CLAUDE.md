# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Frontend dev server (port 3000)
cd web/frontend && npm run dev

# Frontend production build + deploy (S3 sync → CloudFront invalidation)
cd web/frontend && npm run build
cd web/frontend && npm run deploy

# Backend build (esbuild → dist/handler.mjs, ESM)
cd web/backend && npm run build
# Backend deploy (build → zip → Lambda update + set handler)
cd web/backend && npm run deploy

# Backend local HTTP — bundle + serve http://127.0.0.1:8787 (AWS SDK uses your credential chain → real DynamoDB/Cognito/etc.)
# Copy web/backend/.env.example → web/backend/.env and fill values; set VITE_API_URL=http://127.0.0.1:8787 in web/frontend/.env.local
cd web/backend && npm run serve
# npm run serve:no-build   # skip esbuild if dist/ is already current

# Type-check (run from each package root)
npx tsc --noEmit                     # root src/
cd web/backend && npx tsc --noEmit
cd web/frontend && npx tsc --noEmit

# Run tests (vitest — no tests exist yet)
npm test

# Build all pipeline Lambda functions (root src/lambda/ → dist/lambda/, CJS)
node scripts/build-lambdas.js

# Deploy all pipeline Lambdas + Step Functions state machine + SQS wiring
bash scripts/deploy-pipeline.sh

# Configure CloudWatch alarms (SNS topics, metric filters)
node scripts/setup-alerts.js
```

## Architecture

Three independent packages:

- **`web/frontend/`** — React 19 + Vite SPA. Deployed to S3/CloudFront. Communicates with the API via `src/api/client.ts`.
- **`web/backend/`** — Single Lambda (`src/handler.ts`) behind API Gateway, bundled to ESM with esbuild. All user-facing API routes live in this one file. Imports from root `src/` (styles, scaleflex) are statically bundled in.
- **Root `src/`** — Shared TypeScript: external API clients (`akeneo/`, `kie-ai/`, `scaleflex/`), DynamoDB helpers (`db/`), style presets (`styles/`), types, and all Lambda handlers (`lambda/`). Bundled to CJS by `scripts/build-lambdas.js` for Lambda deployment. `utils/retry.ts` exports a generic exponential-backoff `retry(fn, attempts, delayMs)` helper used by Lambda code; `utils/env.ts` loads `.env` via dotenv.

## Frontend Theming

`context/ThemeContext.tsx` provides `useTheme()` (returns `{ theme, toggle }`). Theme is `"light" | "dark"`, seeded from `localStorage` then `prefers-color-scheme`, and applied as `data-theme="light|dark"` on `<html>`. CSS should target `[data-theme="dark"]` for dark-mode overrides.

## Auth Flow

Cognito is the identity provider. The frontend (`context/AuthContext.tsx`) uses `amazon-cognito-identity-js` directly — no Amplify. It handles `USER_PASSWORD_AUTH` and `NEW_PASSWORD_CHALLENGE`. The ID token is sent as a `Bearer` header on every API call. The backend verifies it with `aws-jwt-verify` (JWKS cached in-process). Role (`admin` | `user`) is derived from `cognito:groups` in the token payload.

`ProtectedRoute` guards all routes except `/login`. The `requireAdmin` prop adds a role check on top.

## API Client Pattern

`web/frontend/src/api/client.ts` exports an `api` object and a `setTokenProvider` function. Pages call `setTokenProvider(getAccessToken)` in their `useEffect` to wire up auth before making requests. The token provider must be set before any `api.get/post/del` call.

## Image Generation Pipeline

`POST /generate/single` starts a Step Functions execution (`lifestyle-image-pipeline`) and returns 202 immediately. The pipeline runs three parallel branches:

```
UpdateStatus (mark GENERATING in DynamoDB)
     │
     ▼
Parallel:
  ├─ Branch 0: SubmitLS1 → poll(15s) → SubmitLS2 (uses ls1ResultUrl) → poll(15s)
  ├─ Branch 1: SubmitLS3 → poll(15s)
  └─ Branch 2: SubmitCompanions → poll(15s) [best-effort, never fails pipeline]
     │
     ▼
MergeResults (Pass state — flattens parallel array output)
     │
     ▼
MarkComplete (write GENERATED + 3 URLs + companion cutouts to DynamoDB)

Any error → NotifyFailure (marks FAILED, publishes SNS if configured)
```

- **LS1** (4:3) — wide bathroom scene; LS2 (3:4) — close-up hero shot using LS1's result URL as a reference; **LS3** (1:1) — square social crop, independent.
- Submissions call `src/kie-ai/api.ts` → `createTask`. Poll states call `pollTask`.
- Active style preset (modern/classic/spa) is read from SSM at submit time. Three SSM parameters are used: `/roxor/lifestyle/active-style` (style name), `/roxor/lifestyle/prompt-overrides` (per-slot overrides JSON), `/roxor/lifestyle/kie-prompt-templates` (KIE AI prompt templates JSON). All three are managed via `GET|PUT /settings/prompts`.
- Duplicate-execution guard: `POST /generate/single` checks `ListExecutions(RUNNING)` before starting; returns 409 if `{salesCode}-*` is already running.
- The Step Functions definition lives in `scripts/state-machine.asl.json` — edit this file and re-run `bash scripts/deploy-pipeline.sh` to update the state machine.

## Sync Pipeline

`POST /sync/akeneo` creates a job record in DynamoDB, sends an SQS message, and returns 202. The SQS queue triggers `lifestyle-sync-run` (timeout 900s, batch 1), which pages through Akeneo via `src/akeneo/api.ts` and batch-writes products to DynamoDB. Concurrent sync guard: 409 if a `DISCOVERY_RUNNING` job exists.

## AWS Resources

- **Region:** `eu-west-2`
- **Profile:** `lifestyle-generator` — never use `accounting-integrations` here (different AWS account)
- **API Lambda:** `lifestyle-generator-api` (handler: `handler.handler`, ESM)
- **Pipeline Lambdas:** `lifestyle-pipeline-{update-status,submit-slot,check-status,submit-companions,check-companions,mark-complete,notify-failure}`
- **Sync Lambdas:** `lifestyle-sync-{run,mark-complete,mark-failed}`
- **Step Functions:** `lifestyle-image-pipeline` (ARN injected into API Lambda as `STATE_MACHINE_ARN`)
- **SFN IAM role:** `lifestyle-sfn-execution-role`
- **DynamoDB:** `lifestyle_generation_job` (PK: `jobId`) · `lifestyle_generation_products` (PK: `jobId`, SK: `productId`)
- **SQS:** `lifestyle-generator-queue` (visibility timeout 900s) / `lifestyle-generator-dlq`
- **S3:** `lifestyle-generator-frontend` (SPA) · `lifestyle-generator-data` (assets)
- **CloudFront:** `E1VW1NNVKBKJY3` → `https://d2n1a07r6n6ox8.cloudfront.net`

## Environment Variables

**`web/frontend/.env`** (Vite — must be prefixed `VITE_`):
```
VITE_COGNITO_USER_POOL_ID=eu-west-2_ncKR0DC1w
VITE_COGNITO_CLIENT_ID=2d5f730eh5sdr0pgon1tnujnki
VITE_API_URL=https://ecack6pq11.execute-api.eu-west-2.amazonaws.com/prod
```

**Root `.env`** (used by `scripts/deploy-pipeline.sh` and local runs):
```
AKENEO_API_URL / AKENEO_CLIENT_ID / AKENEO_CLIENT_SECRET / AKENEO_USERNAME / AKENEO_PASSWORD
KIE_AI_API_KEY / KIE_AI_MODEL / KIE_AI_API_URL
SCALEFLEX_TOKEN / SCALEFLEX_KEY
DYNAMO_JOBS_TABLE / DYNAMO_PRODUCTS_TABLE
```

**API Lambda env** (set in AWS — `deploy-pipeline.sh` updates `STATE_MACHINE_ARN` automatically):
```
COGNITO_POOL_ID, COGNITO_CLIENT_ID, SQS_QUEUE_URL, SQS_DLQ_URL,
ALLOWED_ORIGIN, DYNAMO_JOBS_TABLE, DYNAMO_PRODUCTS_TABLE, STATE_MACHINE_ARN
```

## Adding New API Routes

Add a new `if` block in `web/backend/src/handler.ts`. Pattern:
```ts
if (method === "GET" && path === "/your-route") {
  const claims = await verifyToken(event);
  if (!claims) return err(401, "Unauthorized", origin);
  return ok({ ... }, origin);
}
```

## Backend API Routes

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/auth/me` | user | Current user info |
| GET | `/system/dlq` | user | DLQ message count |
| GET | `/users` | admin | List Cognito users |
| POST | `/users` | admin | Create Cognito user |
| DELETE | `/users/:email` | admin | Disable Cognito user |
| POST | `/sync/akeneo` | user | Start Akeneo product sync |
| GET | `/sync/status/:jobId` | user | Poll sync job status |
| GET | `/products/list` | user | Paginated product list with filtering & sorting |
| GET | `/products/filter-options` | user | Brand/family/range/colour filter values |
| GET | `/products/candidates` | user | Products with cutout, ready for generation |
| GET | `/products/missing-lifestyle` | user | Cutout products with no lifestyle images |
| POST | `/generate/single` | user | Start SF pipeline for one product |
| POST | `/generate/batch` | user | Start SF executions for multiple products |
| GET | `/generate/execution-status/:arn` | user | Poll SF execution status |
| GET | `/generate/style` | user | Get active style preset |
| PUT | `/generate/style` | admin | Update active style in SSM |
| GET | `/settings/prompts` | user | Get style, overrides, KIE prompt templates |
| PUT | `/settings/prompts` | admin | Update style/overrides/KIE templates in SSM |
| PUT | `/review/:salesCode` | user | Update review status (APPROVED/REJECTED/PENDING) |
| GET | `/stats` | user | Aggregated generation/review analytics |
| POST | `/sync/akeneo/hard-reset` | admin | Hard reset sync (clears all product records) |
| POST | `/upload` | user | Upload image to Scaleflex DAM |

## Frontend Routes

| Path | Page | Auth |
|------|------|------|
| `/login` | LoginPage | Public |
| `/` | DashboardPage | Protected |
| `/generate` | GeneratePage | Protected |
| `/products` | ProductsPage | Protected |
| `/review` | ReviewPage | Protected |
| `/settings` | SettingsPage | Protected |
| `/users` | UsersPage | Protected, admin only |

## DynamoDB Schema

**`lifestyle_generation_job`** (PK: `jobId`)
- `status`: `DISCOVERY_RUNNING` | `DISCOVERY_COMPLETE` | `FAILED`
- `createdAt`, `lastUpdatedAt`, `totalProducts`, `requestedBy`, `statusReason`

**`lifestyle_generation_products`** (PK: `jobId`, SK: `productId`)
- `status`: `PENDING` | `GENERATING` | `GENERATED` | `FAILED`
- `hasCutout`, `hasLifestyle1/2/3` — used to filter candidates
- `executionArn`, `jobSetId`, `resolution`, `ls1ResultUrl`, `ls2ResultUrl`, `ls3ResultUrl`
- `companionCutouts`: `[{ salesCode, resultUrl }]`
- `reviewStatus`: `APPROVED` | `REJECTED` | `PENDING`; `reviewedAt`, `reviewedBy`
- `variants`: `ProductVariant[]` — Akeneo child SKUs for this product model
- `skuGenerations`: `Record<variantId, SkuGenerationRecord>` — per-SKU lifecycle state (status, URLs, executionArn, etc.) written by pipeline lambdas using `web/backend/src/sku-generation-dynamo.ts` expression aliases
- `failureReason`, `updatedAt`

## Shared Types

All canonical TypeScript interfaces are in `src/types/index.ts`: `Job`, `Product`, `ProductVariant`, `SkuGenerationRecord`, `Companion`, `StylePreset`, `SlotExtras`. Both the backend Lambda and root pipeline Lambdas import from this file.

Style preset definitions (modern/classic/spa with per-slot room/tile/extra styling fields) live in `src/styles/presets.ts` and are referenced at submit time to build KIE AI prompts.

## Reference Docs

`docs/` contains reference material: `akeneo-product-fields.md` (Akeneo attribute mapping), `prompts.md` (KIE AI prompt design notes), `claude-prompt-test.md` (prompt experimentation).

## Notes

`AGENTS.md` at the repo root is a duplicate of this file kept for non-Claude AI tooling. If you update CLAUDE.md, apply the same changes to AGENTS.md.
