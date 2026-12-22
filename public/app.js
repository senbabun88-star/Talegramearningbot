let csrfToken = '';
let currentTab = 'dashboard';
let userFilter = 'all';
let paymentStatusFilter = 'all';
let cachedSettings = null;

async function api(url, options = {}) {
  const opts = {
    headers: {
      'Content-Type': 'application/json',
      ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
      ...(options.headers || {})
    },
    ...options
  };
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !url.includes('/auth/')) {
      showLogin();
    }
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function showToast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.style.borderColor = isError ? '#ef4444' : '#22c55e';
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 3200);
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showLogin() {
  document.getElementById('login-view').classList.remove('hidden');
  document.getElementById('app-view').classList.add('hidden');
}

function showApp() {
  document.getElementById('login-view').classList.add('hidden');
  document.getElementById('app-view').classList.remove('hidden');
  switchTab(currentTab);
}

async function init() {
  const status = await api('/api/auth/status');
  csrfToken = status.csrfToken || '';
  if (status.authenticated) {
    showApp();
  } else {
    showLogin();
  }
}

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('login-error');
  errEl.classList.add('hidden');
  try {
    const password = document.getElementById('login-password').value;
    const res = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password })
    });
    csrfToken = res.csrfToken;
    document.getElementById('login-password').value = '';
    showApp();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

document.getElementById('logout-btn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' });
  showLogin();
});

// Sidebar & Navigation
const sidebar = document.getElementById('sidebar');
document.getElementById('open-sidebar').addEventListener('click', () => sidebar.classList.add('open'));
document.getElementById('close-sidebar').addEventListener('click', () => sidebar.classList.remove('open'));

document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => {
    sidebar.classList.remove('open');
    switchTab(btn.dataset.tab);
  });
});

function switchTab(tab) {
  currentTab = tab;
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('hidden', p.id !== `tab-${tab}`));
  const activeBtn = document.querySelector(`.nav-item[data-tab="${tab}"]`);
  document.getElementById('page-title').textContent = activeBtn ? activeBtn.textContent.replace(/^.\s*/, '') : tab;

  if (tab === 'dashboard') loadDashboard();
  if (tab === 'users') loadUsers();
  if (tab === 'payments') loadPayments();
  if (tab === 'referrals') loadReferrals();
  if (tab === 'settings') loadSettings();
  if (tab === 'texts') loadTexts();
  if (tab === 'backups') loadBackupsAndLogs();
}

function updateBotPill(bot) {
  const pill = document.getElementById('sidebar-bot-status');
  if (bot && bot.running) {
    pill.textContent = `Bot: Online (@${bot.username || 'bot'})`;
    pill.className = 'bot-pill online';
  } else {
    pill.textContent = 'Bot: Offline';
    pill.className = 'bot-pill offline';
  }
}

