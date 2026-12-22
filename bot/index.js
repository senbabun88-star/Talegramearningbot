const { Telegraf } = require('telegraf');
const { getSecret } = require('../services/secrets');
const { getSettings, updateSettings } = require('../services/settings');
const { registerHandlers } = require('./handlers');

let botInstance = null;
let botStatus = {
  running: false,
  mode: 'polling',
  username: null,
  lastError: null
};

async function startBot() {
  const token = getSecret('bot_token');
  if (!token) {
    botStatus = {
      running: false,
      mode: getSettings().bot_mode || 'polling',
      username: null,
      lastError: 'Bot token not configured'
    };
    return botStatus;
  }

  await stopBot();

  const settings = getSettings();
  const bot = new Telegraf(token);
  registerHandlers(bot);

  bot.catch((err) => {
    console.error('[bot] Unhandled Telegraf error:', err);
    botStatus.lastError = err.message;
  });

  try {
    const me = await bot.telegram.getMe();
    if (me && me.username && me.username !== settings.bot_username) {
      updateSettings({ bot_username: me.username });
    }

    if (settings.bot_mode === 'webhook' && settings.webhook_url) {
      const hookUrl = `${settings.webhook_url.replace(/\/+$/, '')}/telegram/webhook`;
      await bot.telegram.setWebhook(hookUrl);
      botInstance = bot;
      botStatus = {
        running: true,
        mode: 'webhook',
        username: me.username,
        lastError: null
      };
    } else {
      await bot.telegram.deleteWebhook({ drop_pending_updates: false });
      // bot.launch() resolves only when stopped in some Telegraf versions, so don't await forever
      bot.launch().catch((err) => {
        console.error('[bot] Polling error:', err.message);
        botStatus.running = false;
        botStatus.lastError = err.message;
      });
      botInstance = bot;
      botStatus = {
        running: true,
        mode: 'polling',
        username: me.username,
        lastError: null
      };
    }
    return botStatus;
  } catch (err) {
    botStatus = {
      running: false,
      mode: settings.bot_mode || 'polling',
      username: null,
      lastError: err.message
    };
    throw err;
  }
}

async function stopBot() {
  if (botInstance) {
    try {
      botInstance.stop('ADMIN_STOP');
    } catch (_) {
      // ignore if not polling
    }
    botInstance = null;
  }
  botStatus.running = false;
}

function getBotStatus() {
  return { ...botStatus };
}

async function handleWebhookUpdate(req, res) {
  if (!botInstance) {
    return res.status(503).send('Bot not running');
  }
  try {
    await botInstance.handleUpdate(req.body, res);
    if (!res.headersSent) {
      res.status(200).send('OK');
    }
  } catch (err) {
    console.error('[bot] Webhook update error:', err.message);
    if (!res.headersSent) {
      res.status(500).send('Error');
    }
  }
}

module.exports = {
  startBot,
  stopBot,
  getBotStatus,
  handleWebhookUpdate
};
