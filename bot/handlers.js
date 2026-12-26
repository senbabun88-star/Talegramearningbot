const { getDb } = require('../database/db');
const { getSettings, renderText } = require('../services/settings');
const { getUserStats } = require('../services/ledger');
const { createWithdrawal } = require('../services/withdrawals');
const {
  formatCoins,
  unitsToCoins,
  unitsToRupeesStr,
  coinsToUnits,
  buildConversionTable,
  maskUpi,
  isValidUpi
} = require('../services/money');
const { findOrCreateUser, grantReferralRewardIfEligible, getReferralCount } = require('./referral');
const {
  channelJoinKeyboard,
  mainMenuKeyboard,
  backToMenuKeyboard,
  withdrawAmountKeyboard,
  withdrawConfirmKeyboard
} = require('./keyboards');

// Per-user interactive state for withdrawal flow
const userStates = new Map();

function normalizeChannelId(channelUsername) {
  if (!channelUsername) return null;
  const trimmed = channelUsername.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('-100') || trimmed.startsWith('@')) return trimmed;
  if (trimmed.includes('t.me/')) {
    const slug = trimmed.split('t.me/')[1].split('/')[0].split('?')[0];
    if (!slug || slug.startsWith('+') || slug === 'joinchat') return null;
    return `@${slug}`;
  }
  return `@${trimmed}`;
}

