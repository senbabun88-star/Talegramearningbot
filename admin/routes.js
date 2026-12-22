const express = require('express');
const { Telegraf } = require('telegraf');
const { getDb } = require('../database/db');
const { getSettings, updateSettings } = require('../services/settings');
const { setSecret, getSecret, hasSecret } = require('../services/secrets');
const { getUserStats, adminAdjustCoins, getLedgerHistory } = require('../services/ledger');
const { listWithdrawals, updateWithdrawalStatus, getUserWithdrawals } = require('../services/withdrawals');
const { createBackup, listBackups, getBackupPath, restoreBackupBuffer } = require('../services/backup');
const { listAuditLogs, logAudit } = require('../services/audit');
const { unitsToCoins, unitsToRupeesStr, paiseToRupeesStr } = require('../services/money');
const { startBot, stopBot, getBotStatus } = require('../bot');
const { verifyAdminPassword, setAdminPassword, requireAuth } = require('./auth');
const { ensureCsrfToken, csrfProtect } = require('./csrf');
const { createLoginRateLimiter } = require('./rateLimit');

function createAdminRouter() {
  const router = express.Router();
  const loginLimiter = createLoginRateLimiter();

  // Auth routes
  router.get('/auth/status', (req, res) => {
    const authenticated = Boolean(req.session && req.session.authenticated);
    const csrfToken = ensureCsrfToken(req);
    res.json({ authenticated, csrfToken });
  });

  router.post('/auth/login', loginLimiter, async (req, res) => {
    try {
      const { password } = req.body || {};
      const ok = await verifyAdminPassword(password);
      if (!ok) {
        if (req.recordLoginFailure) req.recordLoginFailure();
        logAudit({
          actor: 'anonymous',
          action: 'admin_login_failed',
          ip: req.ip
        });
        return res.status(401).json({ error: 'Invalid password' });
      }

      if (req.clearLoginFailures) req.clearLoginFailures();
      req.session.authenticated = true;
      const csrfToken = ensureCsrfToken(req);
      logAudit({
        actor: 'admin',
        action: 'admin_login_success',
        ip: req.ip
      });
      return res.json({ ok: true, csrfToken });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.post('/auth/logout', requireAuth, csrfProtect, (req, res) => {
    req.session.destroy(() => {
      res.json({ ok: true });
    });
  });

  router.post('/auth/change-password', requireAuth, csrfProtect, async (req, res) => {
    try {
      const { currentPassword, newPassword } = req.body || {};
      const ok = await verifyAdminPassword(currentPassword);
      if (!ok) {
        return res.status(400).json({ error: 'Current password is incorrect' });
      }
      await setAdminPassword(newPassword, req.ip);
      return res.json({ ok: true });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  // Protected routes below
  router.use(requireAuth);
  router.use(csrfProtect);

  // Dashboard
  router.get('/dashboard', (req, res) => {
    const db = getDb();
    const settings = getSettings();

    const userCounts = db.prepare(`
      SELECT
        COUNT(*) AS total_users,
        SUM(CASE WHEN channel_joined = 1 THEN 1 ELSE 0 END) AS verified_users,
        SUM(CASE WHEN is_blocked = 1 THEN 1 ELSE 0 END) AS blocked_users,
        SUM(CASE WHEN suspicious_flag = 1 THEN 1 ELSE 0 END) AS suspicious_users,
        SUM(CASE WHEN referred_by IS NOT NULL THEN 1 ELSE 0 END) AS total_referrals
      FROM users
    `).get();

    const ledgerSum = db.prepare(`
      SELECT COALESCE(SUM(amount_units), 0) AS circulating_units
      FROM ledger
    `).get();

    const withdrawalStats = db.prepare(`
      SELECT
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending_count,
        COALESCE(SUM(CASE WHEN status = 'pending' THEN amount_units ELSE 0 END), 0) AS pending_units,
        SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) AS paid_count,
        COALESCE(SUM(CASE WHEN status = 'paid' THEN rupees_paise ELSE 0 END), 0) AS paid_paise
      FROM withdrawals
    `).get();

    const recentLogs = listAuditLogs({ limit: 8 });

    res.json({
      users: {
        total: Number(userCounts.total_users || 0),
        verified: Number(userCounts.verified_users || 0),
        blocked: Number(userCounts.blocked_users || 0),
        suspicious: Number(userCounts.suspicious_users || 0),
        referrals: Number(userCounts.total_referrals || 0)
      },
      coins: {
        circulating: unitsToCoins(ledgerSum.circulating_units),
        circulating_rupees: unitsToRupeesStr(ledgerSum.circulating_units, settings.coins_per_rupee)
      },
      withdrawals: {
        pending_count: Number(withdrawalStats.pending_count || 0),
        pending_coins: unitsToCoins(withdrawalStats.pending_units),
        paid_count: Number(withdrawalStats.paid_count || 0),
        paid_rupees: paiseToRupeesStr(withdrawalStats.paid_paise)
      },
      bot: getBotStatus(),
      has_bot_token: hasSecret('bot_token'),
      recent_logs: recentLogs
    });
  });

  // Users
  router.get('/users', (req, res) => {
    const db = getDb();
    const q = (req.query.q || '').trim();
    const filter = req.query.filter || 'all';
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
    const offset = Math.max(0, Number(req.query.offset || 0));

    const where = [];
    const params = [];

    if (q) {
      where.push(`(u.telegram_id LIKE ? OR u.username LIKE ? OR u.first_name LIKE ? OR u.upi_id LIKE ?)`);
      const like = `%${q}%`;
      params.push(like, like, like, like);
    }
    if (filter === 'blocked') where.push('u.is_blocked = 1');
    if (filter === 'suspicious') where.push('u.suspicious_flag = 1');
    if (filter === 'verified') where.push('u.channel_joined = 1');

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = db.prepare(`
      SELECT
        u.*,
        COALESCE((SELECT SUM(l.amount_units) FROM ledger l WHERE l.user_id = u.id), 0) AS balance_units,
        (SELECT COUNT(*) FROM users r WHERE r.referred_by = u.id) AS referral_count
      FROM users u
      ${whereSql}
      ORDER BY u.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    res.json({
      users: rows.map((r) => ({
        ...r,
        balance_coins: unitsToCoins(r.balance_units)
      }))
    });
  });

  router.get('/users/:id', (req, res) => {
    const db = getDb();
    const userId = Number(req.params.id);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const stats = getUserStats(userId);
    const ledger = getLedgerHistory(userId, { limit: 30 }).map((l) => ({
      ...l,
      amount_coins: unitsToCoins(l.amount_units),
      balance_after_coins: unitsToCoins(l.balance_after_units)
    }));
    const withdrawals = getUserWithdrawals(userId, { limit: 20 }).map((w) => ({
      ...w,
      amount_coins: unitsToCoins(w.amount_units),
      rupees: paiseToRupeesStr(w.rupees_paise)
    }));
    const referrals = db.prepare(`
      SELECT id, telegram_id, username, first_name, channel_joined, referral_rewarded, suspicious_flag, created_at
      FROM users
      WHERE referred_by = ?
      ORDER BY id DESC
    `).all(userId);

    const referrer = user.referred_by
      ? db.prepare('SELECT id, telegram_id, username, first_name FROM users WHERE id = ?').get(user.referred_by)
      : null;

    res.json({
      user,
      stats: {
        balance_coins: unitsToCoins(stats.balanceUnits),
        total_earned_coins: unitsToCoins(stats.totalEarnedUnits),
        reserved_coins: unitsToCoins(stats.reservedUnits)
      },
      referrer,
      referrals,
      ledger,
      withdrawals
    });
  });

  router.post('/users/:id/block', (req, res) => {
    const db = getDb();
    const userId = Number(req.params.id);
    const { blocked } = req.body || {};
    const user = db.prepare('SELECT id, is_blocked FROM users WHERE id = ?').get(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const nextBlocked = blocked !== undefined ? (blocked ? 1 : 0) : (user.is_blocked ? 0 : 1);
    db.prepare(`UPDATE users SET is_blocked = ?, updated_at = datetime('now') WHERE id = ?`).run(nextBlocked, userId);

    logAudit({
      actor: 'admin',
      action: nextBlocked ? 'user_blocked' : 'user_unblocked',
      targetType: 'user',
      targetId: userId,
      ip: req.ip
    });

    res.json({ ok: true, is_blocked: nextBlocked });
  });

  router.post('/users/:id/coins', (req, res) => {
    try {
      const userId = Number(req.params.id);
      const { amount_coins, note } = req.body || {};
      const entry = adminAdjustCoins({
        userId,
        amountCoins: Number(amount_coins),
        note: note || 'Manual admin adjustment',
        ip: req.ip
      });
      res.json({
        ok: true,
        entry: {
          ...entry,
          amount_coins: unitsToCoins(entry.amount_units),
          balance_after_coins: unitsToCoins(entry.balance_after_units)
        }
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/users/:id/clear-suspicious', (req, res) => {
    const db = getDb();
    const userId = Number(req.params.id);
    db.prepare(`
      UPDATE users
      SET suspicious_flag = 0, suspicious_reason = NULL, updated_at = datetime('now')
      WHERE id = ?
    `).run(userId);
    logAudit({
      actor: 'admin',
      action: 'user_suspicious_cleared',
      targetType: 'user',
      targetId: userId,
      ip: req.ip
    });
    res.json({ ok: true });
  });

  // Referrals & suspicious detection
  router.get('/referrals', (req, res) => {
    const db = getDb();
    const topReferrers = db.prepare(`
      SELECT
        u.id, u.telegram_id, u.username, u.first_name, u.suspicious_flag, u.suspicious_reason,
        COUNT(r.id) AS referral_count,
        SUM(CASE WHEN r.referral_rewarded = 1 THEN 1 ELSE 0 END) AS rewarded_count
      FROM users u
      JOIN users r ON r.referred_by = u.id
      GROUP BY u.id
      ORDER BY referral_count DESC
      LIMIT 50
    `).all();

    const suspiciousUsers = db.prepare(`
      SELECT id, telegram_id, username, first_name, referred_by, suspicious_reason, is_blocked, created_at
      FROM users
      WHERE suspicious_flag = 1
      ORDER BY id DESC
      LIMIT 50
    `).all();

    const recentEdges = db.prepare(`
      SELECT
        r.id AS child_id, r.telegram_id AS child_tg, r.username AS child_username, r.first_name AS child_name,
        r.referral_rewarded, r.created_at,
        p.id AS parent_id, p.telegram_id AS parent_tg, p.username AS parent_username, p.first_name AS parent_name
      FROM users r
      JOIN users p ON p.id = r.referred_by
      ORDER BY r.id DESC
      LIMIT 50
    `).all();

    res.json({ topReferrers, suspiciousUsers, recentEdges });
  });

  // Payments / Withdrawals
  router.get('/payments', (req, res) => {
    const status = req.query.status || 'all';
    const rows = listWithdrawals({ status, limit: 100 });
    res.json({
      payments: rows.map((w) => ({
        ...w,
        amount_coins: unitsToCoins(w.amount_units),
        rupees: paiseToRupeesStr(w.rupees_paise)
      }))
    });
  });

  router.post('/payments/:id/status', (req, res) => {
    try {
      const withdrawalId = Number(req.params.id);
      const { status, admin_note } = req.body || {};
      const updated = updateWithdrawalStatus({
        withdrawalId,
        newStatus: status,
        adminNote: admin_note || null,
        ip: req.ip
      });
      res.json({
        ok: true,
        payment: {
          ...updated,
          amount_coins: unitsToCoins(updated.amount_units),
          rupees: paiseToRupeesStr(updated.rupees_paise)
        }
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Settings & Bot control
  router.get('/settings', (req, res) => {
    res.json({
      settings: getSettings(),
      has_bot_token: hasSecret('bot_token'),
      bot_status: getBotStatus()
    });
  });

  router.put('/settings', async (req, res) => {
    try {
      const { settings: incomingSettings, bot_token, start_bot } = req.body || {};
      if (incomingSettings && typeof incomingSettings === 'object') {
        const toSave = { ...incomingSettings };
        if (typeof toSave.channel_invite_link === 'string' && toSave.channel_username === undefined) {
          const link = toSave.channel_invite_link.trim();
          if (link.includes('t.me/')) {
            const slug = link.split('t.me/')[1].split('/')[0].split('?')[0];
            if (slug && !slug.startsWith('+') && slug !== 'joinchat') {
              toSave.channel_username = `@${slug}`;
            }
          } else if (link.startsWith('@') || link.startsWith('-100')) {
            toSave.channel_username = link;
          }
        }
        updateSettings(toSave);
      }
      if (typeof bot_token === 'string' && bot_token.trim().length > 0) {
        setSecret('bot_token', bot_token.trim());
        logAudit({
          actor: 'admin',
          action: 'bot_token_updated',
          ip: req.ip
        });
      }
      logAudit({
        actor: 'admin',
        action: 'settings_updated',
        ip: req.ip
      });

      let botStatus = getBotStatus();
      if (start_bot) {
        botStatus = await startBot();
      }

      res.json({
        ok: true,
        settings: getSettings(),
        has_bot_token: hasSecret('bot_token'),
        bot_status: botStatus
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/bot/start', async (req, res) => {
    try {
      const status = await startBot();
      res.json({ ok: true, bot_status: status });
    } catch (err) {
      res.status(400).json({ error: err.message, bot_status: getBotStatus() });
    }
  });

  router.post('/bot/stop', async (req, res) => {
    await stopBot();
    res.json({ ok: true, bot_status: getBotStatus() });
  });

  router.post('/bot/test', async (req, res) => {
    try {
      const token = (req.body && req.body.bot_token && req.body.bot_token.trim()) || getSecret('bot_token');
      if (!token) {
        return res.status(400).json({ error: 'Bot token is not configured' });
      }
      const settings = getSettings();
      const channelInput =
        (req.body && req.body.channel_link && req.body.channel_link.trim()) ||
        settings.channel_username ||
        settings.channel_invite_link;

      const tempBot = new Telegraf(token);
      const me = await tempBot.telegram.getMe();

      let channelStatus = 'No channel configured';
      if (channelInput) {
        let chatId = null;
        if (channelInput.startsWith('-100') || channelInput.startsWith('@')) {
          chatId = channelInput;
        } else if (channelInput.includes('t.me/')) {
          const slug = channelInput.split('t.me/')[1].split('/')[0].split('?')[0];
          if (slug && !slug.startsWith('+') && slug !== 'joinchat') {
            chatId = `@${slug}`;
          }
        }

        if (chatId) {
          try {
            const member = await tempBot.telegram.getChatMember(chatId, me.id);
            const isAdmin = ['administrator', 'creator'].includes(member.status);
            channelStatus = isAdmin
              ? `Channel ${chatId}: Bot is ${member.status} (OK)`
              : `Channel ${chatId}: Bot is ${member.status} — please make the bot an Administrator`;
          } catch (chErr) {
            channelStatus = `Channel ${chatId}: Check failed (${chErr.message})`;
          }
        } else {
          channelStatus = 'Private invite link detected — add numeric Channel ID (-100...) in Advanced settings for join checks';
        }
      }

      res.json({
        ok: true,
        bot_username: me.username,
        channel_status: channelStatus
      });
    } catch (err) {
      res.status(400).json({ error: `Connection failed: ${err.message}` });
    }
  });

  // Backups
  router.get('/backups', (req, res) => {
    res.json({ backups: listBackups() });
  });

  router.post('/backups', (req, res) => {
    try {
      const backup = createBackup(req.ip);
      res.json({ ok: true, backup });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/backups/:filename', (req, res) => {
    try {
      const filePath = getBackupPath(req.params.filename);
      res.download(filePath, req.params.filename);
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });

  router.post('/backups/restore', (req, res) => {
    try {
      const { data } = req.body || {};
      if (!data || typeof data !== 'string') {
        return res.status(400).json({ error: 'Missing base64 backup data' });
      }
      const buffer = Buffer.from(data, 'base64');
      restoreBackupBuffer(buffer, req.ip);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Audit logs
  router.get('/logs', (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100)));
    const offset = Math.max(0, Number(req.query.offset || 0));
    res.json({ logs: listAuditLogs({ limit, offset }) });
  });

  return router;
}

module.exports = {
  createAdminRouter
};
