import express from "express";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import nodemailer from "nodemailer";
import authRoutes from "./routes/auth.routes";
import { errorHandler } from "./middleware/errorHandler";
import { googleOAuthClient } from "./services/gmail.service";

function signRs256Jwt(
  payload: Record<string, any>,
  privateKeyPem: string,
  kid = "test-kid-1"
): string {
  const headerB64 = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid })).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = crypto.sign("RSA-SHA256", Buffer.from(signingInput), privateKeyPem).toString("base64url");
  return `${signingInput}.${sig}`;
}

async function runGmailAuthTests() {
  console.log("\n=======================================================");
  console.log("  Running Gmail Forgot-Password & Google ID Token Tests");
  console.log("=======================================================\n");

  const originalGetCerts = googleOAuthClient.getFederatedSignonCertsAsync.bind(googleOAuthClient);
  const originalCreateTransport = nodemailer.createTransport;
  const originalEnv = { ...process.env };

  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  process.env.NODE_ENV = "development";
  process.env.RECAPTCHA_SECRET_KEY = "";
  process.env.GMAIL_USER = "vaxcare.mailer@gmail.com";
  process.env.GMAIL_APP_PASSWORD = "abcd efgh ijkl mnop";
  process.env.GOOGLE_CLIENT_ID = "test-google-client-id.apps.googleusercontent.com";
  process.env.FRONTEND_URL = "http://localhost:5173";

  const sentEmails: Array<{ to: string; subject: string; text: string }> = [];

  (nodemailer as any).createTransport = () => ({
    sendMail: async (mail: any) => {
      sentEmails.push({
        to: String(mail.to),
        subject: String(mail.subject),
        text: String(mail.text),
      });
      return { messageId: "test-msg-1" };
    },
  });

  (googleOAuthClient as any).getFederatedSignonCertsAsync = async () => ({
    certs: { "test-kid-1": publicKey },
    format: "PEM",
  });

  const nowSec = Math.floor(Date.now() / 1000);
  const validAnaIdToken = signRs256Jwt(
    {
      iss: "https://accounts.google.com",
      aud: process.env.GOOGLE_CLIENT_ID,
      sub: "google-sub-ana",
      email: "ana.reyes@gmail.com",
      email_verified: true,
      name: "RN Ana Reyes",
      iat: nowSec - 10,
      exp: nowSec + 3600,
    },
    privateKey
  );

  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  app.use("/api/auth", authRoutes);
  app.use(errorHandler);

  const callApi = (path: string, method = "POST", body: any = {}): Promise<{ status: number; data: any }> =>
    new Promise((resolve) => {
      const req: any = new EventEmitter();
      req.method = method;
      req.url = path;
      req.originalUrl = path;
      req.path = path;
      req.headers = { "content-type": "application/json", "fly-client-ip": "203.0.113.50" };
      req.body = body;
      req.socket = { remoteAddress: "127.0.0.1" };
      req.ip = "203.0.113.50";

      let status = 200;
      const res: any = {
        status(code: number) {
          status = code;
          return this;
        },
        json(data: any) {
          resolve({ status, data });
          return this;
        },
        send(data: any) {
          resolve({ status, data });
          return this;
        },
        setHeader() {
          return this;
        },
        getHeader() {
          return "";
        },
      };

      app(req, res, (err: any) => {
        if (err) errorHandler(err, req, res, (() => {}) as any);
      });
    });

  try {
    // 1. Check gmail-config endpoint
    const cfgRes = await callApi("/api/auth/gmail-config", "GET");
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.data.smtpConfigured, true);
    assert.equal(cfgRes.data.googleOAuthConfigured, true);
    console.log("✓ PASS - GET /api/auth/gmail-config reports SMTP & Google OAuth readiness");

    // 2. Request forgot-password OTP via Gmail SMTP
    const forgotRes = await callApi("/api/auth/forgot-password", "POST", {
      email: "ana.reyes@gmail.com",
      recaptchaToken: "dev-mock-recaptcha-token",
    });
    assert.equal(forgotRes.status, 200);
    const lastSentEmail = sentEmails[sentEmails.length - 1];
    assert.ok(lastSentEmail && lastSentEmail.to === "ana.reyes@gmail.com");
    const codeMatch = lastSentEmail.text.match(/verification code is:\s*(\d{6})/i);
    assert.ok(codeMatch, "Email should contain 6-digit verification code");
    const otpCode = codeMatch![1];
    console.log("✓ PASS - POST /api/auth/forgot-password sent 6-digit code to Gmail");

    // 3. Reject wrong OTP code
    const badCodeRes = await callApi("/api/auth/reset-password", "POST", {
      email: "ana.reyes@gmail.com",
      code: "000000",
      newPassword: "newpassword123",
      recaptchaToken: "dev-mock-recaptcha-token",
    });
    assert.equal(badCodeRes.status, 401);
    console.log("✓ PASS - POST /api/auth/reset-password rejects invalid Gmail OTP code");

    // 4. Reset password with valid OTP code and sign in with new password
    const resetRes = await callApi("/api/auth/reset-password", "POST", {
      email: "ana.reyes@gmail.com",
      code: otpCode,
      newPassword: "newpassword123",
      recaptchaToken: "dev-mock-recaptcha-token",
    });
    assert.equal(resetRes.status, 200);

    const loginNewRes = await callApi("/api/auth/login", "POST", {
      email: "ana.reyes@gmail.com",
      password: "newpassword123",
      recaptchaToken: "dev-mock-recaptcha-token",
    });
    assert.equal(loginNewRes.status, 200);
    assert.ok(loginNewRes.data.token);
    console.log("✓ PASS - Password changed via Gmail OTP and staff login succeeded with new password");

    // 5. Reject reusing already-used OTP code
    const reuseRes = await callApi("/api/auth/reset-password", "POST", {
      email: "ana.reyes@gmail.com",
      code: otpCode,
      newPassword: "anotherpassword",
      recaptchaToken: "dev-mock-recaptcha-token",
    });
    assert.equal(reuseRes.status, 400);
    console.log("✓ PASS - Reusing a consumed Gmail OTP code is rejected");

    // 6. Verify with Google ID token & change password
    const googleMismatchRes = await callApi("/api/auth/google/verify-reset", "POST", {
      idToken: validAnaIdToken,
      expectedEmail: "admin@gmail.com",
    });
    assert.equal(googleMismatchRes.status, 403);
    console.log("✓ PASS - Google ID token reset rejects mismatched Gmail accounts");

    const googleVerifyRes = await callApi("/api/auth/google/verify-reset", "POST", {
      idToken: validAnaIdToken,
      expectedEmail: "ana.reyes@gmail.com",
    });
    assert.equal(googleVerifyRes.status, 200);
    assert.ok(googleVerifyRes.data.resetToken);

    const googleResetRes = await callApi("/api/auth/reset-password", "POST", {
      email: "ana.reyes@gmail.com",
      token: googleVerifyRes.data.resetToken,
      newPassword: "googleVerifiedPassword99",
      recaptchaToken: "dev-mock-recaptcha-token",
    });
    assert.equal(googleResetRes.status, 200);

    // 7. Google direct staff sign-in via verified ID token
    const googleLoginRes = await callApi("/api/auth/google/login", "POST", {
      idToken: validAnaIdToken,
    });
    assert.equal(googleLoginRes.status, 200);
    assert.ok(googleLoginRes.data.token);
    console.log("✓ PASS - Google ID token verification reset & Google Sign-In both succeeded");

    console.log("\nAll Gmail & Google ID Token tests passed!");
  } finally {
    (googleOAuthClient as any).getFederatedSignonCertsAsync = originalGetCerts;
    (nodemailer as any).createTransport = originalCreateTransport;
    process.env = originalEnv;
  }
}

runGmailAuthTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
