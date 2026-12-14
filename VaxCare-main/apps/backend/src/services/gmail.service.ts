import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import nodemailer from "nodemailer";
import { ApiError } from "../middleware/errorHandler";

let lastLoadedEnvMtimeMs = 0;

function syncEnvFromDiskIfUpdated(): void {
  const candidates = [
    path.resolve(__dirname, "../../.env"),
    path.resolve(process.cwd(), "apps/backend/.env"),
  ];
  for (const envPath of candidates) {
    try {
      if (!fs.existsSync(envPath)) continue;
      const stat = fs.statSync(envPath);
      if (stat.mtimeMs <= lastLoadedEnvMtimeMs) return;
      const parsed = dotenv.parse(fs.readFileSync(envPath));
      const keys = ["GMAIL_USER", "GMAIL_APP_PASSWORD", "GOOGLE_CLIENT_ID", "FRONTEND_URL"];
      for (const k of keys) {
        if (isConfiguredValue(parsed[k])) {
          process.env[k] = parsed[k];
        }
      }
      lastLoadedEnvMtimeMs = stat.mtimeMs;
      return;
    } catch {
      // ignore disk read errors
    }
  }
}

const PLACEHOLDER_VALUES = new Set([
  "",
  "your_gmail@gmail.com",
  "your-gmail@gmail.com",
  "your_gmail_app_password",
  "your-16-char-app-password",
  "your_google_oauth_client_id",
  "your-google-client-id.apps.googleusercontent.com",
]);

function isConfiguredValue(val: string | undefined): val is string {
  if (!val) return false;
  const trimmed = val.trim();
  return trimmed.length > 0 && !PLACEHOLDER_VALUES.has(trimmed);
}

/**
 * Returns whether Gmail SMTP credentials (GMAIL_USER & GMAIL_APP_PASSWORD) are configured.
 */
export function isGmailSmtpConfigured(): boolean {
  syncEnvFromDiskIfUpdated();
  return (
    isConfiguredValue(process.env.GMAIL_USER) &&
    isConfiguredValue(process.env.GMAIL_APP_PASSWORD)
  );
}

/**
 * Returns the configured Google OAuth Client ID, or null if unset/placeholder.
 */
export function getConfiguredGoogleClientId(): string | null {
  syncEnvFromDiskIfUpdated();
  const clientId = process.env.GOOGLE_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID;
  return isConfiguredValue(clientId) ? clientId.trim() : null;
}

/**
 * Returns whether Google OAuth 2.0 is configured.
 */
export function isGoogleOAuthConfigured(): boolean {
  return getConfiguredGoogleClientId() !== null;
}

export interface SendPasswordResetEmailParams {
  to: string;
  staffName: string;
  code: string;
  resetLink: string;
}

/**
 * Sends a real password reset verification code and link to a staff member's Gmail inbox via Gmail SMTP.
 */
