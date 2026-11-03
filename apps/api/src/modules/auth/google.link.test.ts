import { randomUUID } from 'node:crypto';
import { hash } from '@node-rs/bcrypt';
import { afterAll, describe, expect, it } from 'vitest';
import { prisma } from '../../lib/prisma';
import { resolveGoogleUser } from './auth.routes';

const reachable = await prisma.$queryRaw`select 1`.then(() => true, () => false);
const emails: string[] = [];
const fresh = () => {
  const e = `${randomUUID()}@test.local`;
  emails.push(e);
  return e;
};

afterAll(async () => {
  if (reachable) await prisma.user.deleteMany({ where: { email: { in: emails } } });
  await prisma.$disconnect();
});

describe.skipIf(!reachable)('Google sign-in account linking (audit finding auth/google-callback-links-preclaimed-password-account-by-email)', () => {
  it('REFUSES to sign the real owner in to an account an attacker pre-registered with a password', async () => {
    const victim = fresh();
    // attacker signs up with the victim's address and a known password
    const attacker = await prisma.user.create({ data: { email: victim, name: 'attacker', passwordHash: await hash('attacker-pass-1', { cost: 4 }) } });

    const result = await resolveGoogleUser({ sub: 'google-victim', email: victim, email_verified: true, name: 'Victim' });

    expect(result).toEqual({ ok: false, reason: 'google_link_requires_login' });
    const after = await prisma.user.findUniqueOrThrow({ where: { id: attacker.id } });
    expect(after.googleId).toBeNull(); // nothing was linked
    expect(after.name).toBe('attacker'); // and nothing was overwritten
  });

  it('creates a new account for an address nobody has registered', async () => {
    const email = fresh();
    const result = await resolveGoogleUser({ sub: `g-${email}`, email, email_verified: true, name: 'New Person', picture: 'https://img.test/a.png' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.user).toMatchObject({ email, googleId: `g-${email}`, passwordHash: null, name: 'New Person' });
  });

  it('signs a returning Google user in to their own account and refreshes the profile', async () => {
    const email = fresh();
    await resolveGoogleUser({ sub: `g-${email}`, email, email_verified: true, name: 'Old Name' });
    const again = await resolveGoogleUser({ sub: `g-${email}`, email, email_verified: true, name: 'New Name' });
    expect(again.ok && again.user.name).toBe('New Name');
  });

  it('refuses a different Google identity that claims an address already bound to another Google account', async () => {
    const email = fresh();
    await resolveGoogleUser({ sub: 'first-google-id', email, email_verified: true });
    const takeover = await resolveGoogleUser({ sub: 'second-google-id', email, email_verified: true });
    expect(takeover).toEqual({ ok: false, reason: 'google_link_requires_login' });
  });

  it('requires an explicitly verified email (a missing claim is not proof)', async () => {
    const email = fresh();
    expect(await resolveGoogleUser({ sub: 'x', email })).toEqual({ ok: false, reason: 'google_unverified' });
    expect(await resolveGoogleUser({ sub: 'x', email, email_verified: false })).toEqual({ ok: false, reason: 'google_unverified' });
  });
});
