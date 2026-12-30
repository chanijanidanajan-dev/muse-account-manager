'use strict';

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

let state = { settings: {}, accounts: [], proxies: [], skills: [], ui: {} };
let activeAccountId = '';
let splitAccountId = '';
let splitEnabled = false;
let sidebarVisible = true;
let currentPanel = '';
let skillSearch = '';
let toastTimer = null;

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('hidden'), 5200);
}

function accountById(id) {
  return state.accounts.find((account) => account.id === id);
}

function proxyById(id) {
  return state.proxies.find((proxy) => proxy.id === id);
}

function routeLabel(account) {
  if (account.routeType === 'proxy') {
    const proxy = proxyById(account.proxyId);
    return proxy ? `Proxy · ${proxy.name}` : 'Proxy · missing';
  }
  if (account.routeType === 'ssh') return `SSH/VPS · ${account.ssh?.host || ''}`;
  return 'Direct';
}

function syncLayout() {
  $('#sidebar').classList.toggle('hidden-sidebar', !sidebarVisible);
  $('#splitBtn').classList.toggle('active-toggle', splitEnabled);
  $('#splitBtn').textContent = splitEnabled ? 'Split on' : 'Split';
  const hasOpenTabs = state.accounts.some((account) => account.openInMain);
  $('#emptyState').classList.toggle('hidden', hasOpenTabs || Boolean(currentPanel));
  window.desk.setLayout({
    sidebarVisible,
    sidebarWidth: 292,
    topHeight: 54,
    split: splitEnabled,
    activeAccountId,
    splitAccountId,
    overlayOpen: Boolean(currentPanel) || !$('#modalBackdrop').classList.contains('hidden'),
  });
}

function renderAccounts() {
  const query = $('#accountSearch').value.trim().toLowerCase();
  const accounts = state.accounts.filter((account) => {
    return !query || `${account.name} ${routeLabel(account)}`.toLowerCase().includes(query);
  });
  $('#accountList').innerHTML = accounts.length ? accounts.map((account) => `
    <article class="account-card ${account.id === activeAccountId ? 'active' : ''} ${splitEnabled && account.id === splitAccountId ? 'split-target' : ''}" data-account-card="${account.id}">
      <div class="account-row">
        <div class="avatar" style="background:${escapeHtml(account.color)}">${escapeHtml(account.name.slice(0, 1).toUpperCase())}</div>
        <div style="min-width:0">
          <div class="account-name">${escapeHtml(account.name)}</div>
          <div class="account-meta">${escapeHtml(routeLabel(account))}${account.tunnelRunning ? ' · tunnel running' : ''}</div>
        </div>
        <span class="status-dot ${account.open ? 'open' : ''}" title="${account.open ? 'Open' : 'Closed'}"></span>
      </div>
      <div class="account-actions">
        <button class="mini-button" data-action="open" data-id="${account.id}">${account.openInMain ? 'Switch' : 'Open'}</button>
        <button class="mini-button" data-action="split" data-id="${account.id}">Split</button>
        <button class="mini-button" data-action="separate" data-id="${account.id}">Window</button>
        <button class="mini-button" data-action="edit" data-id="${account.id}">Edit</button>
      </div>
    </article>
  `).join('') : '<p class="muted" style="padding:4px">No accounts yet. Add your first Muse account.</p>';

  $$('[data-account-card]').forEach((card) => {
    card.addEventListener('dblclick', () => requestOpen(accountById(card.dataset.accountCard), 'tab'));
  });
  $$('#accountList [data-action]').forEach((button) => {
    button.addEventListener('click', async (event) => {
      event.stopPropagation();
      const account = accountById(button.dataset.id);
      if (!account) return;
      if (button.dataset.action === 'open') await requestOpen(account, 'tab');
      if (button.dataset.action === 'split') await requestOpen(account, 'split');
      if (button.dataset.action === 'separate') await requestOpen(account, 'separate');
      if (button.dataset.action === 'edit') openAccountForm(account);
    });
  });
}

function renderTabs() {
  const openAccounts = state.accounts.filter((account) => account.openInMain);
  $('#tabs').innerHTML = openAccounts.map((account) => `
    <button class="tab ${account.id === activeAccountId ? 'active' : ''}" data-tab="${account.id}" title="${escapeHtml(routeLabel(account))}">
      <span class="status-dot open"></span>
      <span>${escapeHtml(account.name)}${splitEnabled && account.id === splitAccountId ? ' · split' : ''}</span>
      <span class="tab-close" data-close-tab="${account.id}" title="Close tab">×</span>
    </button>
  `).join('');
  $$('[data-tab]').forEach((tab) => {
    tab.addEventListener('click', async (event) => {
      const closeId = event.target.dataset.closeTab;
      if (closeId) {
        event.stopPropagation();
        await run(() => window.desk.closeAccount(closeId));
        if (activeAccountId === closeId) activeAccountId = state.accounts.find((a) => a.openInMain && a.id !== closeId)?.id || '';
        if (splitAccountId === closeId) splitAccountId = '';
        renderAll();
        return;
      }
      activeAccountId = tab.dataset.tab;
      closePanel();
      renderAll();
    });
  });
}

