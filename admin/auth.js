const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { getDb } = require('../database/db');
const { logAudit } = require('../services/audit');

const INITIAL_PW_PATH = path.join(__dirname, '..', 'data', 'INITIAL_ADMIN_PASSWORD.txt');

async function ensureInitialPassword() {
  const db = getDb();
  const row = db.prepare('SELECT id FROM admin_auth WHERE id = 1').get();
  if (row) {
    return null;
  }

  const initialPassword = crypto.randomBytes(9).toString('base64url');
  const hash = await bcrypt.hash(initialPassword, 10);

  db.prepare(`
    INSERT INTO admin_auth (id, password_hash)
    VALUES (1, ?)
  `).run(hash);

  const dir = path.dirname(INITIAL_PW_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(INITIAL_PW_PATH, `${initialPassword}\n`, { mode: 0o600 });

  console.log('==================================================');
  console.log(' INITIAL ADMIN PASSWORD:', initialPassword);
  console.log(' Saved to:', INITIAL_PW_PATH);
  console.log(' Please log in and change it in Bot Settings.');
  console.log('==================================================');

  return initialPassword;
}

async function verifyAdminPassword(password) {
  if (!password || typeof password !== 'string') return false;
  const db = getDb();
  const row = db.prepare('SELECT password_hash FROM admin_auth WHERE id = 1').get();
  if (!row) return false;
  return bcrypt.compare(password, row.password_hash);
}

async function setAdminPassword(newPassword, ip = null) {
  if (!newPassword || typeof newPassword !== 'string' || newPassword.length < 6) {
    throw new Error('Password must be at least 6 characters long');
  }
  const db = getDb();
  const hash = await bcrypt.hash(newPassword, 10);

  db.prepare(`
    INSERT INTO admin_auth (id, password_hash, updated_at)
    VALUES (1, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      password_hash = excluded.password_hash,
      updated_at = datetime('now')
  `).run(hash);

  if (fs.existsSync(INITIAL_PW_PATH)) {
    try {
      fs.unlinkSync(INITIAL_PW_PATH);
    } catch (_) {
      // ignore
    }
  }

  logAudit({
    actor: 'admin',
    action: 'admin_password_changed',
    targetType: 'admin_auth',
    targetId: '1',
    ip
  });
}

function requireAuth(req, res, next) {
  if (req.session && req.session.authenticated === true) {
    return next();
  }
  return res.status(401).json({ error: 'Authentication required' });
}

module.exports = {
  ensureInitialPassword,
  verifyAdminPassword,
  setAdminPassword,
  requireAuth
};
