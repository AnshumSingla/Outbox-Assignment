import { randomBytes } from 'node:crypto';
import { Router, type Request } from 'express';
import { compare, hash } from '@node-rs/bcrypt'; // native, runs off the event loop
import type { User, SlackIntegration } from '@prisma/client';
import { loginSchema, signupSchema, type UserDto } from '@reachinbox/shared';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { HttpError, conflict, unauthorized } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { rateLimit } from '../../lib/rateLimit';
import { requireAuth } from './auth.middleware';

export const authRouter = Router();

export function toUserDto(user: User, slack: Pick<SlackIntegration, 'channel'> | null): UserDto {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    avatarUrl: user.avatarUrl,
    slackConnected: !!slack,
    slackChannel: slack?.channel ?? null,
    isAdmin: env.ADMIN_EMAILS.includes(user.email.toLowerCase()),
  };
}

/** New session id on every login (prevents session fixation). */
function startSession(req: Request, userId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.userId = userId;
      req.session.save((saveErr) => (saveErr ? reject(saveErr) : resolve()));
    });
  });
}

async function userDto(userId: string): Promise<UserDto> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { slack: true } });
  return toUserDto(user, user.slack);
}

/** Every attempt on these endpoints costs a password hash and is unauthenticated, so they are throttled per client IP. */
const credentialLimiter = (name: string) => rateLimit({ name, limit: env.AUTH_RATE_LIMIT_PER_MINUTE, windowSeconds: 60 });

authRouter.post('/signup', credentialLimiter('signup'), async (req, res) => {
  const input = signupSchema.parse(req.body);
  if (await prisma.user.findUnique({ where: { email: input.email } })) {
    throw conflict('An account with this email already exists. Log in instead.');
  }
  const user = await prisma.user.create({
    data: { email: input.email, name: input.name, passwordHash: await hash(input.password, { cost: 10 }) },
  });
  await startSession(req, user.id);
  res.status(201).json(await userDto(user.id));
});

// A hash to compare against when the email is unknown, so "no such user" costs the same time as "wrong password".
let dummyHash: Promise<string> | undefined;
const getDummyHash = () => (dummyHash ??= hash(randomBytes(16).toString('hex'), { cost: 10 }));

authRouter.post('/login', credentialLimiter('login'), async (req, res) => {
  const input = loginSchema.parse(req.body);
  const user = await prisma.user.findUnique({ where: { email: input.email } });
  const ok = await compare(input.password, user?.passwordHash ?? (await getDummyHash()));
  if (!user?.passwordHash || !ok) throw unauthorized('Wrong email or password');
  await startSession(req, user.id);
  res.json(await userDto(user.id));
});

authRouter.post('/logout', (req, res, next) => {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie('sid');
    res.status(204).end();
  });
});

authRouter.get('/me', requireAuth, async (req, res) => {
  res.json(await userDto(req.userId));
});

// ---------------- Google OAuth (authorization-code flow) ----------------

authRouter.get('/google', (req, res) => {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw new HttpError(501, 'GOOGLE_NOT_CONFIGURED', 'Google login is not configured on this server');
  }
  const state = randomBytes(16).toString('hex');
  req.session.oauthState = state;
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: env.GOOGLE_REDIRECT_URI,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    prompt: 'select_account',
  });
  req.session.save(() => res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`));
});

export interface GoogleProfile {
  sub: string;
  email: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

export type GoogleSignIn = { ok: true; user: User } | { ok: false; reason: 'google_unverified' | 'google_link_requires_login' };

/**
 * Decides which local account a Google identity signs in to.
 *
 * Linking by email alone is an account pre-hijack: anyone can register somebody else's address with a
 * password (sign-up does not verify email ownership), wait for the real owner to use Google, and keep a
 * working password for the account the owner then uses. So a Google identity is NEVER attached to an
 * account that already has a password or a different Google identity. That account's owner has to log in
 * with the password instead.
 */
export async function resolveGoogleUser(profile: GoogleProfile): Promise<GoogleSignIn> {
  // Google marks verified addresses explicitly; a missing flag is not proof.
  if (!profile.email || profile.email_verified !== true) return { ok: false, reason: 'google_unverified' };
  const email = profile.email.toLowerCase();

  const existing = await prisma.user.findUnique({ where: { email } });
  if (!existing) {
    const user = await prisma.user.create({
      data: { email, googleId: profile.sub, name: profile.name ?? email, avatarUrl: profile.picture ?? null },
    });
    return { ok: true, user };
  }
  if (existing.googleId !== profile.sub) return { ok: false, reason: 'google_link_requires_login' };

  const user = await prisma.user.update({
    where: { id: existing.id },
    data: { avatarUrl: profile.picture ?? undefined, name: profile.name ?? undefined },
  });
  return { ok: true, user };
}

authRouter.get('/google/callback', async (req, res) => {
  const fail = (reason: string) => res.redirect(`${env.WEB_ORIGIN}/login?error=${reason}`);
  const { code, state, error } = req.query as Record<string, string | undefined>;

  if (error || !code) return fail('google_denied');
  if (!state || state !== req.session.oauthState) return fail('google_state');
  delete req.session.oauthState;

  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: env.GOOGLE_REDIRECT_URI,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!tokenRes.ok) throw new Error(`token exchange failed: ${tokenRes.status} ${await tokenRes.text()}`);
    const { access_token } = (await tokenRes.json()) as { access_token: string };

    const profileRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { authorization: `Bearer ${access_token}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!profileRes.ok) throw new Error(`userinfo failed: ${profileRes.status}`);
    const profile = (await profileRes.json()) as GoogleProfile;
    const outcome = await resolveGoogleUser(profile);
    if (!outcome.ok) return fail(outcome.reason);
    await startSession(req, outcome.user.id);
    res.redirect(`${env.WEB_ORIGIN}/scheduled`);
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'google login failed');
    fail('google_failed');
  }
});
