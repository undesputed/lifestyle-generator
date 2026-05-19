import { useState, useEffect } from "react";
import { api, setTokenProvider } from "../api/client";
import { useAuth } from "../context/AuthContext";

interface CognitoUser {
  email: string;
  name: string;
  role: string;
  status: string;
}

export function UsersPage() {
  const { getAccessToken } = useAuth();
  const [users, setUsers] = useState<CognitoUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState({ email: "", name: "", role: "user" });
  const [saving, setSaving] = useState(false);
  const [success, setSuccess] = useState("");
  const [hardResetSyncing, setHardResetSyncing] = useState(false);
  const [showHardResetConfirm, setShowHardResetConfirm] = useState(false);

  useEffect(() => {
    setTokenProvider(getAccessToken);
    load();
  }, [getAccessToken]);

  useEffect(() => {
    if (!showModal) return;
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") setShowModal(false); }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showModal]);

  async function load() {
    try {
      const data = await api.get("/users");
      setUsers(data.users ?? []);
    } catch (err: any) {
      setError(err.message || "Failed to load users");
    } finally {
      setLoading(false);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      await api.post("/users", form);
      setSuccess(`User ${form.email} created. A temporary password has been sent.`);
      setShowModal(false);
      setForm({ email: "", name: "", role: "user" });
      await load();
    } catch (err: any) {
      setError(err.message || "Failed to create user");
    } finally {
      setSaving(false);
    }
  }

  async function handleDisable(email: string) {
    if (!confirm(`Disable user ${email}?`)) return;
    try {
      await api.del(`/users/${encodeURIComponent(email)}`);
      await load();
    } catch (err: any) {
      setError(err.message || "Failed to disable user");
    }
  }

  async function handleHardResetSync() {
    setShowHardResetConfirm(false);
    setHardResetSyncing(true);
    setError("");
    setSuccess("");
    try {
      await api.post("/sync/akeneo/hard-reset", {});
      setSuccess("Hard reset sync started. All generated data will be cleared and products re-synced from Akeneo.");
    } catch (err: any) {
      setError(err.message || "Failed to start hard reset sync");
    } finally {
      setHardResetSyncing(false);
    }
  }

  return (
    <div>
      <div className="page-header">
        <h2>Users</h2>
        <div className="page-header-actions">
          <button
            className="btn-danger btn-small"
            onClick={() => setShowHardResetConfirm(true)}
            disabled={hardResetSyncing}
            title="Wipe all generated data and re-sync all products from Akeneo"
          >
            {hardResetSyncing ? "Resetting…" : "Hard Reset Sync"}
          </button>
          <button className="btn-primary btn-small" onClick={() => setShowModal(true)}>Add User</button>
        </div>
      </div>

      {error && <div className="error-message">{error}</div>}
      {success && <div className="success-message">{success}</div>}

      <div className="table-wrapper">
        <table className="data-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              Array.from({ length: 4 }).map((_, i) => (
                <tr key={i} className="skeleton-row">
                  <td><span className="skeleton skeleton-text" style={{ width: `${80 + i * 20}px` }} /></td>
                  <td><span className="skeleton skeleton-text" style={{ width: `${120 + i * 15}px` }} /></td>
                  <td><span className="skeleton skeleton-block" style={{ width: 50, height: 22, display: "block", borderRadius: 12 }} /></td>
                  <td><span className="skeleton skeleton-block" style={{ width: 60, height: 22, display: "block", borderRadius: 12 }} /></td>
                  <td><span className="skeleton skeleton-block" style={{ width: 60, height: 28, display: "block", borderRadius: 6 }} /></td>
                </tr>
              ))
            ) : users.length === 0 ? (
              <tr><td colSpan={5} className="empty-state">No users found</td></tr>
            ) : (
              users.map((u) => (
                <tr key={u.email}>
                  <td>{u.name}</td>
                  <td>{u.email}</td>
                  <td><span className={`role-badge role-${u.role}`}>{u.role}</span></td>
                  <td><span className={`status-badge status-${u.status.toLowerCase()}`}>{u.status}</span></td>
                  <td>
                    {u.status !== "DISABLED" && (
                      <button className="btn-small btn-danger" onClick={() => handleDisable(u.email)}>Disable</button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {showHardResetConfirm && (
        <div className="modal-overlay" onClick={() => setShowHardResetConfirm(false)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 420 }}>
            <h3>Hard Reset Sync</h3>
            <p style={{ color: "var(--text-secondary)", marginBottom: 8 }}>
              This will <strong>permanently delete all generated lifestyle images, review status, and generation history</strong> for every product, then re-sync the full product catalogue from Akeneo.
            </p>
            <p style={{ color: "var(--error)", fontSize: "0.85rem", marginBottom: 20 }}>
              This action cannot be undone.
            </p>
            <div className="modal-actions">
              <button className="btn-secondary" onClick={() => setShowHardResetConfirm(false)}>Cancel</button>
              <button className="btn-danger" onClick={handleHardResetSync}>Yes, Reset Everything</button>
            </div>
          </div>
        </div>
      )}

      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <h3>Add User</h3>
            <form onSubmit={handleCreate}>
              <div className="form-group">
                <label htmlFor="u-email">Email</label>
                <input id="u-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required autoFocus />
              </div>
              <div className="form-group">
                <label htmlFor="u-name">Name</label>
                <input id="u-name" type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
              </div>
              <div className="form-group">
                <label htmlFor="u-role">Role</label>
                <select id="u-role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                  <option value="user">User</option>
                  <option value="admin">Admin</option>
                </select>
              </div>
              <div className="modal-actions">
                <button type="button" className="btn-secondary" onClick={() => setShowModal(false)}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={saving}>{saving ? "Creating..." : "Create User"}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
