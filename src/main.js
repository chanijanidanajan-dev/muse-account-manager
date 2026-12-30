'use strict';

const {
  app,
  BrowserWindow,
  WebContentsView,
  Tray,
  Menu,
  Notification,
  dialog,
  ipcMain,
  nativeImage,
  safeStorage,
  session,
  shell,
} = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const { encryptBackup, decryptBackup } = require('./lib/crypto-backup');
const {
  cleanString,
  normalizeProxy,
  buildProxyRules,
  normalizeSsh,
  parseIpLookup,
  routeSignature,
} = require('./lib/proxy');
const { buildPromptScript } = require('./lib/prompt-script');

const APP_NAME = 'Muse Account Manager';
const DEFAULT_MUSE_URL = 'https://muse.ai';
const DEFAULT_IP_LOOKUP_URL = 'https://ipwho.is/';
const MAX_BACKUP_BYTES = 250 * 1024 * 1024;
const SKIP_BACKUP_DIRS = new Set([
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnCache',
  'ShaderCache',
  'GrShaderCache',
  'Crashpad',
  'blob_storage',
]);

let mainWindow = null;
let tray = null;
let isQuitting = false;
let store = null;
let storePath = '';

const accountViews = new Map(); // accountId -> { view, routeInfo }
const separateWindows = new Map(); // accountId -> BrowserWindow
const webContentsAccount = new Map(); // webContents.id -> accountId
const sshTunnels = new Map(); // accountId -> { proc, localPort, signature, stderr }
const proxyCredentialsByEndpoint = new Map(); // host:port -> { username, password }
const configuredSessions = new Set();

let layout = {
  sidebarVisible: true,
  sidebarWidth: 292,
  topHeight: 54,
  split: false,
  activeAccountId: '',
  splitAccountId: '',
  overlayOpen: false,
};