export async function sendPasswordResetEmail({
  to,
  staffName,
  code,
  resetLink,
}: SendPasswordResetEmailParams): Promise<void> {
  if (!isGmailSmtpConfigured()) {
    throw new ApiError(
      503,
      "Gmail SMTP is not configured on the server. Set GMAIL_USER and GMAIL_APP_PASSWORD in apps/backend/.env to send real Gmail reset emails, or use 'Connect & Verify with Google Gmail' instead."
    );
  }

  const gmailUser = process.env.GMAIL_USER!.trim();
  const gmailPass = process.env.GMAIL_APP_PASSWORD!.trim().replace(/\s+/g, "");

  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: gmailUser,
      pass: gmailPass,
    },
  });

  const safeName = staffName || "VaxCare Staff";
  const subject = `VaxCare Password Reset Code: ${code}`;

  const textBody = [
    `Hello ${safeName},`,
    "",
    "A password reset was requested for your VaxCare Staff & Medical Portal account.",
    "",
    `Your 6-digit Gmail verification code is: ${code}`,
    "",
    "You can enter this code on the Staff Portal reset screen, or click the direct reset link below:",
    resetLink,
    "",
    "This code and link expire in 15 minutes.",
    "If you did not request this password reset, you can safely ignore this email.",
    "",
    "— VaxCare Barangay Health Center",
  ].join("\n");

  const htmlBody = `
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 520px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
      <div style="background: #071F2C; color: #ffffff; padding: 20px 24px;">
        <h2 style="margin: 0; font-size: 18px;">VaxCare · Staff &amp; Medical Portal</h2>
        <p style="margin: 4px 0 0; font-size: 12px; color: #8FAEC5;">Gmail Account Password Reset Verification</p>
      </div>
      <div style="padding: 24px; color: #0f172a; font-size: 14px; line-height: 1.6;">
        <p style="margin-top: 0;">Hello <strong>${safeName}</strong>,</p>
        <p>We received a request to change the password for your VaxCare staff account associated with <strong>${to}</strong>.</p>
        <div style="margin: 20px 0; padding: 16px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 10px; text-align: center;">
          <div style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #475569; font-weight: 700;">Verification Code</div>
          <div style="font-size: 28px; font-weight: 800; letter-spacing: 0.25em; color: #0284c7; margin-top: 6px; font-family: monospace;">${code}</div>
        </div>
        <p style="text-align: center; margin: 22px 0;">
          <a href="${resetLink}" style="display: inline-block; background: #0284c7; color: #ffffff; text-decoration: none; font-weight: 700; padding: 12px 22px; border-radius: 8px; font-size: 14px;">
            Reset Password via Gmail
          </a>
        </p>
        <p style="font-size: 12px; color: #64748b;">This code and link expire in <strong>15 minutes</strong>. If you did not request a password change, you can ignore this email.</p>
      </div>
    </div>
  `;

  try {
    await transporter.sendMail({
      from: `"VaxCare Security" <${gmailUser}>`,
      to,
      subject,
      text: textBody,
      html: htmlBody,
    });
  } catch (err: any) {
    console.error("[Gmail SMTP] Failed to send password reset email:", err?.message || err);
    throw new ApiError(
      502,
      "Failed to send email through Gmail SMTP. Verify GMAIL_USER and your 16-character GMAIL_APP_PASSWORD in apps/backend/.env."
    );
  }
}

export interface VerifiedGoogleAccount {
  email: string;
  name: string;
  picture?: string;
  sub: string;
}

async function fetchJsonWithTimeout(url: string, init?: RequestInit, timeoutMs = 5000): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      throw new ApiError(401, data?.error_description || data?.error || "Google account verification failed.");
    }
    return data;
  } catch (err: any) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(503, "Could not reach Google OAuth verification service. Please try again.");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verifies a real Google OAuth accessToken or idToken against Google's OAuth endpoints
 * and ensures the token belongs to this app's GOOGLE_CLIENT_ID and has a verified email.
 */
export async function verifyGoogleOAuthToken(params: {
  accessToken?: string;
  idToken?: string;
}): Promise<VerifiedGoogleAccount> {
  const expectedClientId = getConfiguredGoogleClientId();
  if (!expectedClientId) {
    throw new ApiError(
      503,
      "Google OAuth is not configured on the server. Set GOOGLE_CLIENT_ID in apps/backend/.env and VITE_GOOGLE_CLIENT_ID in apps/frontend/.env."
    );
  }

  const { accessToken, idToken } = params;
  if (!accessToken && !idToken) {
    throw new ApiError(400, "A Google OAuth accessToken or idToken is required.");
  }

  if (accessToken) {
    const tokenInfo = await fetchJsonWithTimeout(
      `https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
    );
    const tokenAud = tokenInfo?.aud || tokenInfo?.azp;
    if (!tokenAud || tokenAud !== expectedClientId) {
      throw new ApiError(403, "Google OAuth token audience mismatch.");
    }

    const userInfo = await fetchJsonWithTimeout("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    const isVerified = userInfo?.email_verified === true || userInfo?.email_verified === "true";
    if (!userInfo?.email || !isVerified) {
      throw new ApiError(403, "Your Google account email address is not verified.");
    }

    return {
      email: String(userInfo.email).trim().toLowerCase(),
      name: String(userInfo.name || userInfo.email).trim(),
      picture: userInfo.picture,
      sub: String(userInfo.sub || ""),
    };
  }

  const idInfo = await fetchJsonWithTimeout(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken!)}`
  );
  if (!idInfo?.aud || idInfo.aud !== expectedClientId) {
    throw new ApiError(403, "Google ID token audience mismatch.");
  }
  const isVerified = idInfo?.email_verified === true || idInfo?.email_verified === "true";
  if (!idInfo?.email || !isVerified) {
    throw new ApiError(403, "Your Google account email address is not verified.");
  }

  return {
    email: String(idInfo.email).trim().toLowerCase(),
    name: String(idInfo.name || idInfo.email).trim(),
    picture: idInfo.picture,
    sub: String(idInfo.sub || ""),
  };
}
