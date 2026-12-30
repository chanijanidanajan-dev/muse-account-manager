'use strict';

const PROXY_SCHEMES = new Set(['http', 'https', 'socks4', 'socks5']);

function cleanString(value, max = 300) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function validateHost(host, label = 'Host') {
  const value = cleanString(host, 255);
  if (!value) throw new Error(`${label} is required.`);
  if (/[\s/@:?#[\]]/.test(value)) throw new Error(`${label} contains invalid characters.`);
  return value;
}

function validatePort(port, label = 'Port') {
  const value = Number(port);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${label} must be a number between 1 and 65535.`);
  }
  return value;
}

function normalizeProxy(input = {}) {
  const scheme = cleanString(input.scheme || 'http', 20).toLowerCase();
  if (!PROXY_SCHEMES.has(scheme)) {
    throw new Error('Proxy type must be HTTP, HTTPS, SOCKS4, or SOCKS5.');
  }
  return {
    id: cleanString(input.id, 80),
    name: cleanString(input.name, 80) || 'Unnamed proxy',
    scheme,
    host: validateHost(input.host, 'Proxy host'),
    port: validatePort(input.port, 'Proxy port'),
    username: cleanString(input.username, 200),
    // Passwords are handled by the main process and never returned to the renderer.
    password: typeof input.password === 'string' ? input.password : '',
    clearPassword: Boolean(input.clearPassword),
    lastTest: input.lastTest || null,
  };
}

function buildProxyRules(proxy) {
  const normalized = normalizeProxy(proxy);
  return `${normalized.scheme}://${normalized.host}:${normalized.port}`;
}

function normalizeSsh(input = {}) {
  const username = cleanString(input.username, 100);
  if (!username) throw new Error('SSH username is required.');
  if (/[\s@]/.test(username)) throw new Error('SSH username contains invalid characters.');
  const localPort = input.localPort === '' || input.localPort == null
    ? 0
    : validatePort(input.localPort, 'Local tunnel port');
  return {
    host: validateHost(input.host, 'SSH/VPS host'),
    port: validatePort(input.port || 22, 'SSH port'),
    username,
    keyPath: cleanString(input.keyPath, 1000),
    localPort,
  };
}

function parseIpLookup(data = {}) {
  const timezone = typeof data.timezone === 'string'
    ? data.timezone
    : (data.timezone && (data.timezone.id || data.timezone.name)) || '';
  return {
    ip: cleanString(data.ip || data.query, 100),
    country: cleanString(data.country || data.country_name, 100),
    countryCode: cleanString(data.country_code || data.countryCode, 10),
    region: cleanString(data.region || data.region_name, 100),
    city: cleanString(data.city, 100),
    timezone: cleanString(timezone, 100),
    isp: cleanString((data.connection && data.connection.isp) || data.isp || data.org, 200),
  };
}

function routeSignature(account) {
  if (!account) return '';
  if (account.routeType === 'proxy') return `proxy:${account.proxyId || ''}`;
  if (account.routeType === 'ssh') {
    const ssh = account.ssh || {};
    return `ssh:${ssh.username || ''}@${ssh.host || ''}:${ssh.port || 22}:${ssh.keyPath || ''}:${ssh.localPort || 0}`;
  }
  return 'direct';
}

module.exports = {
  PROXY_SCHEMES,
  cleanString,
  validateHost,
  validatePort,
  normalizeProxy,
  buildProxyRules,
  normalizeSsh,
  parseIpLookup,
  routeSignature,
};
