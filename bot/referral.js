const crypto = require('crypto');
const { getDb } = require('../database/db');
const { coinsToUnits, unitsToCoins } = require('../services/money');
const { getSettings } = require('../services/settings');
const { addEntry } = require('../services/ledger');
const { logAudit } = require('../services/audit');

function generateReferralCode() {
  return crypto.randomBytes(4).toString('hex');
}

function findOrCreateUser({ telegramId, username = null, firstName = null, lastName = null, startPayload = null }) {
  const db = getDb();
  const tgId = String(telegramId);

  const existing = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(tgId);
  if (existing) {
    db.prepare(`
      UPDATE users
      SET username = ?, first_name = ?, last_name = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(username, firstName, lastName, existing.id);
    return { user: db.prepare('SELECT * FROM users WHERE id = ?').get(existing.id), isNew: false };
  }

  let referredBy = null;
  let suspiciousFlag = 0;
  let suspiciousReason = null;

  if (startPayload && typeof startPayload === 'string') {
    const cleanCode = startPayload.trim();
    const referrer = db.prepare('SELECT * FROM users WHERE referral_code = ?').get(cleanCode);
    if (referrer && referrer.telegram_id !== tgId) {
      referredBy = referrer.id;

      // Suspicious activity check: rapid referral burst (>= 5 referrals in last 10 minutes)
      const recentCountRow = db.prepare(`
        SELECT COUNT(*) AS cnt
        FROM users
        WHERE referred_by = ?
          AND created_at >= datetime('now', '-10 minutes')
      `).get(referrer.id);

      if (recentCountRow && Number(recentCountRow.cnt) >= 5) {
        suspiciousFlag = 1;
        suspiciousReason = 'Rapid referral burst (>=5 in 10m)';
        db.prepare(`
          UPDATE users
          SET suspicious_flag = 1,
              suspicious_reason = COALESCE(suspicious_reason, 'Rapid referral burst (>=5 in 10m)'),
              updated_at = datetime('now')
          WHERE id = ?
        `).run(referrer.id);
      }
    }
  }

  let code = generateReferralCode();
  while (db.prepare('SELECT 1 FROM users WHERE referral_code = ?').get(code)) {
    code = generateReferralCode();
  }

  const res = db.prepare(`
    INSERT INTO users (telegram_id, username, first_name, last_name, referred_by, referral_code, suspicious_flag, suspicious_reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(tgId, username, firstName, lastName, referredBy, code, suspiciousFlag, suspiciousReason);

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(res.lastInsertRowid));
  return { user, isNew: true };
}

function grantReferralRewardIfEligible(userId) {
  const db = getDb();
  const settings = getSettings();

  const execTx = db.transaction(() => {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user || user.is_blocked) {
      return { rewarded: false };
    }
    if (settings.require_channel_join && !user.channel_joined) {
      return { rewarded: false };
    }

    let welcomeCoins = 0;
    const welcomeUnits = coinsToUnits(settings.welcome_bonus_coins ?? 25);
    if (welcomeUnits > 0) {
      const alreadyWelcomed = db
        .prepare(`SELECT 1 FROM ledger WHERE user_id = ? AND reference_type = 'welcome' LIMIT 1`)
        .get(user.id);
      if (!alreadyWelcomed) {
        addEntry({
          userId: user.id,
          type: 'referral_bonus',
          amountUnits: welcomeUnits,
          referenceType: 'welcome',
          referenceId: user.referred_by || null,
          note: 'First join welcome bonus'
        });
        welcomeCoins = unitsToCoins(welcomeUnits);
        logAudit({
          actor: 'bot',
          action: 'welcome_bonus_granted',
          targetType: 'user',
          targetId: user.id,
          details: { coins: welcomeCoins }
        });
      }
    }

    let rewardCoins = 0;
    let referrerId = null;
    let referrerTelegramId = null;
    let commissionInfo = null;

    if (user.referred_by && !user.referral_rewarded) {
      const referrer = db.prepare('SELECT * FROM users WHERE id = ?').get(user.referred_by);
      const rewardUnits = coinsToUnits(settings.referral_reward_coins);
      if (referrer && !referrer.is_blocked && rewardUnits > 0) {
        addEntry({
          userId: referrer.id,
          type: 'referral_bonus',
          amountUnits: rewardUnits,
          referenceType: 'user',
          referenceId: user.id,
          note: `Referral reward for user ${user.telegram_id}`
        });

        db.prepare(`
          UPDATE users
          SET referral_rewarded = 1, updated_at = datetime('now')
          WHERE id = ?
        `).run(user.id);

        rewardCoins = unitsToCoins(rewardUnits);
        referrerId = referrer.id;
        referrerTelegramId = referrer.telegram_id;

        logAudit({
          actor: 'bot',
          action: 'referral_reward_granted',
          targetType: 'user',
          targetId: referrer.id,
          details: { referred_user_id: user.id, coins: rewardCoins }
        });

        const commissionPct = Number(settings.commission_percent || 0);
        if (referrer.referred_by && commissionPct > 0) {
          const grandReferrer = db.prepare('SELECT * FROM users WHERE id = ?').get(referrer.referred_by);
          if (grandReferrer && !grandReferrer.is_blocked) {
            const commissionUnits = Math.round(rewardUnits * (commissionPct / 100));
            if (commissionUnits > 0) {
              addEntry({
                userId: grandReferrer.id,
                type: 'lifetime_commission',
                amountUnits: commissionUnits,
                referenceType: 'user',
                referenceId: referrer.id,
                note: `${commissionPct}% lifetime commission from referral #${referrer.id}`
              });
              commissionInfo = {
                grandReferrerId: grandReferrer.id,
                grandReferrerTelegramId: grandReferrer.telegram_id,
                commissionCoins: unitsToCoins(commissionUnits)
              };
            }
          }
        }
      }
    }

    if (welcomeCoins <= 0 && rewardCoins <= 0) {
      return { rewarded: false };
    }

    return {
      rewarded: true,
      referrerId,
      referrerTelegramId,
      rewardCoins,
      welcomeCoins,
      userTelegramId: user.telegram_id,
      commissionInfo
    };
  });

  return execTx();
}

function getReferralCount(userId) {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE referred_by = ?').get(userId);
  return Number(row ? row.cnt : 0);
}

module.exports = {
  findOrCreateUser,
  grantReferralRewardIfEligible,
  getReferralCount
};