// Dashboard
async function loadDashboard() {
  const data = await api('/api/dashboard');
  updateBotPill(data.bot);

  document.getElementById('dashboard-kpis').innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Total Users</div><div class="kpi-value">${data.users.total}</div><div class="kpi-sub">${data.users.verified} verified</div></div>
    <div class="kpi-card"><div class="kpi-label">Referrals</div><div class="kpi-value">${data.users.referrals}</div><div class="kpi-sub">${data.users.suspicious} suspicious</div></div>
    <div class="kpi-card"><div class="kpi-label">Circulating Coins</div><div class="kpi-value">${data.coins.circulating}</div><div class="kpi-sub">₹${data.coins.circulating_rupees}</div></div>
    <div class="kpi-card"><div class="kpi-label">Pending Payouts</div><div class="kpi-value">${data.withdrawals.pending_count}</div><div class="kpi-sub">${data.withdrawals.pending_coins} coins</div></div>
    <div class="kpi-card"><div class="kpi-label">Total Paid</div><div class="kpi-value">₹${data.withdrawals.paid_rupees}</div><div class="kpi-sub">${data.withdrawals.paid_count} payouts</div></div>
  `;

  document.getElementById('dashboard-bot-info').innerHTML = `
    Mode: <strong>${esc(data.bot.mode)}</strong> ·
    Token: <strong>${data.has_bot_token ? 'Configured (encrypted)' : 'Not set'}</strong> ·
    Status: <strong>${data.bot.running ? 'Running' : 'Stopped'}</strong>
    ${data.bot.lastError ? `<div class="alert error">${esc(data.bot.lastError)}</div>` : ''}
  `;

  document.getElementById('dashboard-logs').innerHTML = data.recent_logs
    .map((l) => `<tr><td>${esc(l.created_at)}</td><td>${esc(l.actor)}</td><td>${esc(l.action)}</td><td>${esc(l.target_type || '')} ${esc(l.target_id || '')}</td><td>${esc(l.details || '')}</td></tr>`)
    .join('') || '<tr><td colspan="5" class="muted">No activity yet</td></tr>';
}

document.getElementById('btn-start-bot').addEventListener('click', async () => {
  try {
    const res = await api('/api/bot/start', { method: 'POST' });
    updateBotPill(res.bot_status);
    showToast('Bot started');
    loadDashboard();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById('btn-stop-bot').addEventListener('click', async () => {
  await api('/api/bot/stop', { method: 'POST' });
  showToast('Bot stopped');
  loadDashboard();
});

// Users
document.getElementById('user-search').addEventListener('input', () => loadUsers());
document.querySelectorAll('#user-filters .pill').forEach((p) => {
  p.addEventListener('click', () => {
    document.querySelectorAll('#user-filters .pill').forEach((x) => x.classList.remove('active'));
    p.classList.add('active');
    userFilter = p.dataset.filter;
    loadUsers();
  });
});

async function loadUsers() {
  const q = encodeURIComponent(document.getElementById('user-search').value.trim());
  const data = await api(`/api/users?q=${q}&filter=${userFilter}`);
  document.getElementById('users-tbody').innerHTML = data.users
    .map((u) => {
      const badges = [];
      if (u.is_blocked) badges.push('<span class="badge red">Blocked</span>');
      else if (u.channel_joined) badges.push('<span class="badge green">Verified</span>');
      else badges.push('<span class="badge">Unverified</span>');
      if (u.suspicious_flag) badges.push('<span class="badge yellow">Suspicious</span>');

      return `<tr>
        <td>#${u.id}</td>
        <td><strong>${esc(u.first_name || u.username || u.telegram_id)}</strong><br><span class="muted">${u.username ? '@' + esc(u.username) : esc(u.telegram_id)}</span></td>
        <td>${u.balance_coins}</td>
        <td>${u.referral_count}</td>
        <td>${esc(u.upi_id || '—')}</td>
        <td>${badges.join(' ')}</td>
        <td><button class="btn secondary sm" onclick="openUserModal(${u.id})">View</button></td>
      </tr>`;
    })
    .join('') || '<tr><td colspan="7" class="muted">No users found</td></tr>';
}

window.openUserModal = async function (userId) {
  const data = await api(`/api/users/${userId}`);
  const u = data.user;
  document.getElementById('modal-user-title').textContent = `User #${u.id} (${u.username ? '@' + u.username : u.telegram_id})`;

  document.getElementById('modal-user-body').innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card"><div class="kpi-label">Balance</div><div class="kpi-value">${data.stats.balance_coins}</div></div>
      <div class="kpi-card"><div class="kpi-label">Total Earned</div><div class="kpi-value">${data.stats.total_earned_coins}</div></div>
      <div class="kpi-card"><div class="kpi-label">Reserved</div><div class="kpi-value">${data.stats.reserved_coins}</div></div>
    </div>
    <p class="muted">Telegram ID: <code>${esc(u.telegram_id)}</code> · Referral Code: <code>${esc(u.referral_code)}</code> · UPI: <code>${esc(u.upi_id || 'Not set')}</code></p>
    <div class="btn-group" style="margin-bottom: 14px;">
      <button class="btn ${u.is_blocked ? 'success' : 'danger'} sm" onclick="toggleBlockUser(${u.id}, ${u.is_blocked ? 0 : 1})">
        ${u.is_blocked ? 'Unblock User' : 'Block User'}
      </button>
      ${u.suspicious_flag ? `<button class="btn secondary sm" onclick="clearSuspicious(${u.id})">Clear Suspicious Flag</button>` : ''}
    </div>

    <div class="card" style="background: var(--bg);">
      <h4>Edit Coins</h4>
      <div class="form-grid">
        <input id="adjust-coins-amt" type="number" step="0.01" placeholder="Amount (e.g. 50 or -25)" />
        <input id="adjust-coins-note" type="text" placeholder="Reason / note" />
        <button class="btn primary sm" onclick="adjustUserCoins(${u.id})">Apply Adjustment</button>
      </div>
    </div>

    <h4>Ledger History</h4>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Type</th><th>Amount</th><th>Balance After</th><th>Note</th><th>Date</th></tr></thead>
        <tbody>
          ${data.ledger.map((l) => `<tr><td>${esc(l.type)}</td><td>${l.amount_coins > 0 ? '+' : ''}${l.amount_coins}</td><td>${l.balance_after_coins}</td><td>${esc(l.note || '')}</td><td>${esc(l.created_at)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No entries</td></tr>'}
        </tbody>
      </table>
    </div>
  `;
  document.getElementById('user-modal').classList.remove('hidden');
};

function closeUserModal() {
  document.getElementById('user-modal').classList.add('hidden');
}
document.getElementById('close-user-modal').addEventListener('click', closeUserModal);
document.getElementById('close-user-modal-bg').addEventListener('click', closeUserModal);

window.toggleBlockUser = async function (userId, blocked) {
  await api(`/api/users/${userId}/block`, { method: 'POST', body: JSON.stringify({ blocked: Boolean(blocked) }) });
  showToast(blocked ? 'User blocked' : 'User unblocked');
  openUserModal(userId);
  loadUsers();
};

window.clearSuspicious = async function (userId) {
  await api(`/api/users/${userId}/clear-suspicious`, { method: 'POST' });
  showToast('Suspicious flag cleared');
  openUserModal(userId);
  loadUsers();
};

window.adjustUserCoins = async function (userId) {
  try {
    const amount_coins = Number(document.getElementById('adjust-coins-amt').value);
    const note = document.getElementById('adjust-coins-note').value.trim();
    await api(`/api/users/${userId}/coins`, {
      method: 'POST',
      body: JSON.stringify({ amount_coins, note })
    });
    showToast('Coins updated');
    openUserModal(userId);
    loadUsers();
  } catch (err) {
    showToast(err.message, true);
  }
};

// Payments
document.querySelectorAll('#payment-filters .pill').forEach((p) => {
  p.addEventListener('click', () => {
    document.querySelectorAll('#payment-filters .pill').forEach((x) => x.classList.remove('active'));
    p.classList.add('active');
    paymentStatusFilter = p.dataset.status;
    loadPayments();
  });
});

async function loadPayments() {
  const data = await api(`/api/payments?status=${paymentStatusFilter}`);
  document.getElementById('payments-tbody').innerHTML = data.payments
    .map((p) => {
      const badgeClass = p.status === 'paid' ? 'green' : p.status === 'rejected' || p.status === 'cancelled' ? 'red' : p.status === 'approved' ? 'blue' : 'yellow';
      const actions = [];
      if (p.status === 'pending') {
        actions.push(`<button class="btn secondary sm" onclick="updatePayment(${p.id}, 'approved')">Approve</button>`);
      }
      if (p.status === 'pending' || p.status === 'approved') {
        actions.push(`<button class="btn success sm" onclick="updatePayment(${p.id}, 'paid')">Mark Paid</button>`);
        actions.push(`<button class="btn danger sm" onclick="updatePayment(${p.id}, 'rejected')">Reject</button>`);
      }

      return `<tr>
        <td>#${p.id}</td>
        <td>${esc(p.first_name || p.username || p.telegram_id)}</td>
        <td>${p.amount_coins}</td>
        <td>₹${p.rupees}</td>
        <td><code>${esc(p.upi_id)}</code></td>
        <td><span class="badge ${badgeClass}">${esc(p.status)}</span></td>
        <td>${esc(p.created_at)}</td>
        <td><div class="btn-group">${actions.join('') || '<span class="muted">Final</span>'}</div></td>
      </tr>`;
    })
    .join('') || '<tr><td colspan="8" class="muted">No withdrawals found</td></tr>';
}

window.updatePayment = async function (id, status) {
  try {
    let admin_note = null;
    if (status === 'rejected') {
      admin_note = prompt('Optional rejection reason:') || null;
    }
    await api(`/api/payments/${id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status, admin_note })
    });
    showToast(`Withdrawal #${id} marked ${status}`);
    loadPayments();
  } catch (err) {
    showToast(err.message, true);
  }
};

// Referrals
async function loadReferrals() {
  const data = await api('/api/referrals');
  document.getElementById('top-referrers-tbody').innerHTML = data.topReferrers
    .map((r) => `<tr><td>${esc(r.first_name || r.username || r.telegram_id)}</td><td>${r.referral_count}</td><td>${r.rewarded_count}</td><td>${r.suspicious_flag ? '<span class="badge yellow">Suspicious</span>' : '—'}</td></tr>`)
    .join('') || '<tr><td colspan="4" class="muted">No referrals yet</td></tr>';

  document.getElementById('suspicious-tbody').innerHTML = data.suspiciousUsers
    .map((u) => `<tr><td>${esc(u.first_name || u.username || u.telegram_id)}</td><td>${esc(u.suspicious_reason || '')}</td><td>${u.is_blocked ? '<span class="badge red">Blocked</span>' : '<span class="badge yellow">Flagged</span>'}</td><td><button class="btn secondary sm" onclick="openUserModal(${u.id})">Inspect</button></td></tr>`)
    .join('') || '<tr><td colspan="4" class="muted">No suspicious activity</td></tr>';

  document.getElementById('edges-tbody').innerHTML = data.recentEdges
    .map((e) => `<tr><td>${esc(e.parent_name || e.parent_username || e.parent_tg)}</td><td>${esc(e.child_name || e.child_username || e.child_tg)}</td><td>${e.referral_rewarded ? '✅' : '⏳'}</td><td>${esc(e.created_at)}</td></tr>`)
    .join('') || '<tr><td colspan="4" class="muted">No referral edges yet</td></tr>';
}

// Settings
async function loadSettings() {
  const data = await api('/api/settings');
  cachedSettings = data.settings;
  updateBotPill(data.bot_status);

  const isRunning = Boolean(data.bot_status && data.bot_status.running);
  document.getElementById('token-badge').textContent = isRunning
    ? `Connected (@${data.bot_status.username || 'bot'})`
    : data.has_bot_token ? 'Token saved (offline)' : 'Not connected';
  document.getElementById('token-badge').className = `badge ${isRunning ? 'green' : 'yellow'}`;
  document.getElementById('bot-on-toggle').checked = isRunning;
  document.getElementById('bot-toggle-label').textContent = isRunning ? 'Bot is on' : 'Bot is off';
  document.getElementById('test-conn-result').textContent = '';

  document.getElementById('set-bot-token').value = '';
  document.getElementById('set-channel-username').value = cachedSettings.channel_username || '';
  document.getElementById('set-channel-link').value = cachedSettings.channel_invite_link || '';
  document.getElementById('set-support').value = cachedSettings.support_contact || '';
  document.getElementById('set-reward').value = cachedSettings.referral_reward_coins;
  document.getElementById('set-welcome-bonus').value = cachedSettings.welcome_bonus_coins ?? 25;
  document.getElementById('set-commission').value = cachedSettings.commission_percent;
  document.getElementById('set-rate').value = cachedSettings.coins_per_rupee;
  document.getElementById('set-min-withdraw').value = cachedSettings.min_withdrawal_coins;
  document.getElementById('set-max-withdraw').value = cachedSettings.max_withdrawal_coins;
  document.getElementById('set-require-join').checked = Boolean(cachedSettings.require_channel_join);
  document.getElementById('set-bot-mode').value = cachedSettings.bot_mode || 'polling';
  document.getElementById('set-webhook-url').value = cachedSettings.webhook_url || '';
}

async function saveSettings(startBotAfter) {
  const channelLink = document.getElementById('set-channel-link').value.trim();
  const channelOverride = document.getElementById('set-channel-username').value.trim();
  const settingsObj = {
    channel_invite_link: channelLink,
    support_contact: document.getElementById('set-support').value.trim(),
    referral_reward_coins: Number(document.getElementById('set-reward').value),
    welcome_bonus_coins: Number(document.getElementById('set-welcome-bonus').value),
    commission_percent: Number(document.getElementById('set-commission').value),
    coins_per_rupee: Number(document.getElementById('set-rate').value),
    min_withdrawal_coins: Number(document.getElementById('set-min-withdraw').value),
    max_withdrawal_coins: Number(document.getElementById('set-max-withdraw').value),
    require_channel_join: document.getElementById('set-require-join').checked,
    bot_mode: document.getElementById('set-bot-mode').value,
    webhook_url: document.getElementById('set-webhook-url').value.trim()
  };
  if (channelOverride && (!cachedSettings || channelOverride !== cachedSettings.channel_username)) {
    settingsObj.channel_username = channelOverride;
  }

  const payload = {
    bot_token: document.getElementById('set-bot-token').value.trim(),
    start_bot: startBotAfter,
    settings: settingsObj
  };

  try {
    const res = await api('/api/settings', { method: 'PUT', body: JSON.stringify(payload) });
    updateBotPill(res.bot_status);
    showToast(startBotAfter ? 'Settings saved & bot started' : 'Settings saved');
    loadSettings();
  } catch (err) {
    showToast(err.message, true);
  }
}

document.getElementById('settings-form').addEventListener('submit', (e) => {
  e.preventDefault();
  saveSettings(false);
});
document.getElementById('btn-save-start').addEventListener('click', () => saveSettings(true));

document.getElementById('btn-test-conn').addEventListener('click', async () => {
  const out = document.getElementById('test-conn-result');
  out.textContent = 'Testing connection...';
  try {
    const res = await api('/api/bot/test', {
      method: 'POST',
      body: JSON.stringify({
        bot_token: document.getElementById('set-bot-token').value.trim(),
        channel_link: document.getElementById('set-channel-link').value.trim()
      })
    });
    out.textContent = `✓ Connected as @${res.bot_username} · ${res.channel_status}`;
    out.style.color = '#22c55e';
  } catch (err) {
    out.textContent = `✗ ${err.message}`;
    out.style.color = '#ef4444';
  }
});

document.getElementById('bot-on-toggle').addEventListener('change', async (e) => {
  try {
    if (e.target.checked) {
      await api('/api/bot/start', { method: 'POST' });
      showToast('Bot started');
    } else {
      await api('/api/bot/stop', { method: 'POST' });
      showToast('Bot stopped');
    }
    loadSettings();
  } catch (err) {
    e.target.checked = !e.target.checked;
    showToast(err.message, true);
  }
});

document.getElementById('password-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({
        currentPassword: document.getElementById('pw-current').value,
        newPassword: document.getElementById('pw-new').value
      })
    });
    document.getElementById('pw-current').value = '';
    document.getElementById('pw-new').value = '';
    showToast('Admin password updated');
  } catch (err) {
    showToast(err.message, true);
  }
});

