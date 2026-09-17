'use strict';

const express = require('express');

const authController = require('../controllers/auth.controller');
const { requireAuth } = require('../middleware/requireAuth');
const { validate } = require('../middleware/validate');
const { authLimiter } = require('../middleware/rateLimiter');
const { loginSchema, registerSchema } = require('../validation/auth.schemas');

/**
 * Auth routes. Credential endpoints share the strict limiter (brute force and
 * scripted sign-up are the threats here); `logout` and `me` are gated by the
 * bearer token instead, since rate limiting them by IP would punish everyone
 * behind the same NAT for one user's actions.
 */
const router = express.Router();

router.post('/register', authLimiter, validate('body', registerSchema), authController.register);
router.post('/login', authLimiter, validate('body', loginSchema), authController.login);
router.post('/refresh', authLimiter, authController.refresh);
router.post('/logout', authController.logout);

router.get('/me', requireAuth, authController.me);

module.exports = router;
