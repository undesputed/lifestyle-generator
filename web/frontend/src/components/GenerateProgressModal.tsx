import { useState, useEffect, useRef } from "react";
import { api } from "../api/client";

type SlotStatus = "waiting" | "running" | "success" | "failed";

interface SlotState {
  ls1: SlotStatus;
  ls2: SlotStatus;
  ls3: SlotStatus;
  ls1Url?: string;
  ls2Url?: string;
  ls3Url?: string;
}

export interface GenerateProgressCloseDetail {
  succeeded: boolean;
  /** Result URLs from the last execution-status poll when `succeeded` (for local UI merge, no full list reload). */
  slotUrls?: Partial<Record<"ls1" | "ls2" | "ls3", string>>;
}

interface Props {
  /** Shown in header (e.g. Akeneo `stock_code`, or model code when unset). */
  codeLabel: string;
  executionArn: string;
  slots: string[];
  onClose: (detail: GenerateProgressCloseDetail) => void;
}

const POLL_MS = 8_000;

const slotLabel: Record<string, string> = {
  ls1: "LS1 — Wide room scene",
  ls2: "LS2 — Hero close-up",
  ls3: "LS3 — Angled lifestyle",
};

function formatElapsed(s: number) {
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return m > 0 ? `${m}m ${sec.toString().padStart(2, "0")}s` : `${sec}s`;
}

export function GenerateProgressModal({ codeLabel, executionArn, slots: requestedSlots, onClose }: Props) {
  const [execStatus, setExecStatus] = useState<"running" | "succeeded" | "failed">("running");
  const [slots, setSlots] = useState<SlotState>(() => {
    const ls1Active = requestedSlots.includes("ls1");
    return {
      ls1: ls1Active ? "running" : "waiting",
      // LS2 waits if LS1 is also being generated, otherwise starts immediately
      ls2: requestedSlots.includes("ls2") ? (ls1Active ? "waiting" : "running") : "waiting",
      ls3: requestedSlots.includes("ls3") ? "running" : "waiting",
    };
  });
  const [errorMsg, setErrorMsg] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [finalElapsed, setFinalElapsed] = useState<number | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startTsRef = useRef(Date.now());
  const succeededRef = useRef(false);
  const successUrlsRef = useRef<Partial<Record<"ls1" | "ls2" | "ls3", string>>>({});

  // Tick every second while running
  useEffect(() => {
    startTsRef.current = Date.now();
    timerRef.current = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startTsRef.current) / 1000));
    }, 1000);
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, []);

  async function poll() {
    try {
      const encodedArn = encodeURIComponent(executionArn);
      const data = await api.get(`/generate/execution-status/${encodedArn}`);

      if (data.executionStatus === "SUCCEEDED") {
        const took = Math.floor((Date.now() - startTsRef.current) / 1000);
        setFinalElapsed(took);
        if (timerRef.current) clearInterval(timerRef.current);
        setExecStatus("succeeded");
        const urls: Partial<Record<"ls1" | "ls2" | "ls3", string>> = {};
        const u1 = data.slots?.ls1?.resultUrl;
        const u2 = data.slots?.ls2?.resultUrl;
        const u3 = data.slots?.ls3?.resultUrl;
        if (typeof u1 === "string") urls.ls1 = u1;
        if (typeof u2 === "string") urls.ls2 = u2;
        if (typeof u3 === "string") urls.ls3 = u3;
        successUrlsRef.current = urls;
        setSlots({
          ls1: "success", ls1Url: u1,
          ls2: "success", ls2Url: u2,
          ls3: "success", ls3Url: u3,
        });
        succeededRef.current = true;
        if (intervalRef.current) clearInterval(intervalRef.current);
      } else if (data.executionStatus === "FAILED") {
        const took = Math.floor((Date.now() - startTsRef.current) / 1000);
        setFinalElapsed(took);
        if (timerRef.current) clearInterval(timerRef.current);
        setExecStatus("failed");
        setSlots({ ls1: "failed", ls2: "failed", ls3: "failed" });
        setErrorMsg(data.cause ?? data.error ?? "Unknown error");
        if (intervalRef.current) clearInterval(intervalRef.current);
      }
      // RUNNING — keep polling, slots remain as-is
    } catch {
      // transient — keep polling
    }
  }

  useEffect(() => {
    poll();
    intervalRef.current = setInterval(poll, POLL_MS);
    return () => { if (intervalRef.current) clearInterval(intervalRef.current); };
  }, [executionArn]); // eslint-disable-line react-hooks/exhaustive-deps

  function emitClose(): void {
    const ok = succeededRef.current;
    const u = successUrlsRef.current;
    const hasAny = !!(u.ls1 || u.ls2 || u.ls3);
    onClose(
      ok
        ? hasAny
          ? { succeeded: true, slotUrls: { ...(u.ls1 && { ls1: u.ls1 }), ...(u.ls2 && { ls2: u.ls2 }), ...(u.ls3 && { ls3: u.ls3 }) } }
          : { succeeded: true }
        : { succeeded: false },
    );
  }

  const displayTime = finalElapsed !== null ? finalElapsed : elapsed;

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && emitClose()}>
      <div className="modal-content gen-modal">
        <div className="gen-modal-header">
          <div>
            <div className="gen-modal-title">Generating Lifestyle Images</div>
            <div className="gen-modal-code">{codeLabel}</div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6 }}>
            <span className={`status-badge ${execStatus === "succeeded" ? "status-active" : execStatus === "failed" ? "status-inactive" : "status-pending"}`}>
              {execStatus === "running" ? "In Progress" : execStatus === "succeeded" ? "Complete" : "Failed"}
            </span>
            <span className="gen-elapsed">
              {execStatus === "running" ? "⏱ " : finalElapsed !== null ? "✓ Took " : ""}
              {formatElapsed(displayTime)}
            </span>
          </div>
        </div>

        <div className="gen-slots">
          {(["ls1", "ls2", "ls3"] as const).filter((slot) => requestedSlots.includes(slot)).map((slot) => (
            <div key={slot} className={`gen-slot gen-slot-${slots[slot]}`}>
              <div className="gen-slot-indicator">
                {slots[slot] === "running" && <span className="spinner-small" />}
                {slots[slot] === "waiting" && <span className="gen-slot-wait">⏳</span>}
                {slots[slot] === "success" && <span className="gen-slot-icon success">✓</span>}
                {slots[slot] === "failed"  && <span className="gen-slot-icon failed">✗</span>}
              </div>
              <div className="gen-slot-info">
                <div className="gen-slot-label">{slotLabel[slot]}</div>
                <div className="gen-slot-sub">
                  {slots[slot] === "waiting"  && "Waiting for LS1 result…"}
                  {slots[slot] === "running"  && "Processing…"}
                  {slots[slot] === "success"  && (slots[`${slot}Url` as keyof SlotState]
                    ? <a href={slots[`${slot}Url` as keyof SlotState] as string} target="_blank" rel="noreferrer" className="gen-slot-link">View result ↗</a>
                    : "Done")}
                  {slots[slot] === "failed"   && "Failed"}
                </div>
              </div>
            </div>
          ))}
        </div>

        {errorMsg && <div className="error-message" style={{ marginTop: 16 }}>{errorMsg}</div>}

        {execStatus === "running" && (
          <p className="gen-modal-note">
            LS1 and LS3 process in parallel. LS2 starts automatically once LS1 is ready.
            This typically takes 2–5 minutes.
          </p>
        )}

        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={emitClose}>
            {execStatus === "running" ? "Close (runs in background)" : "Close"}
          </button>
        </div>
      </div>
    </div>
  );
}
