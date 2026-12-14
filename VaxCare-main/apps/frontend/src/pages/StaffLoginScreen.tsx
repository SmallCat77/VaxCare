import React, { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Stethoscope, Eye, EyeOff, AlertTriangle, RefreshCw, ShieldCheck,
  ArrowLeft, ArrowRight, Lock, KeyRound, User, UserPlus, LogIn,
  Building2, CheckCircle2, Award, Activity, Mail
} from "lucide-react";
import { authApi, setToken, ApiClientError } from "../lib/api";
import { AuthUser } from "../lib/types";
import { getRecaptchaToken } from "../lib/recaptcha";
import { getEnvGoogleClientId, requestGoogleGmailAccessToken } from "../lib/googleAuth";
import { RecaptchaLegalNotice } from "../components/RecaptchaLegalNotice";

const AUTH_USER_KEY = "vaxcare_user";

function GoogleIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

export function StaffLoginScreen({ onLogin }: { onLogin: (user: AuthUser) => void }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [mode, setMode] = useState<"signin" | "register" | "forgot">("signin");

  // Sign In State
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);

  // Register State
  const [regFullName, setRegFullName] = useState("");
  const [regEmail, setRegEmail] = useState("");
  const [regRole, setRegRole] = useState<"worker" | "admin">("worker");
  const [regTitle, setRegTitle] = useState("Registered Nurse");
  const [regPassword, setRegPassword] = useState("");
  const [regConfirmPassword, setRegConfirmPassword] = useState("");
  const [showRegPass, setShowRegPass] = useState(false);

  // Forgot Password / Gmail Verification State
  const [forgotEmail, setForgotEmail] = useState("");
  const [resetStep, setResetStep] = useState<"verify" | "change_password">("verify");
  const [verifiedVia, setVerifiedVia] = useState<"email_otp" | "email_link" | "google_oauth" | null>(null);
  const [otpCode, setOtpCode] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [showNewPass, setShowNewPass] = useState(false);

  // Gmail / Google OAuth config state
  const [googleClientId, setGoogleClientId] = useState<string | null>(() => getEnvGoogleClientId());
  const [googleLoading, setGoogleLoading] = useState(false);

  const [error, setError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [loading, setLoading] = useState(false);

  // Keep login screen in light mode without overwriting Dashboard theme preference
  useEffect(() => {
    document.documentElement.classList.remove("dark");
  }, []);

  // Load Google Client ID from backend config if not baked into Vite env
  useEffect(() => {
    let active = true;
    authApi
      .getGmailConfig()
      .then((cfg) => {
        if (!active) return;
        if (cfg.googleClientId && !getEnvGoogleClientId()) {
          setGoogleClientId(cfg.googleClientId);
        }
      })
      .catch(() => {
        // Non-blocking: config check will surface on user interaction if unavailable
      });
    return () => {
      active = false;
    };
  }, []);

  // Support clicking the password reset link directly from a Gmail message
  useEffect(() => {
    const urlMode = searchParams.get("mode");
    const urlEmail = searchParams.get("email");
    const urlToken = searchParams.get("token");
    if (urlMode === "reset" && urlEmail && urlToken) {
      setMode("forgot");
      setForgotEmail(urlEmail);
      setResetToken(urlToken);
      setVerifiedVia("email_link");
      setResetStep("change_password");
      setError("");
      setSuccessMessage(`Gmail reset link verified for ${urlEmail}. Enter your new password below.`);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  // Sign In Handler
  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSuccessMessage("");
    setLoading(true);

    let token = "";
    try {
      token = await getRecaptchaToken("login");
    } catch (captchaErr) {
      console.error("[reCAPTCHA v3] Token generation failed at submit time:", captchaErr);
      setError("Security check failed. Please refresh and try again.");
      setLoading(false);
      return;
    }

    try {
      const { token: authToken, user } = await authApi.staffLogin(email.trim(), password, token);
      setToken(authToken);
      localStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
      onLogin(user as AuthUser);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Could not reach the server. Please check your staff Gmail credentials or network connection."
      );
    } finally {
      setLoading(false);
    }
  }

  // Register Staff Handler
  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSuccessMessage("");

    if (!regEmail.includes("@")) {
      setError("Please enter a valid Gmail address (e.g. staff.name@gmail.com).");
      return;
    }

    if (regPassword !== regConfirmPassword) {
      setError("Passwords do not match. Please verify both password entries.");
      return;
    }

    if (regPassword.length < 6) {
      setError("Password must be at least 6 characters long.");
      return;
    }

    setLoading(true);

    let token = "";
    try {
      token = await getRecaptchaToken("staff_register");
    } catch (captchaErr) {
      console.error("[reCAPTCHA v3] Token generation failed at submit time:", captchaErr);
      setError("Security check failed. Please refresh and try again.");
      setLoading(false);
      return;
    }

    try {
      const res = await authApi.registerStaff(
        {
          email: regEmail.trim(),
          password: regPassword,
          displayName: regFullName.trim(),
          role: regRole,
          title: regTitle.trim(),
        },
        token
      );

      setToken(res.token);
      localStorage.setItem(AUTH_USER_KEY, JSON.stringify(res.user));
      onLogin(res.user as AuthUser);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Staff registration could not be completed. Please check your details or try a different Gmail address."
      );
      setLoading(false);
    }
  }

  function openForgotPasswordFlow() {
    setMode("forgot");
    setResetStep("verify");
    setVerifiedVia(null);
    setOtpCode("");
    setResetToken("");
    setNewPassword("");
    setConfirmNewPassword("");
    setForgotEmail(email.trim());
    setError("");
    setSuccessMessage("");
  }

  async function resolveGoogleClientId(): Promise<string | null> {
    if (googleClientId) return googleClientId;
    try {
      const cfg = await authApi.getGmailConfig();
      if (cfg.googleClientId) {
        setGoogleClientId(cfg.googleClientId);
        return cfg.googleClientId;
      }
    } catch {
      // ignore; requestGoogleGmailAccessToken will surface the clear configuration message
    }
    return null;
  }

  // Connect & Sign In directly with Google Gmail OAuth
  async function handleGoogleSignIn() {
    setError("");
    setSuccessMessage("");
    setGoogleLoading(true);
    try {
      const resolvedClientId = await resolveGoogleClientId();
      const accessToken = await requestGoogleGmailAccessToken({
        clientId: resolvedClientId,
        loginHint: email.trim() || undefined,
      });
      const { token: authToken, user } = await authApi.googleStaffLogin({ accessToken });
      setToken(authToken);
      localStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
      onLogin(user as AuthUser);
    } catch (err: any) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : err?.message || "Could not connect to your Google Gmail account."
      );
    } finally {
      setGoogleLoading(false);
    }
  }

  // Step 1A: Send 6-digit OTP & reset link to actual Gmail inbox via SMTP
  async function handleSendGmailResetCode(e?: React.FormEvent) {
    if (e) e.preventDefault();
    setError("");
    setSuccessMessage("");

    const targetEmail = forgotEmail.trim().toLowerCase();
    if (!targetEmail || !targetEmail.includes("@")) {
      setError("Please enter your registered staff Gmail address.");
      return;
    }

    setLoading(true);
    let recaptchaToken = "";
    try {
      recaptchaToken = await getRecaptchaToken("forgot_password");
    } catch {
      setError("Security check failed. Please refresh and try again.");
      setLoading(false);
      return;
    }

    try {
      const res = await authApi.forgotPassword(targetEmail, recaptchaToken);
      setForgotEmail(res.email || targetEmail);
      setVerifiedVia("email_otp");
      setResetToken("");
      setResetStep("change_password");
      setSuccessMessage(res.message);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Could not send password reset email. Please verify your Gmail address or try Google verification."
      );
    } finally {
      setLoading(false);
    }
  }

  // Step 1B: Connect & verify actual Gmail ownership via Google OAuth
  async function handleGoogleVerifyForReset() {
    setError("");
    setSuccessMessage("");
    setGoogleLoading(true);
    try {
      const resolvedClientId = await resolveGoogleClientId();
      const accessToken = await requestGoogleGmailAccessToken({
        clientId: resolvedClientId,
        loginHint: forgotEmail.trim() || undefined,
      });
      const res = await authApi.googleVerifyForReset({
        accessToken,
        expectedEmail: forgotEmail.trim() || undefined,
      });
      setForgotEmail(res.email);
      setResetToken(res.resetToken);
      setOtpCode("");
      setVerifiedVia("google_oauth");
      setResetStep("change_password");
      setSuccessMessage(`Google Gmail account verified (${res.email}). Enter your new password below.`);
    } catch (err: any) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : err?.message || "Could not verify your Google Gmail account."
      );
    } finally {
      setGoogleLoading(false);
    }
  }

  // Step 2: Submit new password after Gmail verification
  async function handleResetPasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSuccessMessage("");

    if (verifiedVia === "email_otp" && otpCode.trim().length < 6) {
      setError("Please enter the 6-digit verification code sent to your Gmail inbox.");
      return;
    }

    if (newPassword.length < 6) {
      setError("New password must be at least 6 characters long.");
      return;
    }

    if (newPassword !== confirmNewPassword) {
      setError("Passwords do not match. Please verify both password entries.");
      return;
    }

    setLoading(true);
    let recaptchaToken = "";
    try {
      recaptchaToken = await getRecaptchaToken("reset_password");
    } catch {
      setError("Security check failed. Please refresh and try again.");
      setLoading(false);
      return;
    }

    try {
      const res = await authApi.resetPassword(
        {
          email: forgotEmail.trim().toLowerCase(),
          code: verifiedVia === "email_otp" ? otpCode.trim() : undefined,
          token: resetToken || undefined,
          newPassword,
        },
        recaptchaToken
      );

      setEmail(forgotEmail.trim().toLowerCase());
      setPassword("");
      setMode("signin");
      setResetStep("verify");
      setVerifiedVia(null);
      setOtpCode("");
      setResetToken("");
      setNewPassword("");
      setConfirmNewPassword("");
      setSuccessMessage(res.message);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Could not update password. Please verify your Gmail code or try again."
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      className="min-h-screen bg-[#F8FAFC] dark:bg-[#07131D] text-slate-900 dark:text-white flex flex-col lg:flex-row transition-colors"
      style={{ fontFamily: "'Plus Jakarta Sans', sans-serif" }}
    >
      {/* ─── Left Hospital Branding Panel (Desktop lg+) ─── */}
      <div className="hidden lg:flex lg:w-5/12 xl:w-5/12 bg-gradient-to-br from-[#071F2C] via-[#091D2C] to-[#0A2E3D] text-white p-10 xl:p-14 flex-col justify-between relative overflow-hidden border-r border-[#163247]">
        {/* Subtle background glow */}
        <div className="absolute -top-24 -left-24 w-96 h-96 rounded-full bg-cyan-500/10 blur-3xl pointer-events-none" />
        <div className="absolute -bottom-24 -right-24 w-96 h-96 rounded-full bg-teal-500/10 blur-3xl pointer-events-none" />

        {/* Top Branding */}
        <div className="relative z-10">
          <Link to="/" className="inline-flex items-center gap-3 group">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#0284C7] to-[#0B7065] flex items-center justify-center text-white shadow-md shadow-slate-950/40 group-hover:scale-105 transition-transform">
              <Stethoscope size={22} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xl font-extrabold tracking-tight">VaxCare</span>
                <span className="text-[10px] font-bold font-mono bg-[#112C40] text-[#38BDF8] border border-[#164E63] px-1.5 py-0.5 rounded tracking-wide">
                  CLINICAL
                </span>
              </div>
              <p className="text-xs text-[#8FAEC5] font-semibold -mt-0.5">Barangay Health Center</p>
            </div>
          </Link>

          <div className="mt-12 space-y-4">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#112C40] border border-[#164E63] text-[#38BDF8] text-xs font-bold">
              <span className="w-2 h-2 rounded-full bg-[#38BDF8] animate-pulse" />
              <span>Authorized Clinical Workspace</span>
            </div>
            <h1 className="text-3xl xl:text-4xl font-black tracking-tight leading-tight">
              Barangay Health Personnel & <br />
              <span className="text-[#38BDF8]">Medical Officer Station.</span>
            </h1>
            <p className="text-sm xl:text-base text-[#B8D0E4] leading-relaxed max-w-md font-normal">
              Unified electronic health record management for Barangay Health Officers, Registered Nurses, Midwives, and BHW healthcare leaders.
            </p>
          </div>
        </div>

        {/* Center Clinical Features */}
        <div className="relative z-10 my-8 space-y-3.5">
          <div className="flex items-center gap-3 text-xs xl:text-sm text-[#D8E6F2]">
            <div className="w-7 h-7 rounded-lg bg-sky-500/20 border border-sky-500/40 flex items-center justify-center text-sky-400 shrink-0">
              <CheckCircle2 size={16} />
            </div>
            <span>Electronic Medical Records (EMR) & resident immunization history</span>
          </div>
          <div className="flex items-center gap-3 text-xs xl:text-sm text-[#D8E6F2]">
            <div className="w-7 h-7 rounded-lg bg-sky-500/20 border border-sky-500/40 flex items-center justify-center text-sky-400 shrink-0">
              <CheckCircle2 size={16} />
            </div>
            <span>Monitored cold-chain stock restock & lot expiry alerts</span>
          </div>
          <div className="flex items-center gap-3 text-xs xl:text-sm text-[#D8E6F2]">
            <div className="w-7 h-7 rounded-lg bg-sky-500/20 border border-sky-500/40 flex items-center justify-center text-sky-400 shrink-0">
              <CheckCircle2 size={16} />
            </div>
            <span>Authorized staff sign-in via designated Gmail credentials</span>
          </div>
        </div>

        {/* Bottom Station Desk Info */}
        <div className="relative z-10 pt-6 border-t border-[#163247]/80 text-xs text-[#8FAEC5] space-y-1.5">
          <p className="font-semibold text-white flex items-center gap-1.5">
            <Building2 size={14} className="text-sky-400" /> Clinical Station Terminal 01
          </p>
          <p>Barangay Health Center A · Purok 1–10 Administration Unit</p>
          <p className="font-mono text-[#38BDF8] font-bold">Encrypted Hospital Network · Station Monitored</p>
        </div>
      </div>

      {/* ─── Right Auth & Registration Workspace ─── */}
      <div className="flex-1 flex flex-col justify-between p-4 sm:p-8 lg:p-12 overflow-y-auto">
        {/* Top Navigation Row */}
        <div className="w-full max-w-lg mx-auto flex items-center justify-between text-xs text-slate-500 dark:text-[#8FAEC5] mb-6">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 hover:text-slate-900 dark:hover:text-white transition-colors font-medium px-2 py-1 rounded-md hover:bg-slate-100 dark:hover:bg-[#0C1F2E]"
          >
            <ArrowLeft size={14} /> Back to Homepage
          </Link>
          <div className="flex items-center gap-2.5">
            <span className="bg-slate-100 dark:bg-[#112C40] text-slate-700 dark:text-[#38BDF8] border border-slate-200 dark:border-[#164E63] font-mono text-[10px] px-2.5 py-0.5 rounded-full font-bold uppercase tracking-wider">
              Staff Portal
            </span>
          </div>
        </div>

        {/* Auth Card Container */}
        <div className="w-full max-w-lg mx-auto my-auto">
          <div className="bg-white dark:bg-[#0C1F2E] border border-slate-200 dark:border-[#1E3A4E] rounded-2xl shadow-sm p-6 sm:p-8 transition-colors">
            {/* Header */}
            <div className="text-center mb-6">
              <div className="w-12 h-12 rounded-2xl bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 flex items-center justify-center mx-auto mb-3 text-sky-600 dark:text-sky-400 shadow-xs">
                <Stethoscope size={26} />
              </div>
              <h2 className="text-2xl font-black text-slate-900 dark:text-white tracking-tight">
                Staff & Medical Portal
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 mt-1 font-normal">
                {mode === "signin"
                  ? "Enter authorized staff Gmail credentials to access the EHR workspace"
                  : mode === "register"
                    ? "Register an authorized staff or administrative account"
                    : "Verify your actual Gmail account to change your staff password"}
              </p>
            </div>

            {/* Mode Switcher Tabs */}
            {mode !== "forgot" ? (
              <div className="grid grid-cols-2 p-1 bg-slate-100 dark:bg-[#071724] border border-slate-200/80 dark:border-[#163247] rounded-xl mb-6">
                <button
                  type="button"
                  onClick={() => { setMode("signin"); setError(""); setSuccessMessage(""); }}
                  className={`flex items-center justify-center gap-2 py-2 rounded-lg text-xs sm:text-sm font-bold transition-all ${
                    mode === "signin"
                      ? "bg-white dark:bg-[#0C1F2E] text-slate-900 dark:text-white shadow-xs border border-slate-200/60 dark:border-[#1E3A4E]"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                  }`}
                >
                  <LogIn size={15} />
                  <span>Staff Sign In</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setMode("register"); setError(""); setSuccessMessage(""); }}
                  className={`flex items-center justify-center gap-2 py-2 rounded-lg text-xs sm:text-sm font-bold transition-all ${
                    mode === "register"
                      ? "bg-slate-900 dark:bg-sky-600 text-white shadow-xs"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                  }`}
                >
                  <UserPlus size={15} />
                  <span>Register Staff</span>
                </button>
              </div>
            ) : (
              <div className="mb-5 flex items-center justify-between bg-slate-50 dark:bg-[#071724] border border-slate-200 dark:border-[#163247] rounded-xl px-3.5 py-2.5">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-200">
                  <KeyRound size={15} className="text-sky-600 dark:text-sky-400" />
                  <span>Password Reset via Gmail</span>
                </div>
                <button
                  type="button"
                  onClick={() => { setMode("signin"); setError(""); setSuccessMessage(""); }}
                  className="inline-flex items-center gap-1 text-xs font-bold text-[#0284C7] dark:text-[#38BDF8] hover:underline"
                >
                  <ArrowLeft size={13} /> Back to Sign In
                </button>
              </div>
            )}

            {/* Success Notification */}
            {successMessage && (
              <div className="mb-5 flex items-start gap-2.5 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 rounded-xl p-3">
                <CheckCircle2 size={16} className="text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <p className="text-xs text-emerald-800 dark:text-emerald-300 font-medium">{successMessage}</p>
              </div>
            )}

            {/* Error Notification */}
            {error && (
              <div className="mb-5 flex items-start gap-2.5 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 rounded-xl p-3">
                <AlertTriangle size={16} className="text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                <p className="text-xs text-rose-700 dark:text-rose-300 font-medium">{error}</p>
              </div>
            )}

            {/* ─── Mode 1: Sign In Form ─── */}
            {mode === "signin" ? (
              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center justify-between">
                    <span>Staff Gmail Address</span>
                    <span className="text-[11px] text-slate-400 dark:text-slate-500 font-normal">Authorized Account</span>
                  </label>
                  <div className="relative">
                    <input
                      type="email"
                      value={email}
                      onChange={e => { setEmail(e.target.value); setError(""); }}
                      placeholder="e.g. doctor@gmail.com or nurse@gmail.com"
                      autoComplete="email"
                      required
                      className="w-full bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-sky-400 focus:border-slate-900 dark:focus:border-sky-400 transition-all font-mono"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={openForgotPasswordFlow}
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-[#0284C7] dark:text-[#38BDF8] hover:underline"
                    >
                      <Mail size={12} />
                      <span>Forgot password? Reset via Gmail</span>
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      type={showPass ? "text" : "password"}
                      value={password}
                      onChange={e => { setPassword(e.target.value); setError(""); }}
                      placeholder="Enter your password"
                      autoComplete="current-password"
                      required
                      className="w-full bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-xl px-3.5 py-2.5 pr-10 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-sky-400 focus:border-slate-900 dark:focus:border-sky-400 transition-all font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPass(s => !s)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1"
                    >
                      {showPass ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading || googleLoading || !email || !password}
                  className="w-full mt-2 bg-slate-900 hover:bg-slate-800 dark:bg-sky-600 dark:hover:bg-sky-500 text-white font-bold text-sm py-3 px-4 rounded-xl transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 shadow-sm hover:shadow"
                >
                  {loading ? <RefreshCw size={15} className="animate-spin" /> : <Lock size={16} />}
                  <span>{loading ? "Authenticating Staff…" : "Sign In to Staff Workspace"}</span>
                </button>

                <div className="relative flex items-center py-1">
                  <div className="flex-grow border-t border-slate-200 dark:border-[#193347]" />
                  <span className="mx-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                    or connect Gmail account
                  </span>
                  <div className="flex-grow border-t border-slate-200 dark:border-[#193347]" />
                </div>

                <button
                  type="button"
                  onClick={handleGoogleSignIn}
                  disabled={loading || googleLoading}
                  className="w-full bg-white dark:bg-[#091B27] hover:bg-slate-50 dark:hover:bg-[#112C40] text-slate-800 dark:text-white border border-slate-200 dark:border-[#1E3A4E] font-bold text-sm py-2.5 px-4 rounded-xl transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2.5 shadow-xs"
                >
                  {googleLoading ? <RefreshCw size={15} className="animate-spin" /> : <GoogleIcon size={17} />}
                  <span>{googleLoading ? "Connecting to Gmail…" : "Continue with Google (Gmail)"}</span>
                </button>

                <div className="pt-2 text-center">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    New staff member or health worker?{" "}
                    <button
                      type="button"
                      onClick={() => { setMode("register"); setError(""); setSuccessMessage(""); }}
                      className="text-[#0284C7] dark:text-[#38BDF8] font-bold hover:underline"
                    >
                      Register staff Gmail account
                    </button>
                  </p>
                </div>

                <RecaptchaLegalNotice className="pt-1" />
              </form>
            ) : mode === "forgot" ? (
              /* ─── Mode 3: Forgot Password via Actual Gmail ─── */
              resetStep === "verify" ? (
                <form onSubmit={handleSendGmailResetCode} className="space-y-4">
                  <div>
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center justify-between">
                      <span>Registered Staff Gmail Address</span>
                      <span className="text-[11px] text-slate-400 dark:text-slate-500 font-normal">Verification Required</span>
                    </label>
                    <input
                      type="email"
                      value={forgotEmail}
                      onChange={e => { setForgotEmail(e.target.value); setError(""); }}
                      placeholder="e.g. nashdelapena77@gmail.com"
                      autoComplete="email"
                      required
                      className="w-full bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-sky-400 focus:border-slate-900 dark:focus:border-sky-400 transition-all font-mono"
                    />
                    <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                      To protect clinical accounts, password changes require verifying ownership of your actual Gmail account.
                    </p>
                  </div>

                  <button
                    type="submit"
                    disabled={loading || googleLoading || !forgotEmail.trim()}
                    className="w-full bg-slate-900 hover:bg-slate-800 dark:bg-sky-600 dark:hover:bg-sky-500 text-white font-bold text-sm py-3 px-4 rounded-xl transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 shadow-sm hover:shadow"
                  >
                    {loading ? <RefreshCw size={15} className="animate-spin" /> : <Mail size={16} />}
                    <span>{loading ? "Sending Code to Gmail…" : "Send Reset Code & Link to Gmail"}</span>
                  </button>

                  <div className="relative flex items-center py-1">
                    <div className="flex-grow border-t border-slate-200 dark:border-[#193347]" />
                    <span className="mx-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                      or verify instantly with Google
                    </span>
                    <div className="flex-grow border-t border-slate-200 dark:border-[#193347]" />
                  </div>

                  <button
                    type="button"
                    onClick={handleGoogleVerifyForReset}
                    disabled={loading || googleLoading}
                    className="w-full bg-white dark:bg-[#091B27] hover:bg-slate-50 dark:hover:bg-[#112C40] text-slate-800 dark:text-white border border-slate-200 dark:border-[#1E3A4E] font-bold text-sm py-2.5 px-4 rounded-xl transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2.5 shadow-xs"
                  >
                    {googleLoading ? <RefreshCw size={15} className="animate-spin" /> : <GoogleIcon size={17} />}
                    <span>{googleLoading ? "Connecting Google Account…" : "Connect & Verify with Google Gmail"}</span>
                  </button>

                  <RecaptchaLegalNotice className="pt-1" />
                </form>
              ) : (
                <form onSubmit={handleResetPasswordSubmit} className="space-y-4">
                  <div className="bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/70 rounded-xl p-3 text-xs text-sky-900 dark:text-sky-200 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <ShieldCheck size={16} className="text-sky-600 dark:text-sky-400 shrink-0" />
                      <span className="truncate font-semibold">{forgotEmail}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => { setResetStep("verify"); setError(""); setSuccessMessage(""); }}
                      className="text-[11px] font-bold text-[#0284C7] dark:text-[#38BDF8] hover:underline shrink-0"
                    >
                      Change Gmail
                    </button>
                  </div>

                  {verifiedVia === "email_otp" && (
                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                          6-Digit Gmail Verification Code *
                        </label>
                        <button
                          type="button"
                          onClick={() => handleSendGmailResetCode()}
                          disabled={loading || googleLoading}
                          className="text-[11px] font-bold text-[#0284C7] dark:text-[#38BDF8] hover:underline disabled:opacity-50"
                        >
                          Resend to Gmail
                        </button>
                      </div>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={otpCode}
                        onChange={e => { setOtpCode(e.target.value.replace(/\D/g, "")); setError(""); }}
                        placeholder="Enter 6-digit code from Gmail"
                        required
                        className="w-full bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-xl px-3.5 py-2.5 text-sm tracking-[0.25em] text-center font-mono font-bold text-slate-900 dark:text-white placeholder:tracking-normal placeholder:font-normal placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-sky-400 transition-all"
                      />
                    </div>
                  )}

                  <div>
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1.5">
                      New Password (min. 6 chars) *
                    </label>
                    <div className="relative">
                      <input
                        type={showNewPass ? "text" : "password"}
                        value={newPassword}
                        onChange={e => { setNewPassword(e.target.value); setError(""); }}
                        placeholder="Enter your new password"
                        autoComplete="new-password"
                        required
                        className="w-full bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-xl px-3.5 py-2.5 pr-10 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-sky-400 transition-all font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewPass(s => !s)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1"
                      >
                        {showNewPass ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1.5">
                      Confirm New Password *
                    </label>
                    <input
                      type={showNewPass ? "text" : "password"}
                      value={confirmNewPassword}
                      onChange={e => { setConfirmNewPassword(e.target.value); setError(""); }}
                      placeholder="Re-enter your new password"
                      autoComplete="new-password"
                      required
                      className="w-full bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-sky-400 transition-all font-mono"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={loading || !newPassword || !confirmNewPassword || (verifiedVia === "email_otp" && otpCode.trim().length < 6)}
                    className="w-full mt-2 bg-slate-900 hover:bg-slate-800 dark:bg-sky-600 dark:hover:bg-sky-500 text-white font-bold text-sm py-3 px-4 rounded-xl transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 shadow-sm hover:shadow"
                  >
                    {loading ? <RefreshCw size={15} className="animate-spin" /> : <KeyRound size={16} />}
                    <span>{loading ? "Updating Password…" : "Change Password via Gmail"}</span>
                  </button>

                  {verifiedVia === "email_otp" && (
                    <button
                      type="button"
                      onClick={handleGoogleVerifyForReset}
                      disabled={loading || googleLoading}
                      className="w-full bg-white dark:bg-[#091B27] hover:bg-slate-50 dark:hover:bg-[#112C40] text-slate-800 dark:text-white border border-slate-200 dark:border-[#1E3A4E] font-bold text-xs py-2.5 px-4 rounded-xl transition-all disabled:opacity-50 flex items-center justify-center gap-2"
                    >
                      {googleLoading ? <RefreshCw size={14} className="animate-spin" /> : <GoogleIcon size={15} />}
                      <span>Verify with Google Gmail instead</span>
                    </button>
                  )}

                  <RecaptchaLegalNotice className="pt-1" />
                </form>
              )
            ) : (
              /* ─── Mode 2: Staff Registration Form ─── */
              <form onSubmit={handleRegister} className="space-y-3.5">
                <div>
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1">
                    Full Professional Name *
                  </label>
                  <input
                    value={regFullName}
                    onChange={e => { setRegFullName(e.target.value); setError(""); }}
                    placeholder="e.g. Dr. Pedro Cruz or RN Ana Reyes"
                    required
                    className="w-full bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-xl px-3.5 py-2 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-sky-400 focus:border-slate-900 dark:focus:border-sky-400 transition-all"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1">
                      Staff Gmail Address *
                    </label>
                    <input
                      type="email"
                      value={regEmail}
                      onChange={e => { setRegEmail(e.target.value); setError(""); }}
                      placeholder="e.g. nurse.ana@gmail.com"
                      autoComplete="email"
                      required
                      className="w-full bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-xl px-3.5 py-2 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-sky-400 focus:border-slate-900 dark:focus:border-sky-400 transition-all font-mono"
                    />
                  </div>

                  <div>
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1">
                      Role Classification *
                    </label>
                    <select
                      value={regRole}
                      onChange={e => {
                        const r = e.target.value as "worker" | "admin";
                        setRegRole(r);
                        if (r === "admin") setRegTitle("Barangay Health Officer");
                        else setRegTitle("Registered Nurse");
                      }}
                      className="w-full bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-sky-400 focus:border-slate-900 dark:focus:border-sky-400 transition-all"
                    >
                      <option value="worker">Registered Nurse / Staff</option>
                      <option value="admin">Barangay Health Officer (Admin)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1">
                    Designation / Title *
                  </label>
                  <input
                    value={regTitle}
                    onChange={e => setRegTitle(e.target.value)}
                    placeholder="e.g. Registered Nurse, BHW Volunteer, Midwife"
                    required
                    className="w-full bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-xl px-3.5 py-2 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-sky-400 focus:border-slate-900 dark:focus:border-sky-400 transition-all"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1">
                      Password (min. 6 chars) *
                    </label>
                    <div className="relative">
                      <input
                        type={showRegPass ? "text" : "password"}
                        value={regPassword}
                        onChange={e => { setRegPassword(e.target.value); setError(""); }}
                        placeholder="••••••••"
                        required
                        className="w-full bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-sky-400 focus:border-slate-900 dark:focus:border-sky-400 transition-all font-mono"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1">
                      Confirm Password *
                    </label>
                    <div className="relative">
                      <input
                        type={showRegPass ? "text" : "password"}
                        value={regConfirmPassword}
                        onChange={e => { setRegConfirmPassword(e.target.value); setError(""); }}
                        placeholder="••••••••"
                        required
                        className="w-full bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-sky-400 focus:border-slate-900 dark:focus:border-sky-400 transition-all font-mono"
                      />
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between text-xs text-slate-500 pt-1">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showRegPass}
                      onChange={e => setShowRegPass(e.target.checked)}
                      className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                    />
                    <span>Show Passwords</span>
                  </label>
                </div>

                <button
                  type="submit"
                  disabled={loading || !regFullName || !regEmail || !regPassword || !regConfirmPassword}
                  className="w-full mt-2 bg-slate-900 hover:bg-slate-800 dark:bg-sky-600 dark:hover:bg-sky-500 text-white font-bold text-sm py-3 px-4 rounded-xl transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 shadow-sm hover:shadow"
                >
                  {loading ? <RefreshCw size={15} className="animate-spin" /> : <UserPlus size={16} />}
                  <span>{loading ? "Creating Account…" : "Create Staff Account & Sign In"}</span>
                </button>

                <div className="pt-2 text-center">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Already have a staff account?{" "}
                    <button
                      type="button"
                      onClick={() => setMode("signin")}
                      className="text-[#0284C7] dark:text-[#38BDF8] font-bold hover:underline"
                    >
                      Sign In with your Gmail account
                    </button>
                  </p>
                </div>

                <RecaptchaLegalNotice className="pt-1" />
              </form>
            )}
          </div>

          {/* Switch to Resident Access */}
          <div className="mt-5 text-center">
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Are you a barangay resident or patient?{" "}
              <Link
                to="/resident/login"
                className="font-bold text-[#0B7065] dark:text-teal-400 hover:underline transition-colors"
              >
                Access Resident Portal →
              </Link>
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="w-full max-w-lg mx-auto text-center text-[11px] text-slate-400 dark:text-slate-500 mt-6">
          <p>© {new Date().getFullYear()} VaxCare · Barangay Health Center. Authorized personnel access only.</p>
        </div>
      </div>
    </div>
  );
}
