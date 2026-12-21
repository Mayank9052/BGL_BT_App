// src/pages/LoginPage.tsx
// [BTL-2026-11-30] 3D login: perspective road + glow scene, scooter on a 3D podium with mouse parallax,
//                  glass sign-in card that tilts in 3D. Sign-in logic unchanged.
//                  Tilt / parallax only on mouse devices; off for touch and "reduce motion".
import { useEffect, useRef, useState } from "react";
import { useMsal } from "@azure/msal-react";
import { InteractionStatus } from "@azure/msal-browser";
import { useNavigate, Link } from "react-router-dom";
import { loginRequest } from "../authConfig";
import { dealerLogin, staffLogin } from "../services/dealerAuthService";
import "./LoginPage.css";

interface LoginPageProps {
  onDealerLogin?: () => void;
}

export default function LoginPage({ onDealerLogin }: LoginPageProps) {
  const { instance, inProgress } = useMsal();
  const navigate = useNavigate();
  const isLoading = inProgress !== InteractionStatus.None;

  const [mode, setMode] = useState<"staff" | "dealer">("staff");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [dealerLoading, setDealerLoading] = useState(false);
  const [dealerError, setDealerError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);

  // ── 3D parallax: pointer position → CSS vars --px / --py (-1…1), throttled with rAF ──
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const fine = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!fine || calm) return;
    let frame = 0;
    const onMove = (e: PointerEvent) => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const x = (e.clientX / window.innerWidth) * 2 - 1;
        const y = (e.clientY / window.innerHeight) * 2 - 1;
        root.style.setProperty("--px", x.toFixed(3));
        root.style.setProperty("--py", y.toFixed(3));
      });
    };
    const onLeave = () => { root.style.setProperty("--px", "0"); root.style.setProperty("--py", "0"); };
    window.addEventListener("pointermove", onMove);
    document.addEventListener("pointerleave", onLeave);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", onLeave);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  const handleLogin = () => {
    instance.loginRedirect(loginRequest).catch(console.error);
  };

  const handleDealerLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setDealerError(null);
    setDealerLoading(true);
    try {
      // Try dealer login first. If that fails (e.g. wrong role, or this
      // email belongs to an RSM/TSM/ZSM/Commando instead), fall back to
      // staff login with the SAME credentials — one form serves both
      // account types without asking the person to know which bucket
      // their account falls into.
      let result;
      try {
        result = await dealerLogin(email, password);
      } catch {
        result = await staffLogin(email, password);
      }
      onDealerLogin?.();
      // Route by the role actually returned, not by which tab was clicked —
      // a TSM logging in here should land on the staff dashboard, not the
      // dealer one, even though they used the "Dealer / Vendor" tab.
      const destination = result.role === "Dealer" ? "/dealer-dashboard" : "/staff-dashboard";
      navigate(destination, { replace: true });
    } catch (err) {
      setDealerError(err instanceof Error ? err.message : "Invalid email or password.");
    } finally {
      setDealerLoading(false);
    }
  };

  return (
    <div className="login-root" ref={rootRef}>
      {/* 3D background scene (decorative) */}
      <div className="lg-scene" aria-hidden="true">
        <div className="lg-sky" />
        <div className="lg-floor"><div className="lg-grid" /><div className="lg-road" /></div>
        <span className="lg-orb lg-orb--a" />
        <span className="lg-orb lg-orb--b" />
        <span className="lg-orb lg-orb--c" />
        <span className="lg-bolt">⚡</span>
      </div>

      {/* Left panel – brand */}
      <div className="login-brand">
        <div className="login-brand-inner">
          <div className="login-logo">
            <img
              src="/BGauss_Logo.png"
              alt="BGauss — Powered by BG IT — Below The Line"
              className="login-logo-img"
            />
          </div>
          <div className="lg-chips" aria-hidden="true">
            <span>⚡ Electric</span><span>📍 BTL Activities</span><span>✓ Approvals</span>
          </div>
          {/* Scooter on a 3D podium */}
          <div className="login-scooty-wrap">
            <div className="lg-stage">
              <div className="lg-podium"><span className="lg-podium-ring" /><span className="lg-podium-ring lg-podium-ring--2" /></div>
              <img src="/login/Bg0-scooty.png" alt="BGauss scooter" className="login-scooty-img" />
              <img src="/login/Bg0-scooty.png" alt="" aria-hidden="true" className="lg-reflection" />
            </div>
          </div>
        </div>
      </div>

      {/* Right panel – login card */}
      <div className="login-card-panel">
        <div className="login-card">
          <div className="login-card-logo-top">
            <img
              src="/login/BGauss_Logo_transparent.png"
              alt="BGauss"
              className="login-card-logo-img"
            />
          </div>
          <div className="login-card-header">
            <h2 className="login-card-title">Welcome back</h2>
            <p className="login-card-desc">
              {mode === "staff"
                ? <><span>Sign in with your </span><strong>bgauss.com</strong><span> Microsoft account</span></>
                : <span>Sign in with your dealer or staff email and password</span>}
            </p>
          </div>

          <div className="login-mode-toggle">
            <button
              className={`login-mode-btn ${mode === "staff" ? "login-mode-btn--active" : ""}`}
              onClick={() => setMode("staff")} type="button">
              Staff
            </button>
            <button
              className={`login-mode-btn ${mode === "dealer" ? "login-mode-btn--active" : ""}`}
              onClick={() => setMode("dealer")} type="button">
              Dealer / Field Staff
            </button>
          </div>

          {mode === "staff" ? (
            <>
              <button className="btn-microsoft" onClick={handleLogin} disabled={isLoading}>
                <MicrosoftIcon />
                {isLoading ? "Redirecting…" : "Continue with Microsoft"}
              </button>

              <div className="login-divider">
                <span>Secured by Microsoft Entra ID</span>
              </div>

              <p className="login-footer-note">
                Only <strong>@bgauss.com</strong> accounts are permitted.
                Contact IT if you need access.
              </p>
            </>
          ) : (
            <form onSubmit={handleDealerLogin} className="login-dealer-form">
              {dealerError && <div className="login-dealer-error">{dealerError}</div>}
              <div className="login-dealer-field">
                <label>Email</label>
                <input type="email" required value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="dealer@example.com" />
              </div>
              <div className="login-dealer-field">
                <label>Password</label>
                <div className="login-password-wrap">
                  <input
                    type={showPassword ? "text" : "password"}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                  />
                  <button
                    type="button"
                    className="login-password-toggle"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    tabIndex={-1}
                  >
                    {showPassword ? <EyeOffIcon /> : <EyeIcon />}
                  </button>
                </div>
                <Link to="/forgot-password" className="login-forgot-link">Forgot password?</Link>
              </div>
              <button className="btn-microsoft btn-dealer" type="submit" disabled={dealerLoading}>
                {dealerLoading ? "Signing in…" : "Sign In"}
              </button>
              <p className="login-footer-note">
                Dealer and staff accounts are created by BGauss admin. Contact your RSM if you don't have access.
              </p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

function MicrosoftIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 21 21" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect x="1"  y="1"  width="9" height="9" fill="#F25022"/>
      <rect x="11" y="1"  width="9" height="9" fill="#7FBA00"/>
      <rect x="1"  y="11" width="9" height="9" fill="#00A4EF"/>
      <rect x="11" y="11" width="9" height="9" fill="#FFB900"/>
    </svg>
  );
}

function EyeIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOffIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
      <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 11 7 11 7a13.16 13.16 0 0 1-1.67 2.68" />
      <path d="M6.61 6.61A13.5 13.5 0 0 0 1 12s4 7 11 7a9.74 9.74 0 0 0 5.39-1.61" />
      <line x1="1" y1="1" x2="23" y2="23" />
    </svg>
  );
}