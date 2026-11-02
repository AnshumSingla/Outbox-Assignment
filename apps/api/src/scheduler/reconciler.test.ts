import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';

const { enqueueIndex, enqueueSends } = vi.hoisted(() => ({ enqueueIndex: vi.fn().mockResolvedValue(undefined), enqueueSends: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../queues', () => ({ enqueueIndex, enqueueSends }));

const { prisma } = await import('../lib/prisma');
const { INTERRUPTED_MESSAGE, markInterrupted, reconcile } = await import('./reconciler');

const reachable = await prisma.$queryRaw`select 1`.then(() => true, () => false);
const createdUsers: string[] = [];
const createdSenders: string[] = [];

async function seedEmail(status: 'SCHEDULED' | 'SENDING' | 'SENT', updatedAgoMs = 0) {
  const tag = randomUUID();
  const user = await prisma.user.create({ data: { email: `${tag}@test.local`, name: 'T' } });
  const sender = await prisma.sender.create({ data: { name: 'S', email: `${tag}@sender.test`, smtpHost: 'x', smtpPort: 1, smtpUser: 'u', smtpPass: 'p' } });
  createdUsers.push(user.id);
  createdSenders.push(sender.id);
  const campaign = await prisma.campaign.create({
    data: { userId: user.id, senderId: sender.id, subject: 's', bodyHtml: '<p>x</p>', bodyText: 'x', startAt: new Date(), delayMs: 0, hourlyLimit: 10 },
  });
  const email = await prisma.email.create({ data: { campaignId: campaign.id, userId: user.id, senderId: sender.id, toEmail: 'r@test.local', scheduledAt: new Date(), status } });
  if (updatedAgoMs) {
    // updatedAt is managed by Prisma, so backdate it with raw SQL
    await prisma.$executeRaw`UPDATE "Email" SET "updatedAt" = now() - (${updatedAgoMs} * interval '1 millisecond') WHERE id = ${email.id}`;
  }
  return email;
}

afterAll(async () => {
  if (reachable) {
    await prisma.user.deleteMany({ where: { id: { in: createdUsers } } });
    await prisma.sender.deleteMany({ where: { id: { in: createdSenders } } });
  }
  await prisma.$disconnect();
});

describe.skipIf(!reachable)('interrupted sends', () => {
  it('a send left in SENDING by a crashed worker is marked FAILED, not retried', async () => {
    const e = await seedEmail('SENDING');
    await markInterrupted(e.id);
    const row = await prisma.email.findUniqueOrThrow({ where: { id: e.id } });
    expect(row.status).toBe('FAILED');
    expect(row.lastError).toBe(INTERRUPTED_MESSAGE);
    expect(enqueueIndex).toHaveBeenCalledWith([e.id]);
  });

  it('never touches an email that already finished (a slow worker that completed after the stall event)', async () => {
    const e = await seedEmail('SENT');
    await markInterrupted(e.id);
    expect((await prisma.email.findUniqueOrThrow({ where: { id: e.id } })).status).toBe('SENT');
  });

  it('boot reconciliation fails only rows stuck in SENDING for more than two minutes', async () => {
    const stale = await seedEmail('SENDING', 5 * 60_000);
    const fresh = await seedEmail('SENDING', 1000);
    await reconcile();
    expect((await prisma.email.findUniqueOrThrow({ where: { id: stale.id } })).status).toBe('FAILED');
    expect((await prisma.email.findUniqueOrThrow({ where: { id: fresh.id } })).status).toBe('SENDING');
  });

  it('boot reconciliation re-enqueues SCHEDULED rows so a lost job is recreated', async () => {
    const e = await seedEmail('SCHEDULED');
    enqueueSends.mockClear();
    await reconcile();
    const queued = enqueueSends.mock.calls.flatMap((c) => c[0] as Array<{ id: string }>).map((r) => r.id);
    expect(queued).toContain(e.id);
  });
});
