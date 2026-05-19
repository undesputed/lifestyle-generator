const TOKEN = process.env.SCALEFLEX_TOKEN ?? "";
const KEY = process.env.SCALEFLEX_KEY ?? "";
const BASE_URL = `https://api.filerobot.com/${TOKEN}/v4`;
const TIMEOUT_MS = 60_000;

const SLOT_TO_TYPE: Record<string, string> = {
  ls1: "Lifestyle 1",
  ls2: "Lifestyle 2",
  ls3: "Lifestyle 3",
};

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(id);
  }
}

export interface UploadResult {
  name: string;
  uuid: string;
  cdnUrl: string;
  meta: Record<string, unknown>;
}

export async function uploadFromUrl(opts: {
  salesCode: string;
  slot: string;
  sourceUrl: string;
  folder?: string;
  brand?: string;
  family?: string;
}): Promise<UploadResult> {
  const { salesCode, slot, sourceUrl, folder = "/", brand, family } = opts;

  // Download from kie.ai
  const imgRes = await fetchWithTimeout(sourceUrl);
  if (!imgRes.ok) throw new Error(`Failed to download source image: ${imgRes.status}`);
  const imageData = await imgRes.arrayBuffer();
  const contentType = imgRes.headers.get("content-type") ?? "image/png";

  const targetName = `${salesCode}_${slot}.png`;
  const meta: Record<string, string> = {
    sales_code: salesCode,
    asset_type: SLOT_TO_TYPE[slot] ?? "Lifestyle 1",
  };
  if (brand) meta.brand = brand;
  if (family) meta.family = family;

  // Upload to Scaleflex
  const form = new FormData();
  form.append("file", new Blob([imageData], { type: contentType }), targetName);
  form.append("meta", JSON.stringify(meta));

  const uploadUrl = `${BASE_URL}/files?folder=${encodeURIComponent(folder)}`;
  const res = await fetchWithTimeout(uploadUrl, {
    method: "POST",
    headers: { "X-Filerobot-Key": KEY },
    body: form,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Scaleflex upload failed ${res.status}: ${body}`);
  }

  const result = await res.json() as {
    status?: string;
    file?: { name?: string; uuid?: string; url?: { cdn?: string }; meta?: Record<string, unknown> };
  };

  if (result.status !== "success") {
    throw new Error(`Scaleflex error: ${JSON.stringify(result)}`);
  }

  const f = result.file ?? {};
  return {
    name: f.name ?? targetName,
    uuid: f.uuid ?? "",
    cdnUrl: f.url?.cdn ?? "",
    meta: f.meta ?? {},
  };
}
