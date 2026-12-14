import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import { ApiError } from "../middleware/errorHandler";

export const TEXTBEE_SEND_SMS_URL = "https://api.textbee.dev/api/v1/gateway/send-sms";
export const TEXTBEE_MAX_DAILY_FREE_RECIPIENTS = 50;
export const TEXTBEE_MAX_MONTHLY_FREE_LIMIT = 300;

let lastCheckedEnvMtimeMs = Date.now();

function getTextBeeApiKey(): string | null {
  const candidates = [
    path.resolve(__dirname, "../../.env"),
    path.resolve(process.cwd(), "apps/backend/.env"),
  ];
  for (const envPath of candidates) {
    try {
      if (!fs.existsSync(envPath)) continue;
      const stat = fs.statSync(envPath);
      if (stat.mtimeMs > lastCheckedEnvMtimeMs) {
        const parsed = dotenv.parse(fs.readFileSync(envPath));
        if (parsed.TEXTBEE_API_KEY && parsed.TEXTBEE_API_KEY.trim()) {
          process.env.TEXTBEE_API_KEY = parsed.TEXTBEE_API_KEY.trim();
        }
        lastCheckedEnvMtimeMs = stat.mtimeMs;
      }
      break;
    } catch {
      // ignore disk check errors
    }
  }

  const key = process.env.TEXTBEE_API_KEY?.trim();
  if (!key || key === "your_textbee_api_key") {
    return null;
  }
  return key;
}

/**
 * Returns whether TEXTBEE_API_KEY is configured on the backend without exposing its value.
 */
export function isTextBeeConfigured(): boolean {
  return getTextBeeApiKey() !== null;
}

/**
 * Validates and normalizes Philippine mobile numbers from 09XXXXXXXXX or +639XXXXXXXXX
 * into E.164 format (+639XXXXXXXXX). Rejects invalid numbers with HTTP 400.
 */
export function normalizePhilippineMobile(rawPhone: string): string {
  const cleaned = String(rawPhone || "").trim().replace(/[\s\-()]/g, "");

  if (/^09\d{9}$/.test(cleaned)) {
    return `+63${cleaned.slice(1)}`;
  }

  if (/^\+639\d{9}$/.test(cleaned)) {
    return cleaned;
  }

  throw new ApiError(
    400,
    `Invalid mobile number "${String(rawPhone || "").trim()}". Enter a valid Philippine mobile number in 09XXXXXXXXX or +639XXXXXXXXX format.`
  );
}

export interface SendTextBeeSmsParams {
  recipients: string[];
  message: string;
}

export interface SendTextBeeSmsResult {
  recipients: string[];
  providerMessageId: string | null;
}

/**
 * Calls TextBee's gateway API to queue an SMS for one or more validated +639XXXXXXXXX recipients.
 */
export async function sendTextBeeSms({
  recipients,
  message,
}: SendTextBeeSmsParams): Promise<SendTextBeeSmsResult> {
  const trimmedMessage = String(message || "").trim();
  if (!trimmedMessage) {
    throw new ApiError(400, "SMS message content cannot be empty.");
  }

  if (!Array.isArray(recipients) || recipients.length === 0) {
    throw new ApiError(400, "At least one recipient mobile number is required.");
  }

  if (recipients.length > TEXTBEE_MAX_DAILY_FREE_RECIPIENTS) {
    throw new ApiError(
      400,
      `Broadcast blocked: ${recipients.length} recipients exceeds TextBee's free tier limit of ${TEXTBEE_MAX_DAILY_FREE_RECIPIENTS} SMS/day (${TEXTBEE_MAX_MONTHLY_FREE_LIMIT}/month). Please reduce recipients to ${TEXTBEE_MAX_DAILY_FREE_RECIPIENTS} or fewer.`
    );
  }

  const normalizedRecipients = Array.from(
    new Set(recipients.map((phone) => normalizePhilippineMobile(phone)))
  );

  if (normalizedRecipients.length > TEXTBEE_MAX_DAILY_FREE_RECIPIENTS) {
    throw new ApiError(
      400,
      `Broadcast blocked: ${normalizedRecipients.length} recipients exceeds TextBee's free tier limit of ${TEXTBEE_MAX_DAILY_FREE_RECIPIENTS} SMS/day (${TEXTBEE_MAX_MONTHLY_FREE_LIMIT}/month).`
    );
  }

  const apiKey = getTextBeeApiKey();
  if (!apiKey) {
    throw new ApiError(
      503,
      "TextBee SMS gateway is not configured. Please set TEXTBEE_API_KEY in apps/backend/.env."
    );
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  let response: globalThis.Response;
  try {
    response = await fetch(TEXTBEE_SEND_SMS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
      },
      body: JSON.stringify({
        recipients: normalizedRecipients,
        message: trimmedMessage,
      }),
      signal: controller.signal,
    });
  } catch (err: any) {
    clearTimeout(timeoutId);
    const reason = err?.name === "AbortError" ? "timed out" : "is unreachable";
    throw new ApiError(503, `TextBee SMS gateway ${reason}. Please try again later.`);
  } finally {
    clearTimeout(timeoutId);
  }

  const payload: any = await response.json().catch(() => null);

  if (!response.ok) {
    if (response.status === 429) {
      const upstreamNote = payload?.message || payload?.error;
      throw new ApiError(
        429,
        upstreamNote
          ? `TextBee SMS rate/quota limit reached (${upstreamNote}). Free tier allows ${TEXTBEE_MAX_DAILY_FREE_RECIPIENTS} SMS/day and ${TEXTBEE_MAX_MONTHLY_FREE_LIMIT}/month.`
          : `TextBee free SMS limit reached (${TEXTBEE_MAX_DAILY_FREE_RECIPIENTS} SMS/day, ${TEXTBEE_MAX_MONTHLY_FREE_LIMIT}/month). Please try again later.`
      );
    }

    if (response.status === 401 || response.status === 403) {
      throw new ApiError(
        502,
        "TextBee SMS gateway authentication failed. Please check TEXTBEE_API_KEY on the server."
      );
    }

    const msg = payload?.message || payload?.error || `TextBee SMS gateway error (HTTP ${response.status}).`;
    const statusCode = response.status >= 400 && response.status < 500 ? response.status : 502;
    throw new ApiError(statusCode, msg);
  }

  const providerMessageId =
    payload?.data?.smsBatchId ||
    payload?.data?._id ||
    payload?.data?.id ||
    payload?.id ||
    null;

  return {
    recipients: normalizedRecipients,
    providerMessageId: providerMessageId ? String(providerMessageId) : null,
  };
}
