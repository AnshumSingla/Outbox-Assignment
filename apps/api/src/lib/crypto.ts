import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env';

const key = createHash('sha256').update(env.APP_SECRET).digest();

/** AES-256-GCM. Output: iv.tag.ciphertext (base64 parts). Used for Slack webhook URLs at rest. */
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}

export function decrypt(payload: string): string {
  const [iv, tag, enc] = payload.split('.').map((p) => Buffer.from(p, 'base64'));
  if (!iv || !tag || !enc) throw new Error('Malformed ciphertext');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const hmac = (data: string) => createHmac('sha256', key).update(data).digest();

/**
 * Self-contained signed token for OAuth `state`. The Slack callback arrives on the tunnel domain
 * where the browser has no session cookie, so the user id has to travel inside the (signed) state.
 */
export function signState(payload: Record<string, unknown>, ttlMs = 10 * 60_000): string {
  const body = b64url(JSON.stringify({ ...payload, exp: Date.now() + ttlMs, n: randomBytes(8).toString('hex') }));
  return `${body}.${b64url(hmac(body))}`;
}

export function verifyState<T extends Record<string, unknown>>(token: string | undefined): T | null {
  if (!token) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = hmac(body);
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T & { exp: number };
    return data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}
