import express from "express";
import http from "node:http";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { AddressInfo } from "node:net";

// Configure SMS rate limit low enough to test rate limiting, without touching .env files on disk
process.env.SMS_RATE_LIMIT_MAX = "9";
process.env.SMS_RATE_LIMIT_WINDOW_MS = "60000";

import smsRoutes from "./routes/sms.routes";
import { errorHandler } from "./middleware/errorHandler";
import { JWT_SECRET } from "./middleware/auth";
import { localSmsMessages } from "./legacy/postgresql/localStore";

async function runSmsTests() {
  console.log("\n=======================================================");
  console.log("  Running TextBee SMS Gateway Integration Tests        ");
  console.log("=======================================================\n");

  const originalFetch = global.fetch;
  const originalTextBeeKey = process.env.TEXTBEE_API_KEY;

  process.env.TEXTBEE_API_KEY = "test-textbee-api-key-only";
  localSmsMessages.length = 0;

  let textBeeMockMode: "ok" | "429" = "ok";
  const textBeeCalls: Array<{
    url: string;
    method: string;
    apiKeyHeader: string | null;
    body: { recipients: string[]; message: string };
  }> = [];

  // Mock ONLY calls to api.textbee.dev so real HTTP requests to our local test server pass through
  global.fetch = async (input: any, init?: RequestInit) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(rawUrl);

    if (parsed.hostname === "api.textbee.dev") {
      const headers = new Headers(init?.headers || {});
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
      textBeeCalls.push({
        url: rawUrl,
        method: String(init?.method || "GET"),
        apiKeyHeader: headers.get("x-api-key"),
        body: parsedBody,
      });

      if (textBeeMockMode === "429") {
        return new globalThis.Response(
          JSON.stringify({ message: "Daily free SMS quota exceeded" }),
          { status: 429, headers: { "Content-Type": "application/json" } }
        );
      }

      return new globalThis.Response(
        JSON.stringify({
          data: { smsBatchId: `mock-batch-${textBeeCalls.length}` },
        }),
        { status: 201, headers: { "Content-Type": "application/json" } }
      );
    }

    return originalFetch(input, init);
  };

  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  app.use("/api/sms", smsRoutes);
  app.use(errorHandler);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const staffToken = jwt.sign({ id: 2, username: "ana.reyes", role: "worker" }, JWT_SECRET, { expiresIn: "1h" });
  const residentToken = jwt.sign(
    { id: "R001", username: "maria.santos@gmail.com", role: "resident", residentId: "R001" },
    JWT_SECRET,
    { expiresIn: "1h" }
  );

  try {
    // 1. Auth enforcement: unauthenticated and resident requests are rejected
    const unauthRes = await fetch(`${baseUrl}/api/sms`);
    assert.equal(unauthRes.status, 401);

    const residentRes = await fetch(`${baseUrl}/api/sms/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${residentToken}`,
      },
      body: JSON.stringify({ recipientPhone: "09171234567", message: "Hello" }),
    });
    assert.equal(residentRes.status, 403);
    console.log("✓ PASS - Auth protection rejects unauthenticated (401) and resident (403) callers");

    // 2. Gateway status endpoint never exposes TEXTBEE_API_KEY
    const statusRes = await fetch(`${baseUrl}/api/sms/status`, {
      headers: { Authorization: `Bearer ${staffToken}` },
    });
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.configured, true);
    assert.equal(JSON.stringify(statusBody).includes("test-textbee-api-key-only"), false);
    console.log("✓ PASS - GET /api/sms/status reports configured=true without exposing API key");

    // 3. Reject invalid mobile numbers & empty message before calling TextBee
    for (const badPhone of ["12345", "08171234567", "+12345678901", "0917123456"]) {
      const badPhoneRes = await fetch(`${baseUrl}/api/sms/send`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify({ recipientPhone: badPhone, message: "Reminder" }),
      });
      assert.equal(badPhoneRes.status, 400, `Expected 400 for invalid phone ${badPhone}`);
    }

    const emptyMsgRes = await fetch(`${baseUrl}/api/sms/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${staffToken}`,
      },
      body: JSON.stringify({ recipientPhone: "09171234567", message: "   " }),
    });
    assert.equal(emptyMsgRes.status, 400);
    assert.equal(textBeeCalls.length, 0);
    console.log("✓ PASS - Invalid numbers and empty messages are rejected with 400 before calling TextBee");

    // 4. Block broadcast > 50 recipients before calling TextBee
    const fiftyOneRecipients = Array.from({ length: 51 }, (_, i) => `0917${String(i).padStart(7, "0")}`);
    const overLimitRes = await fetch(`${baseUrl}/api/sms/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${staffToken}`,
      },
      body: JSON.stringify({
        purok: "Purok 1",
        category: "broadcast",
        message: "Vaccination drive tomorrow",
        recipients: fiftyOneRecipients,
      }),
    });
    assert.equal(overLimitRes.status, 400);
    const overLimitData: any = await overLimitRes.json();
    assert.ok(String(overLimitData.error).includes("50"));
    assert.equal(textBeeCalls.length, 0);
    console.log("✓ PASS - Broadcast over 50 recipients is blocked before sending");

    // 5. Successful sends with both 09XXXXXXXXX and +639XXXXXXXXX normalize, call TextBee, and appear in outbox
    const sendRes = await fetch(`${baseUrl}/api/sms/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${staffToken}`,
      },
      body: JSON.stringify({
        recipientPhone: "0917-123-4567",
        recipientName: "Maria Santos",
        residentId: "R001",
        category: "reminder",
        message: "Your Influenza booster is due tomorrow.",
      }),
    });
    assert.equal(sendRes.status, 201);
    const sendBody: any = await sendRes.json();
    assert.equal(sendBody.status, "Queued");
    assert.equal(sendBody.count, 1);
    assert.equal(sendBody.records[0].recipient, "+639171234567");
    assert.equal(sendBody.records[0].status, "Queued");
    assert.equal(sendBody.records[0].sender, "RN Ana Reyes");
    assert.equal(JSON.stringify(sendBody).includes("test-textbee-api-key-only"), false);

    const sendE164Res = await fetch(`${baseUrl}/api/sms/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${staffToken}`,
      },
      body: JSON.stringify({
        recipientPhone: "+639282345678",
        recipientName: "Jose dela Cruz",
        residentId: "R002",
        category: "reminder",
        message: "Your 2nd dose is scheduled next week.",
      }),
    });
    assert.equal(sendE164Res.status, 201);
    const sendE164Body: any = await sendE164Res.json();
    assert.equal(sendE164Body.records[0].recipient, "+639282345678");
    assert.equal(sendE164Body.records[0].status, "Queued");

    assert.equal(textBeeCalls.length, 2);
    assert.equal(textBeeCalls[0].url, "https://api.textbee.dev/api/v1/gateway/send-sms");
    assert.equal(textBeeCalls[0].method, "POST");
    assert.equal(textBeeCalls[0].apiKeyHeader, "test-textbee-api-key-only");
    assert.deepEqual(textBeeCalls[0].body, {
      recipients: ["+639171234567"],
      message: "Your Influenza booster is due tomorrow.",
    });
    assert.deepEqual(textBeeCalls[1].body, {
      recipients: ["+639282345678"],
      message: "Your 2nd dose is scheduled next week.",
    });

    const listRes = await fetch(`${baseUrl}/api/sms`, {
      headers: { Authorization: `Bearer ${staffToken}` },
    });
    assert.equal(listRes.status, 200);
    const listBody: any[] = await listRes.json();
    assert.equal(listBody.length, 2);
    assert.equal(listBody[0].recipient, "+639282345678");
    assert.equal(listBody[1].recipient, "+639171234567");
    assert.equal(listBody[0].status, "Queued");
    assert.equal(listBody[1].status, "Queued");
    assert.equal(JSON.stringify(listBody).includes("test-textbee-api-key-only"), false);
    console.log("✓ PASS - Valid 09XXXXXXXXX & +639XXXXXXXXX numbers normalized, sent to TextBee, and saved in outbox as Queued");

    // 6. Upstream 429 error from TextBee is propagated and logged as Failed
    textBeeMockMode = "429";
    const quotaRes = await fetch(`${baseUrl}/api/sms/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${staffToken}`,
      },
      body: JSON.stringify({
        recipientPhone: "+639282345678",
        message: "Second reminder",
      }),
    });
    assert.equal(quotaRes.status, 429);

    const listAfter429Res = await fetch(`${baseUrl}/api/sms`, {
      headers: { Authorization: `Bearer ${staffToken}` },
    });
    const listAfter429: any[] = await listAfter429Res.json();
    assert.equal(listAfter429[0].status, "Failed");
    console.log("✓ PASS - Upstream 429 quota limit error returns 429 and records Failed status");

    // 7. Rate limiter blocks excessive /api/sms/send calls (limit set to 5 above; 5 calls made so far)
    const rateLimitedRes = await fetch(`${baseUrl}/api/sms/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${staffToken}`,
      },
      body: JSON.stringify({
        recipientPhone: "+639282345678",
        message: "Rate limit check",
      }),
    });
    assert.equal(rateLimitedRes.status, 429);
    console.log("✓ PASS - Express rate limiter blocks excessive SMS dispatch requests with 429");

    console.log("\nAll TextBee SMS tests passed!");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    global.fetch = originalFetch;
    if (originalTextBeeKey === undefined) {
      delete process.env.TEXTBEE_API_KEY;
    } else {
      process.env.TEXTBEE_API_KEY = originalTextBeeKey;
    }
  }
}

runSmsTests().catch((err) => {
  console.error("SMS test failed:", err);
  process.exit(1);
});
