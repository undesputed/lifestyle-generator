/**
 * pipeline-check-status
 * Step Functions: CheckLS1Status, CheckLS2Status, CheckLS3Status
 * Polls kie.ai; returns kieState + result URL on success.
 * Returns "pending" on transient errors so Step Functions retries via the wait loop.
 * Throws only on permanent failures (task not found, task failed).
 */
import { pollTask } from "../../kie-ai/api.js";

const SLOT_URL_KEY: Record<string, string> = {
  ls1: "ls1ResultUrl",
  ls2: "ls2ResultUrl",
  ls3: "ls3ResultUrl",
};

function isTransient(msg: string): boolean {
  return (
    msg.includes("network error") ||
    msg.includes("rate limited") ||
    msg.includes("poll failed") ||
    msg.includes("ECONNRESET") ||
    msg.includes("ETIMEDOUT") ||
    msg.includes("AbortError")
  );
}

// kie.ai upstream 500 timeouts are transient — the task is dead but resubmitting succeeds.
function isRetriableTaskFailure(failCode?: string, failMsg?: string): boolean {
  if (failCode === "500") return true;
  const msg = (failMsg ?? "").toLowerCase();
  return msg.includes("please try again") || msg.includes("timed out") || msg.includes("upstream");
}

export async function handler(event: Record<string, unknown>) {
  const taskId = event.taskId as string;
  const slot = event.slot as string;
  const salesCode = ((event.salesCode as string) ?? "UNKNOWN").toUpperCase();

  // Slot was skipped — return success immediately without polling
  if (taskId === "SKIP") {
    const urlKey = SLOT_URL_KEY[slot] ?? `${slot}ResultUrl`;
    console.info(`CheckStatus: ${slot} SKIPPED for ${salesCode}`);
    return { ...event, kieState: "success", resultUrl: (event[urlKey] as string) ?? "" };
  }

  let result: Awaited<ReturnType<typeof pollTask>>;
  try {
    result = await pollTask(taskId);
  } catch (err) {
    const msg = String(err);
    if (isTransient(msg)) {
      console.warn(`CheckStatus: transient error for ${slot} ${salesCode}, will retry: ${msg}`);
      return { ...event, kieState: "pending" };
    }
    throw new Error(msg);
  }

  if (result.state === "success") {
    const urlKey = SLOT_URL_KEY[slot] ?? `${slot}ResultUrl`;
    console.info(`CheckStatus: ${slot} ${salesCode} → success resultUrl=${result.resultUrl}`);
    return {
      ...event,
      kieState: "success",
      resultUrl: result.resultUrl,
      [urlKey]: result.resultUrl,
    };
  }

  if (result.state === "fail") {
    if (isRetriableTaskFailure(result.failCode, result.failMsg)) {
      console.warn(
        `CheckStatus: retriable kie.ai failure for ${slot} ${salesCode}, will resubmit: ` +
        `code=${result.failCode} msg=${result.failMsg} taskId=${taskId}`,
      );
      return { ...event, kieState: "resubmit" };
    }
    throw new Error(
      `kie.ai job FAILED for ${slot} (${salesCode}) ` +
      `code=${result.failCode}: ${result.failMsg}  taskId=${taskId}`,
    );
  }

  console.info(`CheckStatus: ${slot} ${salesCode} → pending taskId=${taskId}`);
  return { ...event, kieState: "pending" };
}
