import { useState, useEffect } from "react";
import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer, Legend } from "recharts";
import { api, setTokenProvider } from "../api/client";
import { useAuth } from "../context/AuthContext";

interface Stats {
  total: number;
  withCutout: number;
  withoutCutout: number;
  generation: { pending: number; generating: number; generated: number; failed: number };
  review: { approved: number; rejected: number; pending: number; notGenerated: number };
}

const GEN_COLORS  = ["#94a3b8", "#f59e0b", "#22c55e", "#ef4444"];
const REV_COLORS  = ["#22c55e", "#ef4444", "#f59e0b", "#cbd5e1"];
const CUT_COLORS  = ["#6366f1", "#e2e8f0"];

const fmt = new Intl.NumberFormat("en-GB");
function n(v: number) { return fmt.format(v); }

function StatCard({ label, value, sub, color }: { label: string; value: number | string; sub?: string; color?: string }) {
  return (
    <div className="stat-card">
      <div className="stat-card-label">{label}</div>
      <div className="stat-card-value" style={color ? { color } : undefined}>{typeof value === "number" ? n(value) : value}</div>
      {sub && <div className="stat-card-sub">{sub}</div>}
    </div>
  );
}

function DonutChart({ data, colors, title }: { data: { name: string; value: number }[]; colors: string[]; title: string }) {
  const total = data.reduce((s, d) => s + d.value, 0);
  return (
    <div className="analytics-chart-card">
      <div className="analytics-chart-title">{title}</div>
      <div className="analytics-chart-total">{n(total)} total</div>
      <ResponsiveContainer width="100%" height={220}>
        <PieChart>
          <Pie
            data={data}
            cx="50%"
            cy="50%"
            innerRadius={58}
            outerRadius={88}
            paddingAngle={2}
            dataKey="value"
          >
            {data.map((_, i) => (
              <Cell key={i} fill={colors[i % colors.length]} />
            ))}
          </Pie>
          <Tooltip
            formatter={(value: number, name: string) => [
              `${n(value)} (${total > 0 ? Math.round((value / total) * 100) : 0}%)`,
              name,
            ]}
            contentStyle={{ background: "var(--bg-card)", border: "1px solid var(--border-color)", borderRadius: 8, fontSize: "0.8rem" }}
          />
          <Legend
            iconType="circle"
            iconSize={9}
            wrapperStyle={{ fontSize: "0.78rem", paddingTop: 12 }}
          />
        </PieChart>
      </ResponsiveContainer>
    </div>
  );
}

export function DashboardPage() {
  const { getAccessToken } = useAuth();
  const [stats, setStats] = useState<Stats | null>(null);
  const [dlqCount, setDlqCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    setTokenProvider(getAccessToken);

    async function load() {
      try {
        const [statsRes, dlqRes] = await Promise.allSettled([
          api.get("/stats"),
          api.get("/system/dlq"),
        ]);
        if (statsRes.status === "fulfilled") setStats(statsRes.value as Stats);
        if (dlqRes.status === "fulfilled") setDlqCount(dlqRes.value.approximateMessageCount ?? 0);
      } catch (err: any) {
        setError(err.message || "Failed to load dashboard");
      } finally {
        setLoading(false);
      }
    }

    load();
  }, [getAccessToken]);

  const genData = stats ? [
    { name: "Not Generated", value: stats.generation.pending },
    { name: "Generating",    value: stats.generation.generating },
    { name: "Generated",     value: stats.generation.generated },
    { name: "Failed",        value: stats.generation.failed },
  ] : [];

  const revData = stats ? [
    { name: "Approved",      value: stats.review.approved },
    { name: "Rejected",      value: stats.review.rejected },
    { name: "Pending Review",value: stats.review.pending },
    { name: "Not Generated", value: stats.review.notGenerated },
  ] : [];

  const cutData = stats ? [
    { name: "With Cutout",    value: stats.withCutout },
    { name: "Without Cutout", value: stats.withoutCutout },
  ] : [];

  return (
    <div>
      <div className="page-header">
        <h2>Dashboard</h2>
      </div>

      {error && <div className="error-message">{error}</div>}
      {dlqCount > 0 && (
        <div className="dlq-banner">
          Warning: {dlqCount} failed job{dlqCount !== 1 ? "s" : ""} in the error queue. Check system logs.
        </div>
      )}

      {/* ── Stat cards ── */}
      <div className="dashboard-grid">
        {loading ? (
          Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="skeleton-stat-card">
              <span className="skeleton skeleton-text" style={{ width: "60%" }} />
              <span className="skeleton skeleton-block" style={{ height: 40, width: "50%", borderRadius: 6 }} />
              <span className="skeleton skeleton-text" style={{ width: "45%" }} />
            </div>
          ))
        ) : stats ? (
          <>
            <StatCard label="Total Products"    value={stats.total}                  sub="In latest sync" />
            <StatCard label="With Cutout"       value={stats.withCutout}             sub="Ready to generate" color="var(--accent)" />
            <StatCard label="Without Cutout"    value={stats.withoutCutout}          sub="Awaiting cutout" />
            <StatCard label="Generated"         value={stats.generation.generated}   sub="Lifestyle images created" color="var(--success)" />
            <StatCard label="Approved"          value={stats.review.approved}        sub="Uploaded to DAM" color="var(--success)" />
            <StatCard label="Rejected"          value={stats.review.rejected}        sub="Needs rework" color="var(--error)" />
            <StatCard label="Pending Review"    value={stats.review.pending}         sub="Awaiting approval" color="#f59e0b" />
            <StatCard label="Currently Generating" value={stats.generation.generating} sub="Pipelines running" color="#f59e0b" />
          </>
        ) : null}
      </div>

      {/* ── Charts ── */}
      {loading ? (
        <div className="analytics-charts-row">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="analytics-chart-card">
              <span className="skeleton skeleton-text" style={{ width: "50%", marginBottom: 8 }} />
              <span className="skeleton skeleton-block" style={{ height: 220, borderRadius: 8 }} />
            </div>
          ))}
        </div>
      ) : stats ? (
        <div className="analytics-charts-row">
          <DonutChart title="Generation Status" data={genData}  colors={GEN_COLORS} />
          <DonutChart title="Review Status"     data={revData}  colors={REV_COLORS} />
          <DonutChart title="Cutout Coverage"   data={cutData}  colors={CUT_COLORS} />
        </div>
      ) : null}
    </div>
  );
}
