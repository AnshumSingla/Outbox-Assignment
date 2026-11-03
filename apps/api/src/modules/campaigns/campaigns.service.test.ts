// Small ceilings so the per-user limits are easy to reach.
process.env.MAX_PENDING_EMAILS_PER_USER = '3';
process.env.MAX_UPLOAD_MB_PER_USER = '1';

import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../queues', () => ({ enqueueSends: vi.fn().mockResolvedValue(undefined), enqueueIndex: vi.fn().mockResolvedValue(undefined) }));

const { prisma } = await import('../../lib/prisma');
const { createCampaign } = await import('./campaigns.service');

const reachable = await prisma.$queryRaw`select 1`.then(() => true, () => false);
const userIds: string[] = [];
const senderIds: string[] = [];

async function seed() {
  const tag = randomUUID();
  const user = await prisma.user.create({ data: { email: `${tag}@test.local`, name: 'T' } });
  const sender = await prisma.sender.create({ data: { name: 'S', email: `${tag}@sender.test`, smtpHost: 'x', smtpPort: 1, smtpUser: 'u', smtpPass: 'p' } });
  userIds.push(user.id);
  senderIds.push(sender.id);
  return { user, sender };
}

const input = (senderId: string, recipients: string[]) => ({
  senderId,
  subject: 'Hello',
  bodyHtml: '<p>Hi</p>',
  recipients,
  delaySeconds: 2,
  hourlyLimit: 50,
});

afterAll(async () => {
  if (reachable) {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.sender.deleteMany({ where: { id: { in: senderIds } } });
  }
  await prisma.$disconnect();
});

describe.skipIf(!reachable)('per-user ceilings (audit findings: shared sender quota starvation, unbounded upload growth)', () => {
  it('rejects a batch that would push one user past the pending-email ceiling, leaving their data untouched', async () => {
    const { user, sender } = await seed();
    await createCampaign(user.id, input(sender.id, ['a@x.com', 'b@x.com']), []); // 2 pending, ceiling 3
    await expect(createCampaign(user.id, input(sender.id, ['c@x.com', 'd@x.com']), [])).rejects.toMatchObject({ status: 429, code: 'TOO_MANY_PENDING' });
    expect(await prisma.email.count({ where: { userId: user.id } })).toBe(2);
    expect(await prisma.campaign.count({ where: { userId: user.id } })).toBe(1);
  });

  it('counts only emails still waiting: sent mail frees the budget', async () => {
    const { user, sender } = await seed();
    await createCampaign(user.id, input(sender.id, ['a@x.com', 'b@x.com', 'c@x.com']), []);
    await expect(createCampaign(user.id, input(sender.id, ['d@x.com']), [])).rejects.toMatchObject({ status: 429 });
    await prisma.email.updateMany({ where: { userId: user.id }, data: { status: 'SENT' } });
    await expect(createCampaign(user.id, input(sender.id, ['d@x.com']), [])).resolves.toMatchObject({ count: 1 });
  });

  it("does not let one user's backlog block another user", async () => {
    const a = await seed();
    const b = await seed();
    await createCampaign(a.user.id, input(a.sender.id, ['a@x.com', 'b@x.com', 'c@x.com']), []);
    await expect(createCampaign(b.user.id, input(a.sender.id, ['z@x.com']), [])).resolves.toMatchObject({ count: 1 });
  });

  it('enforces a per-user attachment storage quota', async () => {
    const { user, sender } = await seed();
    const big = { filename: 'big.bin', mimeType: 'application/octet-stream', size: 2 * 1024 * 1024, storagePath: 'nowhere' };
    await expect(createCampaign(user.id, input(sender.id, ['a@x.com']), [big])).rejects.toMatchObject({ status: 413, code: 'UPLOAD_QUOTA' });

    const small = { filename: 's.bin', mimeType: 'application/octet-stream', size: 600 * 1024, storagePath: 'nowhere' };
    await createCampaign(user.id, input(sender.id, ['a@x.com']), [small]);
    await expect(createCampaign(user.id, input(sender.id, ['b@x.com']), [small])).rejects.toMatchObject({ status: 413 }); // 1.2 MB total > 1 MB
  });
});
