import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';

interface RuntimeSecrets {
  jwtSecret: string;
  smtpVaultSecret: string;
}

let cachedRuntimeSecrets: RuntimeSecrets | null = null;

function getRuntimeSecrets(): RuntimeSecrets {
  if (cachedRuntimeSecrets) return cachedRuntimeSecrets;

  const dataDir = process.env.DATA_DIR
    ? path.resolve(process.cwd(), process.env.DATA_DIR)
    : path.resolve(process.cwd(), 'data');
  const secretsFile = path.join(dataDir, '.runtime_secrets.json');

  try {
    if (fs.existsSync(secretsFile)) {
      const parsed = JSON.parse(fs.readFileSync(secretsFile, 'utf8')) as Partial<RuntimeSecrets>;
      if (
        typeof parsed.jwtSecret === 'string' &&
        parsed.jwtSecret.length >= 32 &&
        typeof parsed.smtpVaultSecret === 'string' &&
        parsed.smtpVaultSecret.length >= 32
      ) {
        cachedRuntimeSecrets = {
          jwtSecret: parsed.jwtSecret,
          smtpVaultSecret: parsed.smtpVaultSecret,
        };
        return cachedRuntimeSecrets;
      }
    }
  } catch {
    // Regenerate cleanly below if file is unreadable/corrupted
  }

  const generated: RuntimeSecrets = {
    jwtSecret: crypto.randomBytes(32).toString('hex'),
    smtpVaultSecret: crypto.randomBytes(32).toString('hex'),
  };

  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(secretsFile, JSON.stringify(generated, null, 2), { mode: 0o600 });
    fs.chmodSync(secretsFile, 0o600);
  } catch {
    // Keep in-memory generated fallback if filesystem is read-only
  }

  cachedRuntimeSecrets = generated;
  return cachedRuntimeSecrets;
}

export function getJwtSecret(): string {
  const candidate = (process.env.SECRET_KEY || process.env.JWT_SECRET || '').trim();
  if (
    candidate &&
    candidate.length >= 16 &&
    !/GENERATE_A_SECURE|CHANGE_ME|REPLACE_WITH/i.test(candidate)
  ) {
    return candidate;
  }
  return getRuntimeSecrets().jwtSecret;
}

export function getAccessTokenExpirySeconds(): number {
  const mins = Number(process.env.ACCESS_TOKEN_EXPIRE_MINUTES || 60);
  return Number.isFinite(mins) && mins > 0 ? Math.round(mins * 60) : 3600;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function isValidPasswordHash(storedHash: unknown): storedHash is string {
  if (typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, originalHex] = parts;
  return (
    salt.length >= 16 &&
    originalHex.length === 128 &&
    /^[0-9a-f]+$/i.test(salt) &&
    /^[0-9a-f]+$/i.test(originalHex)
  );
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (typeof password !== 'string' || !password || !isValidPasswordHash(storedHash)) {
    return false;
  }
  const [, salt, originalHex] = storedHash.split('$');
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export interface AccessTokenPayload {
  sub: string;
  username: string;
  roleCode: string;
  jti: string;
  type: 'access';
}

export interface RefreshTokenPayload {
  sub: string;
  jti: string;
  type: 'refresh';
}

export function signAccessToken(userId: number, username: string, roleCode: string, jti: string): string {
  return jwt.sign(
    { sub: String(userId), username, roleCode, jti, type: 'access' } satisfies AccessTokenPayload,
    getJwtSecret(),
    { expiresIn: getAccessTokenExpirySeconds() }
  );
}

export function signRefreshToken(userId: number, jti: string): string {
  return jwt.sign(
    { sub: String(userId), jti, type: 'refresh' } satisfies RefreshTokenPayload,
    getJwtSecret(),
    { expiresIn: '7d' }
  );
}

export function verifyJwtToken<T extends AccessTokenPayload | RefreshTokenPayload>(token: string): T {
  return jwt.verify(token, getJwtSecret()) as T;
}

function getSmtpVaultKey(): Buffer {
  const dedicated = (process.env.SMTP_ENCRYPTION_KEY || '').trim();
  const baseSecret =
    dedicated && dedicated.length >= 16 && !/CHANGE_ME|REPLACE_WITH|GENERATE_A_SECURE/i.test(dedicated)
      ? Buffer.from(dedicated, 'utf8')
      : (() => {
          const candidate = (process.env.SECRET_KEY || process.env.JWT_SECRET || '').trim();
          if (
            candidate &&
            candidate.length >= 16 &&
            !/GENERATE_A_SECURE|CHANGE_ME|REPLACE_WITH/i.test(candidate)
          ) {
            return Buffer.from(candidate, 'utf8');
          }
          return Buffer.from(getRuntimeSecrets().smtpVaultSecret, 'utf8');
        })();

  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      baseSecret,
      Buffer.from('ohb-pcms-smtp-vault-salt-v1', 'utf8'),
      Buffer.from('ohb-pcms-aes-256-gcm', 'utf8'),
      32
    )
  );
}

export function encryptSecret(plaintext: string): string {
  const key = getSmtpVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(stored: string | null | undefined): string {
  if (!stored) return '';
  const parts = stored.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Unsupported encrypted credential format.');
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const key = getSmtpVaultKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

