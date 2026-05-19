import { NavLink } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useTheme } from "../../context/ThemeContext";

export function Header() {
  const { user, logout } = useAuth();
  const { theme, toggle } = useTheme();

  return (
    <header className="app-header">
      <div className="header-content">
        <div className="header-title">
          <img src="/icon.svg" alt="Logo" className="header-logo" />
          <h1>Lifestyle Generator</h1>
        </div>
        <nav className="header-nav">
          <NavLink to="/" end className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}>
            Dashboard
          </NavLink>
          <NavLink to="/products" className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}>
            Products
          </NavLink>
          <NavLink to="/generate" className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}>
            Generate
          </NavLink>
          <NavLink to="/review" className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}>
            Review
          </NavLink>
          <NavLink to="/settings" className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}>
            Settings
          </NavLink>
          {user?.role === "admin" && (
            <NavLink to="/users" className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}>
              Users
            </NavLink>
          )}
        </nav>
        <div className="header-user">
          <span className="user-name">{user?.name}</span>
          <span className="user-email">{user?.email}</span>
          <button className="btn-theme" onClick={toggle} title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}>
            {theme === "dark" ? "☀️" : "🌙"}
          </button>
          <button className="btn-logout" onClick={logout}>Logout</button>
        </div>
      </div>
    </header>
  );
}
