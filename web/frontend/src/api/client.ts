const API_URL = import.meta.env.VITE_API_URL;

let getToken: (() => Promise<string>) | null = null;

export function setTokenProvider(fn: () => Promise<string>) {
  getToken = fn;
}

async function request(method: string, path: string, body?: any, rawBody?: { data: ArrayBuffer; contentType: string }): Promise<any> {
  if (!getToken) throw new Error("Token provider not set");
  const token = await getToken();

  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };

  let fetchBody: any;
  if (rawBody) {
    headers["Content-Type"] = rawBody.contentType;
    fetchBody = rawBody.data;
  } else if (body) {
    headers["Content-Type"] = "application/json";
    fetchBody = JSON.stringify(body);
  }

  const res = await fetch(`${API_URL}${path}`, { method, headers, body: fetchBody });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `API error ${res.status}`);
  return data;
}

export const api = {
  get: (path: string) => request("GET", path),
  post: (path: string, body?: any) => request("POST", path, body),
  put: (path: string, body?: any) => request("PUT", path, body),
  del: (path: string) => request("DELETE", path),
  upload: (path: string, file: File, filename: string) =>
    file.arrayBuffer().then((buf) => {
      const sep = path.includes("?") ? "&" : "?";
      return request("POST", `${path}${sep}filename=${encodeURIComponent(filename)}`, undefined, { data: buf, contentType: file.type || "text/csv" });
    }),
};
