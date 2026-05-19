import { useState, useEffect, useRef, useCallback } from "react";
import { api, setTokenProvider } from "../api/client";
import { useAuth } from "../context/AuthContext";

interface GeneratingProduct {
  productId: string;
  stockCode?: string;
  title: string;
  brand: string;
  family: string;
  resolution?: string;
  jobCreatedAt?: string;
  executionArn?: string;
}

type SlotStatus = "waiting" | "running" | "success" | "failed";

interface ExecState {
  status: "running" | "succeeded" | "failed";
  ls1: SlotStatus;
  ls2: SlotStatus;
  ls3: SlotStatus;
  ls1Url?: string;
  ls2Url?: string;
  ls3Url?: string;
  error?: string;
}

const LIST_POLL_MS  = 15_000;
const EXEC_POLL_MS  = 10_000;
const REMOVE_DELAY  = 4_000;

function elapsed(iso?: string): string {
  if (!iso) return "";
  const secs = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (secs < 60)  return `${secs}s ago`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  return `${Math.floor(secs / 3600)}h ago`;
}

function SlotPill({ label, status, url }: { label: string; status: SlotStatus; url?: string }) {
  const cls = status === "success" ? "slot-pill-success"
            : status === "failed"  ? "slot-pill-failed"
            : status === "waiting" ? "slot-pill-waiting"
            : "slot-pill-running";

  return (
    <div className={`slot-pill ${cls}`}>
      <span className="slot-pill-label">{label}</span>
      <span className="slot-pill-state">
        {status === "running"  && <span className="spinner-small" />}
        {status === "waiting"  && "⏳"}
        {status === "success"  && (url
          ? <a href={url} target="_blank" rel="noreferrer" className="slot-pill-link">↗</a>
          : "✓")}
        {status === "failed"   && "✗"}
      </span>
    </div>
  );
}

