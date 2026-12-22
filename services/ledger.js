const { getDb } = require('../database/db');
const { coinsToUnits, unitsToCoins } = require('./money');
const { logAudit } = require('./audit');

function getBalanceUnits(userId) {
  const db = getDb();
  const row = db.prepare(`
    SELECT COALESCE(SUM(amount_units), 0) AS balance_units
    FROM ledger
    WHERE user_id = ?
  `).get(userId);
  return Number(row ? row.balance_units : 0);
}

function getUserStats(userId) {
  const db = getDb();
  const balanceUnits = getBalanceUnits(userId);

  const earnedRow = db.prepare(`
    SELECT COALESCE(SUM(amount_units), 0) AS total_earned
    FROM ledger
    WHERE user_id = ?
      AND type IN ('referral_bonus', 'lifetime_commission', 'admin_adjustment')
      AND amount_units > 0
  `).get(userId);

  const reservedRow = db.prepare(`
    SELECT COALESCE(SUM(amount_units), 0) AS reserved_units
    FROM withdrawals
    WHERE user_id = ?
      AND status IN ('pending', 'approved')
  `).get(userId);

  return {
    balanceUnits,
    totalEarnedUnits: Number(earnedRow ? earnedRow.total_earned : 0),
    reservedUnits: Number(reservedRow ? reservedRow.reserved_units : 0)
  };
}

function addEntry({ userId, type, amountUnits, referenceType = null, referenceId = null, note = null }) {
  const db = getDb();
  if (!Number.isInteger(amountUnits) || amountUnits === 0) {
    throw new Error('Ledger amount_units must be a non-zero integer');
  }

  const execTx = db.transaction(() => {
    const current = getBalanceUnits(userId);
    const nextBalance = current + amountUnits;
    if (nextBalance < 0) {
      throw new Error('Insufficient coin balance');
    }

    const res = db.prepare(`
      INSERT INTO ledger (user_id, type, amount_units, balance_after_units, reference_type, reference_id, note)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      userId,
      type,
      amountUnits,
      nextBalance,
      referenceType,
      referenceId !== null ? String(referenceId) : null,
      note
    );

    return {
      id: Number(res.lastInsertRowid),
      user_id: userId,
      type,
      amount_units: amountUnits,
      balance_after_units: nextBalance
    };
  });

  return execTx();
}

function adminAdjustCoins({ userId, amountCoins, note = 'Admin adjustment', ip = null }) {
  const amountUnits = coinsToUnits(amountCoins);
  if (amountUnits === 0) {
    throw new Error('Adjustment amount cannot be zero');
  }

  const db = getDb();
  const execTx = db.transaction(() => {
    const user = db.prepare('SELECT id, telegram_id FROM users WHERE id = ?').get(userId);
    if (!user) {
      throw new Error('User not found');
    }
    const entry = addEntry({
      userId,
      type: 'admin_adjustment',
      amountUnits,
      referenceType: 'admin',
      referenceId: null,
      note
    });
    logAudit({
      actor: 'admin',
      action: 'admin_adjust_coins',
      targetType: 'user',
      targetId: userId,
      details: { amount_coins: unitsToCoins(amountUnits), note, balance_after: unitsToCoins(entry.balance_after_units) },
      ip
    });
    return entry;
  });

  return execTx();
}

function getLedgerHistory(userId, { limit = 50, offset = 0 } = {}) {
  const db = getDb();
  return db.prepare(`
    SELECT * FROM ledger
    WHERE user_id = ?
    ORDER BY id DESC
    LIMIT ? OFFSET ?
  `).all(userId, limit, offset);
}

module.exports = {
  getBalanceUnits,
  getUserStats,
  addEntry,
  adminAdjustCoins,
  getLedgerHistory
};
