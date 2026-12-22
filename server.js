const path = require('path');
const express = require('express');
const session = require('express-session');

const { initDb, closeDb } = require('./database/db');
const { getSessionSecret, hasSecret } = require('./services/secrets');
const { ensureInitialPassword } = require('./admin/auth');
const { createAdminRouter } = require('./admin/routes');
const { startBot, stopBot, getBotStatus, handleWebhookUpdate } = require('./bot');

async function bootstrap() {
  initDb();
  await ensureInitialPassword();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '15mb' }));

  app.use(
    session({
      secret: getSessionSecret(),
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 7 * 24 * 60 * 60 * 1000
      }
    })
  );

  app.get('/healthz', (req, res) => {
    res.json({
      ok: true,
      uptime: Math.floor(process.uptime()),
      bot: getBotStatus()
    });
  });

  app.post('/telegram/webhook', handleWebhookUpdate);
  app.use('/api', createAdminRouter());
  app.use(express.static(path.join(__dirname, 'public')));

  const port = Number(process.env.PORT || 3000);
  const server = app.listen(port, () => {
    console.log(`[server] Admin panel listening on http://localhost:${port}`);
  });

  if (hasSecret('bot_token')) {
    startBot().catch((err) => {
      console.error('[bot] Auto-start failed:', err.message);
    });
  }

  const shutdown = async () => {
    await stopBot();
    server.close(() => {
      closeDb();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap().catch((err) => {
  console.error('[fatal]', err);
  process.exit(1);
});
