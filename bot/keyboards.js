const { Markup } = require('telegraf');

function channelJoinKeyboard(inviteLink) {
  const rows = [];
  if (inviteLink) {
    rows.push([Markup.button.url('📢 Join Channel', inviteLink)]);
  }
  rows.push([Markup.button.callback('🔄 Recheck', 'recheck_join')]);
  return Markup.inlineKeyboard(rows);
}

function mainMenuKeyboard() {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback('🎁 Refer & Earn', 'menu_refer'),
      Markup.button.callback('💰 Wallet', 'menu_wallet')
    ],
    [
      Markup.button.callback('💸 Payment Request', 'menu_withdraw'),
      Markup.button.callback('🆘 Help & Support', 'menu_support')
    ]
  ]);
}

function backToMenuKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('⬅️ Back to Menu', 'menu_main')]
  ]);
}

function withdrawAmountKeyboard(minCoins, balanceCoins) {
  const presets = [];
  const candidates = [minCoins, minCoins * 2, minCoins * 5];
  for (const val of candidates) {
    if (val > 0 && val <= balanceCoins && !presets.includes(val)) {
      presets.push(val);
    }
  }
  if (balanceCoins >= minCoins && !presets.includes(balanceCoins)) {
    presets.push(balanceCoins);
  }

  const rows = [];
  if (presets.length > 0) {
    rows.push(
      presets.slice(0, 3).map((amt) =>
        Markup.button.callback(`${amt} coins`, `withdraw_amt:${amt}`)
      )
    );
  }
  rows.push([Markup.button.callback('❌ Cancel', 'withdraw_cancel')]);
  return Markup.inlineKeyboard(rows);
}

function withdrawConfirmKeyboard() {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback('✅ Confirm', 'withdraw_confirm'),
      Markup.button.callback('❌ Cancel', 'withdraw_cancel')
    ]
  ]);
}

module.exports = {
  channelJoinKeyboard,
  mainMenuKeyboard,
  backToMenuKeyboard,
  withdrawAmountKeyboard,
  withdrawConfirmKeyboard
};
