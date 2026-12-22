const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { getDb } = require('../database/db');

const DATA_DIR = path.join(__dirname, '..', 'data');
const ENC_KEY_PATH = path.join(DATA_DIR, 'encryption.key');
const SESSION_KEY_PATH = path.join(DATA_DIR, 'session.key');

let cachedEncKey = null;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function getOrCreateKeyFile(filePath, byteLength = 32) {
  ensureDataDir();
  if (fs.existsSync(filePath)) {
    const hex = fs.readFileSync(filePath, 'utf8').trim();
    if (hex.length === byteLength * 2) {
      return Buffer.from(hex, 'hex');
    }
  }
  const key = crypto.randomBytes(byteLength);
  fs.writeFileSync(filePath, key.toString('hex'), { mode: 0o600 });
  return key;
}

function getEncryptionKey() {
  if (!cachedEncKey) {
    cachedEncKey = getOrCreateKeyFile(ENC_KEY_PATH, 32);
  }
  return cachedEncKey;
}

function getSessionSecret() {
  return getOrCreateKeyFile(SESSION_KEY_PATH, 32).toString('hex');
}

function encryptText(plaintext, key = getEncryptionKey()) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(String(plaintext), 'utf8'),
    cipher.final()
  ]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString('hex'),
    iv: iv.toString('hex'),
    authTag: authTag.toString('hex')
  };
}

function decryptText(ciphertextHex, ivHex, authTagHex, key = getEncryptionKey()) {
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivHex, 'hex')
  );
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(ciphertextHex, 'hex')),
    decipher.final()
  ]);
  return decrypted.toString('utf8');
}

function setSecret(key, plaintext) {
  const db = getDb();
  const { ciphertext, iv, authTag } = encryptText(plaintext);
  db.prepare(`
    INSERT INTO secrets (key, ciphertext, iv, auth_tag, updated_at)
    VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET
      ciphertext = excluded.ciphertext,
      iv = excluded.iv,
      auth_tag = excluded.auth_tag,
      updated_at = datetime('now')
  `).run(key, ciphertext, iv, authTag);
}

function getSecret(key) {
  const db = getDb();
  const row = db.prepare('SELECT ciphertext, iv, auth_tag FROM secrets WHERE key = ?').get(key);
  if (!row) return null;
  return decryptText(row.ciphertext, row.iv, row.auth_tag);
}

function hasSecret(key) {
  const db = getDb();
  const row = db.prepare('SELECT 1 AS ok FROM secrets WHERE key = ?').get(key);
  return Boolean(row);
}

function deleteSecret(key) {
  const db = getDb();
  db.prepare('DELETE FROM secrets WHERE key = ?').run(key);
}

module.exports = {
  getEncryptionKey,
  getSessionSecret,
  encryptText,
  decryptText,
  setSecret,
  getSecret,
  hasSecret,
  deleteSecret
};
