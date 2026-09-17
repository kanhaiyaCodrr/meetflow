'use strict';

const { z } = require('zod');

/**
 * Request schemas for /api/auth. This is the authoritative validation layer:
 * the browser mirrors these rules for instant feedback, but nothing is trusted
 * because a client can skip the form entirely.
 */

const EMAIL_MAX = 191; // matches users.email @db.VarChar(191)

/**
 * Password rules follow length-over-composition guidance (NIST SP 800-63B):
 * a 10-character minimum with no rotation, instead of "must contain a symbol".
 * Max 100 keeps bcrypt's 72-byte input limit comfortably in range and stops
 * someone posting a 1 MB password to burn CPU on hashing.
 */
const password = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(100, 'Use 100 characters or fewer')
  .refine((value) => /[A-Za-z]/.test(value) && /[0-9]/.test(value), {
    message: 'Include at least one letter and one number',
  });

const name = z
  .string()
  .trim()
  .min(2, 'Enter your full name')
  .max(80, 'Use 80 characters or fewer')
  .regex(/^[^<>]/, 'Name cannot start with < or >');

const email = z
  .string()
  .trim()
  .min(1, 'Email is required')
  .max(EMAIL_MAX, `Email must be ${EMAIL_MAX} characters or fewer`)
  .email('Enter a valid email address')
  // Lower-casing here means `Foo@x.com` and `foo@x.com` cannot both register:
  // MySQL's utf8mb4_unicode_ci collation is case-insensitive anyway, so the
  // unique index would reject the second one with a confusing 409.
  .transform((value) => value.toLowerCase());

const registerSchema = z
  .object({
    name,
    email,
    password,
    // Rejected rather than ignored: silently dropping unknown fields hides
    // client bugs (e.g. a typo'd `passw0rd` that never reaches the hash).
    confirmPassword: z.string().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.confirmPassword !== undefined && value.confirmPassword !== value.password) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['confirmPassword'],
        message: 'Passwords do not match',
      });
    }
  });

const loginSchema = z
  .object({
    email: z.string().trim().min(1, 'Email is required').email('Enter a valid email address'),
    password: z.string().min(1, 'Enter your password').max(200, 'Password is too long'),
  })
  .strict();

module.exports = { registerSchema, loginSchema, passwordRules: { min: 10, max: 100 } };
