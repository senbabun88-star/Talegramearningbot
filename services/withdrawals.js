const { getDb } = require('../database/db');
const { coinsToUnits, unitsToCoins, unitsToPaise, isValidUpi } = require('./money');
const { getSettings } = require('./settings');
const { addEntry, getBalanceUnits } = require('./ledger');
const { logAudit } = require('./audit');

const VALID_TRANSITIONS = {
  pending: ['approved', 'paid', 'rejected', 'cancelled'],
  approved: ['paid', 'rejected', 'cancelled'],
  paid: [],
  rejected: [],
  cancelled: []
};

function createWithdrawal({ userId, amountCoins, upiId }) {
  const db = getDb();
  const settings = getSettings();
  const cleanUpi = String(upiId || '').trim();

  if (!isValidUpi(cleanUpi)) {
    throw new Error('Invalid UPI ID format (expected name@bank)');
  }

  const amountUnits = coinsToUnits(amountCoins);
  const minUnits = coinsToUnits(settings.min_withdrawal_coins);
  const maxUnits = coinsToUnits(settings.max_withdrawal_coins);

  if (amountUnits <= 0) {
    throw new Error('Withdrawal amount must be positive');
  }
  if (amountUnits < minUnits) {
    throw new Error(`Minimum withdrawal is ${settings.min_withdrawal_coins} coins`);
  }
  if (amountUnits > maxUnits) {
    throw new Error(`Maximum withdrawal is ${settings.max_withdrawal_coins} coins`);
  }

  const rupeesPaise = unitsToPaise(amountUnits, settings.coins_per_rupee);

  const execTx = db.transaction(() => {
    const user = db.prepare('SELECT id, is_blocked FROM users WHERE id = ?').get(userId);
    if (!user) throw new Error('User not found');
    if (user.is_blocked) throw new Error('Account is blocked');

    const balanceUnits = getBalanceUnits(userId);
    if (balanceUnits < amountUnits) {
      throw new Error('Insufficient coin balance');
    }

    db.prepare(`
      UPDATE users SET upi_id = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(cleanUpi, userId);

    const res = db.prepare(`
      INSERT INTO withdrawals (user_id, amount_units, rupees_paise, upi_id, status)
      VALUES (?, ?, ?, ?, 'pending')
    `).run(userId, amountUnits, rupeesPaise, cleanUpi);

    const withdrawalId = Number(res.lastInsertRowid);

    addEntry({
      userId,
      type: 'withdrawal_reserve',
      amountUnits: -amountUnits,
      referenceType: 'withdrawal',
      referenceId: withdrawalId,
      note: `Reserved for withdrawal #${withdrawalId} (${cleanUpi})`
    });

    logAudit({
      actor: `user:${userId}`,
      action: 'withdrawal_requested',
      targetType: 'withdrawal',
      targetId: withdrawalId,
      details: { coins: unitsToCoins(amountUnits), rupees_paise: rupeesPaise, upi_id: cleanUpi }
    });

    return db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(withdrawalId);
  });

  return execTx();
}

function updateWithdrawalStatus({ withdrawalId, newStatus, adminNote = null, actor = 'admin', ip = null }) {
  const db = getDb();

  const execTx = db.transaction(() => {
    const w = db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(withdrawalId);
    if (!w) {
      throw new Error('Withdrawal not found');
    }

    const allowed = VALID_TRANSITIONS[w.status] || [];
    if (!allowed.includes(newStatus)) {
      throw new Error(`Cannot transition withdrawal from '${w.status}' to '${newStatus}'`);
    }

    const processedAt = ['paid', 'rejected', 'cancelled'].includes(newStatus)
      ? new Date().toISOString().replace('T', ' ').slice(0, 19)
      : w.processed_at;

    db.prepare(`
      UPDATE withdrawals
      SET status = ?,
          admin_note = COALESCE(?, admin_note),
          processed_at = ?,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(newStatus, adminNote, processedAt, withdrawalId);

    if (newStatus === 'rejected' || newStatus === 'cancelled') {
      addEntry({
        userId: w.user_id,
        type: 'withdrawal_refund',
        amountUnits: w.amount_units,
        referenceType: 'withdrawal',
        referenceId: withdrawalId,
        note: `Refund for ${newStatus} withdrawal #${withdrawalId}${adminNote ? `: ${adminNote}` : ''}`
      });
    }

    logAudit({
      actor,
      action: `withdrawal_${newStatus}`,
      targetType: 'withdrawal',
      targetId: withdrawalId,
      details: { from: w.status, to: newStatus, coins: unitsToCoins(w.amount_units), admin_note: adminNote },
      ip
    });

    return db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(withdrawalId);
  });

  return execTx();
}

function listWithdrawals({ status = null, limit = 50, offset = 0 } = {}) {
  const db = getDb();
  if (status && status !== 'all') {
    return db.prepare(`
      SELECT w.*, u.telegram_id, u.username, u.first_name
      FROM withdrawals w
      JOIN users u ON u.id = w.user_id
      WHERE w.status = ?
      ORDER BY w.id DESC
      LIMIT ? OFFSET ?
    `).all(status, limit, offset);
  }
  return db.prepare(`
    SELECT w.*, u.telegram_id, u.username, u.first_name
    FROM withdrawals w
    JOIN users u ON u.id = w.user_id
    ORDER BY w.id DESC
    LIMIT ? OFFSET ?
  `).all(limit, offset);
}

function getUserWithdrawals(userId, { limit = 10 } = {}) {
  const db = getDb();
  return db.prepare(`
    SELECT * FROM withdrawals
    WHERE user_id = ?
    ORDER BY id DESC
    LIMIT ?
  `).all(userId, limit);
}

module.exports = {
  createWithdrawal,
  updateWithdrawalStatus,
  listWithdrawals,
  getUserWithdrawals
};
