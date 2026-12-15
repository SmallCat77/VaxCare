import { Request, Response } from "express";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { pool } from "../legacy/postgresql/pool";
import { asyncHandler, ApiError } from "../middleware/errorHandler";
import { JWT_SECRET } from "../middleware/auth";
import {
  getConfiguredGoogleClientId,
  isGmailSmtpConfigured,
  isGoogleOAuthConfigured,
  sendPasswordResetEmail,
  verifyGoogleIdToken,
} from "../services/gmail.service";

const PASSWORD_RESET_TTL_MS = 15 * 60 * 1000;
const GOOGLE_RESET_TTL_MS = 10 * 60 * 1000;
const MAX_RESET_CODE_ATTEMPTS = 5;

function hashResetSecret(secret: string): string {
  return crypto.createHash("sha256").update(secret).digest("hex");
}

function constantTimeHexEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

async function findStaffByIdentifier(identifier: string) {
  const normalized = identifier.trim().toLowerCase();
  const { rows } = await pool.query(
    `SELECT * FROM users WHERE (LOWER(username) = $1 OR LOWER(COALESCE(email, '')) = $1) AND role IN ('admin', 'worker')`,
    [normalized]
  );
  return rows[0] || null;
}

function assertApprovedStaff(user: any): void {
  const status = String(user?.status || "approved").trim().toLowerCase();
  if (status === "pending") {
    throw new ApiError(
      403,
      "Your staff registration is pending administrator approval. Please wait for an admin to approve your account."
    );
  }
  if (status !== "approved") {
    throw new ApiError(
      403,
      "Your staff account is not active. Please contact an administrator."
    );
  }
}

function buildFrontendOrigin(req: Request): string {
  if (process.env.FRONTEND_URL && process.env.FRONTEND_URL.trim()) {
    return process.env.FRONTEND_URL.trim().replace(/\/+$/, "");
  }
  const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS || process.env.CORS_ORIGIN || "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim().replace(/\/+$/, "") : "";
  if (origin && allowedOrigins.includes(origin)) {
    return origin;
  }
  throw new ApiError(500, "FRONTEND_URL is not configured on the server.");
}

function buildStaffAuthPayload(user: any) {
  const token = jwt.sign(
    { id: user.id, username: user.username, role: user.role },
    JWT_SECRET,
    { expiresIn: "8h" }
  );

  return {
    token,
    user: {
      username: user.email || user.username,
      displayName: user.display_name,
      role: user.role,
      avatar: user.avatar,
      title: user.title,
    },
  };
}

/** POST /api/auth/login  { email, username, password } — for admin/worker accounts */
export const staffLogin = asyncHandler(async (req: Request, res: Response) => {
  const { username, email, password } = req.body;
  const identifier = (email || username || "").trim().toLowerCase();
  if (!identifier || !password) throw new ApiError(400, "Gmail address and password are required");

  const { rows } = await pool.query(
    `SELECT * FROM users WHERE (LOWER(username) = $1 OR LOWER(COALESCE(email, '')) = $1) AND role IN ('admin', 'worker')`,
    [identifier]
  );
  const user = rows[0];
  if (!user) throw new ApiError(401, "Invalid Gmail address or password");

  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) throw new ApiError(401, "Invalid Gmail address or password");

  assertApprovedStaff(user);

  const token = jwt.sign(
    { id: user.id, username: user.username, role: user.role },
    JWT_SECRET,
    { expiresIn: "8h" }
  );

  res.json({
    token,
    user: {
      username: user.username,
      displayName: user.display_name,
      role: user.role,
      avatar: user.avatar,
      title: user.title,
    },
  });
});

/** POST /api/auth/resident-login  { email, residentId, birthdate } — accepts Gmail address or Resident ID */
export const residentLogin = asyncHandler(async (req: Request, res: Response) => {
  const { residentId, email, birthdate } = req.body;
  const identifier = (email || residentId || "").trim().toLowerCase();
  if (!identifier || !birthdate) throw new ApiError(400, "Gmail address and birthdate are required");

  const { rows } = await pool.query(
    `SELECT id, name, birthdate, email FROM residents WHERE LOWER(id) = $1 OR LOWER(COALESCE(email, '')) = $1`,
    [identifier]
  );
  const resident = rows[0];
  if (!resident) throw new ApiError(401, "Gmail account or birthdate not found");

  const storedDate = new Date(resident.birthdate).toISOString().slice(0, 10);
  if (storedDate !== birthdate) throw new ApiError(401, "Gmail account or birthdate not found");

  const token = jwt.sign(
    { id: resident.id, username: resident.email || resident.id, role: "resident", residentId: resident.id },
    JWT_SECRET,
    { expiresIn: "8h" }
  );

  res.json({
    token,
    user: {
      username: resident.email || resident.id,
      displayName: resident.name,
      role: "resident",
      residentId: resident.id,
      avatar: resident.name.charAt(0),
      title: "Resident",
    },
  });
});

