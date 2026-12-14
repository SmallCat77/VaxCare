import { Request, Response } from "express";
import { pool } from "../legacy/postgresql/pool";
import { asyncHandler, ApiError } from "../middleware/errorHandler";
import {
  isTextBeeConfigured,
  normalizePhilippineMobile,
  sendTextBeeSms,
  TEXTBEE_MAX_DAILY_FREE_RECIPIENTS,
  TEXTBEE_MAX_MONTHLY_FREE_LIMIT,
} from "../services/sms.service";

interface RecipientInput {
  phone: string;
  name?: string | null;
  residentId?: string | null;
  purok?: string | null;
}

async function resolveSenderName(req: Request): Promise<string> {
  const authUser = req.user;
  if (!authUser) return "Staff";
  try {
    const { rows } = await pool.query(`SELECT display_name, username FROM users WHERE id = $1`, [authUser.id]);
    if (rows[0]?.display_name) return String(rows[0].display_name);
    if (rows[0]?.username) return String(rows[0].username);
  } catch {
    // fallback to JWT username
  }
  return authUser.username || "Staff";
}

/** GET /api/sms/status — returns non-secret TextBee gateway readiness */
export const getSmsStatus = asyncHandler(async (_req: Request, res: Response) => {
  res.json({
    configured: isTextBeeConfigured(),
    maxDailyFreeRecipients: TEXTBEE_MAX_DAILY_FREE_RECIPIENTS,
    maxMonthlyFreeLimit: TEXTBEE_MAX_MONTHLY_FREE_LIMIT,
  });
});

/** GET /api/sms — returns saved SMS outbox records ordered newest first */
export const listSmsMessages = asyncHandler(async (_req: Request, res: Response) => {
  const { rows } = await pool.query(`SELECT * FROM sms_messages ORDER BY sent_at DESC LIMIT 200`);
  res.json(rows);
});

/** POST /api/sms/send — validates, sends via TextBee, and persists each SMS in database */
export const sendSms = asyncHandler(async (req: Request, res: Response) => {
  const {
    recipientPhone,
    recipientName,
    residentId,
    purok,
    category = "general",
    message,
    recipients,
  } = req.body || {};

  const trimmedMessage = String(message || "").trim();
  if (!trimmedMessage) {
    throw new ApiError(400, "SMS message content cannot be empty.");
  }

  let targetList: RecipientInput[] = [];

  if (Array.isArray(recipients) && recipients.length > 0) {
    targetList = recipients.map((item: any) =>
      typeof item === "string"
        ? { phone: item, name: recipientName ?? null, residentId: residentId ?? null, purok: purok ?? null }
        : {
            phone: String(item?.phone || item?.recipientPhone || ""),
            name: item?.name ?? item?.recipientName ?? null,
            residentId: item?.residentId ?? null,
            purok: item?.purok ?? purok ?? null,
          }
    );
  } else if (recipientPhone) {
    targetList = [
      {
        phone: String(recipientPhone),
        name: recipientName ?? null,
        residentId: residentId ?? null,
        purok: purok ?? null,
      },
    ];
  } else if (purok) {
    const { rows } = await pool.query(`SELECT id, name, phone, purok FROM residents`);
    const purokResidents = rows.filter((r: any) => r.purok === purok && String(r.phone || "").trim());
    targetList = purokResidents.map((r: any) => ({
      phone: String(r.phone),
      name: r.name ? String(r.name) : null,
      residentId: r.id ? String(r.id) : null,
      purok: r.purok ? String(r.purok) : String(purok),
    }));
  }

  if (targetList.length === 0) {
    throw new ApiError(400, "At least one recipient with a valid mobile number is required.");
  }

  if (targetList.length > TEXTBEE_MAX_DAILY_FREE_RECIPIENTS) {
    throw new ApiError(
      400,
      `Broadcast blocked: ${targetList.length} recipients exceeds TextBee's free tier limit of ${TEXTBEE_MAX_DAILY_FREE_RECIPIENTS} SMS/day (${TEXTBEE_MAX_MONTHLY_FREE_LIMIT}/month). Please reduce recipients to ${TEXTBEE_MAX_DAILY_FREE_RECIPIENTS} or fewer.`
    );
  }

  // Normalize and deduplicate recipients by E.164 phone number
  const dedupedByPhone = new Map<string, RecipientInput>();
  for (const target of targetList) {
    const normalizedPhone = normalizePhilippineMobile(target.phone);
    if (!dedupedByPhone.has(normalizedPhone)) {
      dedupedByPhone.set(normalizedPhone, {
        ...target,
        phone: normalizedPhone,
      });
    }
  }

  const normalizedTargets = Array.from(dedupedByPhone.values());
  if (normalizedTargets.length > TEXTBEE_MAX_DAILY_FREE_RECIPIENTS) {
    throw new ApiError(
      400,
      `Broadcast blocked: ${normalizedTargets.length} recipients exceeds TextBee's free tier limit of ${TEXTBEE_MAX_DAILY_FREE_RECIPIENTS} SMS/day (${TEXTBEE_MAX_MONTHLY_FREE_LIMIT}/month).`
    );
  }

  const sender = await resolveSenderName(req);
  const safeCategory = ["reminder", "followup", "broadcast", "general", "certificate"].includes(String(category))
    ? String(category)
    : "general";

  let sendResult;
  try {
    sendResult = await sendTextBeeSms({
      recipients: normalizedTargets.map((t) => t.phone),
      message: trimmedMessage,
    });
  } catch (err: any) {
    // Record failed dispatch attempts (e.g. 429 quota reached, 502/503 gateway failure) for auditability
    if (err instanceof ApiError && err.status >= 429) {
      for (const target of normalizedTargets) {
        await pool
          .query(
            `INSERT INTO sms_messages (recipient, recipient_name, resident_id, message, category, sender, purok, status, provider_message_id, error_message)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              target.phone,
              target.name ?? null,
              target.residentId ?? null,
              trimmedMessage,
              safeCategory,
              sender,
              target.purok ?? null,
              "Failed",
              null,
              err.message,
            ]
          )
          .catch(() => {});
      }
    }
    throw err;
  }

  const savedRecords: any[] = [];
  for (const target of normalizedTargets) {
    const { rows } = await pool.query(
      `INSERT INTO sms_messages (recipient, recipient_name, resident_id, message, category, sender, purok, status, provider_message_id, error_message)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [
        target.phone,
        target.name ?? null,
        target.residentId ?? null,
        trimmedMessage,
        safeCategory,
        sender,
        target.purok ?? null,
        "Queued",
        sendResult.providerMessageId,
        null,
      ]
    );
    if (rows[0]) savedRecords.push(rows[0]);
  }

  res.status(201).json({
    status: "Queued",
    count: savedRecords.length,
    records: savedRecords,
  });
});
