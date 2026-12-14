import { Router } from "express";
import { requireAuth, requireRole } from "../middleware/auth";
import { smsRateLimiter } from "../middleware/rateLimiter";
import { getSmsStatus, listSmsMessages, sendSms } from "../controllers/sms.controller";

const router = Router();

// Restrict all SMS gateway routes to logged-in, authorized staff (admin/worker)
router.use(requireAuth, requireRole("admin", "worker"));

router.get("/status", getSmsStatus);
router.get("/", listSmsMessages);
router.post("/send", smsRateLimiter, sendSms);

export default router;