export function GeneratePage() {
  const { getAccessToken } = useAuth();
  const [products, setProducts] = useState<GeneratingProduct[]>([]);
  const [execStates, setExecStates] = useState<Record<string, ExecState>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Products fading out after completion
  const fadingOut = useRef<Set<string>>(new Set());

  useEffect(() => {
    setTokenProvider(getAccessToken);
  }, [getAccessToken]);

  const fetchList = useCallback(async () => {
    try {
      const data = await api.get("/products/list?status=GENERATING&limit=100");
      setProducts(data.products as GeneratingProduct[]);
      setError("");
    } catch (e: any) {
      setError(e.message || "Failed to load queue");
    } finally {
      setLoading(false);
    }
  }, []);

  // Poll the execution status for a single product
  const pollExec = useCallback(async (product: GeneratingProduct) => {
    if (!product.executionArn) return;
    try {
      const encodedArn = encodeURIComponent(product.executionArn);
      const data = await api.get(`/generate/execution-status/${encodedArn}`);
      const sfStatus: string = data.executionStatus;

      if (sfStatus === "SUCCEEDED") {
        setExecStates((prev) => ({
          ...prev,
          [product.productId]: {
            status: "succeeded",
            ls1: "success", ls1Url: data.slots?.ls1?.resultUrl,
            ls2: "success", ls2Url: data.slots?.ls2?.resultUrl,
            ls3: "success", ls3Url: data.slots?.ls3?.resultUrl,
          },
        }));
        // Remove from list after a short delay so user sees the success state
        if (!fadingOut.current.has(product.productId)) {
          fadingOut.current.add(product.productId);
          setTimeout(() => {
            setProducts((prev) => prev.filter((p) => p.productId !== product.productId));
            fadingOut.current.delete(product.productId);
          }, REMOVE_DELAY);
        }
      } else if (sfStatus === "FAILED") {
        setExecStates((prev) => ({
          ...prev,
          [product.productId]: {
            status: "failed",
            ls1: "failed", ls2: "failed", ls3: "failed",
            error: data.cause ?? data.error,
          },
        }));
        if (!fadingOut.current.has(product.productId)) {
          fadingOut.current.add(product.productId);
          setTimeout(() => {
            setProducts((prev) => prev.filter((p) => p.productId !== product.productId));
            fadingOut.current.delete(product.productId);
          }, REMOVE_DELAY);
        }
      } else {
        // Still RUNNING — ensure we have a running state
        setExecStates((prev) => {
          if (prev[product.productId]?.status === "running") return prev;
          return {
            ...prev,
            [product.productId]: { status: "running", ls1: "running", ls2: "waiting", ls3: "running" },
          };
        });
      }
    } catch {
      // transient — ignore
    }
  }, []);

  // Initial load + list polling
  useEffect(() => {
    fetchList();
    const id = setInterval(fetchList, LIST_POLL_MS);
    return () => clearInterval(id);
  }, [fetchList]);

  // Execution-level polling for each product
  useEffect(() => {
    if (products.length === 0) return;

    // Seed initial states for new products
    setExecStates((prev) => {
      const next = { ...prev };
      products.forEach((p) => {
        if (!next[p.productId]) {
          next[p.productId] = { status: "running", ls1: "running", ls2: "waiting", ls3: "running" };
        }
      });
      return next;
    });

    // Kick off an immediate poll for each
    products.forEach(pollExec);

    const id = setInterval(() => products.forEach(pollExec), EXEC_POLL_MS);
    return () => clearInterval(id);
  }, [products, pollExec]);

  if (loading) {
    return <div className="page-loading"><div className="spinner" /></div>;
  }

  return (
    <div>
      <div className="page-header">
        <h2>Generation Queue</h2>
        {products.length > 0 && (
          <span className="text-muted">{products.length} in progress</span>
        )}
      </div>

      {error && <div className="error-message">{error}</div>}

      {products.length === 0 ? (
        <div className="queue-empty">
          <div className="queue-empty-icon">✓</div>
          <div className="queue-empty-title">No generations in progress</div>
          <div className="queue-empty-sub">
            Go to the <strong>Products</strong> page and click <strong>Generate</strong> on any product to start.
          </div>
        </div>
      ) : (
        <div className="queue-list">
          {products.map((p) => {
            const exec = execStates[p.productId];
            const isFading = fadingOut.current.has(p.productId);
            const overallDone = exec?.status === "succeeded" || exec?.status === "failed";

            return (
              <div
                key={p.productId}
                className={`queue-card ${overallDone ? (exec.status === "succeeded" ? "queue-card-done" : "queue-card-failed") : ""} ${isFading ? "queue-card-fading" : ""}`}
              >
                <div className="queue-card-header">
                  <div>
                    <div className="queue-card-code">{(p.stockCode ?? "").trim() || p.productId}</div>
                    <div className="queue-card-meta">
                      {[p.title, p.brand, p.family].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <div className="queue-card-right">
                    {p.resolution && <span className="queue-card-res">{p.resolution}</span>}
                    <span className="queue-card-elapsed">{elapsed(p.jobCreatedAt)}</span>
                    {exec && (
                      <span className={`status-badge ${exec.status === "succeeded" ? "status-active" : exec.status === "failed" ? "status-inactive" : "status-pending"}`}>
                        {exec.status === "running" ? "Generating" : exec.status === "succeeded" ? "Complete" : "Failed"}
                      </span>
                    )}
                  </div>
                </div>

                <div className="queue-slots">
                  <SlotPill label="LS1" status={exec?.ls1 ?? "running"} url={exec?.ls1Url} />
                  <SlotPill label="LS3" status={exec?.ls3 ?? "running"} url={exec?.ls3Url} />
                  <SlotPill label="LS2" status={exec?.ls2 ?? "waiting"} url={exec?.ls2Url} />
                </div>

                {exec?.error && (
                  <div className="queue-card-error">{exec.error}</div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
