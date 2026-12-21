// src/App.tsx
import { useEffect, useState, useCallback } from "react";
import { Navigate, Route, BrowserRouter, Routes } from "react-router-dom";
import { useMsal, useIsAuthenticated } from "@azure/msal-react";
import { InteractionStatus } from "@azure/msal-browser";
import LoginPage from "./pages/LoginPage";
import AppLayout from "./components/layout/AppLayout";
import DealerLayout from "./components/layout/DealerLayout";
import AdminRoute from "./components/AdminRoute";
import AnalyticsDashboard from "./pages/AnalyticsDashboard";
import DashboardPage from "./pages/DashboardPage";
import RSMProposalForm from "./pages/RSMForm";
import AdminUsersPage from "./pages/AdminUsersPage";
import { useAuthStore } from "./store/authStore";
import { syncUserWithBackend, getAccessToken } from "./services/authService";
import ApproverDashboard from "./pages/Approverdashboard";
import ForgotPasswordPage from "./pages/ForgotPasswordPage";
import ResetPasswordPage from "./pages/ResetPasswordPage";
import ReportsPage from "./pages/ReportsPage";
import DealerDashboard from "./pages/DealerDashboard";
import StaffDashboard from "./pages/StaffDashboard";
import ChatTestPage from "./pages/ChatTestPage";
import { getDealerUser, ssoStaffExchange, type DealerLoginResponse } from "./services/dealerAuthService";
import AdminAuditLogPage from "./pages/AdminAuditLogPage";
import AdminDealerMapPage from "./pages/AdminDealerMapPage";
import AutoUpdateChecker from "./components/AutoUpdateChecker";
import CnTrackerPage from "./pages/CnTrackerPage";
import AccountsDashboard from "./pages/AccountsDashboard";
import AccountsAccess from "./pages/AccountsAccess";

const STAFF_ROLES = new Set(["RSM", "TSM", "ZSM", "Commando"]);

