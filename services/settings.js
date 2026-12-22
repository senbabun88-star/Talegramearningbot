const fs = require('fs');
const path = require('path');
const { getDb } = require('../database/db');

const DEFAULTS_PATH = path.join(__dirname, '..', 'config', 'defaults.json');

function loadDefaults() {
  const raw = fs.readFileSync(DEFAULTS_PATH, 'utf8');
  return JSON.parse(raw);
}

function getSettings() {
  const defaults = loadDefaults();
  const db = getDb();
  const rows = db.prepare('SELECT key, value FROM settings').all();

  const merged = {
    ...defaults,
    texts: { ...defaults.texts }
  };

  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.value);
      if (row.key === 'texts' && parsed && typeof parsed === 'object') {
        merged.texts = { ...merged.texts, ...parsed };
      } else {
        merged[row.key] = parsed;
      }
    } catch (_) {
      merged[row.key] = row.value;
    }
  }

  return merged;
}

function updateSettings(updates) {
  const db = getDb();
  const current = getSettings();
  const allowedKeys = [
    'referral_reward_coins',
    'welcome_bonus_coins',
    'commission_percent',
    'coins_per_rupee',
    'min_withdrawal_coins',
    'max_withdrawal_coins',
    'require_channel_join',
    'channel_username',
    'channel_invite_link',
    'support_contact',
    'bot_mode',
    'webhook_url',
    'bot_username',
    'texts'
  ];

  const upsert = db.prepare(`
    INSERT INTO settings (key, value, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = datetime('now')
  `);

  const runTx = db.transaction(() => {
    for (const key of allowedKeys) {
      if (updates[key] === undefined) continue;
      if (key === 'texts' && typeof updates.texts === 'object' && updates.texts !== null) {
        const mergedTexts = { ...current.texts, ...updates.texts };
        upsert.run('texts', JSON.stringify(mergedTexts));
      } else {
        upsert.run(key, JSON.stringify(updates[key]));
      }
    }
  });

  runTx();
  return getSettings();
}

function renderText(template, vars = {}) {
  if (!template) return '';
  return String(template).replace(/\{(\w+)\}/g, (match, key) => {
    return vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : match;
  });
}

module.exports = {
  loadDefaults,
  getSettings,
  updateSettings,
  renderText
};
