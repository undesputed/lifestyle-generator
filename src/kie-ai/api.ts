const API_KEY = process.env.KIE_AI_API_KEY ?? "";
const MODEL = process.env.KIE_AI_MODEL ?? "nano-banana-pro";
const CREATE_URL = process.env.KIE_AI_API_URL ?? "https://api.kie.ai/api/v1/jobs/createTask";
const STATUS_URL = "https://api.kie.ai/api/v1/jobs/recordInfo";
const TIMEOUT_MS = 30_000;

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(id);
  }
}

function authHeaders() {
  return { Authorization: `Bearer ${API_KEY}`, "Content-Type": "application/json" };
}

export async function createTask(
  prompt: string,
  refs: string[],
  aspectRatio: string,
  resolution: string,
): Promise<string> {
  const res = await fetchWithTimeout(CREATE_URL, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      model: MODEL,
      input: {
        prompt,
        image_input: refs,
        aspect_ratio: aspectRatio,
        resolution,
        output_format: "png",
      },
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`kie.ai createTask failed ${res.status}: ${body}`);
  }
  const data = (await res.json()) as { data?: { taskId?: string; task_id?: string } };
  const taskId = data.data?.taskId ?? data.data?.task_id;
  if (!taskId) throw new Error(`No taskId in kie.ai response: ${JSON.stringify(data)}`);
  return taskId;
}

export type KieState = "success" | "fail" | "pending";

export interface KieStatusResult {
  state: KieState;
  resultUrl?: string;
  failCode?: string;
  failMsg?: string;
}

const KIE_PENDING_STATES = new Set(["pending", "processing", "queue", "queued", "running", "unknown"]);
const KIE_FAIL_STATES = new Set(["fail", "failed", "error"]);

export async function pollTask(taskId: string): Promise<KieStatusResult> {
  const url = `${STATUS_URL}?taskId=${encodeURIComponent(taskId)}`;
  let res: Response;
  try {
    res = await fetchWithTimeout(url, { headers: authHeaders(), method: "GET" });
  } catch (e) {
    throw new Error(`kie.ai poll network error for taskId=${taskId}: ${String(e)}`);
  }

  if (res.status === 404) throw new Error(`kie.ai task not found (404): taskId=${taskId}`);
  if (res.status === 429) throw new Error(`kie.ai rate limited (429): taskId=${taskId}`);
  if (!res.ok) throw new Error(`kie.ai poll failed (${res.status}) for taskId=${taskId}`);

  const data = (await res.json()) as {
    data?: {
      state?: string;
      resultJson?: string | Record<string, unknown>;
      failCode?: string;
      failMsg?: string;
    };
  };

  const raw = data.data ?? {};
  const kieState = (raw.state ?? "unknown").toLowerCase();

  if (kieState === "success") {
    let resultJson: Record<string, unknown> = {};
    if (typeof raw.resultJson === "string") {
      try { resultJson = JSON.parse(raw.resultJson); } catch { /* ignore */ }
    } else if (raw.resultJson) {
      resultJson = raw.resultJson as Record<string, unknown>;
    }
    const urls = (resultJson.resultUrls ?? []) as string[];
    const resultUrl = urls[0];
    if (!resultUrl) throw new Error(`kie.ai success but resultUrls empty for taskId=${taskId}`);
    return { state: "success", resultUrl };
  }

  if (KIE_FAIL_STATES.has(kieState)) {
    return { state: "fail", failCode: raw.failCode, failMsg: raw.failMsg };
  }

  if (KIE_PENDING_STATES.has(kieState)) return { state: "pending" };

  return { state: "pending" };
}
