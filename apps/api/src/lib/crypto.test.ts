import { describe, expect, it, vi } from 'vitest';
import { decrypt, encrypt, signState, verifyState } from './crypto';

describe('encrypt / decrypt', () => {
  it('round-trips and never stores plaintext', () => {
    const url = 'https://hooks.slack.com/services/T000/B000/secret';
    const cipher = encrypt(url);
    expect(cipher).not.toContain('slack');
    expect(decrypt(cipher)).toBe(url);
  });

  it('uses a fresh IV each time', () => {
    expect(encrypt('same')).not.toBe(encrypt('same'));
  });

  it('rejects tampered ciphertext', () => {
    const [iv, tag, data] = encrypt('hello').split('.');
    const flipped = Buffer.from(data!, 'base64');
    flipped[0] = flipped[0]! ^ 0xff;
    expect(() => decrypt([iv, tag, flipped.toString('base64')].join('.'))).toThrow();
  });
});

describe('signed OAuth state', () => {
  it('verifies a fresh token and returns its claims', () => {
    const token = signState({ userId: 'u1' });
    expect(verifyState<{ userId: string }>(token)?.userId).toBe('u1');
  });

  it('rejects a tampered payload', () => {
    const [body, sig] = signState({ userId: 'u1' }).split('.');
    const forged = Buffer.from(JSON.stringify({ userId: 'attacker', exp: Date.now() + 60_000 })).toString('base64url');
    expect(verifyState(`${forged}.${sig}`)).toBeNull();
    expect(verifyState(`${body}.garbage`)).toBeNull();
    expect(verifyState(undefined)).toBeNull();
  });

  it('rejects an expired token', () => {
    vi.useFakeTimers();
    const token = signState({ userId: 'u1' }, 1000);
    vi.advanceTimersByTime(2000);
    expect(verifyState(token)).toBeNull();
    vi.useRealTimers();
  });
});
