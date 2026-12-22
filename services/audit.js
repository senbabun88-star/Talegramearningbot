const { getDb } = require('../database/db');

function logAudit({ actor = 'system', action, targetType = null, targetId = null, details = null, ip = null }) {
  const db = getDb();
  const detailsStr = details && typeof details !== 'string' ? JSON.stringify(details) : details;
  db.prepare(`
    INSERT INTO audit_logs (actor, action, target_type, target_id, details, ip)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(actor, action, targetType, targetId !== null ? String(targetId) : null, detailsStr, ip);
}

function listAuditLogs({ limit = 50, offset = 0, action = null } = {}) {
  const db = getDb();
  if (action) {
    return db.prepare(`
      SELECT * FROM audit_logs
      WHERE action = ?
      ORDER BY id DESC
      LIMIT ? OFFSET ?
    `).all(action, limit, offset);
  }
  return db.prepare(`
    SELECT * FROM audit_logs
    ORDER BY id DESC
    LIMIT ? OFFSET ?
  `).all(limit, offset);
}

module.exports = {
  logAudit,
  listAuditLogs
};
