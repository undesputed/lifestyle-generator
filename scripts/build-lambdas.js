import esbuild from "esbuild";
import { createRequire } from "module";

const require = createRequire(import.meta.url);

const lambdas = [
  // Sync lambdas
  { in: "src/lambda/sync/sync-run.ts",            out: "dist/lambda/sync-run.js" },
  { in: "src/lambda/sync/sync-mark-complete.ts",  out: "dist/lambda/sync-mark-complete.js" },
  { in: "src/lambda/sync/sync-mark-failed.ts",    out: "dist/lambda/sync-mark-failed.js" },
  { in: "src/lambda/sync/sync-trigger.ts",        out: "dist/lambda/sync-trigger.js" },
  // Pipeline lambdas
  { in: "src/lambda/pipeline/update-status.ts",   out: "dist/lambda/pipeline-update-status.js" },
  { in: "src/lambda/pipeline/submit-slot.ts",     out: "dist/lambda/pipeline-submit-slot.js" },
  { in: "src/lambda/pipeline/check-status.ts",    out: "dist/lambda/pipeline-check-status.js" },
  { in: "src/lambda/pipeline/submit-companions.ts", out: "dist/lambda/pipeline-submit-companions.js" },
  { in: "src/lambda/pipeline/check-companions.ts", out: "dist/lambda/pipeline-check-companions.js" },
  { in: "src/lambda/pipeline/mark-complete.ts",   out: "dist/lambda/pipeline-mark-complete.js" },
  { in: "src/lambda/pipeline/notify-failure.ts",  out: "dist/lambda/pipeline-notify-failure.js" },
  // API lambdas
  { in: "src/lambda/api/generate-start.ts",       out: "dist/lambda/api-generate-start.js" },
];

async function build() {
  for (const lambda of lambdas) {
    await esbuild.build({
      entryPoints: [lambda.in],
      bundle: true,
      platform: "node",
      target: "node20",
      outfile: lambda.out,
      format: "cjs",
      external: ["@aws-sdk/*"],
      minify: false,
    });
    console.log(`Built: ${lambda.in} → ${lambda.out}`);
  }
  console.log("Lambda build complete.");
}

build().catch((e) => { console.error(e); process.exit(1); });
