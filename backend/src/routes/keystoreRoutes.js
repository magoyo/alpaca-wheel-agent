// backend/src/routes/keystoreRoutes.js
// Secure API endpoints for managing Alpaca credentials.
// Keys are NEVER returned in responses — only metadata.

import { Router } from 'express';
import keystore from '../keystore/keystore.js';
import logger from '../utils/logger.js';

const router = Router();

// GET /api/keystore — list stored key metadata (no values)
router.get('/', (req, res) => {
  try {
    const keys = keystore.list();
    const status = {
      paper: keystore.hasCredentials('paper'),
      live: keystore.hasCredentials('live'),
    };
    res.json({ keys, status });
  } catch (err) {
    logger.error(`Keystore list error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/keystore — store a new key
router.post('/', (req, res) => {
  try {
    const { environment, keyId, secretKey, label } = req.body;

    if (!environment || !keyId || !secretKey) {
      return res.status(400).json({ error: 'environment, keyId, and secretKey are required' });
    }

    if (!['paper', 'live'].includes(environment)) {
      return res.status(400).json({ error: 'environment must be "paper" or "live"' });
    }

    keystore.set(environment, 'APCA_API_KEY_ID', keyId, label || `${environment} key`);
    keystore.set(environment, 'APCA_API_SECRET_KEY', secretKey, label || `${environment} secret`);

    res.json({
      success: true,
      message: `Credentials stored for ${environment} environment`,
      // Never echo back the key values
    });
  } catch (err) {
    logger.error(`Keystore store error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/keystore/validate — test credentials against Alpaca
router.post('/validate', async (req, res) => {
  try {
    const { environment } = req.body;
    if (!['paper', 'live'].includes(environment)) {
      return res.status(400).json({ error: 'environment must be "paper" or "live"' });
    }

    const result = await keystore.validate(environment);
    res.json(result);
  } catch (err) {
    logger.error(`Keystore validate error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/keystore/:environment — remove credentials
router.delete('/:environment', (req, res) => {
  try {
    const { environment } = req.params;
    if (!['paper', 'live'].includes(environment)) {
      return res.status(400).json({ error: 'environment must be "paper" or "live"' });
    }

    keystore.delete(environment);
    res.json({ success: true, message: `Credentials removed for ${environment}` });
  } catch (err) {
    logger.error(`Keystore delete error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

export default router;
