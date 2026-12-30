'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { encryptBackup, decryptBackup } = require('../src/lib/crypto-backup');
const {
  normalizeProxy,
  buildProxyRules,
  normalizeSsh,
  parseIpLookup,
  routeSignature,
} = require('../src/lib/proxy');
const { buildPromptScript } = require('../src/lib/prompt-script');

test('encrypted backup round-trips and rejects the wrong password', () => {
  const payload = { accounts: [{ name: 'Work' }], skills: [{ title: 'Recap' }] };
  const encrypted = encryptBackup(payload, 'correct horse battery staple');
  assert.deepEqual(decryptBackup(encrypted, 'correct horse battery staple'), payload);
  assert.throws(
    () => decryptBackup(encrypted, 'wrong password'),
    /Could not decrypt/,
  );
});

test('backup password must be at least eight characters', () => {
  assert.throws(() => encryptBackup({}, 'short'), /at least 8/);
});

test('proxy validation and rules exclude credentials from the rule string', () => {
  const proxy = normalizeProxy({
    name: 'NL 1',
    scheme: 'socks5',
    host: 'proxy.example.com',
    port: 1080,
    username: 'alice',
    password: 'secret',
  });
  assert.equal(buildProxyRules(proxy), 'socks5://proxy.example.com:1080');
  assert.throws(
    () => normalizeProxy({ scheme: 'http', host: 'bad host', port: 8080 }),
    /invalid characters/,
  );
  assert.throws(
    () => normalizeProxy({ scheme: 'http', host: 'proxy.example.com', port: 70000 }),
    /between 1 and 65535/,
  );
});

test('SSH normalization defaults to port 22 and automatic local port', () => {
  assert.deepEqual(
    normalizeSsh({ host: 'vps.example.com', username: 'ubuntu', keyPath: 'C:\\keys\\id_ed25519' }),
    {
      host: 'vps.example.com',
      port: 22,
      username: 'ubuntu',
      keyPath: 'C:\\keys\\id_ed25519',
      localPort: 0,
    },
  );
});

test('IP lookup parser handles ipwho.is and ipapi shapes', () => {
  assert.deepEqual(
    parseIpLookup({
      ip: '203.0.113.8',
      country: 'Netherlands',
      country_code: 'NL',
      city: 'Amsterdam',
      timezone: { id: 'Europe/Amsterdam' },
      connection: { isp: 'Example ISP' },
    }),
    {
      ip: '203.0.113.8',
      country: 'Netherlands',
      countryCode: 'NL',
      region: '',
      city: 'Amsterdam',
      timezone: 'Europe/Amsterdam',
      isp: 'Example ISP',
    },
  );
  assert.equal(
    parseIpLookup({ ip: '198.51.100.4', country_name: 'Indonesia', timezone: 'Asia/Jakarta' }).timezone,
    'Asia/Jakarta',
  );
});

test('route signature changes when the selected proxy changes', () => {
  assert.notEqual(
    routeSignature({ routeType: 'proxy', proxyId: 'a' }),
    routeSignature({ routeType: 'proxy', proxyId: 'b' }),
  );
  assert.equal(routeSignature({ routeType: 'direct' }), 'direct');
});

test('prompt script safely embeds prompt text and send preference', () => {
  const script = buildPromptScript('Say "hello"\nThen stop.', true);
  assert.match(script, /Say \\"hello\\"\\nThen stop\./);
  assert.match(script, /const autoSend = true/);
  assert.match(script, /contenteditable/);
});
