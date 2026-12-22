const fs = require('fs');
const path = require('path');
const { getDb, getDbPath, closeDb, initDb } = require('../database/db');
const { logAudit } = require('./audit');

const BACKUPS_DIR = path.join(__dirname, '..', 'data', 'backups');
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'utf8');

function ensureBackupsDir() {
  if (!fs.existsSync(BACKUPS_DIR)) {
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  }
}

function createBackup(ip = null) {
  ensureBackupsDir();
  const db = getDb();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filename = `backup-${stamp}.db`;
  const destPath = path.join(BACKUPS_DIR, filename);

  // Use VACUUM INTO with single-quoted escaped path for atomic consistent snapshot
  const escaped = destPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}'`);

  logAudit({
    actor: 'admin',
    action: 'backup_created',
    targetType: 'backup',
    targetId: filename,
    ip
  });

  const stat = fs.statSync(destPath);
  return {
    filename,
    size: stat.size,
    created_at: stat.mtime.toISOString()
  };
}

function listBackups() {
  ensureBackupsDir();
  const files = fs.readdirSync(BACKUPS_DIR)
    .filter((f) => f.endsWith('.db'))
    .map((filename) => {
      const full = path.join(BACKUPS_DIR, filename);
      const stat = fs.statSync(full);
      return {
        filename,
        size: stat.size,
        created_at: stat.mtime.toISOString()
      };
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  return files;
}

function getBackupPath(filename) {
  if (!filename || typeof filename !== 'string') {
    throw new Error('Invalid backup filename');
  }
  const base = path.basename(filename);
  if (base !== filename || !base.endsWith('.db')) {
    throw new Error('Invalid backup filename');
  }
  const full = path.join(BACKUPS_DIR, base);
  if (!fs.existsSync(full)) {
    throw new Error('Backup file not found');
  }
  return full;
}

function restoreBackupBuffer(buffer, ip = null) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 100) {
    throw new Error('Invalid backup file');
  }
  if (!buffer.subarray(0, 16).equals(SQLITE_HEADER)) {
    throw new Error('Uploaded file is not a valid SQLite database');
  }

  ensureBackupsDir();
  const dbPath = getDbPath();

  // Save a pre-restore safety snapshot first
  try {
    createBackup(ip);
  } catch (_) {
    // ignore if current db is empty/corrupt
  }

  closeDb();
  try {
    // Remove WAL/SHM sidecar files if present before replacing main db
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(dbPath + suffix)) {
        fs.unlinkSync(dbPath + suffix);
      }
    }
    fs.writeFileSync(dbPath, buffer);
    initDb(dbPath);
    logAudit({
      actor: 'admin',
      action: 'backup_restored',
      targetType: 'database',
      targetId: 'bot.db',
      details: { bytes: buffer.length },
      ip
    });
  } catch (err) {
    // Attempt to re-open db
    initDb(dbPath);
    throw err;
  }
}

module.exports = {
  createBackup,
  listBackups,
  getBackupPath,
  restoreBackupBuffer
};
