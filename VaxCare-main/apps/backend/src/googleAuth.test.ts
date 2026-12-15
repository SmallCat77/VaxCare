import express from "express";
import http from "node:http";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { AddressInfo } from "node:net";

process.env.NODE_ENV = "development";
process.env.RECAPTCHA_SECRET_KEY = "";
process.env.AUTH_RATE_LIMIT_MAX = "50";

import authRoutes from "./routes/auth.routes";
import usersRoutes from "./routes/users.routes";
import { errorHandler } from "./middleware/errorHandler";
import { googleOAuthClient } from "./services/gmail.service";
import { localUsers } from "./legacy/postgresql/localStore";

function signRs256Jwt(
  payload: Record<string, any>,
  privateKeyPem: string,
  kid = "google-test-kid"
): string {
  const headerB64 = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid })).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = crypto.sign("RSA-SHA256", Buffer.from(signingInput), privateKeyPem).toString("base64url");
  return `${signingInput}.${sig}`;
}

async function runGoogleAndStaffApprovalTests() {
  console.log("\n=======================================================");
  console.log("  Running Google ID Token & Staff Approval Tests       ");
  console.log("=======================================================\n");

  const originalGetCerts = googleOAuthClient.getFederatedSignonCertsAsync.bind(googleOAuthClient);
  const originalEnv = { ...process.env };
  const originalUsersLen = localUsers.length;

  const primaryKeys = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const rogueKeys = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  process.env.GOOGLE_CLIENT_ID = "test-vaxcare-client-id.apps.googleusercontent.com";

  (googleOAuthClient as any).getFederatedSignonCertsAsync = async () => ({
    certs: { "google-test-kid": primaryKeys.publicKey },
    format: "PEM",
  });

  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  app.use("/api/auth", authRoutes);
  app.use("/api/users", usersRoutes);
  app.use(errorHandler);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const nowSec = Math.floor(Date.now() / 1000);
  const makeToken = (overrides: Record<string, any> = {}, keyPem = primaryKeys.privateKey) =>
    signRs256Jwt(
      {
        iss: "https://accounts.google.com",
        aud: process.env.GOOGLE_CLIENT_ID,
        sub: "sub-123",
        email: "ana.reyes@gmail.com",
        email_verified: true,
        name: "RN Ana Reyes",
        iat: nowSec - 10,
        exp: nowSec + 3600,
        ...overrides,
      },
      keyPem
    );

  try {
    // 1. Reject accessToken-only bypass attempt
    const accessTokenBypassRes = await fetch(`${baseUrl}/api/auth/google/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessToken: "ya29.fake-access-token" }),
    });
    assert.equal(accessTokenBypassRes.status, 400);
    console.log("✓ PASS - /api/auth/google/login rejects accessToken-only requests (requires idToken)");

    // 2. Reject invalid signature (signed with rogue RSA key)
    const badSigRes = await fetch(`${baseUrl}/api/auth/google/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: makeToken({}, rogueKeys.privateKey) }),
    });
    assert.equal(badSigRes.status, 401);
    console.log("✓ PASS - Google ID token with invalid RSA signature is rejected (401)");

    // 3. Reject wrong audience
    const wrongAudRes = await fetch(`${baseUrl}/api/auth/google/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: makeToken({ aud: "other-app-client-id.apps.googleusercontent.com" }) }),
    });
    assert.equal(wrongAudRes.status, 401);
    console.log("✓ PASS - Google ID token with wrong audience is rejected");

    // 4. Reject wrong issuer
    const wrongIssRes = await fetch(`${baseUrl}/api/auth/google/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: makeToken({ iss: "https://evil-issuer.example.com" }) }),
    });
    assert.equal(wrongIssRes.status, 401);
    console.log("✓ PASS - Google ID token with wrong issuer is rejected");

    // 5. Reject expired ID token
    const expiredRes = await fetch(`${baseUrl}/api/auth/google/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: makeToken({ iat: nowSec - 7200, exp: nowSec - 600 }) }),
    });
    assert.equal(expiredRes.status, 401);
    console.log("✓ PASS - Expired Google ID token is rejected (401)");

    // 6. Reject unverified email
    const unverifiedRes = await fetch(`${baseUrl}/api/auth/google/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: makeToken({ email_verified: false }) }),
    });
    assert.equal(unverifiedRes.status, 403);
    console.log("✓ PASS - Unverified Google email is rejected (403)");

    // 7. Reject arbitrary Google account not in pre-authorized staff table (must NOT grant staff role)
    const strangerRes = await fetch(`${baseUrl}/api/auth/google/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: makeToken({ email: "random.person@gmail.com" }) }),
    });
    assert.equal(strangerRes.status, 403);
    assert.equal(localUsers.some((u) => u.email === "random.person@gmail.com"), false);
    console.log("✓ PASS - Non-staff Google account is rejected (403) and no staff account is created");

    // 8. Public /api/auth/register-staff ignores requested 'admin' role, saves as 'worker' + 'pending', returns NO token
    const regRes = await fetch(`${baseUrl}/api/auth/register-staff`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "new.applicant@gmail.com",
        password: "secretPassword123",
        displayName: "New Applicant",
        role: "admin",
        title: "Registered Nurse",
        recaptchaToken: "dev-mock-recaptcha-token",
      }),
    });
    assert.equal(regRes.status, 202);
    const regData: any = await regRes.json();
    assert.equal(regData.pending, true);
    assert.equal(regData.token, undefined);
    assert.equal(regData.user.role, "worker");
    assert.equal(regData.user.status, "pending");
    console.log("✓ PASS - Public /api/auth/register-staff ignores 'admin' role, saves as pending worker without JWT");

    // 9. All login & reset methods reject pending accounts
    const pendingPassLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "new.applicant@gmail.com",
        password: "secretPassword123",
        recaptchaToken: "dev-mock-recaptcha-token",
      }),
    });
    assert.equal(pendingPassLogin.status, 403);

    const pendingGoogleLogin = await fetch(`${baseUrl}/api/auth/google/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: makeToken({ email: "new.applicant@gmail.com" }) }),
    });
    assert.equal(pendingGoogleLogin.status, 403);

    const pendingForgot = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "new.applicant@gmail.com",
        recaptchaToken: "dev-mock-recaptcha-token",
      }),
    });
    assert.equal(pendingForgot.status, 403);
    console.log("✓ PASS - Password login, Google ID login, and forgot-password all reject pending accounts (403)");

    // 10. Approved pre-authorized staff can sign in via Google ID token; non-admin cannot approve pending user; admin can approve
    const approvedGoogleLogin = await fetch(`${baseUrl}/api/auth/google/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: makeToken({ email: "ana.reyes@gmail.com" }) }),
    });
    assert.equal(approvedGoogleLogin.status, 200);
    const anaLoginData: any = await approvedGoogleLogin.json();
    assert.ok(anaLoginData.token);

    const pendingUser = localUsers.find((u) => u.email === "new.applicant@gmail.com");
    assert.ok(pendingUser);

    const workerApproveAttempt = await fetch(`${baseUrl}/api/users/${pendingUser!.id}/status`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${anaLoginData.token}`,
      },
      body: JSON.stringify({ status: "approved" }),
    });
    assert.equal(workerApproveAttempt.status, 403);

    const adminLoginRes = await fetch(`${baseUrl}/api/auth/google/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: makeToken({ email: "admin@gmail.com" }) }),
    });
    assert.equal(adminLoginRes.status, 200);
    const adminData: any = await adminLoginRes.json();

    const adminApproveRes = await fetch(`${baseUrl}/api/users/${pendingUser!.id}/status`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminData.token}`,
      },
      body: JSON.stringify({ status: "approved" }),
    });
    assert.equal(adminApproveRes.status, 200);

    const approvedApplicantGoogleLogin = await fetch(`${baseUrl}/api/auth/google/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: makeToken({ email: "new.applicant@gmail.com" }) }),
    });
    assert.equal(approvedApplicantGoogleLogin.status, 200);
    const applicantSession: any = await approvedApplicantGoogleLogin.json();
    assert.equal(applicantSession.user.role, "worker");
    console.log("✓ PASS - Admin approval enables worker login while preserving 'worker' role");

    console.log("\nAll Google ID Token & Staff Approval tests passed!");
  } finally {
    localUsers.length = originalUsersLen;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    (googleOAuthClient as any).getFederatedSignonCertsAsync = originalGetCerts;
    process.env = originalEnv;
  }
}

runGoogleAndStaffApprovalTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
