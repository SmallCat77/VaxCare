import { Router } from "express";
import {
  staffLogin,
  residentLogin,
  registerResident,
  registerStaff,
  getGmailAuthConfig,
  forgotStaffPassword,
  resetStaffPassword,
  googleStaffLogin,
  googleVerifyForReset,
} from "../controllers/auth.controller";
import { verifyRecaptcha } from "../middleware/recaptcha";
import { authRateLimiter } from "../middleware/rateLimiter";

const router = Router();

// Public non-secret Gmail/Google configuration readiness status
router.get("/gmail-config", getGmailAuthConfig);

// Protect authentication and registration endpoints with IP rate limiting and server-side reCAPTCHA v3 verification
router.post("/login", authRateLimiter, verifyRecaptcha({ expectedAction: "login" }), staffLogin);
router.post("/resident-login", authRateLimiter, verifyRecaptcha({ expectedAction: "resident_login" }), residentLogin);
router.post("/register-resident", authRateLimiter, verifyRecaptcha({ expectedAction: "resident_register" }), registerResident);
router.post("/register-staff", authRateLimiter, verifyRecaptcha({ expectedAction: "staff_register" }), registerStaff);

// Staff Gmail password reset & Google OAuth verification endpoints
router.post("/forgot-password", authRateLimiter, verifyRecaptcha({ expectedAction: "forgot_password" }), forgotStaffPassword);
router.post("/reset-password", authRateLimiter, verifyRecaptcha({ expectedAction: "reset_password" }), resetStaffPassword);
router.post("/google/login", authRateLimiter, googleStaffLogin);
router.post("/google/verify-reset", authRateLimiter, googleVerifyForReset);

export default router;