function defaultStore() {
  return {
    version: 1,
    settings: {
      closeToTray: true,
      autostart: false,
      startMinimized: false,
      notifications: true,
      confirmRoute: true,
      ipLookupUrl: DEFAULT_IP_LOOKUP_URL,
    },
    accounts: [],
    proxies: [],
    skills: [
      {
        id: crypto.randomUUID(),
        title: 'Summarize this thread',
        tags: 'summary, recap',
        prompt: 'Summarize this conversation so far: decisions made, open questions, and the next three actions.',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: crypto.randomUUID(),
        title: 'Turn this into a checklist',
        tags: 'tasks, planning',
        prompt: 'Turn the plan above into a short checklist with owners and deadlines where they are known. Flag anything ambiguous.',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
    ui: {
      openAccountIds: [],
      activeAccountId: '',
      splitAccountId: '',
      split: false,
      sidebarVisible: true,
    },
  };
}

function loadStore() {
  storePath = path.join(app.getPath('userData'), 'muse-account-manager.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    const base = defaultStore();
    store = {
      ...base,
      ...parsed,
      settings: { ...base.settings, ...(parsed.settings || {}) },
      ui: { ...base.ui, ...(parsed.ui || {}) },
      accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
      proxies: Array.isArray(parsed.proxies) ? parsed.proxies : [],
      skills: Array.isArray(parsed.skills) ? parsed.skills : base.skills,
    };
  } catch {
    store = defaultStore();
    saveStore();
  }
  layout = {
    ...layout,
    sidebarVisible: store.ui.sidebarVisible !== false,
    split: Boolean(store.ui.split),
    activeAccountId: store.ui.activeAccountId || '',
    splitAccountId: store.ui.splitAccountId || '',
  };
}

function saveStore() {
  if (!storePath) return;
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  const tempPath = `${storePath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tempPath, storePath);
}

async function encryptSecret(plainText) {
  if (!plainText) return '';
  if (safeStorage.isAsyncEncryptionAvailable && await safeStorage.isAsyncEncryptionAvailable()) {
    const encrypted = await safeStorage.encryptStringAsync(plainText);
    return `safe:${encrypted.toString('base64')}`;
  }
  if (safeStorage.isEncryptionAvailable && safeStorage.isEncryptionAvailable()) {
    return `safe:${safeStorage.encryptString(plainText).toString('base64')}`;
  }
  throw new Error('Windows secure storage is not available, so the password was not saved.');
}

async function decryptSecret(value) {
  if (!value) return '';
  if (!String(value).startsWith('safe:')) return '';
  const encrypted = Buffer.from(String(value).slice(5), 'base64');
  if (safeStorage.decryptStringAsync) {
    const result = await safeStorage.decryptStringAsync(encrypted);
    return result.result || '';
  }
  return safeStorage.decryptString(encrypted);
}

function publicState() {
  return {
    settings: { ...store.settings, packaged: app.isPackaged },
    accounts: store.accounts.map((account) => ({
      ...account,
      ssh: { ...(account.ssh || {}) },
      open: accountViews.has(account.id) || separateWindows.has(account.id),
      openInMain: accountViews.has(account.id),
      openSeparate: separateWindows.has(account.id),
      routeInfo: accountViews.get(account.id)?.routeInfo || null,
      tunnelRunning: sshTunnels.has(account.id),
    })),
    proxies: store.proxies.map(({ passwordEnc, ...proxy }) => ({
      ...proxy,
      hasPassword: Boolean(passwordEnc),
    })),
    skills: store.skills.map((skill) => ({ ...skill })),
    ui: { ...store.ui },
  };
}

function broadcastState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('state:changed', publicState());
  }
  rebuildTrayMenu();
}

function toast(message) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('ui:toast', String(message));
  }
}

function getAccount(id) {
  const account = store.accounts.find((item) => item.id === id);
  if (!account) throw new Error('That account no longer exists.');
  return account;
}

function getProxy(id) {
  const proxy = store.proxies.find((item) => item.id === id);
  if (!proxy) throw new Error('The selected proxy no longer exists. Choose another route for this account.');
  return proxy;
}

function partitionFor(accountId) {
  return `persist:muse-account-${accountId}`;
}

function isAllowedMuseHost(hostname) {
  return hostname === 'muse.ai'
    || hostname.endsWith('.muse.ai')
    || hostname === 'meta.com'
    || hostname.endsWith('.meta.com')
    || hostname === 'facebook.com'
    || hostname.endsWith('.facebook.com')
    || hostname === 'instagram.com'
    || hostname.endsWith('.instagram.com');
}

function configureSession(ses) {
  if (configuredSessions.has(ses)) return;
  configuredSessions.add(ses);
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    let allowed = false;
    try {
      const url = new URL(details?.requestingUrl || webContents.getURL());
      allowed = isAllowedMuseHost(url.hostname)
        && ['notifications', 'media', 'clipboard-sanitized-write', 'fullscreen'].includes(permission);
    } catch {
      allowed = false;
    }
    callback(allowed);
  });
  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    try {
      const url = new URL(requestingOrigin || webContents.getURL());
      return isAllowedMuseHost(url.hostname)
        && ['notifications', 'media', 'clipboard-sanitized-write', 'fullscreen'].includes(permission);
    } catch {
      return false;
    }
  });
  ses.on('will-download', (_event, item) => {
    const downloads = app.getPath('downloads');
    item.setSavePath(path.join(downloads, item.getFilename()));
    item.once('done', (_doneEvent, state) => {
      if (state === 'completed') toast(`Downloaded ${item.getFilename()} to Downloads.`);
    });
  });
}

function accountSession(account) {
  const ses = session.fromPartition(partitionFor(account.id));
  configureSession(ses);
  return ses;
}

function registerProxyCredentials(proxy, password) {
  if (proxy.username || password) {
    proxyCredentialsByEndpoint.set(`${proxy.host}:${proxy.port}`, {
      username: proxy.username || '',
      password: password || '',
    });
  }
}

app.on('login', (event, _webContents, _request, authInfo, callback) => {
  if (!authInfo?.isProxy) return;
  const credentials = proxyCredentialsByEndpoint.get(`${authInfo.host}:${authInfo.port}`);
  if (!credentials) return;
  event.preventDefault();
  callback(credentials.username, credentials.password);
});

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

function waitForTcpPort(port, timeoutMs = 15000, proc = null) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (proc?.spawnError) {
        reject(new Error(`Could not start SSH: ${proc.spawnError.message}`));
        return;
      }
      if (proc && proc.exitCode !== null) {
        reject(new Error(`SSH exited before the tunnel opened (code ${proc.exitCode}).`));
        return;
      }
      const socket = net.connect({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() - started > timeoutMs) {
          reject(new Error('Timed out waiting for the SSH tunnel. Check the VPS host, username, key, and firewall.'));
        } else {
          setTimeout(attempt, 250);
        }
      });
    };
    attempt();
  });
}

async function ensureSshTunnel(account) {
  const ssh = normalizeSsh(account.ssh || {});
  const signature = routeSignature(account);
  const existing = sshTunnels.get(account.id);
  if (existing && existing.signature === signature && existing.proc.exitCode === null) {
    return existing;
  }
  if (existing) stopSshTunnel(account.id);

  const localPort = ssh.localPort || await findFreePort();
  const args = [
    '-N',
    '-D', `127.0.0.1:${localPort}`,
    '-p', String(ssh.port),
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=3',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'BatchMode=yes',
  ];
  if (ssh.keyPath) args.push('-i', ssh.keyPath);
  args.push(`${ssh.username}@${ssh.host}`);

  const sshExecutable = process.platform === 'win32' ? 'ssh.exe' : 'ssh';
  const proc = spawn(sshExecutable, args, { windowsHide: true });
  const tunnel = { proc, localPort, signature, stderr: '' };
  sshTunnels.set(account.id, tunnel);
  proc.stderr.on('data', (chunk) => {
    tunnel.stderr = `${tunnel.stderr}${chunk.toString()}`.slice(-4000);
  });
  proc.once('exit', () => {
    if (sshTunnels.get(account.id) === tunnel) sshTunnels.delete(account.id);
    broadcastState();
  });
  proc.once('error', (error) => {
    proc.spawnError = error;
    tunnel.stderr = `${tunnel.stderr}\n${error.message}`.slice(-4000);
  });

  try {
    await waitForTcpPort(localPort, 15000, proc);
  } catch (error) {
    const detail = tunnel.stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ');
    stopSshTunnel(account.id);
    throw new Error(detail ? `${error.message} ${detail}` : error.message);
  }
  return tunnel;
}

function stopSshTunnel(accountId) {
  const tunnel = sshTunnels.get(accountId);
  if (!tunnel) return;
  sshTunnels.delete(accountId);
  if (tunnel.proc.exitCode === null) tunnel.proc.kill();
}

async function applyRoute(account, ses) {
  let routeLabel = 'Direct connection';
  if (account.routeType === 'proxy') {
    const proxy = getProxy(account.proxyId);
    const password = await decryptSecret(proxy.passwordEnc);
    registerProxyCredentials(proxy, password);
    await ses.setProxy({
      mode: 'fixed_servers',
      proxyRules: buildProxyRules(proxy),
      proxyBypassRules: '<local>',
    });
    routeLabel = `${proxy.name} (${proxy.scheme}://${proxy.host}:${proxy.port})`;
  } else if (account.routeType === 'ssh') {
    const tunnel = await ensureSshTunnel(account);
    await ses.setProxy({
      mode: 'fixed_servers',
      proxyRules: `socks5://127.0.0.1:${tunnel.localPort}`,
      proxyBypassRules: '<local>',
    });
    routeLabel = `SSH/VPS tunnel via ${account.ssh.username}@${account.ssh.host}:${account.ssh.port || 22}`;
  } else {
    await ses.setProxy({ mode: 'direct' });
  }
  if (ses.closeAllConnections) {
    try { await ses.closeAllConnections(); } catch { /* no pooled connections */ }
  }
  return routeLabel;
}

async function lookupRoute(ses) {
  const lookupUrl = cleanString(store.settings.ipLookupUrl, 500) || DEFAULT_IP_LOOKUP_URL;
  const parsed = new URL(lookupUrl);
  if (parsed.protocol !== 'https:') throw new Error('The IP lookup URL in Settings must use HTTPS.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  const started = Date.now();
  try {
    const response = await ses.fetch(lookupUrl, {
      signal: controller.signal,
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`IP lookup returned HTTP ${response.status}.`);
    const data = await response.json();
    const info = parseIpLookup(data);
    if (!info.ip) throw new Error('IP lookup did not return an outgoing IP address.');
    return { ...info, latencyMs: Date.now() - started, checkedAt: new Date().toISOString() };
  } finally {
    clearTimeout(timer);
  }
}

async function prepareAccount(accountId) {
  const account = getAccount(accountId);
  const ses = accountSession(account);
  const routeLabel = await applyRoute(account, ses);
  try {
    const info = await lookupRoute(ses);
    return { ok: true, accountId, routeLabel, ...info };
  } catch (error) {
    return {
      ok: false,
      accountId,
      routeLabel,
      ip: '',
      country: '',
      countryCode: '',
      timezone: '',
      checkedAt: new Date().toISOString(),
      error: error.message || String(error),
    };
  }
}

async function testProxy(input) {
  let proxy;
  let password = '';
  if (input?.id && !input.host) {
    proxy = getProxy(input.id);
    password = await decryptSecret(proxy.passwordEnc);
  } else {
    proxy = normalizeProxy(input || {});
    password = proxy.password;
    if (!password && proxy.id) {
      const existing = store.proxies.find((item) => item.id === proxy.id);
      if (existing) password = await decryptSecret(existing.passwordEnc);
    }
  }
  registerProxyCredentials(proxy, password);
  const ses = session.fromPartition(`proxy-test-${crypto.randomUUID()}`);
  configureSession(ses);
  await ses.setProxy({
    mode: 'fixed_servers',
    proxyRules: buildProxyRules(proxy),
    proxyBypassRules: '<local>',
  });
  const started = Date.now();
  try {
    const info = await lookupRoute(ses);
    const result = {
      ok: true,
      ...info,
      latencyMs: Date.now() - started,
      testedAt: new Date().toISOString(),
    };
    const saved = store.proxies.find((item) => item.id === proxy.id);
    if (saved) {
      saved.lastTest = result;
      saveStore();
      broadcastState();
    }
    return result;
  } catch (error) {
    const result = {
      ok: false,
      error: error.message || String(error),
      latencyMs: Date.now() - started,
      testedAt: new Date().toISOString(),
    };
    const saved = store.proxies.find((item) => item.id === proxy.id);
    if (saved) {
      saved.lastTest = result;
      saveStore();
      broadcastState();
    }
    return result;
  } finally {
    try { await ses.closeAllConnections(); } catch { /* ignore */ }
    try { await ses.clearStorageData(); } catch { /* ignore */ }
  }
}

function attachShortcuts(webContents) {
  webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = String(input.key || '').toLowerCase();
    let action = '';
    if ((input.control || input.meta) && key === 'b') action = 'toggle-sidebar';
    else if ((input.control || input.meta) && key === 'tab') action = input.shift ? 'previous-account' : 'next-account';
    else if ((input.control || input.meta) && /^[1-9]$/.test(key)) action = `account-${key}`;
    if (action && mainWindow && !mainWindow.isDestroyed()) {
      event.preventDefault();
      mainWindow.webContents.send('ui:shortcut', action);
    }
  });
}

function registerWebContents(webContents, account) {
  webContentsAccount.set(webContents.id, account.id);
  attachShortcuts(webContents);
  webContents.setWindowOpenHandler(({ url }) => {
    let parsed;
    try { parsed = new URL(url); } catch { return { action: 'deny' }; }
    if (parsed.protocol === 'https:' && isAllowedMuseHost(parsed.hostname)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1100,
          height: 800,
          autoHideMenuBar: true,
          webPreferences: {
            partition: partitionFor(account.id),
            preload: path.join(__dirname, 'account-preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  webContents.on('did-create-window', (childWindow) => {
    registerWebContents(childWindow.webContents, account);
  });
  webContents.on('will-navigate', (event, url) => {
    try {
      const parsed = new URL(url);
      if (!['https:', 'http:', 'about:'].includes(parsed.protocol)) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });
  webContents.once('destroyed', () => webContentsAccount.delete(webContents.id));
}

async function applyTimezone(webContents, account, routeInfo) {
  let timezone = '';
  if (account.timezoneMode === 'custom') timezone = cleanString(account.timezone, 100);
  else if (account.timezoneMode === 'route') timezone = cleanString(routeInfo?.timezone, 100);
  if (!timezone) return;
  try {
    if (!webContents.debugger.isAttached()) webContents.debugger.attach('1.3');
    await webContents.debugger.sendCommand('Emulation.setTimezoneOverride', { timezoneId: timezone });
  } catch {
    // Timezone override is best-effort; the confirmation screen still shows
    // the route timezone even if Chromium rejects the override.
  }
}

async function openAccountView(accountId, routeInfo) {
  const account = getAccount(accountId);
  const existing = accountViews.get(accountId);
  if (existing) {
    existing.routeInfo = routeInfo || existing.routeInfo;
    layout.activeAccountId = accountId;
    positionViews();
    broadcastState();
    return publicState();
  }
  const ses = accountSession(account);
  if (!routeInfo) {
    const prepared = await prepareAccount(accountId);
    routeInfo = prepared;
  } else {
    await applyRoute(account, ses);
  }
  const view = new WebContentsView({
    webPreferences: {
      partition: partitionFor(account.id),
      preload: path.join(__dirname, 'account-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  accountViews.set(accountId, { view, routeInfo });
  registerWebContents(view.webContents, account);
  mainWindow.contentView.addChildView(view);
  layout.activeAccountId = accountId;
  if (!store.ui.openAccountIds.includes(accountId)) store.ui.openAccountIds.push(accountId);
  store.ui.activeAccountId = accountId;
  saveStore();
  positionViews();
  await applyTimezone(view.webContents, account, routeInfo);
  await view.webContents.loadURL(account.url || DEFAULT_MUSE_URL);
  broadcastState();
  return publicState();
}

function closeAccountView(accountId) {
  const entry = accountViews.get(accountId);
  if (entry && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.contentView.removeChildView(entry.view);
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
  }
  accountViews.delete(accountId);
  store.ui.openAccountIds = store.ui.openAccountIds.filter((id) => id !== accountId);
  if (layout.activeAccountId === accountId) {
    layout.activeAccountId = store.ui.openAccountIds[0] || '';
    store.ui.activeAccountId = layout.activeAccountId;
  }
  if (layout.splitAccountId === accountId) {
    layout.splitAccountId = '';
    store.ui.splitAccountId = '';
  }
  saveStore();
  positionViews();
  broadcastState();
}

async function openSeparateWindow(accountId, routeInfo) {
  const account = getAccount(accountId);
  const existing = separateWindows.get(accountId);
  if (existing && !existing.isDestroyed()) {
    existing.show();
    existing.focus();
    return publicState();
  }
  const ses = accountSession(account);
  if (!routeInfo) routeInfo = await prepareAccount(accountId);
  else await applyRoute(account, ses);

  const win = new BrowserWindow({
    width: 1200,
    height: 860,
    minWidth: 720,
    minHeight: 520,
    title: `${account.name} — Muse`,
    autoHideMenuBar: true,
    webPreferences: {
      partition: partitionFor(account.id),
      preload: path.join(__dirname, 'account-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  separateWindows.set(accountId, win);
  registerWebContents(win.webContents, account);
  win.on('closed', () => {
    separateWindows.delete(accountId);
    broadcastState();
  });
  await applyTimezone(win.webContents, account, routeInfo);
  await win.loadURL(account.url || DEFAULT_MUSE_URL);
  broadcastState();
  return publicState();
}

function positionViews() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const bounds = mainWindow.getContentBounds();
  const sidebarWidth = layout.sidebarVisible ? layout.sidebarWidth : 0;
  const x = sidebarWidth;
  const y = layout.topHeight;
  const width = Math.max(0, bounds.width - sidebarWidth);
  const height = Math.max(0, bounds.height - layout.topHeight);
  const activeId = layout.activeAccountId;
  const splitId = layout.split ? layout.splitAccountId : '';

  for (const [accountId, entry] of accountViews.entries()) {
    let visible = !layout.overlayOpen && (accountId === activeId || accountId === splitId);
    if (!activeId && !splitId) visible = false;
    entry.view.setVisible(Boolean(visible));
    if (!visible) continue;
    if (splitId && activeId && splitId !== activeId && accountViews.has(splitId)) {
      const half = Math.floor(width / 2);
      if (accountId === activeId) entry.view.setBounds({ x, y, width: half, height });
      else entry.view.setBounds({ x: x + half, y, width: width - half, height });
    } else {
      entry.view.setBounds({ x, y, width, height });
    }
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function navigateUi(target) {
  showMainWindow();
  mainWindow.webContents.send('ui:navigate', target);
}

function rebuildTrayMenu() {
  if (!tray || !store) return;
  const accountItems = store.accounts.slice(0, 20).map((account) => ({
    label: account.name,
    click: () => navigateUi({ panel: 'accounts', accountId: account.id }),
  }));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Open ${APP_NAME}`, click: showMainWindow },
    { type: 'separator' },
    ...(accountItems.length ? [{ label: 'Accounts', submenu: accountItems }] : []),
    { label: 'Skill library', click: () => navigateUi({ panel: 'skills' }) },
    { label: 'Proxy pool', click: () => navigateUi({ panel: 'proxies' }) },
    { label: 'Settings', click: () => navigateUi({ panel: 'settings' }) },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]));
}

function createTray() {
  const iconPath = path.join(__dirname, '..', 'assets', 'icon.png');
  let icon = nativeImage.createFromPath(iconPath);
  if (!icon.isEmpty()) icon = icon.resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip(APP_NAME);
  tray.on('double-click', showMainWindow);
  rebuildTrayMenu();
}

function applyAutostart() {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  if (!app.isPackaged) return;
  app.setLoginItemSettings({
    openAtLogin: Boolean(store.settings.autostart),
    path: process.execPath,
    args: store.settings.startMinimized ? ['--hidden'] : [],
  });
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 980,
    minHeight: 640,
    title: APP_NAME,
    autoHideMenuBar: true,
    show: !process.argv.includes('--hidden'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('resize', positionViews);
  mainWindow.on('close', (event) => {
    if (!isQuitting && store.settings.closeToTray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  mainWindow.webContents.once('did-finish-load', () => {
    broadcastState();
    positionViews();
  });
}

async function sendPromptToAccount(accountId, prompt, autoSend) {
  const account = getAccount(accountId);
  let webContents = null;
  const separate = separateWindows.get(accountId);
  if (separate && !separate.isDestroyed()) {
    webContents = separate.webContents;
    separate.show();
    separate.focus();
  } else if (accountViews.has(accountId)) {
    webContents = accountViews.get(accountId).view.webContents;
    layout.activeAccountId = accountId;
    store.ui.activeAccountId = accountId;
    layout.overlayOpen = false;
    saveStore();
    positionViews();
    showMainWindow();
  }
  if (!webContents) {
    throw new Error(`Open ${account.name} first, then send the skill again.`);
  }
  if (webContents.isLoading()) {
    await new Promise((resolve) => webContents.once('did-finish-load', resolve));
  }
  const result = await webContents.executeJavaScript(buildPromptScript(prompt, autoSend), true);
  broadcastState();
  return result;
}

function handlePageEvent(sender, payload) {
  if (!store.settings.notifications) return;
  const accountId = webContentsAccount.get(sender.id);
  if (!accountId) return;
  const account = store.accounts.find((item) => item.id === accountId);
  if (!account) return;
  const separate = separateWindows.get(accountId);
  const isActiveInMain = layout.activeAccountId === accountId
    && mainWindow && mainWindow.isVisible() && mainWindow.isFocused();
  const isFocusedSeparate = separate && separate.isVisible() && separate.isFocused();
  if (isActiveInMain || isFocusedSeparate) return;
  if (!Notification.isSupported()) return;
  const notification = new Notification({
    title: payload.notificationTitle || `${account.name}: new Muse reply`,
    body: payload.body || 'Muse has new activity.',
    silent: false,
  });
  notification.on('click', () => navigateUi({ panel: 'accounts', accountId }));
  notification.show();
}

function normalizeAccount(input = {}, existing = null) {
  const name = cleanString(input.name, 80);
  if (!name) throw new Error('Account name is required.');
  const url = cleanString(input.url || DEFAULT_MUSE_URL, 500);
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') throw new Error('Account URL must use HTTPS.');
  const routeType = ['direct', 'proxy', 'ssh'].includes(input.routeType) ? input.routeType : 'direct';
  const account = {
    id: existing?.id || cleanString(input.id, 80) || crypto.randomUUID(),
    name,
    color: /^#[0-9a-f]{6}$/i.test(input.color || '') ? input.color : '#7c5cff',
    url,
    routeType,
    proxyId: routeType === 'proxy' ? cleanString(input.proxyId, 80) : '',
    ssh: routeType === 'ssh'
      ? normalizeSsh(input.ssh || {})
      : {
          host: cleanString(input.ssh?.host, 255),
          port: Number(input.ssh?.port || 22),
          username: cleanString(input.ssh?.username, 100),
          keyPath: cleanString(input.ssh?.keyPath, 1000),
          localPort: Number(input.ssh?.localPort || 0),
        },
    timezoneMode: ['route', 'system', 'custom'].includes(input.timezoneMode) ? input.timezoneMode : 'route',
    timezone: cleanString(input.timezone, 100),
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  if (routeType === 'proxy') getProxy(account.proxyId);
  if (account.timezoneMode === 'custom' && !account.timezone) {
    throw new Error('Enter a timezone such as Asia/Jakarta, or choose Route/System timezone.');
  }
  return account;
}

async function closeAccountEverywhere(accountId) {
  closeAccountView(accountId);
  const separate = separateWindows.get(accountId);
  if (separate && !separate.isDestroyed()) separate.close();
  separateWindows.delete(accountId);
}

async function collectBackupFiles() {
  const userData = app.getPath('userData');
  const roots = [
    path.join(userData, 'Partitions'),
    path.join(userData, 'Local State'),
  ];
  const files = [];
  const skipped = [];
  let totalBytes = 0;

  async function walk(current) {
    let stat;
    try { stat = await fsp.stat(current); } catch { return; }
    if (stat.isDirectory()) {
      if (SKIP_BACKUP_DIRS.has(path.basename(current))) {
        skipped.push(path.relative(userData, current));
        return;
      }
      const entries = await fsp.readdir(current);
      for (const entry of entries) await walk(path.join(current, entry));
      return;
    }
    const relative = path.relative(userData, current);
    if (/lock|LOCK|Singleton/i.test(path.basename(current))) {
      skipped.push(relative);
      return;
    }
    totalBytes += stat.size;
    if (totalBytes > MAX_BACKUP_BYTES) {
      throw new Error('Session data is larger than 250 MB. Export again without browser sessions, or clear old account sessions first.');
    }
    try {
      const data = await fsp.readFile(current);
      files.push({ path: relative.split(path.sep).join('/'), data: data.toString('base64') });
    } catch {
      skipped.push(relative);
    }
  }

  for (const root of roots) await walk(root);
  return { files, skipped, totalBytes };
}

async function exportBackup(password, includeSessions) {
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: 'Export encrypted backup',
    defaultPath: `muse-account-manager-backup-${new Date().toISOString().slice(0, 10)}.mambak`,
    filters: [{ name: 'Muse Account Manager backup', extensions: ['mambak'] }],
  });
  if (canceled || !filePath) return { canceled: true };

  for (const account of store.accounts) {
    try { accountSession(account).flushStorageData(); } catch { /* ignore */ }
  }
  const proxies = [];
  for (const proxy of store.proxies) {
    const { passwordEnc, ...rest } = proxy;
    proxies.push({ ...rest, password: await decryptSecret(passwordEnc) });
  }
  const sessionData = includeSessions
    ? await collectBackupFiles()
    : { files: [], skipped: [], totalBytes: 0 };
  const payload = {
    app: APP_NAME,
    version: 1,
    exportedAt: new Date().toISOString(),
    includeSessions: Boolean(includeSessions),
    store: {
      ...store,
      proxies,
    },
    files: sessionData.files,
    skipped: sessionData.skipped,
  };
  await fsp.writeFile(filePath, encryptBackup(payload, password));
  return {
    canceled: false,
    filePath,
    fileCount: sessionData.files.length,
    skippedCount: sessionData.skipped.length,
    bytes: sessionData.totalBytes,
  };
}

async function restoreBackup(password) {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: 'Restore encrypted backup',
    properties: ['openFile'],
    filters: [{ name: 'Muse Account Manager backup', extensions: ['mambak'] }],
  });
  if (canceled || !filePaths[0]) return { canceled: true };
  const payload = decryptBackup(await fsp.readFile(filePaths[0]), password);
  if (!payload?.store || !Array.isArray(payload.store.accounts)) {
    throw new Error('The backup does not contain valid account data.');
  }

  // Close account pages before replacing Chromium profile files.
  for (const account of [...store.accounts]) await closeAccountEverywhere(account.id);
  for (const accountId of [...sshTunnels.keys()]) stopSshTunnel(accountId);
  await new Promise((resolve) => setTimeout(resolve, 600));

  const restoredProxies = [];
  for (const proxy of payload.store.proxies || []) {
    const { password: proxyPassword, passwordEnc, ...rest } = proxy;
    restoredProxies.push({
      ...rest,
      passwordEnc: proxyPassword ? await encryptSecret(proxyPassword) : (passwordEnc || ''),
    });
  }
  const base = defaultStore();
  store = {
    ...base,
    ...payload.store,
    settings: { ...base.settings, ...(payload.store.settings || {}) },
    ui: { ...base.ui, ...(payload.store.ui || {}), openAccountIds: [] },
    proxies: restoredProxies,
  };
  saveStore();

  const userData = app.getPath('userData');
  let restoredFiles = 0;
  const failedFiles = [];
  for (const file of payload.files || []) {
    const destination = path.resolve(userData, String(file.path || ''));
    if (!destination.startsWith(`${path.resolve(userData)}${path.sep}`)) {
      failedFiles.push(file.path);
      continue;
    }
    try {
      await fsp.mkdir(path.dirname(destination), { recursive: true });
      await fsp.writeFile(destination, Buffer.from(file.data || '', 'base64'));
      restoredFiles += 1;
    } catch {
      failedFiles.push(file.path);
    }
  }
  broadcastState();
  setTimeout(() => {
    isQuitting = true;
    app.relaunch();
    app.exit(0);
  }, 800);
  return { canceled: false, restoredFiles, failedFiles, restarting: true };
}

function registerIpc() {
  ipcMain.handle('state:get', () => publicState());

  ipcMain.handle('account:save', async (_event, input) => {
    const existing = input?.id ? store.accounts.find((item) => item.id === input.id) : null;
    const account = normalizeAccount(input || {}, existing);
    const routeChanged = existing && routeSignature(existing) !== routeSignature(account);
    if (existing) Object.assign(existing, account);
    else store.accounts.push(account);
    saveStore();
    if (routeChanged) {
      await closeAccountEverywhere(account.id);
      stopSshTunnel(account.id);
      toast(`${account.name} was closed because its network route changed. Open it again to confirm the new route.`);
    }
    broadcastState();
    return publicState();
  });

  ipcMain.handle('account:delete', async (_event, id, wipeSession) => {
    const account = getAccount(id);
    await closeAccountEverywhere(id);
    stopSshTunnel(id);
    if (wipeSession) {
      const ses = accountSession(account);
      await ses.clearStorageData();
      await ses.clearCache();
    }
    store.accounts = store.accounts.filter((item) => item.id !== id);
    store.ui.openAccountIds = store.ui.openAccountIds.filter((item) => item !== id);
    saveStore();
    broadcastState();
    return publicState();
  });

  ipcMain.handle('account:clear-session', async (_event, id) => {
    const account = getAccount(id);
    await closeAccountEverywhere(id);
    const ses = accountSession(account);
    await ses.clearStorageData();
    await ses.clearCache();
    broadcastState();
    return publicState();
  });

  ipcMain.handle('account:prepare', (_event, id) => prepareAccount(id));
  ipcMain.handle('account:open', (_event, id, routeInfo) => openAccountView(id, routeInfo));
  ipcMain.handle('account:close', (_event, id) => {
    closeAccountView(id);
    return publicState();
  });
  ipcMain.handle('account:open-separate', (_event, id, routeInfo) => openSeparateWindow(id, routeInfo));
  ipcMain.handle('account:reload', async (_event, id) => {
    const separate = separateWindows.get(id);
    if (separate && !separate.isDestroyed()) separate.webContents.reload();
    else if (accountViews.has(id)) accountViews.get(id).view.webContents.reload();
    return publicState();
  });
  ipcMain.handle('account:stop-route', (_event, id) => {
    stopSshTunnel(id);
    broadcastState();
    return publicState();
  });

  ipcMain.handle('proxy:save', async (_event, input) => {
    const normalized = normalizeProxy(input || {});
    const existing = normalized.id ? store.proxies.find((item) => item.id === normalized.id) : null;
    const proxy = {
      id: existing?.id || normalized.id || crypto.randomUUID(),
      name: normalized.name,
      scheme: normalized.scheme,
      host: normalized.host,
      port: normalized.port,
      username: normalized.username,
      lastTest: existing?.lastTest || null,
      passwordEnc: existing?.passwordEnc || '',
    };
    if (normalized.clearPassword) proxy.passwordEnc = '';
    else if (normalized.password) proxy.passwordEnc = await encryptSecret(normalized.password);
    if (existing) Object.assign(existing, proxy);
    else store.proxies.push(proxy);
    saveStore();
    broadcastState();
    return publicState();
  });

  ipcMain.handle('proxy:delete', (_event, id) => {
    const users = store.accounts.filter((account) => account.proxyId === id).map((account) => account.name);
    if (users.length) {
      throw new Error(`This proxy is used by: ${users.join(', ')}. Change those accounts to another route first.`);
    }
    store.proxies = store.proxies.filter((proxy) => proxy.id !== id);
    saveStore();
    broadcastState();
    return publicState();
  });

  ipcMain.handle('proxy:test', (_event, input) => testProxy(input));

  ipcMain.handle('skill:save', (_event, input) => {
    const title = cleanString(input?.title, 120);
    const prompt = String(input?.prompt || '').trim().slice(0, 20000);
    if (!title) throw new Error('Skill title is required.');
    if (!prompt) throw new Error('Skill prompt is required.');
    const existing = input?.id ? store.skills.find((item) => item.id === input.id) : null;
    const skill = {
      id: existing?.id || crypto.randomUUID(),
      title,
      tags: cleanString(input.tags, 300),
      prompt,
      createdAt: existing?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    if (existing) Object.assign(existing, skill);
    else store.skills.unshift(skill);
    saveStore();
    broadcastState();
    return publicState();
  });

  ipcMain.handle('skill:delete', (_event, id) => {
    store.skills = store.skills.filter((skill) => skill.id !== id);
    saveStore();
    broadcastState();
    return publicState();
  });

  ipcMain.handle('skill:send', async (_event, skillId, accountId, autoSend) => {
    const skill = store.skills.find((item) => item.id === skillId);
    if (!skill) throw new Error('That skill no longer exists.');
    return sendPromptToAccount(accountId, skill.prompt, autoSend);
  });

  ipcMain.handle('settings:save', (_event, input) => {
    const next = { ...store.settings, ...(input || {}) };
    const lookup = new URL(cleanString(next.ipLookupUrl, 500) || DEFAULT_IP_LOOKUP_URL);
    if (lookup.protocol !== 'https:') throw new Error('The IP lookup URL must use HTTPS.');
    store.settings = {
      closeToTray: Boolean(next.closeToTray),
      autostart: Boolean(next.autostart),
      startMinimized: Boolean(next.startMinimized),
      notifications: Boolean(next.notifications),
      confirmRoute: Boolean(next.confirmRoute),
      ipLookupUrl: lookup.toString(),
    };
    saveStore();
    applyAutostart();
    broadcastState();
    return publicState();
  });

  ipcMain.on('layout:set', (_event, nextLayout) => {
    layout = { ...layout, ...(nextLayout || {}) };
    store.ui.sidebarVisible = layout.sidebarVisible;
    store.ui.split = layout.split;
    store.ui.activeAccountId = layout.activeAccountId;
    store.ui.splitAccountId = layout.splitAccountId;
    store.ui.openAccountIds = [...accountViews.keys()];
    saveStore();
    positionViews();
  });

  ipcMain.handle('backup:export', (_event, password, includeSessions) => exportBackup(password, includeSessions));
  ipcMain.handle('backup:restore', (_event, password) => restoreBackup(password));
  ipcMain.handle('dialog:choose-ssh-key', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose SSH private key',
      properties: ['openFile'],
    });
    return canceled ? '' : filePaths[0];
  });

  ipcMain.on('account:page-event', (event, payload) => handlePageEvent(event.sender, payload || {}));
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', showMainWindow);

  app.whenReady().then(() => {
    app.setName(APP_NAME);
    if (process.platform === 'win32') app.setAppUserModelId('com.example.museaccountmanager');
    loadStore();
    registerIpc();
    createTray();
    createMainWindow();
    applyAutostart();
  });

  app.on('activate', showMainWindow);
  app.on('before-quit', () => {
    isQuitting = true;
    for (const accountId of [...sshTunnels.keys()]) stopSshTunnel(accountId);
  });
  app.on('window-all-closed', () => {
    if (!store?.settings?.closeToTray) app.quit();
  });
}