/** POST /api/auth/register-resident  { name, email, birthdate, gender, age, address, phone, purok } */
export const registerResident = asyncHandler(async (req: Request, res: Response) => {
  const { name, email, birthdate, age, gender, address, phone, purok } = req.body;
  if (!name || !birthdate || !email) throw new ApiError(400, "Full Name, Gmail address, and Date of Birth are required");

  // Check if Gmail is already registered
  const existing = await pool.query(`SELECT id FROM residents WHERE LOWER(COALESCE(email, '')) = LOWER($1)`, [email.trim()]);
  if (existing.rows.length > 0) {
    throw new ApiError(409, "A resident profile with this Gmail account is already registered. Please sign in instead.");
  }

  // Generate next resident ID
  const countRes = await pool.query(`SELECT id FROM residents ORDER BY id DESC LIMIT 1`);
  let nextNum = 1;
  if (countRes.rows.length > 0) {
    const lastId = countRes.rows[0].id;
    const match = String(lastId).match(/\d+/);
    if (match) nextNum = parseInt(match[0], 10) + 1;
  }
  const id = `R${String(nextNum).padStart(3, "0")}`;

  let computedAge = Number(age);
  if (!computedAge) {
    const bDate = new Date(birthdate);
    const diff = Date.now() - bDate.getTime();
    computedAge = Math.max(0, Math.floor(diff / (1000 * 60 * 60 * 24 * 365.25)));
  }

  const { rows } = await pool.query(
    `INSERT INTO residents (id, name, email, age, gender, birthdate, address, phone, purok, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Unvaccinated') RETURNING *`,
    [id, name.trim(), email.trim().toLowerCase(), computedAge, gender || "Female", birthdate.slice(0, 10), address || "", phone || "", purok || "Purok 1"]
  );
  const resident = rows[0];

  const token = jwt.sign(
    { id: resident.id, username: resident.email || resident.id, role: "resident", residentId: resident.id },
    JWT_SECRET,
    { expiresIn: "8h" }
  );

  res.status(201).json({
    token,
    residentId: resident.id,
    user: {
      username: resident.email || resident.id,
      displayName: resident.name,
      role: "resident",
      residentId: resident.id,
      avatar: resident.name.charAt(0).toUpperCase() || "R",
      title: "Resident",
    },
  });
});

/** POST /api/auth/register-staff  { email, username, password, displayName, title } — creates a PENDING worker request */
export const registerStaff = asyncHandler(async (req: Request, res: Response) => {
  const { email, username, password, displayName, title } = req.body;
  const staffEmail = (email || username || "").trim().toLowerCase();
  if (!staffEmail || !password || !displayName) {
    throw new ApiError(400, "Gmail address, password, and full name are required");
  }

  const existing = await pool.query(
    `SELECT id FROM users WHERE LOWER(username) = LOWER($1) OR LOWER(COALESCE(email, '')) = LOWER($1)`,
    [staffEmail]
  );
  if (existing.rows.length > 0) {
    throw new ApiError(409, "This Gmail address is already registered as staff.");
  }

  // Always force public self-registrations to 'worker' and 'pending' regardless of any role supplied by caller
  const hash = await bcrypt.hash(password, 10);
  const avatar = displayName.trim().charAt(0).toUpperCase() || "S";
  const staffTitle = String(title || "Registered Nurse").trim() || "Registered Nurse";

  const { rows } = await pool.query(
    `INSERT INTO users (username, email, password_hash, display_name, role, avatar, title, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, username, display_name, role, status, avatar, title`,
    [staffEmail, staffEmail, hash, displayName.trim(), "worker", avatar, staffTitle, "pending"]
  );
  const user = rows[0];

  res.status(202).json({
    pending: true,
    message:
      "Your staff registration request has been submitted and is pending administrator approval before you can sign in.",
    user: {
      username: user.username,
      displayName: user.display_name,
      role: user.role,
      status: user.status || "pending",
      avatar: user.avatar,
      title: user.title,
    },
  });
});

