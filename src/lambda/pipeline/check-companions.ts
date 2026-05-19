/**
 * pipeline-check-companions
 * Step Functions: CheckCompanionsStatus (Branch 3 polling loop)
 * Polls all pending companions concurrently. Returns companionsAllDone=true
 * when all are in a terminal state (success | failed).
 */
import { pollTask } from "../../kie-ai/api.js";
import type { Companion } from "../../types/index.js";

async function pollOne(companion: Companion): Promise<Companion> {
  if (companion.status === "success" || companion.status === "failed") return companion;

  const { salesCode, taskId } = companion;
  if (!taskId) return { ...companion, status: "failed", error: "No taskId from submission" };

  let result: Awaited<ReturnType<typeof pollTask>>;
  try {
    result = await pollTask(taskId);
  } catch (err) {
    // Hard error (e.g. 404) — mark terminal
    console.warn(`Companion hard error ${salesCode}:`, err);
    return { ...companion, status: "failed", error: String(err) };
  }

  if (result.state === "success") {
    console.info(`Companion success: ${salesCode} resultUrl=${result.resultUrl}`);
    return { ...companion, status: "success", resultUrl: result.resultUrl };
  }
  if (result.state === "fail") {
    console.warn(`Companion failed: ${salesCode} code=${result.failCode} msg=${result.failMsg}`);
    return { ...companion, status: "failed", error: `code=${result.failCode}: ${result.failMsg}` };
  }

  return companion; // still pending
}

export async function handler(event: Record<string, unknown>) {
  const salesCode = ((event.salesCode as string) ?? "UNKNOWN").toUpperCase();
  const companions = (event.companions as Companion[]) ?? [];

  const updated = await Promise.all(companions.map(pollOne));

  // Restore original order
  const orderMap = new Map(companions.map((c, i) => [c.salesCode, i]));
  updated.sort((a, b) => (orderMap.get(a.salesCode) ?? 0) - (orderMap.get(b.salesCode) ?? 0));

  const pending = updated.filter((c) => c.status === "submitted").length;
  const success = updated.filter((c) => c.status === "success").length;
  const failed = updated.filter((c) => c.status === "failed").length;
  const allDone = pending === 0;

  console.info(
    `CheckCompanions: ${salesCode} — success=${success} failed=${failed} pending=${pending} allDone=${allDone}`,
  );

  return { salesCode, companions: updated, companionsAllDone: allDone };
}
