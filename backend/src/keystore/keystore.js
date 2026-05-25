// backend/src/keystore/keystore.js
// AES-256-GCM encryption for Alpaca API credentials.
// The master key comes from KEYSTORE_MASTER_KEY env var.
// Ciphertext is stored in SQLite. Plaintext never written to disk.

import crypto from 'crypto';
import getDb from '../db/schema.js';
import logger from '../utils/logger.js';

const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH = 32; // bytes
const IV_LENGTH = 16;
const TAG_LENGTH = 16;

function getMasterKey() {
  const raw = process.env.KEYSTORE_MASTER_KEY;
  if (!raw || raw === 'REPLACE_WITH_GENERATED_KEY') {
    throw new Error(
      'KEYSTORE_MASTER_KEY is not set. Generate one with: ' +
      'node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'
    );
  }
  // Derive a 32-byte key from the master key string
  return crypto.createHash('sha256').update(raw).digest();
}

function encrypt(plaintext) {
  const key = getMasterKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final()
  ]);
  const tag = cipher.getAuthTag();

  // Store as: iv:tag:ciphertext (all hex)
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decrypt(ciphertext) {
  const key = getMasterKey();
  const parts = ciphertext.split(':');
  if (parts.length !== 3) throw new Error('Invalid ciphertext format');

  const iv = Buffer.from(parts[0], 'hex');
  const tag = Buffer.from(parts[1], 'hex');
  const encrypted = Buffer.from(parts[2], 'hex');

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);

  return decipher.update(encrypted) + decipher.final('utf8');
}

export const keystore = {
  /**
   * Store an API key for a given environment.
   * keyName: e.g. 'APCA_API_KEY_ID' | 'APCA_API_SECRET_KEY'
   */
  set(environment, keyName, keyValue, label = '') {
    if (!['paper', 'live'].includes(environment)) {
      throw new Error('environment must be "paper" or "live"');
    }
    if (!keyName || !keyValue) {
      throw new Error('keyName and keyValue are required');
    }

    const db = getDb();
    const encrypted = encrypt(keyValue);

    const stmt = db.prepare(`
      INSERT INTO keystore (environment, label, key_name, key_value, updated_at)
      VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(environment, key_name) DO UPDATE SET
        key_value = excluded.key_value,
        label = excluded.label,
        updated_at = datetime('now')
    `);

    stmt.run(environment, label, keyName, encrypted);
    logger.info(`Keystore: stored ${keyName} for ${environment} environment`);
    // Never log the value itself
  },

  /**
   * Retrieve and decrypt a key. Returns null if not found.
   */
  get(environment, keyName) {
    const db = getDb();
    const row = db.prepare(`
      SELECT key_value FROM keystore
      WHERE environment = ? AND key_name = ?
    `).get(environment, keyName);

    if (!row) return null;

    try {
      return decrypt(row.key_value);
    } catch (err) {
      logger.error(`Keystore: failed to decrypt ${keyName} — master key may have changed`);
      throw new Error('Decryption failed. Check KEYSTORE_MASTER_KEY.');
    }
  },

  /**
   * Get all keys for an environment as a credentials object.
   * Returns { keyId, secretKey } or null if incomplete.
   */
  getCredentials(environment) {
    const keyId = this.get(environment, 'APCA_API_KEY_ID');
    const secretKey = this.get(environment, 'APCA_API_SECRET_KEY');

    if (!keyId || !secretKey) {
      return null;
    }

    return { keyId, secretKey };
  },

  /**
   * Check whether credentials exist for an environment (no decryption).
   */
  hasCredentials(environment) {
    const db = getDb();
    const row = db.prepare(`
      SELECT COUNT(*) as cnt FROM keystore
      WHERE environment = ?
        AND key_name IN ('APCA_API_KEY_ID', 'APCA_API_SECRET_KEY')
    `).get(environment);
    return row.cnt === 2;
  },

  /**
   * List stored key metadata (never values).
   */
  list() {
    const db = getDb();
    return db.prepare(`
      SELECT id, environment, label, key_name, created_at, updated_at
      FROM keystore
      ORDER BY environment, key_name
    `).all();
  },

  /**
   * Remove credentials for an environment.
   */
  delete(environment) {
    const db = getDb();
    db.prepare(`DELETE FROM keystore WHERE environment = ?`).run(environment);
    logger.warn(`Keystore: deleted all keys for ${environment} environment`);
  },

  /**
   * Validate that stored credentials actually work by hitting Alpaca's account endpoint.
   */
  async validate(environment) {
    const creds = this.getCredentials(environment);
    if (!creds) return { valid: false, error: 'No credentials stored' };

    const baseUrl = environment === 'paper'
      ? 'https://paper-api.alpaca.markets'
      : 'https://api.alpaca.markets';

    try {
      const { default: fetch } = await import('node-fetch');
      const res = await fetch(`${baseUrl}/v2/account`, {
        headers: {
          'APCA-API-KEY-ID': creds.keyId,
          'APCA-API-SECRET-KEY': creds.secretKey,
        }
      });

      if (res.ok) {
        const account = await res.json();
        logger.info(`Keystore: validated ${environment} credentials — account ${account.id}`);
        return { valid: true, accountId: account.id, status: account.status };
      } else {
        const err = await res.json();
        return { valid: false, error: err.message || `HTTP ${res.status}` };
      }
    } catch (err) {
      return { valid: false, error: err.message };
    }
  }
};

export default keystore;