export default function App() {
  const { instance, inProgress } = useMsal();
  const isAuthenticated = useIsAuthenticated();
  const { setUser, setLoading } = useAuthStore();

  const [dealer, setDealer] = useState<DealerLoginResponse | null>(() => getDealerUser());

  const refreshDealer = useCallback(() => {
    setDealer(getDealerUser());
  }, []);

  // [BTL-2026-12-21] true while a Microsoft login is being checked for a staff role,
  // so an RSM/TSM/Commando never sees the admin layout flash before their dashboard.
  const [ssoChecking, setSsoChecking] = useState(false);

  useEffect(() => {
    if (isAuthenticated && inProgress === InteractionStatus.None) {
      setLoading(true);
      setSsoChecking(true);
      syncUserWithBackend(instance)
        .then(async (u) => {
          setUser(u);
          // [BTL-2026-12-21] RSM / TSM / ZSM / Commando on Microsoft → same staff dashboard as the password login
          if (STAFF_ROLES.has(u.role)) {
            try {
              const s = await ssoStaffExchange(await getAccessToken(instance));
              if (s) setDealer(s);
            } catch (e) { console.error("Staff session from Microsoft login failed", e); }
          }
        })
        .catch(console.error)
        .finally(() => { setLoading(false); setSsoChecking(false); });
    }
  }, [isAuthenticated, inProgress]);

  // ── Distinguish WHICH kind of local-auth session this is. staffLogin()
  // and dealerLogin() both write to the same localStorage key so existing
  // token/session helpers (getDealerToken, dealerLogout, etc.) work for
  // both — but that means `dealer` being truthy no longer implies the
  // account is actually a Dealer. Branch on the real role instead. ──────────
  const isDealerSession = !!dealer && dealer.role === "Dealer";
  const isStaffSession  = !!dealer && STAFF_ROLES.has(dealer.role);

  return (
    <BrowserRouter>
    <AutoUpdateChecker />
      {isDealerSession ? (
        // ── Dealer login ─────────────────────────────────────────────────────
        <Routes>
          <Route element={<DealerLayout onLogout={refreshDealer} />}>
            {/* Dashboard — proposal history, KPIs, send-back */}
            <Route path="/dealer-dashboard" element={<DealerDashboard />} />
            {/* New Proposal — same RSMForm but under dealer route */}
            <Route path="/dealer-proposal"  element={<RSMProposalForm />} />
            {/* CN Tracker — dealer sees only own activities (scoped by backend) */}
            <Route path="/cn-tracker"       element={<CnTrackerPage />} />
            <Route path="/" element={<Navigate to="/dealer-dashboard" replace />} />
            <Route path="*" element={<Navigate to="/dealer-dashboard" replace />} />
          </Route>
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password"  element={<ResetPasswordPage />} />
        </Routes>
      ) : isStaffSession ? (
        // ── RSM / TSM / ZSM / Commando local login ───────────────────────────
        <Routes>
          <Route element={<DealerLayout onLogout={refreshDealer} />}>
            <Route path="/staff-dashboard" element={<StaffDashboard staff={dealer!} />} />
            {/* Reuses the same submission form as RSM/dealer — a TSM/RSM/Commando
                filling this in submits on a dealer's behalf, same as any other
                proposal creation path. Both paths are registered because
                DealerSidebar's "New Proposal" nav link is hardcoded to
                /dealer-proposal regardless of which role is signed in — rather
                than touching that shared component, both routes just resolve
                to the same form here. */}
            <Route path="/staff-proposal"  element={<RSMProposalForm />} />
            <Route path="/dealer-proposal" element={<RSMProposalForm />} />
            {/* CN Tracker — mapped dealers only (scoped by backend) */}
            <Route path="/cn-tracker"      element={<CnTrackerPage />} />
            <Route path="/" element={<Navigate to="/staff-dashboard" replace />} />
            <Route path="*" element={<Navigate to="/staff-dashboard" replace />} />
          </Route>
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password"  element={<ResetPasswordPage />} />
        </Routes>
      ) : isAuthenticated && ssoChecking ? (
        <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center",
          color: "#64748b", fontSize: 15, fontFamily: "inherit" }}>Opening your dashboard…</div>
      ) : isAuthenticated ? (
        // ── Microsoft SSO login — AppLayout (RSM / Manager / Admin) ───────────
        <Routes>
          <Route element={<AppLayout />}>
            {/* Dashboard — state-wise, dealer-wise summary */}
            <Route path="/dashboard"   element={<DashboardPage />} />
            {/* RSM proposal submission form */}
            <Route path="/rsm-form"    element={<RSMProposalForm />} />
            {/* Approver / review portal */}
            <Route path="/approver"    element={<ApproverDashboard />} />
            <Route path="/analytics"   element={<AnalyticsDashboard />} />
            <Route path="/reports"     element={<ReportsPage />} />
            {/* CN Tracker — Checker / Final Approver see all; others scoped by backend */}
            <Route path="/cn-tracker"  element={<CnTrackerPage />} />
            <Route path="/accounts" element={<AccountsDashboard />} />
            <Route path="/accounts/access" element={<AccountsAccess />} />
            <Route path="/chat"        element={<ChatTestPage />} />
            {/* Admin — user management */}
            <Route element={<AdminRoute />}>
              <Route path="/admin/users"      element={<AdminUsersPage />} />
              <Route path="/admin/audit-log"  element={<AdminAuditLogPage />} />
              <Route path="/admin/dealer-map" element={<AdminDealerMapPage />} />
            </Route>
            <Route path="/"  element={<Navigate to="/dashboard" replace />} />
            <Route path="*"  element={<Navigate to="/dashboard" replace />} />
          </Route>
        </Routes>
      ) : (
        // ── Not logged in ─────────────────────────────────────────────────────
        <Routes>
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password"  element={<ResetPasswordPage />} />
          <Route path="*" element={<LoginPage onDealerLogin={refreshDealer} />} />
        </Routes>
      )}
    </BrowserRouter>
  );
}