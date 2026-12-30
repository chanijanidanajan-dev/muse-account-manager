'use strict';

const crypto = require('node:crypto');

const MAGIC = 'MUSE-ACCOUNT-MANAGER-BACKUP';
const VERSION = 1;

function deriveKey(password, salt) {
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('Backup password must be at least 8 characters.');
  }
  return crypto.scryptSync(password, salt, 32, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
}

function encryptBackup(payload, password) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveKey(password, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const envelope = {
    magic: MAGIC,
    version: VERSION,
    kdf: 'scrypt',
    cipher: 'aes-256-gcm',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
  return Buffer.from(JSON.stringify(envelope, null, 2), 'utf8');
}

function decryptBackup(buffer, password) {
  let envelope;
  try {
    envelope = JSON.parse(Buffer.from(buffer).toString('utf8'));
  } catch {
    throw new Error('This is not a valid Muse Account Manager backup file.');
  }
  if (!envelope || envelope.magic !== MAGIC || envelope.version !== VERSION) {
    throw new Error('This is not a supported Muse Account Manager backup file.');
  }
  const salt = Buffer.from(envelope.salt || '', 'base64');
  const iv = Buffer.from(envelope.iv || '', 'base64');
  const tag = Buffer.from(envelope.tag || '', 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext || '', 'base64');
  if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) {
    throw new Error('The backup file is damaged.');
  }
  const key = deriveKey(password, salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  try {
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(plaintext.toString('utf8'));
  } catch {
    throw new Error('Could not decrypt the backup. Check the password and try again.');
  }
}

module.exports = { MAGIC, VERSION, encryptBackup, decryptBackup };
