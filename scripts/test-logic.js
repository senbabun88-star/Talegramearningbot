const assert = require('assert');
const { initDb, getDb, closeDb } = require('../database/db');
const {
  coinsToUnits,
  unitsToCoins,
  formatCoins,
  unitsToPaise,
  maskUpi,
  isValidUpi
} = require('../services/money');
const { encryptText, decryptText, setSecret, getSecret } = require('../services/secrets');
const { addEntry, getBalanceUnits, adminAdjustCoins } = require('../services/ledger');
const { createWithdrawal, updateWithdrawalStatus } = require('../services/withdrawals');
const { findOrCreateUser, grantReferralRewardIfEligible } = require('../bot/referral');
const { setAdminPassword, verifyAdminPassword } = require('../admin/auth');

async function runTests() {
  initDb(':memory:');
  const db = getDb();

  // 1. Money & UPI utilities
  assert.strictEqual(coinsToUnits(25), 250000);
  assert.strictEqual(coinsToUnits(2.5), 25000);
  assert.strictEqual(unitsToCoins(25000), 2.5);
  assert.strictEqual(formatCoins(25000), '2.5');
  assert.strictEqual(formatCoins(250000), '25');
  assert.strictEqual(unitsToPaise(coinsToUnits(500), 100), 500); // 500 coins = Rs 5.00 = 500 paise
  assert.strictEqual(maskUpi('rahul123@okaxis'), 'ra****@okaxis');
  assert.strictEqual(isValidUpi('rahul@okaxis'), true);
  assert.strictEqual(isValidUpi('invalid-upi'), false);
  console.log('✓ Money & UPI utilities');

  // 2. Secrets encryption
  const enc = encryptText('123456:TEST_TOKEN');
  const dec = decryptText(enc.ciphertext, enc.iv, enc.authTag);
  assert.strictEqual(dec, '123456:TEST_TOKEN');
  setSecret('bot_token', '999:SECRET');
  assert.strictEqual(getSecret('bot_token'), '999:SECRET');
  console.log('✓ Encrypted secrets (AES-256-GCM)');

  // 3. Immutable ledger & triggers
  const { user: uA } = findOrCreateUser({ telegramId: '1001', username: 'alice', firstName: 'Alice' });
  addEntry({ userId: uA.id, type: 'admin_adjustment', amountUnits: coinsToUnits(100), note: 'Seed' });
  assert.strictEqual(getBalanceUnits(uA.id), coinsToUnits(100));

  assert.throws(() => {
    addEntry({ userId: uA.id, type: 'admin_adjustment', amountUnits: coinsToUnits(-200), note: 'Overdraw' });
  }, /Insufficient coin balance/);

  assert.throws(() => {
    db.prepare('UPDATE ledger SET amount_units = 999 WHERE user_id = ?').run(uA.id);
  }, /immutable/);

  assert.throws(() => {
    db.prepare('DELETE FROM ledger WHERE user_id = ?').run(uA.id);
  }, /immutable/);
  console.log('✓ Immutable ledger & overdraw protection');

  // 4. Referral rewards & 10% lifetime commission
  const { user: uB } = findOrCreateUser({
    telegramId: '1002',
    username: 'bob',
    firstName: 'Bob',
    startPayload: uA.referral_code
  });
  // Channel not joined yet -> should not reward
  assert.strictEqual(grantReferralRewardIfEligible(uB.id).rewarded, false);

  // Mark B joined -> A gets 50 coins, B gets 25 coins welcome bonus
  db.prepare('UPDATE users SET channel_joined = 1 WHERE id = ?').run(uB.id);
  const resB = grantReferralRewardIfEligible(uB.id);
  assert.strictEqual(resB.rewarded, true);
  assert.strictEqual(resB.rewardCoins, 50);
  assert.strictEqual(resB.welcomeCoins, 25);
  assert.strictEqual(getBalanceUnits(uA.id), coinsToUnits(150));
  assert.strictEqual(getBalanceUnits(uB.id), coinsToUnits(25));

  // Idempotent: calling again does not double-reward
  assert.strictEqual(grantReferralRewardIfEligible(uB.id).rewarded, false);

  // B refers C -> C gets 25, B gets 50 (total 75), A gets 10% of 50 (5 coins, total 155)
  const { user: uC } = findOrCreateUser({
    telegramId: '1003',
    username: 'carol',
    firstName: 'Carol',
    startPayload: uB.referral_code
  });
  db.prepare('UPDATE users SET channel_joined = 1 WHERE id = ?').run(uC.id);
  const resC = grantReferralRewardIfEligible(uC.id);
  assert.strictEqual(resC.rewarded, true);
  assert.strictEqual(getBalanceUnits(uC.id), coinsToUnits(25));
  assert.strictEqual(getBalanceUnits(uB.id), coinsToUnits(75));
  assert.strictEqual(getBalanceUnits(uA.id), coinsToUnits(155));
  console.log('✓ Referral reward (50), welcome bonus (25) & 10% lifetime commission (5)');

  // 5. Withdrawal lifecycle (reserve, reject -> refund, paid -> terminal)
  adminAdjustCoins({ userId: uA.id, amountCoins: 500, note: 'Top up for withdrawal test' });
  const balBefore = getBalanceUnits(uA.id); // 627.5 coins
  const w1 = createWithdrawal({ userId: uA.id, amountCoins: 500, upiId: 'alice@upi' });
  assert.strictEqual(w1.status, 'pending');
  assert.strictEqual(getBalanceUnits(uA.id), balBefore - coinsToUnits(500));

  const w1Rejected = updateWithdrawalStatus({ withdrawalId: w1.id, newStatus: 'rejected', adminNote: 'Invalid UPI' });
  assert.strictEqual(w1Rejected.status, 'rejected');
  assert.strictEqual(getBalanceUnits(uA.id), balBefore); // refunded

  assert.throws(() => {
    updateWithdrawalStatus({ withdrawalId: w1.id, newStatus: 'paid' });
  }, /Cannot transition/);

  const w2 = createWithdrawal({ userId: uA.id, amountCoins: 500, upiId: 'alice@upi' });
  updateWithdrawalStatus({ withdrawalId: w2.id, newStatus: 'approved' });
  const w2Paid = updateWithdrawalStatus({ withdrawalId: w2.id, newStatus: 'paid' });
  assert.strictEqual(w2Paid.status, 'paid');
  assert.strictEqual(getBalanceUnits(uA.id), balBefore - coinsToUnits(500));
  console.log('✓ Withdrawal lifecycle & atomic reserve/refund');

  // 6. Admin password hashing & verification
  await setAdminPassword('StrongPass99!');
  assert.strictEqual(await verifyAdminPassword('StrongPass99!'), true);
  assert.strictEqual(await verifyAdminPassword('WrongPass'), false);
  console.log('✓ Admin bcrypt authentication');

  closeDb();
  console.log('\nAll logic tests passed!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
