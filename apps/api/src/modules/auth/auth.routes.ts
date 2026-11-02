import { randomBytes } from 'node:crypto';
import { Router, type Request } from 'express';
import { compare, hash } from '@node-rs/bcrypt'; // native, runs off the event loop
import type { User, SlackIntegration } from '@prisma/client';
import { loginSchema, signupSchema, type UserDto } from '@reachinbox/shared';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { HttpError, conflict, unauthorized } from '../../lib/errors';
import { logger } from '../../lib/logger';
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

authRouter.post('/signup', async (req, res) => {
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

authRouter.post('/login', async (req, res) => {
  const input = loginSchema.parse(req.body);
  const user = await prisma.user.findUnique({ where: { email: input.email } });
  const ok = !!user?.passwordHash && (await compare(input.password, user.passwordHash));
  if (!user || !ok) throw unauthorized('Wrong email or password');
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

interface GoogleProfile {
  sub: string;
  email: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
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
    if (!profile.email || profile.email_verified === false) return fail('google_unverified');

    const email = profile.email.toLowerCase();
    // Known trade-off: a verified Google email is linked to an existing account with the same address.
    const user = await prisma.user.upsert({
      where: { email },
      create: { email, googleId: profile.sub, name: profile.name ?? email, avatarUrl: profile.picture ?? null },
      update: { googleId: profile.sub, avatarUrl: profile.picture ?? undefined, name: profile.name ?? undefined },
    });
    await startSession(req, user.id);
    res.redirect(`${env.WEB_ORIGIN}/scheduled`);
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'google login failed');
    fail('google_failed');
  }
});
