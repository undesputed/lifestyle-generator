import "../utils/env.js";

const BASE_URL = (process.env.AKENEO_API_URL ?? "").replace(/\/$/, "");
const CLIENT_ID = process.env.AKENEO_CLIENT_ID ?? "";
const CLIENT_SECRET = process.env.AKENEO_CLIENT_SECRET ?? "";
const USERNAME = process.env.AKENEO_USERNAME ?? "";
const PASSWORD = process.env.AKENEO_PASSWORD ?? "";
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

export async function getToken(): Promise<string> {
  const res = await fetchWithTimeout(`${BASE_URL}/api/oauth/v1/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "password",
      username: USERNAME,
      password: PASSWORD,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    }),
  });
  if (!res.ok) throw new Error(`Akeneo token request failed: ${res.status}`);
  const data = await res.json() as { access_token: string };
  return data.access_token;
}

async function* paginateAkeneoEndpoint(
  token: string,
  endpoint: string,
  scopeLocale?: { scope: string; locales: string },
): AsyncGenerator<unknown[]> {
  let searchAfter: string | null = null;
  let page = 0;

  while (true) {
    const params = new URLSearchParams({ limit: "100", pagination_type: "search_after" });
    if (scopeLocale) {
      params.set("scope", scopeLocale.scope);
      params.set("locales", scopeLocale.locales);
    }
    if (searchAfter) params.set("search_after", searchAfter);

    const url = `${BASE_URL}${endpoint}?${params}`;
    const res = await fetchWithTimeout(url, { headers: { Authorization: `Bearer ${token}` } });

    if (res.status === 401) {
      throw new Error("Akeneo token expired during pagination");
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "(unreadable)");
      console.warn(`Akeneo returned ${res.status} on page ${page} — URL: ${url} — body: ${body.slice(0, 500)}`);
      break;
    }

    const data = await res.json() as {
      _embedded?: { items?: unknown[] };
      _links?: { next?: { href?: string } };
    };

    const items = data._embedded?.items ?? [];
    if (!items.length) break;

    yield items;
    page++;

    const nextHref = data._links?.next?.href;
    if (!nextHref) break;

    const nextSA = new URL(nextHref).searchParams.get("search_after");
    if (!nextSA || nextSA === searchAfter) break;
    searchAfter = nextSA;
  }
}

export function paginateProducts(token: string): AsyncGenerator<unknown[]> {
  return paginateAkeneoEndpoint(token, "/api/rest/v1/products", { scope: "ecommerce", locales: "en_GB" });
}

export function paginateAllProducts(token: string): AsyncGenerator<unknown[]> {
  return paginateAkeneoEndpoint(token, "/api/rest/v1/products", { scope: "ecommerce", locales: "en_GB" });
}

export function paginateProductModels(token: string): AsyncGenerator<unknown[]> {
  return paginateAkeneoEndpoint(token, "/api/rest/v1/product-models", { scope: "ecommerce", locales: "en_GB" });
}

export async function getProduct(token: string, identifier: string): Promise<unknown> {
  const res = await fetchWithTimeout(
    `${BASE_URL}/api/rest/v1/products/${encodeURIComponent(identifier)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (res.ok) return res.json();

  // If not found as a variant, try to find the first variant by parent (model) code
  if (res.status === 404) {
    const search = JSON.stringify({ parent: [{ operator: "=", value: identifier }] });
    const variantRes = await fetchWithTimeout(
      `${BASE_URL}/api/rest/v1/products?search=${encodeURIComponent(search)}&limit=1`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (variantRes.ok) {
      const data = await variantRes.json() as { _embedded?: { items?: unknown[] } };
      const first = data._embedded?.items?.[0];
      if (first) return first;
    }
  }

  throw new Error(`Akeneo product fetch failed: ${res.status}`);
}

// ── Field extraction helpers ──────────────────────────────────────────────────

type AkeneoValues = Record<string, Array<{ data?: unknown }>>;

export function getValue(values: AkeneoValues, attr: string, defaultVal = ""): string {
  for (const item of values[attr] ?? []) {
    if (item.data !== undefined && item.data !== "") return String(item.data);
  }
  return defaultVal;
}

export function hasAsset(values: AkeneoValues, attrName: string): boolean {
  for (const item of values[attrName] ?? []) {
    const d = item.data;
    if (Array.isArray(d) && d.length > 0) return true;
    if (typeof d === "string" && d.length > 0) return true;
  }
  return false;
}

export function getFirstAssetCode(values: AkeneoValues, attrName: string): string {
  for (const item of values[attrName] ?? []) {
    const d = item.data;
    if (Array.isArray(d) && d.length > 0 && typeof d[0] === "string") return d[0] as string;
    if (typeof d === "string" && d.length > 0) return d;
  }
  return "";
}

// Fetch the actual media_link URL for an asset code via the Akeneo asset-families API.
// Falls back to empty string if not found or on error.
export async function getProductModel(token: string, code: string): Promise<{ values?: AkeneoValues } | null> {
  try {
    const res = await fetchWithTimeout(
      `${BASE_URL}/api/rest/v1/product-models/${encodeURIComponent(code)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) return null;
    return await res.json() as { values?: AkeneoValues };
  } catch {
    return null;
  }
}

export async function getAssetMediaUrl(token: string, assetFamily: string, assetCode: string): Promise<string> {
  if (!assetCode) return "";
  try {
    const res = await fetchWithTimeout(
      `${BASE_URL}/api/rest/v1/asset-families/${encodeURIComponent(assetFamily)}/assets/${encodeURIComponent(assetCode)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) return "";
    const data = await res.json() as {
      values?: Record<string, Array<{ attribute_type?: string; data?: string }>>;
    };
    for (const vals of Object.values(data.values ?? {})) {
      for (const v of vals) {
        if (v.attribute_type === "media_link" && v.data) return v.data;
      }
    }
  } catch { /* fall through */ }
  return "";
}