function renderAll() {
  renderAccounts();
  renderTabs();
  syncLayout();
}

async function run(action, successMessage) {
  try {
    const result = await action();
    if (result && result.accounts) {
      state = result;
      renderAll();
    }
    if (successMessage) showToast(successMessage);
    return result;
  } catch (error) {
    showToast(error.message || String(error));
    throw error;
  }
}

function openModal(title, bodyHtml) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = bodyHtml;
  $('#modalBackdrop').classList.remove('hidden');
  syncLayout();
}

function closeModal() {
  $('#modalBackdrop').classList.add('hidden');
  $('#modalBody').innerHTML = '';
  syncLayout();
}

function confirmModal(title, message, confirmText = 'Confirm') {
  return new Promise((resolve) => {
    openModal(title, `
      <p class="muted" style="line-height:1.6">${escapeHtml(message)}</p>
      <div class="form-actions">
        <button class="button" id="confirmCancel">Cancel</button>
        <button class="button danger" id="confirmOk">${escapeHtml(confirmText)}</button>
      </div>
    `);
    $('#confirmCancel').onclick = () => { closeModal(); resolve(false); };
    $('#confirmOk').onclick = () => { closeModal(); resolve(true); };
  });
}

async function requestOpen(account, mode = 'tab') {
  if (!account) return false;
  if (mode === 'tab' && account.openInMain) {
    activeAccountId = account.id;
    closePanel();
    renderAll();
    return true;
  }
  if (mode === 'split' && account.openInMain) {
    if (!activeAccountId || activeAccountId === account.id) {
      showToast('Open a different account first, then choose this one for split view.');
      return false;
    }
    splitEnabled = true;
    splitAccountId = account.id;
    closePanel();
    renderAll();
    return true;
  }
  if (mode === 'separate' && account.openSeparate) {
    await run(() => window.desk.openSeparate(account.id, null));
    return true;
  }

  openModal(`Checking route for ${account.name}`, `
    <p class="muted">Starting the selected route and checking the outgoing IP, country, and timezone before Muse opens…</p>
  `);
  let routeInfo;
  try {
    routeInfo = await window.desk.prepareAccount(account.id);
  } catch (error) {
    openModal('Route check failed', `
      <div class="error-box">${escapeHtml(error.message || String(error))}</div>
      <div class="form-actions"><button class="button primary" id="routeErrorClose">Close</button></div>
    `);
    $('#routeErrorClose').onclick = closeModal;
    return false;
  }

  const proceed = async () => {
    closeModal();
    closePanel();
    if (mode === 'separate') {
      await run(() => window.desk.openSeparate(account.id, routeInfo), `${account.name} opened in its own window.`);
    } else {
      await run(() => window.desk.openAccount(account.id, routeInfo));
      if (mode === 'split') {
        if (activeAccountId && activeAccountId !== account.id) {
          splitEnabled = true;
          splitAccountId = account.id;
        } else {
          activeAccountId = account.id;
          showToast('Account opened. Choose another account’s Split button to place it beside this one.');
        }
      } else {
        activeAccountId = account.id;
      }
      renderAll();
    }
    return true;
  };

  if (!state.settings.confirmRoute) return proceed();

  return new Promise((resolve) => {
    const location = [routeInfo.city, routeInfo.region, routeInfo.country].filter(Boolean).join(', ');
    openModal(`Open ${account.name}?`, `
      <p class="muted">Confirm this account’s outgoing route before Muse loads.</p>
      <div class="route-summary">
        <div class="route-stat"><span>Route</span><strong>${escapeHtml(routeInfo.routeLabel || routeLabel(account))}</strong></div>
        <div class="route-stat"><span>Outgoing IP</span><strong class="mono">${escapeHtml(routeInfo.ip || 'Not detected')}</strong></div>
        <div class="route-stat"><span>Country</span><strong>${escapeHtml(location || routeInfo.country || 'Unknown')}${routeInfo.countryCode ? ` (${escapeHtml(routeInfo.countryCode)})` : ''}</strong></div>
        <div class="route-stat"><span>Timezone</span><strong>${escapeHtml(routeInfo.timezone || 'Unknown')}</strong></div>
      </div>
      ${routeInfo.isp ? `<p class="muted">Network: ${escapeHtml(routeInfo.isp)}${routeInfo.latencyMs ? ` · check took ${routeInfo.latencyMs} ms` : ''}</p>` : ''}
      ${routeInfo.ok ? '' : `<div class="notice">The IP check failed: ${escapeHtml(routeInfo.error || 'Unknown error')}<br>Opening anyway means the route could not be verified.</div>`}
      <div class="form-actions">
        <button class="button" id="routeCancel">Cancel</button>
        <button class="button primary" id="routeConfirm">${routeInfo.ok ? 'Confirm and open Muse' : 'Open anyway'}</button>
      </div>
    `);
    $('#routeCancel').onclick = () => { closeModal(); resolve(false); };
    $('#routeConfirm').onclick = async () => {
      try { resolve(await proceed()); } catch { resolve(false); }
    };
  });
}