/** GET /api/auth/gmail-config — returns non-secret Gmail SMTP and Google OAuth readiness flags */
export const getGmailAuthConfig = asyncHandler(async (_req: Request, res: Response) => {
  res.json({
    smtpConfigured: isGmailSmtpConfigured(),
    googleOAuthConfigured: isGoogleOAuthConfigured(),
    googleClientId: getConfiguredGoogleClientId(),
  });
});

/** POST /api/auth/forgot-password { email } — sends a 6-digit code + reset link to the staff member's actual Gmail */
export const forgotStaffPassword = asyncHandler(async (req: Request, res: Response) => {
  const staffEmail = String(req.body?.email || "").trim().toLowerCase();
  if (!staffEmail || !staffEmail.includes("@")) {
    throw new ApiError(400, "Please enter a valid staff Gmail address.");
  }

  const user = await findStaffByIdentifier(staffEmail);
  if (!user) {
    throw new ApiError(404, "No staff account was found for that Gmail address.");
  }
  assertApprovedStaff(user);

  if (!isGmailSmtpConfigured()) {
    throw new ApiError(
      503,
      "Gmail SMTP is not configured yet on the server. Set GMAIL_USER and GMAIL_APP_PASSWORD in apps/backend/.env, or click 'Connect & Verify with Google Gmail' instead."
    );
  }

  const targetEmail = (user.email || staffEmail).trim().toLowerCase();
  const code = String(crypto.randomInt(100000, 1000000));
  const rawToken = crypto.randomBytes(32).toString("hex");
  const codeHash = hashResetSecret(code);
  const tokenHash = hashResetSecret(rawToken);
  const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS);

  await pool.query(
    `UPDATE password_reset_tokens SET used = true WHERE LOWER(email) = LOWER($1) AND used = false`,
    [targetEmail]
  );

  const inserted = await pool.query(
    `INSERT INTO password_reset_tokens (user_id, email, code_hash, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [user.id, targetEmail, codeHash, tokenHash, expiresAt]
  );
  const resetRecordId = inserted.rows[0]?.id;

  const resetLink = `${buildFrontendOrigin(req)}/staff/login?mode=reset&email=${encodeURIComponent(targetEmail)}&token=${encodeURIComponent(rawToken)}`;

  try {
    await sendPasswordResetEmail({
      to: targetEmail,
      staffName: user.display_name,
      code,
      resetLink,
    });
  } catch (err) {
    if (resetRecordId) {
      await pool.query(`UPDATE password_reset_tokens SET used = true WHERE id = $1`, [resetRecordId]);
    }
    throw err;
  }

  res.json({
    message: `A 6-digit verification code and password reset link have been sent to ${targetEmail}.`,
    email: targetEmail,
  });
});

/** POST /api/auth/reset-password { email, code?, token?, newPassword } — updates password after Gmail verification */
export const resetStaffPassword = asyncHandler(async (req: Request, res: Response) => {
  const targetEmail = String(req.body?.email || "").trim().toLowerCase();
  const code = String(req.body?.code || "").trim();
  const token = String(req.body?.token || "").trim();
  const newPassword = String(req.body?.newPassword || "");

  if (!targetEmail || !targetEmail.includes("@")) {
    throw new ApiError(400, "A valid staff Gmail address is required.");
  }
  if (!code && !token) {
    throw new ApiError(400, "A Gmail verification code or verified reset token is required.");
  }
  if (newPassword.length < 6) {
    throw new ApiError(400, "New password must be at least 6 characters long.");
  }

  const user = await findStaffByIdentifier(targetEmail);
  if (!user) {
    throw new ApiError(404, "No staff account was found for that Gmail address.");
  }
  assertApprovedStaff(user);

  const lookupEmail = (user.email || targetEmail).trim().toLowerCase();
  const { rows } = await pool.query(
    `SELECT * FROM password_reset_tokens WHERE LOWER(email) = LOWER($1) AND used = false ORDER BY created_at DESC LIMIT 1`,
    [lookupEmail]
  );
  const record = rows[0];
  if (!record) {
    throw new ApiError(
      400,
      "No active Gmail reset verification was found. Please request a new code or verify with your Google account."
    );
  }

  if (new Date(record.expires_at).getTime() < Date.now()) {
    await pool.query(`UPDATE password_reset_tokens SET used = true WHERE id = $1`, [record.id]);
    throw new ApiError(400, "This Gmail verification code or token has expired. Please request a new one.");
  }

  if (Number(record.attempts || 0) >= MAX_RESET_CODE_ATTEMPTS) {
    await pool.query(`UPDATE password_reset_tokens SET used = true WHERE id = $1`, [record.id]);
    throw new ApiError(429, "Too many invalid verification attempts. Please request a new Gmail reset.");
  }

  const tokenMatches = !!token && constantTimeHexEqual(hashResetSecret(token), String(record.token_hash));
  const codeAllowed = String(record.code_hash) !== "GOOGLE_OAUTH_ONLY";
  const codeMatches = codeAllowed && !!code && constantTimeHexEqual(hashResetSecret(code), String(record.code_hash));

  if (!tokenMatches && !codeMatches) {
    await pool.query(`UPDATE password_reset_tokens SET attempts = attempts + 1 WHERE id = $1`, [record.id]);
    throw new ApiError(401, "Invalid Gmail verification code or reset link. Please check your Gmail inbox and try again.");
  }

  const passwordHash = await bcrypt.hash(newPassword, 10);
  await pool.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [passwordHash, user.id]);
  await pool.query(`UPDATE password_reset_tokens SET used = true WHERE id = $1`, [record.id]);

  res.json({
    message: "Your staff password has been changed via Gmail verification. You can now sign in with your new password.",
  });
});

/** POST /api/auth/google/login { idToken } — sign in using verified Google ID token for pre-authorized approved staff */
export const googleStaffLogin = asyncHandler(async (req: Request, res: Response) => {
  const { idToken } = req.body || {};
  if (!idToken || typeof idToken !== "string") {
    throw new ApiError(400, "A Google ID token (idToken) is required.");
  }

  const googleAccount = await verifyGoogleIdToken(idToken);

  const user = await findStaffByIdentifier(googleAccount.email);
  if (!user) {
    throw new ApiError(
      403,
      `Your Google account (${googleAccount.email}) is not authorized for VaxCare staff access. Contact an administrator to approve your email.`
    );
  }

  assertApprovedStaff(user);
  res.json(buildStaffAuthPayload(user));
});

/** POST /api/auth/google/verify-reset { idToken, expectedEmail? } — verify Gmail ownership via Google ID token to allow password change */
export const googleVerifyForReset = asyncHandler(async (req: Request, res: Response) => {
  const { idToken, expectedEmail } = req.body || {};
  if (!idToken || typeof idToken !== "string") {
    throw new ApiError(400, "A Google ID token (idToken) is required.");
  }

  const googleAccount = await verifyGoogleIdToken(idToken);

  const normalizedExpected = typeof expectedEmail === "string" ? expectedEmail.trim().toLowerCase() : "";
  if (normalizedExpected && normalizedExpected !== googleAccount.email) {
    throw new ApiError(
      403,
      `You signed in with ${googleAccount.email}, which does not match ${normalizedExpected}. Please sign in with the matching Gmail account.`
    );
  }

  const user = await findStaffByIdentifier(googleAccount.email);
  if (!user) {
    throw new ApiError(
      403,
      `Your Google account (${googleAccount.email}) is not authorized for VaxCare staff access.`
    );
  }

  assertApprovedStaff(user);

  const targetEmail = (user.email || googleAccount.email).trim().toLowerCase();
  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashResetSecret(rawToken);
  const expiresAt = new Date(Date.now() + GOOGLE_RESET_TTL_MS);

  await pool.query(
    `UPDATE password_reset_tokens SET used = true WHERE LOWER(email) = LOWER($1) AND used = false`,
    [targetEmail]
  );

  await pool.query(
    `INSERT INTO password_reset_tokens (user_id, email, code_hash, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [user.id, targetEmail, "GOOGLE_OAUTH_ONLY", tokenHash, expiresAt]
  );

  res.json({
    verified: true,
    email: targetEmail,
    displayName: user.display_name,
    resetToken: rawToken,
  });
});
