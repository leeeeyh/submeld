import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { AppError } from '../domain/errors.mjs';

const scryptAsync = promisify(scrypt);
const KDF = { N: 2 ** 17, r: 8, p: 1, maxmem: 160 * 1024 * 1024 };
const FORMAT = 'submeld-encrypted-backup';
const VERSION = 1;
const MAX_PLAINTEXT = 64 * 1024 * 1024;
export const ENCRYPTED_BACKUP_LIMIT = 90 * 1024 * 1024;
const CONTEXT = Buffer.from(`${FORMAT}:${VERSION}`, 'utf8');

function checkPassphrase(passphrase) {
  if (typeof passphrase !== 'string' || [...passphrase].length < 12 || passphrase.length > 1024) {
    throw new AppError('备份密码至少需要 12 个字符');
  }
}

async function withKey(passphrase, salt, apply) {
  const key = await scryptAsync(passphrase, salt, 32, KDF);
  try {
    return apply(key);
  } finally {
    key.fill(0);
  }
}

export async function encryptBackup(value, passphrase) {
  checkPassphrase(passphrase);
  const plaintext = JSON.stringify(value);
  if (Buffer.byteLength(plaintext) > MAX_PLAINTEXT) {
    throw new AppError('完整备份超过 64 MB，无法导出', 413);
  }
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  return withKey(passphrase, salt, (key) => {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(CONTEXT);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return JSON.stringify({
      format: FORMAT,
      version: VERSION,
      salt: salt.toString('base64url'),
      iv: iv.toString('base64url'),
      tag: cipher.getAuthTag().toString('base64url'),
      ciphertext: ciphertext.toString('base64url'),
    });
  });
}

function binary(value, size) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(value)) {
    throw new Error('Invalid encoding');
  }
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.length !== size || decoded.toString('base64url') !== value) {
    throw new Error('Invalid encoding');
  }
  return decoded;
}

export async function decryptBackup(text, passphrase) {
  checkPassphrase(passphrase);
  if (typeof text !== 'string' || !text.length) throw new AppError('请选择加密完整备份');
  if (Buffer.byteLength(text) > ENCRYPTED_BACKUP_LIMIT) {
    throw new AppError('加密备份体积超过上限', 413);
  }

  try {
    const envelope = JSON.parse(text);
    if (envelope.format !== FORMAT || envelope.version !== VERSION) {
      throw new AppError('文件不是受支持的 SubMeld 加密备份');
    }
    const salt = binary(envelope.salt, 16);
    const iv = binary(envelope.iv, 12);
    const tag = binary(envelope.tag, 16);
    const ciphertext = binary(
      envelope.ciphertext,
      Buffer.byteLength(envelope.ciphertext, 'base64url'),
    );
    if (!ciphertext.length || ciphertext.length > MAX_PLAINTEXT) {
      throw new AppError('加密备份体积超过上限', 413);
    }
    const plaintext = await withKey(passphrase, salt, (key) => {
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(CONTEXT);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    });
    return JSON.parse(plaintext);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('无法解密备份，请检查备份文件和密码');
  }
}