function openPanel(panel) {
  currentPanel = panel;
  $('#panel').classList.remove('hidden');
  renderPanel();
  syncLayout();
}

function closePanel() {
  currentPanel = '';
  $('#panel').classList.add('hidden');
  syncLayout();
}

function renderPanel() {
  if (currentPanel === 'skills') renderSkillsPanel();
  else if (currentPanel === 'proxies') renderProxiesPanel();
  else if (currentPanel === 'settings') renderSettingsPanel();
}

function renderSkillsPanel() {
  $('#panelTitle').textContent = 'Skill library';
  $('#panelSubtitle').textContent = 'Save reusable prompts, search them, and send one into a chosen Muse account.';
  const query = skillSearch.trim().toLowerCase();
  const skills = state.skills.filter((skill) => !query || `${skill.title} ${skill.tags} ${skill.prompt}`.toLowerCase().includes(query));
  $('#panelBody').innerHTML = `
    <div class="toolbar">
      <input id="skillSearch" class="input" type="search" placeholder="Search title, tags, or prompt" value="${escapeHtml(skillSearch)}">
      <div class="spacer"></div>
      <button id="addSkillBtn" class="button primary">Add skill</button>
    </div>
    <div class="grid">
      ${skills.map((skill) => `
        <article class="card">
          <h3>${escapeHtml(skill.title)}</h3>
          <div>${String(skill.tags || '').split(',').map((tag) => tag.trim()).filter(Boolean).map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>
          <p>${escapeHtml(skill.prompt.slice(0, 260))}${skill.prompt.length > 260 ? '…' : ''}</p>
          <div class="card-actions">
            <button class="button primary" data-send-skill="${skill.id}">Send to account</button>
            <button class="button" data-edit-skill="${skill.id}">Edit</button>
            <button class="button danger" data-delete-skill="${skill.id}">Delete</button>
          </div>
        </article>
      `).join('') || '<p class="muted">No skills match your search.</p>'}
    </div>
  `;
  $('#skillSearch').addEventListener('input', (event) => {
    skillSearch = event.target.value;
    const cursor = event.target.selectionStart;
    renderSkillsPanel();
    const input = $('#skillSearch');
    input.focus();
    input.setSelectionRange(cursor, cursor);
  });
  $('#addSkillBtn').onclick = () => openSkillForm();
  $$('[data-edit-skill]').forEach((button) => {
    button.onclick = () => openSkillForm(state.skills.find((skill) => skill.id === button.dataset.editSkill));
  });
  $$('[data-delete-skill]').forEach((button) => {
    button.onclick = async () => {
      if (await confirmModal('Delete skill?', 'This removes the saved prompt from this computer.', 'Delete')) {
        await run(() => window.desk.deleteSkill(button.dataset.deleteSkill), 'Skill deleted.');
        renderPanel();
      }
    };
  });
  $$('[data-send-skill]').forEach((button) => {
    button.onclick = () => openSendSkill(button.dataset.sendSkill);
  });
}

function openSkillForm(skill = null) {
  openModal(skill ? 'Edit skill' : 'Add skill', `
    <form id="skillForm" class="form-grid">
      <div class="field full"><label>Title</label><input name="title" class="input" required maxlength="120" value="${escapeHtml(skill?.title || '')}"></div>
      <div class="field full"><label>Tags</label><input name="tags" class="input" placeholder="writing, research, business" value="${escapeHtml(skill?.tags || '')}"></div>
      <div class="field full"><label>Prompt</label><textarea name="prompt" class="input" required>${escapeHtml(skill?.prompt || '')}</textarea></div>
      <div class="form-actions" style="grid-column:1/-1">
        <button type="button" class="button" id="skillCancel">Cancel</button>
        <button class="button primary">Save skill</button>
      </div>
    </form>
  `);
  $('#skillCancel').onclick = closeModal;
  $('#skillForm').onsubmit = async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target));
    await run(() => window.desk.saveSkill({ id: skill?.id, ...data }), 'Skill saved.');
    closeModal();
    renderPanel();
  };
}

