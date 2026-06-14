import bcrypt from "bcrypt";
import crypto from "crypto";
import prisma from "../config/prisma.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { generateTokens } from "../utils/generateTokens.js";

// ─── Email Validation ─────────────────────────────────────────────────────────
// RFC 5321-compliant regex: local@domain.tld
const EMAIL_REGEX = /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/;

/**
 * Validates an email address and throws a descriptive ApiError if invalid.
 * @param {string} email
 */
const validateEmail = (email) => {
  if (!email || typeof email !== "string") {
    throw new ApiError(400, "Email is required");
  }

  const trimmed = email.trim();

  if (!trimmed.includes("@")) {
    throw new ApiError(400, "Invalid email — missing '@' symbol");
  }

  const [localPart, ...domainParts] = trimmed.split("@");
  const domain = domainParts.join("@");

  if (!localPart) {
    throw new ApiError(400, "Invalid email — nothing before '@'");
  }

  if (!domain) {
    throw new ApiError(400, "Invalid email — missing domain after '@'");
  }

  if (!domain.includes(".")) {
    throw new ApiError(400, "Invalid email — domain must contain a '.' (e.g. gmail.com)");
  }

  if (!EMAIL_REGEX.test(trimmed)) {
    throw new ApiError(
      400,
      "Invalid email format — use a valid address like name@example.com"
    );
  }

  return trimmed;
};

// ─── Cookie Options ────────────────────────────────────────────────────────────
const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict",
};

// ─── Sign Up ───────────────────────────────────────────────────────────────────
const signUp = asyncHandler(async (req, res) => {
  const { name, email, password } = req.body;

  if (!name || !name.trim()) {
    throw new ApiError(400, "Name is required");
  }

  if (!password) {
    throw new ApiError(400, "Password is required");
  }

  if (password.length < 6) {
    throw new ApiError(400, "Password must be at least 6 characters");
  }

  // Validate and normalise email (throws descriptive ApiError on failure)
  const validatedEmail = validateEmail(email);
  const normalizedEmail = validatedEmail.toLowerCase();

  const existingUser = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (existingUser) {
    throw new ApiError(409, "An account with this email already exists");
  }

  const hashedPassword = await bcrypt.hash(password, 12);

  const user = await prisma.user.create({
    data: { name: name.trim(), email: normalizedEmail, password: hashedPassword },
  });

  const { accessToken, refreshToken } = await generateTokens(user.id);

  const { password: _, refreshToken: __, ...safeUser } = user;

  return res
    .status(201)
    .cookie("accessToken", accessToken, {
      ...cookieOptions,
      maxAge: 15 * 60 * 1000, // 15 minutes
    })
    .cookie("refreshToken", refreshToken, {
      ...cookieOptions,
      maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    })
    .json(
      new ApiResponse(
        201,
        { user: safeUser, accessToken },
        "Account created successfully"
      )
    );
});

// ─── Sign In ───────────────────────────────────────────────────────────────────
const signIn = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  if (!password) {
    throw new ApiError(400, "Password is required");
  }

  // Validate and normalise email
  const normalizedEmail = validateEmail(email).toLowerCase();

  const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (!user) {
    throw new ApiError(401, "Invalid email or password");
  }

  if (!user.password) {
    throw new ApiError(400, "This account uses Google Sign-In. Please use 'Continue with Google'");
  }

  const isPasswordValid = await bcrypt.compare(password, user.password);
  if (!isPasswordValid) {
    throw new ApiError(401, "Invalid email or password");
  }

  const { accessToken, refreshToken } = await generateTokens(user.id);

  const { password: _, refreshToken: __, ...safeUser } = user;

  return res
    .status(200)
    .cookie("accessToken", accessToken, {
      ...cookieOptions,
      maxAge: 15 * 60 * 1000,
    })
    .cookie("refreshToken", refreshToken, {
      ...cookieOptions,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    })
    .json(
      new ApiResponse(200, { user: safeUser, accessToken }, "Signed in successfully")
    );
});

// ─── Sign Out ──────────────────────────────────────────────────────────────────
const signOut = asyncHandler(async (req, res) => {
  await prisma.user.update({
    where: { id: req.user.id },
    data: { refreshToken: null },
  });

  return res
    .status(200)
    .clearCookie("accessToken", cookieOptions)
    .clearCookie("refreshToken", cookieOptions)
    .json(new ApiResponse(200, {}, "Signed out successfully"));
});

