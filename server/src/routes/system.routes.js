'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const systemController = require('../controllers/system.controller');

const router = express.Router();

router.get('/health', systemController.health);
router.get('/meta', systemController.meta);
router.get('/config', systemController.configInfo);
router.get('/db/tables', systemController.databaseTables);

// The only protected line here: an ICE list is a deploy detail that can carry TURN
// credentials, so it is not handed to anonymous callers the way `config` is.
router.get('/webrtc-config', requireAuth, systemController.webrtcConfig);

module.exports = router;