// Bot Texts
async function loadTexts() {
  const data = await api('/api/settings');
  const texts = data.settings.texts || {};
  const container = document.getElementById('texts-fields');
  container.innerHTML = Object.entries(texts)
    .map(([key, val]) => `
      <div class="field">
        <label>${esc(key)}</label>
        <textarea data-text-key="${esc(key)}">${esc(val)}</textarea>
      </div>
    `)
    .join('');
}

document.getElementById('texts-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const texts = {};
  document.querySelectorAll('#texts-fields textarea').forEach((el) => {
    texts[el.dataset.textKey] = el.value;
  });
  try {
    await api('/api/settings', { method: 'PUT', body: JSON.stringify({ settings: { texts } }) });
    showToast('Bot texts saved');
  } catch (err) {
    showToast(err.message, true);
  }
});

// Backups & Logs
async function loadBackupsAndLogs() {
  const [bData, lData] = await Promise.all([api('/api/backups'), api('/api/logs')]);
  document.getElementById('backups-tbody').innerHTML = bData.backups
    .map((b) => `<tr>
      <td><code>${esc(b.filename)}</code></td>
      <td>${(b.size / 1024).toFixed(1)} KB</td>
      <td>${esc(b.created_at.slice(0, 19).replace('T', ' '))}</td>
      <td><a class="btn secondary sm" href="/api/backups/${encodeURIComponent(b.filename)}" download>Download</a></td>
    </tr>`)
    .join('') || '<tr><td colspan="4" class="muted">No backups yet</td></tr>';

  document.getElementById('logs-tbody').innerHTML = lData.logs
    .map((l) => `<tr><td>${esc(l.created_at)}</td><td>${esc(l.actor)}</td><td>${esc(l.action)}</td><td>${esc(l.target_type || '')} ${esc(l.target_id || '')}</td><td>${esc(l.details || '')}</td><td>${esc(l.ip || '')}</td></tr>`)
    .join('') || '<tr><td colspan="6" class="muted">No logs yet</td></tr>';
}

document.getElementById('btn-create-backup').addEventListener('click', async () => {
  try {
    await api('/api/backups', { method: 'POST' });
    showToast('Backup created');
    loadBackupsAndLogs();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById('btn-restore-backup').addEventListener('click', async () => {
  const fileInput = document.getElementById('restore-file');
  const file = fileInput.files[0];
  if (!file) return showToast('Select a .db file first', true);
  if (!confirm('Restore database from this backup? Current data will be replaced.')) return;

  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const base64 = btoa(binary);

  try {
    await api('/api/backups/restore', { method: 'POST', body: JSON.stringify({ data: base64 }) });
    showToast('Database restored');
    loadBackupsAndLogs();
  } catch (err) {
    showToast(err.message, true);
  }
});

init();