// ─── Refresh Access Token ──────────────────────────────────────────────────────
const refreshAccessToken = asyncHandler(async (req, res) => {
  const incomingRefreshToken =
    req.cookies?.refreshToken || req.body?.refreshToken;

  if (!incomingRefreshToken) {
    throw new ApiError(401, "Refresh token is required");
  }

  let decoded;
  try {
    const jwt = await import("jsonwebtoken");
    decoded = jwt.default.verify(
      incomingRefreshToken,
      process.env.REFRESH_TOKEN_SECRET
    );
  } catch {
    throw new ApiError(401, "Invalid or expired refresh token");
  }

  const user = await prisma.user.findUnique({ where: { id: decoded.id } });

  if (!user || user.refreshToken !== incomingRefreshToken) {
    throw new ApiError(401, "Refresh token has been revoked");
  }

  const { accessToken, refreshToken } = await generateTokens(user.id);

  return res
    .status(200)
    .cookie("accessToken", accessToken, {
      ...cookieOptions,
      maxAge: 15 * 60 * 1000,
    })
    .cookie("refreshToken", refreshToken, {
      ...cookieOptions,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    })
    .json(
      new ApiResponse(
        200,
        { accessToken },
        "Access token refreshed successfully"
      )
    );
});

// ─── Forgot Password ───────────────────────────────────────────────────────────
const forgotPassword = asyncHandler(async (req, res) => {
  const { email } = req.body;

  // Validate email format before hitting the DB
  const normalizedEmail = validateEmail(email).toLowerCase();

  const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });

  // Always return success to prevent email enumeration attacks
  if (!user || !user.password) {
    return res
      .status(200)
      .json(
        new ApiResponse(
          200,
          {},
          "If an account with that email exists, a reset link has been sent"
        )
      );
  }

  // Generate a secure random token
  const rawToken = crypto.randomBytes(32).toString("hex");
  const hashedToken = crypto
    .createHash("sha256")
    .update(rawToken)
    .digest("hex");

  const expiry = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

  await prisma.user.update({
    where: { id: user.id },
    data: {
      resetPasswordToken: hashedToken,
      resetPasswordExpiry: expiry,
    },
  });

  // In production: send via email (Nodemailer). For now, return in response.
  const resetLink = `${process.env.CLIENT_URL || "http://localhost:5173"}/reset-password?token=${rawToken}&email=${encodeURIComponent(normalizedEmail)}`;

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        resetLink,
        // ⚠️ Remove this from production — send via email instead
        message: "Reset link generated. Integrate Nodemailer to email this.",
      },
      "Password reset link generated"
    )
  );
});

// ─── Reset Password ────────────────────────────────────────────────────────────
const resetPassword = asyncHandler(async (req, res) => {
  const { token, newPassword } = req.body;
  const { email } = req.body;

  if (!token) {
    throw new ApiError(400, "Reset token is required");
  }

  if (!newPassword) {
    throw new ApiError(400, "New password is required");
  }

  if (newPassword.length < 6) {
    throw new ApiError(400, "Password must be at least 6 characters");
  }

  // Validate email format
  const normalizedEmail = validateEmail(email).toLowerCase();

  const hashedToken = crypto.createHash("sha256").update(token).digest("hex");

  const user = await prisma.user.findFirst({
    where: {
      email: normalizedEmail,
      resetPasswordToken: hashedToken,
      resetPasswordExpiry: { gt: new Date() },
    },
  });

  if (!user) {
    throw new ApiError(400, "Invalid or expired reset token");
  }

  const hashedPassword = await bcrypt.hash(newPassword, 12);

  await prisma.user.update({
    where: { id: user.id },
    data: {
      password: hashedPassword,
      resetPasswordToken: null,
      resetPasswordExpiry: null,
      refreshToken: null, // Invalidate all sessions
    },
  });

  return res
    .status(200)
    .json(new ApiResponse(200, {}, "Password reset successfully. Please sign in again."));
});

// ─── Google OAuth Callback ─────────────────────────────────────────────────────
const googleAuthCallback = asyncHandler(async (req, res) => {
  // req.user is populated by passport after successful OAuth
  const user = req.user;

  if (!user) {
    throw new ApiError(401, "Google authentication failed");
  }

  const { accessToken, refreshToken } = await generateTokens(user.id);

  const clientURL = process.env.CLIENT_URL || "http://localhost:5173";

  return res
    .status(200)
    .cookie("accessToken", accessToken, {
      ...cookieOptions,
      maxAge: 15 * 60 * 1000,
    })
    .cookie("refreshToken", refreshToken, {
      ...cookieOptions,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    })
    .redirect(`${clientURL}/auth/callback?token=${accessToken}`);
});

// ─── Get Current User ──────────────────────────────────────────────────────────
const getCurrentUser = asyncHandler(async (req, res) => {
  return res
    .status(200)
    .json(new ApiResponse(200, { user: req.user }, "User fetched successfully"));
});

export {
  signUp,
  signIn,
  signOut,
  refreshAccessToken,
  forgotPassword,
  resetPassword,
  googleAuthCallback,
  getCurrentUser,
};
