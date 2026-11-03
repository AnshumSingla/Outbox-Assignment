import type { Attachment, Campaign, Email, Prisma, Sender } from '@prisma/client';
import type { EmailDetail, EmailListItem, ListEmailsQuery, Paginated } from '@reachinbox/shared';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { snippetOf } from '../../lib/html';
import { searchEmailIds, TAB_STATUSES } from '../search/search.service';

type EmailRow = Email & { campaign: Campaign & { attachments?: Attachment[] }; sender: Sender };

export function toListItem(e: EmailRow): EmailListItem {
  return {
    id: e.id,
    campaignId: e.campaignId,
    toEmail: e.toEmail,
    subject: e.campaign.subject,
    snippet: snippetOf(e.campaign.bodyText),
    status: e.status,
    scheduledAt: e.scheduledAt.toISOString(),
    sentAt: e.sentAt?.toISOString() ?? null,
    starred: e.starred,
    archived: e.archived,
    senderEmail: e.sender.email,
    deferrals: e.deferrals,
  };
}

/** Raw nodemailer errors can contain the shared sender's SMTP host, ports or server file paths. Users see a safe summary. */
function publicError(raw: string | null): string | null {
  if (!raw) return null;
  if (raw.startsWith('Interrupted')) return raw;
  return 'The mail server could not deliver this message. The operator can see the technical details in the worker logs.';
}

export function toDetail(e: EmailRow): EmailDetail {
  return {
    ...toListItem(e),
    senderName: e.sender.name,
    bodyHtml: e.campaign.bodyHtml,
    attempts: e.attempts,
    lastError: publicError(e.lastError),
    messageId: e.messageId,
    previewUrl: e.previewUrl,
    attachments: (e.campaign.attachments ?? []).map((a) => ({
      id: a.id,
      filename: a.filename,
      mimeType: a.mimeType,
      size: a.size,
      url: `/api/attachments/${a.id}`,
    })),
  };
}

const include = { campaign: true, sender: true } satisfies Prisma.EmailInclude;

function dbWhere(userId: string, q: ListEmailsQuery): Prisma.EmailWhereInput {
  const statuses = q.status && TAB_STATUSES[q.tab].includes(q.status) ? [q.status] : TAB_STATUSES[q.tab];
  const dateField = q.tab === 'sent' ? 'sentAt' : 'scheduledAt';
  return {
    userId,
    status: { in: statuses },
    trashed: false,
    archived: q.archived ?? false,
    ...(q.senderId ? { senderId: q.senderId } : {}),
    ...(q.starred ? { starred: true } : {}),
    ...(q.from || q.to ? { [dateField]: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
  };
}

export async function listEmails(userId: string, q: ListEmailsQuery): Promise<Paginated<EmailListItem>> {
  const search = q.q?.trim();

  if (search) {
    try {
      const { ids, total } = await searchEmailIds({
        userId,
        tab: q.tab,
        q: search,
        ...(q.status ? { status: q.status } : {}),
        ...(q.senderId ? { senderId: q.senderId } : {}),
        ...(q.from ? { from: q.from } : {}),
        ...(q.to ? { to: q.to } : {}),
        ...(q.starred ? { starred: true } : {}),
        archived: q.archived ?? false,
        page: q.page,
        pageSize: q.pageSize,
      });
      // Hydrate from Postgres so the rows are always fresh, then keep Elasticsearch's relevance order.
      const rows = await prisma.email.findMany({ where: { id: { in: ids }, userId, trashed: false, archived: q.archived ?? false }, include });
      const byId = new Map(rows.map((r) => [r.id, r]));
      const items = ids.map((id) => byId.get(id)).filter((r): r is EmailRow => !!r).map(toListItem);
      return { items, total, page: q.page, pageSize: q.pageSize };
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'elasticsearch unavailable, falling back to database search');
    }
  }

  const where: Prisma.EmailWhereInput = {
    ...dbWhere(userId, q),
    ...(search
      ? {
          OR: [
            { toEmail: { contains: search, mode: 'insensitive' } },
            { campaign: { subject: { contains: search, mode: 'insensitive' } } },
            { campaign: { bodyText: { contains: search, mode: 'insensitive' } } },
          ],
        }
      : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.email.findMany({
      where,
      include,
      orderBy: q.tab === 'sent' ? [{ sentAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }] : [{ scheduledAt: 'asc' }, { id: 'asc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
    prisma.email.count({ where }),
  ]);
  return { items: rows.map(toListItem), total, page: q.page, pageSize: q.pageSize };
}

export async function countEmails(userId: string) {
  const base = { userId, trashed: false, archived: false };
  const [scheduled, sent] = await Promise.all([
    prisma.email.count({ where: { ...base, status: { in: TAB_STATUSES.scheduled } } }),
    prisma.email.count({ where: { ...base, status: { in: TAB_STATUSES.sent } } }),
  ]);
  return { scheduled, sent };
}

export async function getEmail(userId: string, id: string): Promise<EmailDetail | null> {
  const row = await prisma.email.findFirst({
    where: { id, userId, trashed: false },
    include: { campaign: { include: { attachments: true } }, sender: true },
  });
  return row ? toDetail(row) : null;
}