function openSendSkill(skillId) {
  const skill = state.skills.find((item) => item.id === skillId);
  if (!skill) return;
  if (!state.accounts.length) {
    showToast('Add a Muse account first.');
    return;
  }
  openModal(`Send “${skill.title}”`, `
    <form id="sendSkillForm" class="form-grid">
      <div class="field full">
        <label>Account</label>
        <select name="accountId" class="input">
          ${state.accounts.map((account) => `<option value="${account.id}" ${account.id === activeAccountId ? 'selected' : ''}>${escapeHtml(account.name)}${account.open ? ' · open' : ''}</option>`).join('')}
        </select>
        <small>If the account is closed, you will confirm its route and open it first.</small>
      </div>
      <label class="check-row" style="grid-column:1/-1">
        <input type="checkbox" name="autoSend" checked>
        <span><strong>Click Send automatically</strong><span>Turn this off to insert the prompt for review without sending.</span></span>
      </label>
      <div class="form-actions" style="grid-column:1/-1">
        <button type="button" class="button" id="sendSkillCancel">Cancel</button>
        <button class="button primary">Send prompt</button>
      </div>
    </form>
  `);
  $('#sendSkillCancel').onclick = closeModal;
  $('#sendSkillForm').onsubmit = async (event) => {
    event.preventDefault();
    const data = new FormData(event.target);
    const account = accountById(data.get('accountId'));
    const autoSend = data.get('autoSend') === 'on';
    closeModal();
    if (account && !account.open) {
      const opened = await requestOpen(account, 'tab');
      if (!opened) return;
    }
    try {
      const result = await window.desk.sendSkill(skillId, account.id, autoSend);
      showToast(result.reason || 'Prompt sent.');
      closePanel();
    } catch (error) {
      showToast(error.message || String(error));
    }
  };
}

function proxyTestHtml(proxy) {
  const test = proxy.lastTest;
  if (!test) return '<p class="muted">Not tested yet.</p>';
  if (!test.ok) return `<p class="bad">Last test failed: ${escapeHtml(test.error || 'Unknown error')}</p>`;
  return `<p class="good">Last test OK · <span class="mono">${escapeHtml(test.ip)}</span><br>${escapeHtml(test.country || '')} · ${escapeHtml(test.timezone || '')} · ${test.latencyMs} ms</p>`;
}

function renderProxiesPanel() {
  $('#panelTitle').textContent = 'Proxy pool';
  $('#panelSubtitle').textContent = 'Reusable HTTP, HTTPS, SOCKS4, and SOCKS5 routes. Passwords are encrypted with Windows secure storage.';
  $('#panelBody').innerHTML = `
    <div class="toolbar">
      <span class="muted">${state.proxies.length} saved ${state.proxies.length === 1 ? 'proxy' : 'proxies'}</span>
      <div class="spacer"></div>
      <button id="addProxyBtn" class="button primary">Add proxy</button>
    </div>
    <div class="grid">
      ${state.proxies.map((proxy) => `
        <article class="card">
          <h3>${escapeHtml(proxy.name)}</h3>
          <p class="mono">${escapeHtml(proxy.scheme)}://${escapeHtml(proxy.host)}:${proxy.port}</p>
          <p>${proxy.username ? `Username: ${escapeHtml(proxy.username)}` : 'No username'}${proxy.hasPassword ? ' · password saved' : ''}</p>
          ${proxyTestHtml(proxy)}
          <div class="card-actions">
            <button class="button" data-test-proxy="${proxy.id}">Test proxy</button>
            <button class="button" data-edit-proxy="${proxy.id}">Edit</button>
            <button class="button danger" data-delete-proxy="${proxy.id}">Delete</button>
          </div>
        </article>
      `).join('') || '<p class="muted">No proxies yet. Add one, test it, then assign it to an account.</p>'}
    </div>
  `;
  $('#addProxyBtn').onclick = () => openProxyForm();
  $$('[data-edit-proxy]').forEach((button) => {
    button.onclick = () => openProxyForm(proxyById(button.dataset.editProxy));
  });
  $$('[data-delete-proxy]').forEach((button) => {
    button.onclick = async () => {
      if (await confirmModal('Delete proxy?', 'Accounts using this proxy must be moved to another route first.', 'Delete')) {
        await run(() => window.desk.deleteProxy(button.dataset.deleteProxy), 'Proxy deleted.');
        renderPanel();
      }
    };
  });
  $$('[data-test-proxy]').forEach((button) => {
    button.onclick = async () => {
      button.disabled = true;
      button.textContent = 'Testing…';
      try {
        const result = await window.desk.testProxy({ id: button.dataset.testProxy });
        showToast(result.ok ? `Proxy OK: ${result.ip} · ${result.country} · ${result.timezone}` : `Proxy failed: ${result.error}`);
      } catch (error) {
        showToast(error.message || String(error));
      }
      renderPanel();
    };
  });
}

