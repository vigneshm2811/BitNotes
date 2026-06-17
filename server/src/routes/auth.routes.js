import { Router } from "express";
import passport from "../config/passport.js";
import {
  signUp,
  signIn,
  signOut,
  refreshAccessToken,
  forgotPassword,
  resetPassword,
  googleAuthCallback,
  getCurrentUser,
} from "../controllers/auth.controllers.js";
import { verifyJWT } from "../middlewares/auth.middlewares.js";

const router = Router();

// ─── Local Auth ────────────────────────────────────────────────────────────────
router.post("/signup", signUp);
router.post("/signin", signIn);
router.post("/signout", verifyJWT, signOut);
router.post("/refresh-token", refreshAccessToken);

// ─── Password Reset ────────────────────────────────────────────────────────────
router.post("/forgot-password", forgotPassword);
router.post("/reset-password", resetPassword);

// ─── Google OAuth ──────────────────────────────────────────────────────────────
router.get(
  "/google",
  passport.authenticate("google", { scope: ["profile", "email"] })
);

router.get(
  "/google/callback",
  passport.authenticate("google", {
    session: false,
    failureRedirect: `${process.env.CLIENT_URL || "http://localhost:5173"}/auth?error=google_failed`,
  }),
  googleAuthCallback
);

// ─── Protected ─────────────────────────────────────────────────────────────────
router.get("/me", verifyJWT, getCurrentUser);

export default router;