async function checkMembership(ctx, user, settings) {
  if (!settings.require_channel_join) {
    if (!user.channel_joined) {
      getDb().prepare(`UPDATE users SET channel_joined = 1, updated_at = datetime('now') WHERE id = ?`).run(user.id);
    }
    const res = grantReferralRewardIfEligible(user.id);
    if (res.rewarded) notifyReferrer(ctx, res).catch(() => {});
    return true;
  }

  const chatId =
    normalizeChannelId(settings.channel_username) ||
    normalizeChannelId(settings.channel_invite_link);
  if (!chatId) {
    // Channel not configured yet -> allow access
    const res = grantReferralRewardIfEligible(user.id);
    if (res.rewarded) notifyReferrer(ctx, res).catch(() => {});
    return true;
  }

  try {
    const member = await ctx.telegram.getChatMember(chatId, Number(user.telegram_id));
    const joined =
      member &&
      (['member', 'administrator', 'creator'].includes(member.status) ||
        (member.status === 'restricted' && member.is_member !== false));

    getDb()
      .prepare(`UPDATE users SET channel_joined = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(joined ? 1 : 0, user.id);

    if (joined) {
      const res = grantReferralRewardIfEligible(user.id);
      if (res.rewarded) {
        notifyReferrer(ctx, res).catch(() => {});
      }
    }
    return joined;
  } catch (err) {
    console.error('[bot] getChatMember error:', err.message);
    return false;
  }
}

async function notifyReferrer(ctx, rewardResult) {
  if (!rewardResult || !rewardResult.rewarded) return;
  try {
    if (rewardResult.welcomeCoins > 0 && rewardResult.userTelegramId) {
      await ctx.telegram.sendMessage(
        rewardResult.userTelegramId,
        `🎁 Welcome! You received *${rewardResult.welcomeCoins} coins* bonus for joining the channel!`,
        { parse_mode: 'Markdown' }
      );
    }
    if (rewardResult.rewardCoins > 0) {
      await ctx.telegram.sendMessage(
        rewardResult.referrerTelegramId,
        `🎉 You earned *${rewardResult.rewardCoins} coins* for a new verified referral!`,
        { parse_mode: 'Markdown' }
      );
    }
    if (rewardResult.commissionInfo) {
      await ctx.telegram.sendMessage(
        rewardResult.commissionInfo.grandReferrerTelegramId,
        `💎 You earned *${rewardResult.commissionInfo.commissionCoins} coins* lifetime commission!`,
        { parse_mode: 'Markdown' }
      );
    }
  } catch (_) {
    // User may have blocked the bot
  }
}

async function replyOrEdit(ctx, text, extra) {
  if (ctx.callbackQuery) {
    try {
      return await ctx.editMessageText(text, extra);
    } catch (_) {
      return await ctx.reply(text, extra);
    }
  }
  return await ctx.reply(text, extra);
}

async function sendJoinGate(ctx, settings, isRecheck = false) {
  const link = settings.channel_invite_link || (settings.channel_username ? `https://t.me/${settings.channel_username.replace(/^@/, '')}` : '');
  const msg = isRecheck ? settings.texts.join_not_verified : settings.texts.join_channel;
  return replyOrEdit(ctx, msg, {
    parse_mode: 'Markdown',
    ...channelJoinKeyboard(link)
  });
}

async function sendMainMenu(ctx, user, settings, includeWelcome = false) {
  const name = user.first_name || user.username || 'there';
  const text = includeWelcome
    ? `${renderText(settings.texts.welcome, { name })}\n\n${settings.texts.main_menu}`
    : settings.texts.main_menu;

  return replyOrEdit(ctx, text, {
    parse_mode: 'Markdown',
    ...mainMenuKeyboard()
  });
}

function registerHandlers(bot) {
  // Middleware: load/create user & check block status
  bot.use(async (ctx, next) => {
    if (!ctx.from) return;
    const startPayload =
      ctx.message && ctx.message.text && ctx.message.text.startsWith('/start ')
        ? ctx.message.text.slice(7).trim()
        : null;

    const { user } = findOrCreateUser({
      telegramId: ctx.from.id,
      username: ctx.from.username || null,
      firstName: ctx.from.first_name || null,
      lastName: ctx.from.last_name || null,
      startPayload
    });

    ctx.state.dbUser = user;
    ctx.state.settings = getSettings();

    if (user.is_blocked) {
      const blockedMsg = renderText(ctx.state.settings.texts.blocked_user, {
        support: ctx.state.settings.support_contact || 'Admin'
      });
      await ctx.reply(blockedMsg);
      return;
    }

    return next();
  });

  bot.start(async (ctx) => {
    userStates.delete(ctx.state.dbUser.id);
    const { dbUser, settings } = ctx.state;
    const joined = await checkMembership(ctx, dbUser, settings);
    if (!joined) {
      return sendJoinGate(ctx, settings, false);
    }
    return sendMainMenu(ctx, dbUser, settings, true);
  });

  bot.action('recheck_join', async (ctx) => {
    await ctx.answerCbQuery();
    const { dbUser, settings } = ctx.state;
    const joined = await checkMembership(ctx, dbUser, settings);
    if (!joined) {
      return sendJoinGate(ctx, settings, true);
    }
    return sendMainMenu(ctx, dbUser, settings, true);
  });

  bot.action('menu_main', async (ctx) => {
    await ctx.answerCbQuery();
    userStates.delete(ctx.state.dbUser.id);
    const { dbUser, settings } = ctx.state;
    const joined = await checkMembership(ctx, dbUser, settings);
    if (!joined) return sendJoinGate(ctx, settings, false);
    return sendMainMenu(ctx, dbUser, settings, false);
  });

  bot.action('menu_refer', async (ctx) => {
    await ctx.answerCbQuery();
    const { dbUser, settings } = ctx.state;
    const joined = await checkMembership(ctx, dbUser, settings);
    if (!joined) return sendJoinGate(ctx, settings, false);

    const botUsername = settings.bot_username || (ctx.botInfo && ctx.botInfo.username) || 'your_bot';
    const link = `https://t.me/${botUsername}?start=${dbUser.referral_code}`;
    const count = getReferralCount(dbUser.id);

    const msg = renderText(settings.texts.refer_earn, {
      reward: settings.referral_reward_coins,
      commission: settings.commission_percent,
      link,
      count
    });

    return replyOrEdit(ctx, msg, {
      parse_mode: 'Markdown',
      disable_web_page_preview: true,
      ...backToMenuKeyboard()
    });
  });

  bot.action('menu_wallet', async (ctx) => {
    await ctx.answerCbQuery();
    const { dbUser, settings } = ctx.state;
    const joined = await checkMembership(ctx, dbUser, settings);
    if (!joined) return sendJoinGate(ctx, settings, false);

    const stats = getUserStats(dbUser.id);
    const msg = renderText(settings.texts.wallet, {
      balance: formatCoins(stats.balanceUnits),
      rupees: unitsToRupeesStr(stats.balanceUnits, settings.coins_per_rupee),
      reserved: formatCoins(stats.reservedUnits),
      earned: formatCoins(stats.totalEarnedUnits),
      upi: maskUpi(dbUser.upi_id),
      table: buildConversionTable(settings.coins_per_rupee)
    });

    return replyOrEdit(ctx, msg, {
      parse_mode: 'Markdown',
      ...backToMenuKeyboard()
    });
  });

  bot.action('menu_support', async (ctx) => {
    await ctx.answerCbQuery();
    const { dbUser, settings } = ctx.state;
    const joined = await checkMembership(ctx, dbUser, settings);
    if (!joined) return sendJoinGate(ctx, settings, false);

    const msg = renderText(settings.texts.help_support, {
      support: settings.support_contact || 'Not configured yet',
      rate: settings.coins_per_rupee
    });

    return replyOrEdit(ctx, msg, {
      parse_mode: 'Markdown',
      ...backToMenuKeyboard()
    });
  });

  bot.action('menu_withdraw', async (ctx) => {
    await ctx.answerCbQuery();
    const { dbUser, settings } = ctx.state;
    const joined = await checkMembership(ctx, dbUser, settings);
    if (!joined) return sendJoinGate(ctx, settings, false);

    const stats = getUserStats(dbUser.id);
    const balanceCoins = unitsToCoins(stats.balanceUnits);
    const minCoins = Number(settings.min_withdrawal_coins);

    if (balanceCoins < minCoins) {
      return replyOrEdit(
        ctx,
        `⚠️ Insufficient balance.\n\nAvailable: *${formatCoins(stats.balanceUnits)} coins*\nMinimum required: *${minCoins} coins*`,
        { parse_mode: 'Markdown', ...backToMenuKeyboard() }
      );
    }

    userStates.set(dbUser.id, { step: 'awaiting_amount' });
    const msg = renderText(settings.texts.withdraw_prompt, {
      balance: formatCoins(stats.balanceUnits),
      rupees: unitsToRupeesStr(stats.balanceUnits, settings.coins_per_rupee),
      min: minCoins,
      min_rupees: unitsToRupeesStr(coinsToUnits(minCoins), settings.coins_per_rupee)
    });

    return replyOrEdit(ctx, msg, {
      parse_mode: 'Markdown',
      ...withdrawAmountKeyboard(minCoins, balanceCoins)
    });
  });

  bot.action(/^withdraw_amt:(.+)$/, async (ctx) => {
    await ctx.answerCbQuery();
    const amountCoins = Number(ctx.match[1]);
    const { dbUser, settings } = ctx.state;
    return handleAmountSelected(ctx, dbUser, settings, amountCoins);
  });

  bot.action('withdraw_cancel', async (ctx) => {
    await ctx.answerCbQuery('Cancelled');
    userStates.delete(ctx.state.dbUser.id);
    return sendMainMenu(ctx, ctx.state.dbUser, ctx.state.settings, false);
  });

  bot.action('withdraw_confirm', async (ctx) => {
    await ctx.answerCbQuery();
    const { dbUser, settings } = ctx.state;
    const state = userStates.get(dbUser.id);
    if (!state || state.step !== 'awaiting_confirm') {
      return sendMainMenu(ctx, dbUser, settings, false);
    }
    userStates.delete(dbUser.id);

    try {
      const w = createWithdrawal({
        userId: dbUser.id,
        amountCoins: state.amountCoins,
        upiId: state.upiId
      });

      const msg = renderText(settings.texts.withdraw_success, {
        id: w.id,
        coins: formatCoins(w.amount_units),
        rupees: (w.rupees_paise / 100).toFixed(2),
        upi: w.upi_id
      });

      return replyOrEdit(ctx, msg, {
        parse_mode: 'Markdown',
        ...backToMenuKeyboard()
      });
    } catch (err) {
      return replyOrEdit(ctx, `❌ ${err.message}`, backToMenuKeyboard());
    }
  });

  bot.on('text', async (ctx) => {
    const { dbUser, settings } = ctx.state;
    const state = userStates.get(dbUser.id);
    if (!state) {
      const joined = await checkMembership(ctx, dbUser, settings);
      if (!joined) return sendJoinGate(ctx, settings, false);
      return sendMainMenu(ctx, dbUser, settings, false);
    }

    const text = ctx.message.text.trim();
    if (state.step === 'awaiting_amount') {
      const amountCoins = Number(text);
      return handleAmountSelected(ctx, dbUser, settings, amountCoins);
    }

    if (state.step === 'awaiting_upi') {
      if (!isValidUpi(text)) {
        return ctx.reply('❌ Invalid UPI ID format. Please send a valid UPI ID (e.g. `name@okaxis`):', {
          parse_mode: 'Markdown'
        });
      }
      userStates.set(dbUser.id, {
        step: 'awaiting_confirm',
        amountCoins: state.amountCoins,
        upiId: text
      });
      const rupees = unitsToRupeesStr(coinsToUnits(state.amountCoins), settings.coins_per_rupee);
      return ctx.reply(
        `🔎 *Confirm Withdrawal*\n\nAmount: *${state.amountCoins} coins* (₹${rupees})\nUPI ID: \`${text}\`\n\nProceed?`,
        { parse_mode: 'Markdown', ...withdrawConfirmKeyboard() }
      );
    }
  });
}

async function handleAmountSelected(ctx, dbUser, settings, amountCoins) {
  const stats = getUserStats(dbUser.id);
  const balanceCoins = unitsToCoins(stats.balanceUnits);
  const minCoins = Number(settings.min_withdrawal_coins);
  const maxCoins = Number(settings.max_withdrawal_coins);

  if (!Number.isFinite(amountCoins) || amountCoins < minCoins || amountCoins > maxCoins || amountCoins > balanceCoins) {
    return replyOrEdit(
      ctx,
      `❌ Please enter a valid amount between *${minCoins}* and *${Math.min(balanceCoins, maxCoins)}* coins.`,
      { parse_mode: 'Markdown', ...withdrawAmountKeyboard(minCoins, balanceCoins) }
    );
  }

  userStates.set(dbUser.id, {
    step: 'awaiting_upi',
    amountCoins
  });

  return replyOrEdit(ctx, settings.texts.withdraw_upi_prompt, {
    parse_mode: 'Markdown',
    ...backToMenuKeyboard()
  });
}

module.exports = {
  registerHandlers
};