function openProxyForm(proxy = null) {
  openModal(proxy ? 'Edit proxy' : 'Add proxy', `
    <form id="proxyForm" class="form-grid">
      <div class="field full"><label>Name</label><input name="name" class="input" required value="${escapeHtml(proxy?.name || '')}" placeholder="Netherlands residential 1"></div>
      <div class="field"><label>Type</label>
        <select name="scheme" class="input">
          ${['http', 'https', 'socks5', 'socks4'].map((scheme) => `<option value="${scheme}" ${proxy?.scheme === scheme ? 'selected' : ''}>${scheme.toUpperCase()}</option>`).join('')}
        </select>
      </div>
      <div class="field"><label>Port</label><input name="port" class="input" type="number" min="1" max="65535" required value="${proxy?.port || ''}"></div>
      <div class="field full"><label>Host</label><input name="host" class="input" required value="${escapeHtml(proxy?.host || '')}" placeholder="proxy.example.com"></div>
      <div class="field"><label>Username</label><input name="username" class="input" autocomplete="off" value="${escapeHtml(proxy?.username || '')}"></div>
      <div class="field"><label>Password</label><input name="password" class="input" type="password" autocomplete="new-password" placeholder="${proxy?.hasPassword ? 'Leave blank to keep saved password' : ''}"></div>
      ${proxy?.hasPassword ? `<label class="check-row" style="grid-column:1/-1"><input type="checkbox" name="clearPassword"><span><strong>Remove saved password</strong></span></label>` : ''}
      <div id="proxyTestResult" style="grid-column:1/-1"></div>
      <div class="form-actions" style="grid-column:1/-1">
        <button type="button" class="button" id="proxyCancel">Cancel</button>
        <button type="button" class="button" id="proxyTestDraft">Test before saving</button>
        <button class="button primary">Save proxy</button>
      </div>
    </form>
  `);
  $('#proxyCancel').onclick = closeModal;
  $('#proxyTestDraft').onclick = async (event) => {
    const form = $('#proxyForm');
    const data = Object.fromEntries(new FormData(form));
    event.target.disabled = true;
    event.target.textContent = 'Testing…';
    try {
      const result = await window.desk.testProxy({ id: proxy?.id, ...data, port: Number(data.port) });
      $('#proxyTestResult').innerHTML = result.ok
        ? `<div class="notice" style="border-color:rgba(34,199,169,.5);background:rgba(34,199,169,.09);color:#b9fff2">OK · ${escapeHtml(result.ip)} · ${escapeHtml(result.country)} · ${escapeHtml(result.timezone)} · ${result.latencyMs} ms</div>`
        : `<div class="error-box">Test failed: ${escapeHtml(result.error)}</div>`;
    } catch (error) {
      $('#proxyTestResult').innerHTML = `<div class="error-box">${escapeHtml(error.message || String(error))}</div>`;
    } finally {
      event.target.disabled = false;
      event.target.textContent = 'Test before saving';
    }
  };
  $('#proxyForm').onsubmit = async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target));
    await run(() => window.desk.saveProxy({
      id: proxy?.id,
      ...data,
      port: Number(data.port),
      clearPassword: data.clearPassword === 'on',
    }), 'Proxy saved.');
    closeModal();
    if (currentPanel === 'proxies') renderPanel();
  };
}

function openAccountForm(account = null) {
  const ssh = account?.ssh || {};
  openModal(account ? `Edit ${account.name}` : 'Add Muse account', `
    <form id="accountForm" class="form-grid">
      <div class="field"><label>Account label</label><input name="name" class="input" required maxlength="80" value="${escapeHtml(account?.name || '')}" placeholder="Work, Client A, Personal"></div>
      <div class="field"><label>Colour</label><input name="color" class="input" type="color" value="${escapeHtml(account?.color || '#7c5cff')}"></div>
      <div class="field full"><label>Muse URL</label><input name="url" class="input" required value="${escapeHtml(account?.url || 'https://muse.ai')}"><small>Normally leave this as https://muse.ai. You will sign in inside this account’s isolated session.</small></div>
      <div class="field full"><label>Network route</label>
        <select name="routeType" id="routeType" class="input">
          <option value="direct" ${account?.routeType === 'direct' || !account ? 'selected' : ''}>Direct connection</option>
          <option value="proxy" ${account?.routeType === 'proxy' ? 'selected' : ''}>Proxy from pool</option>
          <option value="ssh" ${account?.routeType === 'ssh' ? 'selected' : ''}>SSH / VPS tunnel</option>
        </select>
      </div>
      <div class="field full" id="proxyFields">
        <label>Proxy</label>
        <select name="proxyId" class="input">
          ${state.proxies.map((proxy) => `<option value="${proxy.id}" ${account?.proxyId === proxy.id ? 'selected' : ''}>${escapeHtml(proxy.name)} · ${escapeHtml(proxy.scheme)}://${escapeHtml(proxy.host)}:${proxy.port}</option>`).join('')}
        </select>
        ${state.proxies.length ? '' : '<small>No proxies saved yet. Cancel, add one in Proxy pool, then return here.</small>'}
      </div>
      <div id="sshFields" style="display:contents">
        <div class="field"><label>SSH/VPS host</label><input name="sshHost" class="input" value="${escapeHtml(ssh.host || '')}" placeholder="203.0.113.10 or vps.example.com"></div>
        <div class="field"><label>SSH port</label><input name="sshPort" class="input" type="number" min="1" max="65535" value="${ssh.port || 22}"></div>
        <div class="field"><label>SSH username</label><input name="sshUsername" class="input" value="${escapeHtml(ssh.username || '')}" placeholder="ubuntu"></div>
        <div class="field"><label>Local tunnel port</label><input name="sshLocalPort" class="input" type="number" min="0" max="65535" value="${ssh.localPort || 0}"><small>0 = choose a free port automatically.</small></div>
        <div class="field full"><label>Private key file</label>
          <div style="display:flex;gap:8px"><input name="sshKeyPath" id="sshKeyPath" class="input" value="${escapeHtml(ssh.keyPath || '')}" placeholder="C:\\Users\\you\\.ssh\\id_ed25519"><button type="button" class="button" id="chooseKeyBtn">Choose</button></div>
          <small>Key/agent authentication only. The app runs Windows OpenSSH as a SOCKS tunnel: ssh -N -D 127.0.0.1:port user@vps.</small>
        </div>
      </div>
      <div class="field"><label>Browser timezone</label>
        <select name="timezoneMode" id="timezoneMode" class="input">
          <option value="route" ${account?.timezoneMode === 'route' || !account ? 'selected' : ''}>Match route IP</option>
          <option value="system" ${account?.timezoneMode === 'system' ? 'selected' : ''}>Use Windows timezone</option>
          <option value="custom" ${account?.timezoneMode === 'custom' ? 'selected' : ''}>Custom</option>
        </select>
      </div>
      <div class="field" id="customTimezoneField"><label>Custom timezone</label><input name="timezone" class="input" value="${escapeHtml(account?.timezone || '')}" placeholder="Asia/Jakarta"></div>
      <div class="form-actions" style="grid-column:1/-1">
        ${account ? '<button type="button" class="button danger" id="deleteAccountBtn">Delete</button><button type="button" class="button" id="clearSessionBtn">Clear login session</button>' : ''}
        <button type="button" class="button" id="accountCancel">Cancel</button>
        <button class="button primary">Save account</button>
      </div>
    </form>
  `);

  const updateRouteFields = () => {
    const route = $('#routeType').value;
    $('#proxyFields').style.display = route === 'proxy' ? '' : 'none';
    $$('#sshFields > .field').forEach((field) => { field.style.display = route === 'ssh' ? '' : 'none'; });
    $('#customTimezoneField').style.display = $('#timezoneMode').value === 'custom' ? '' : 'none';
  };
  $('#routeType').onchange = updateRouteFields;
  $('#timezoneMode').onchange = updateRouteFields;
  updateRouteFields();
  $('#chooseKeyBtn').onclick = async () => {
    const chosen = await window.desk.chooseSshKey();
    if (chosen) $('#sshKeyPath').value = chosen;
  };
  $('#accountCancel').onclick = closeModal;
  if (account) {
    $('#clearSessionBtn').onclick = async () => {
      if (await confirmModal('Clear login session?', `This signs ${account.name} out in this app and clears its cookies/storage. Other accounts are untouched.`, 'Clear session')) {
        await run(() => window.desk.clearAccountSession(account.id), 'Session cleared.');
      }
    };
    $('#deleteAccountBtn').onclick = async () => {
      if (await confirmModal('Delete account?', `Remove ${account.name} and clear its isolated login session from this app?`, 'Delete account')) {
        await run(() => window.desk.deleteAccount(account.id, true), 'Account deleted.');
      }
    };
  }
  $('#accountForm').onsubmit = async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target));
    const payload = {
      id: account?.id,
      name: data.name,
      color: data.color,
      url: data.url,
      routeType: data.routeType,
      proxyId: data.proxyId,
      timezoneMode: data.timezoneMode,
      timezone: data.timezone,
      ssh: {
        host: data.sshHost,
        port: Number(data.sshPort || 22),
        username: data.sshUsername,
        keyPath: data.sshKeyPath,
        localPort: Number(data.sshLocalPort || 0),
      },
    };
    await run(() => window.desk.saveAccount(payload), 'Account saved.');
    closeModal();
  };
}

function renderSettingsPanel() {
  const settings = state.settings;
  $('#panelTitle').textContent = 'Settings & backup';
  $('#panelSubtitle').textContent = 'Tray behaviour, Windows notifications, autostart, route checks, and encrypted local-data backup.';
  $('#panelBody').innerHTML = `
    <form id="settingsForm" class="settings-grid">
      <section class="card">
        <h3>App behaviour</h3>
        <label class="check-row"><input type="checkbox" name="closeToTray" ${settings.closeToTray ? 'checked' : ''}><span><strong>Keep running in tray</strong><span>Closing the main window hides it instead of quitting. Use tray → Quit to exit fully.</span></span></label>
        <label class="check-row"><input type="checkbox" name="notifications" ${settings.notifications ? 'checked' : ''}><span><strong>Windows notifications</strong><span>Notify for new Muse replies/activity in accounts that are not focused.</span></span></label>
        <label class="check-row"><input type="checkbox" name="confirmRoute" ${settings.confirmRoute ? 'checked' : ''}><span><strong>Confirm route before opening</strong><span>Show outgoing IP, country, and timezone before Muse loads.</span></span></label>
      </section>
      <section class="card">
        <h3>Windows startup</h3>
        <label class="check-row"><input type="checkbox" name="autostart" ${settings.autostart ? 'checked' : ''}><span><strong>Start with Windows</strong><span>${settings.packaged ? 'Registers this installed app at login.' : 'Available after building/installing the Windows app; disabled in development mode.'}</span></span></label>
        <label class="check-row"><input type="checkbox" name="startMinimized" ${settings.startMinimized ? 'checked' : ''}><span><strong>Start hidden in tray</strong><span>Used together with Start with Windows.</span></span></label>
      </section>
      <section class="card">
        <h3>Route check</h3>
        <div class="field"><label>IP lookup URL</label><input name="ipLookupUrl" class="input" value="${escapeHtml(settings.ipLookupUrl || 'https://ipwho.is/')}"><small>The request is sent through the account route. Default ipwho.is returns IP, country, and timezone as JSON.</small></div>
        <div class="card-actions"><button class="button primary">Save settings</button></div>
      </section>
      <section class="card">
        <h3>Encrypted backup</h3>
        <p>Back up accounts, proxies, skills, settings, and optionally each account’s Chromium session files. The file is encrypted with your password using scrypt + AES-256-GCM.</p>
        <div class="card-actions">
          <button type="button" class="button primary" id="exportBackupBtn">Export backup</button>
          <button type="button" class="button" id="restoreBackupBtn">Restore backup</button>
        </div>
        <p class="muted">Restore replaces local app data and restarts the app. Session restore works best on the same Windows user; otherwise accounts may need to sign in again.</p>
      </section>
    </form>
  `;
  $('#settingsForm').onsubmit = async (event) => {
    event.preventDefault();
    const data = new FormData(event.target);
    await run(() => window.desk.saveSettings({
      closeToTray: data.get('closeToTray') === 'on',
      notifications: data.get('notifications') === 'on',
      confirmRoute: data.get('confirmRoute') === 'on',
      autostart: data.get('autostart') === 'on',
      startMinimized: data.get('startMinimized') === 'on',
      ipLookupUrl: data.get('ipLookupUrl'),
    }), 'Settings saved.');
    renderPanel();
  };
  $('#exportBackupBtn').onclick = () => openBackupModal('export');
  $('#restoreBackupBtn').onclick = () => openBackupModal('restore');
}

function openBackupModal(mode) {
  const isExport = mode === 'export';
  openModal(isExport ? 'Export encrypted backup' : 'Restore encrypted backup', `
    <form id="backupForm" class="form-grid">
      <div class="field full"><label>Backup password</label><input name="password" class="input" type="password" required minlength="8" autocomplete="${isExport ? 'new-password' : 'current-password'}"><small>At least 8 characters. There is no password recovery.</small></div>
      ${isExport ? `<label class="check-row" style="grid-column:1/-1"><input type="checkbox" name="includeSessions" checked><span><strong>Include login sessions</strong><span>Includes account Chromium profile files, excluding caches. This can make the backup large.</span></span></label>` : '<div class="notice" style="grid-column:1/-1">Restore replaces current accounts, proxies, skills, settings, and included session files. The app will restart.</div>'}
      <div class="form-actions" style="grid-column:1/-1">
        <button type="button" class="button" id="backupCancel">Cancel</button>
        <button class="button primary">${isExport ? 'Choose file and export' : 'Choose backup and restore'}</button>
      </div>
    </form>
  `);
  $('#backupCancel').onclick = closeModal;
  $('#backupForm').onsubmit = async (event) => {
    event.preventDefault();
    const data = new FormData(event.target);
    const password = data.get('password');
    try {
      const result = isExport
        ? await window.desk.exportBackup(password, data.get('includeSessions') === 'on')
        : await window.desk.restoreBackup(password);
      if (result.canceled) return;
      closeModal();
      showToast(isExport
        ? `Backup saved: ${result.filePath} (${result.fileCount} session files, ${result.skippedCount} skipped).`
        : 'Backup restored. Restarting…');
    } catch (error) {
      showToast(error.message || String(error));
    }
  };
}

function bindEvents() {
  $('#accountSearch').addEventListener('input', renderAccounts);
  $('#addAccountBtn').onclick = () => openAccountForm();
  $('#emptyAddAccountBtn').onclick = () => openAccountForm();
  $('#emptyProxyBtn').onclick = () => openPanel('proxies');
  $('#emptySkillsBtn').onclick = () => openPanel('skills');
  $$('.sidebar-nav [data-panel]').forEach((button) => {
    button.onclick = () => openPanel(button.dataset.panel);
  });
  $('#closePanelBtn').onclick = () => { closePanel(); renderAll(); };
  $('#toggleSidebarBtn').onclick = () => { sidebarVisible = !sidebarVisible; renderAll(); };
  $('#splitBtn').onclick = async () => {
    if (splitEnabled) {
      splitEnabled = false;
      splitAccountId = '';
      renderAll();
      return;
    }
    const otherOpen = state.accounts.find((account) => account.openInMain && account.id !== activeAccountId);
    if (otherOpen) {
      splitEnabled = true;
      splitAccountId = otherOpen.id;
      renderAll();
      return;
    }
    const candidate = state.accounts.find((account) => account.id !== activeAccountId);
    if (!candidate) {
      showToast('Add or open a second account first.');
      return;
    }
    await requestOpen(candidate, 'split');
  };
  $('#separateBtn').onclick = async () => {
    const account = accountById(activeAccountId) || state.accounts[0];
    if (!account) { showToast('Add an account first.'); return; }
    await requestOpen(account, 'separate');
  };
  $('#reloadBtn').onclick = async () => {
    if (activeAccountId) await run(() => window.desk.reloadAccount(activeAccountId));
  };
  $('#modalCloseBtn').onclick = closeModal;
  $('#modalBackdrop').addEventListener('click', (event) => {
    if (event.target.id === 'modalBackdrop') closeModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (!$('#modalBackdrop').classList.contains('hidden')) closeModal();
      else if (currentPanel) { closePanel(); renderAll(); }
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b') {
      event.preventDefault();
      sidebarVisible = !sidebarVisible;
      renderAll();
    }
  });
}

async function init() {
  bindEvents();
  state = await window.desk.getState();
  activeAccountId = state.ui.activeAccountId || '';
  splitAccountId = state.ui.splitAccountId || '';
  splitEnabled = Boolean(state.ui.split);
  sidebarVisible = state.ui.sidebarVisible !== false;
  renderAll();

  window.desk.onStateChanged((nextState) => {
    state = nextState;
    if (!accountById(activeAccountId)?.openInMain) {
      activeAccountId = state.accounts.find((account) => account.openInMain)?.id || activeAccountId;
    }
    renderAll();
    const activeElement = document.activeElement;
    const editingPanel = currentPanel && activeElement && $('#panel').contains(activeElement)
      && ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeElement.tagName);
    if (currentPanel && !editingPanel) renderPanel();
  });
  window.desk.onNavigate(async (target) => {
    if (target?.panel === 'accounts' && target.accountId) {
      const account = accountById(target.accountId);
      if (account) await requestOpen(account, 'tab');
    } else if (target?.panel) {
      openPanel(target.panel);
    }
  });
  window.desk.onToast(showToast);
  window.desk.onShortcut(async (action) => {
    if (action === 'toggle-sidebar') {
      sidebarVisible = !sidebarVisible;
      renderAll();
      return;
    }
    const openAccounts = state.accounts.filter((account) => account.openInMain);
    if (!openAccounts.length) return;
    if (action.startsWith('account-')) {
      const account = openAccounts[Number(action.slice(-1)) - 1];
      if (account) {
        activeAccountId = account.id;
        closePanel();
        renderAll();
      }
      return;
    }
    const index = Math.max(0, openAccounts.findIndex((account) => account.id === activeAccountId));
    const nextIndex = action === 'previous-account'
      ? (index - 1 + openAccounts.length) % openAccounts.length
      : (index + 1) % openAccounts.length;
    activeAccountId = openAccounts[nextIndex].id;
    closePanel();
    renderAll();
  });
}

init().catch((error) => showToast(error.message || String(error)));
