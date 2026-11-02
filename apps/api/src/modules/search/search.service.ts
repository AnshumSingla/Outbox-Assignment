import type { EmailStatus } from '@prisma/client';
import { es, EMAILS_INDEX } from '../../lib/elastic';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';

export const TAB_STATUSES: Record<'scheduled' | 'sent', EmailStatus[]> = {
  scheduled: ['SCHEDULED', 'SENDING'],
  sent: ['SENT', 'FAILED'],
};

export async function ensureIndex(): Promise<void> {
  const exists = await es.indices.exists({ index: EMAILS_INDEX });
  if (exists) return;
  await es.indices.create({
    index: EMAILS_INDEX,
    settings: { number_of_shards: 1, number_of_replicas: 0 },
    mappings: {
      properties: {
        userId: { type: 'keyword' },
        campaignId: { type: 'keyword' },
        senderId: { type: 'keyword' },
        senderEmail: { type: 'keyword' },
        toEmail: { type: 'text', fields: { keyword: { type: 'keyword' } } },
        subject: { type: 'text' },
        bodyText: { type: 'text' },
        status: { type: 'keyword' },
        scheduledAt: { type: 'date' },
        sentAt: { type: 'date' },
        starred: { type: 'boolean' },
        archived: { type: 'boolean' },
        trashed: { type: 'boolean' },
      },
    },
  });
  logger.info({ index: EMAILS_INDEX }, 'created elasticsearch index');
}

/**
 * Projects the CURRENT database row into the index. Because it always reads fresh state,
 * running it twice (or out of order) converges to the same document: indexing is idempotent.
 */
export async function indexEmailById(emailId: string): Promise<void> {
  const email = await prisma.email.findUnique({
    where: { id: emailId },
    include: { campaign: true, sender: true },
  });
  if (!email) {
    await es.delete({ index: EMAILS_INDEX, id: emailId }, { ignore: [404] });
    return;
  }
  await es.index({
    index: EMAILS_INDEX,
    id: email.id,
    document: {
      userId: email.userId,
      campaignId: email.campaignId,
      senderId: email.senderId,
      senderEmail: email.sender.email,
      toEmail: email.toEmail,
      subject: email.campaign.subject,
      bodyText: email.campaign.bodyText,
      status: email.status,
      scheduledAt: email.scheduledAt,
      sentAt: email.sentAt,
      starred: email.starred,
      archived: email.archived,
      trashed: email.trashed,
    },
  });
}

export interface SearchParams {
  userId: string;
  tab: 'scheduled' | 'sent';
  q: string;
  status?: EmailStatus;
  senderId?: string;
  from?: string;
  to?: string;
  starred?: boolean;
  archived: boolean;
  page: number;
  pageSize: number;
}

const escapeWildcard = (s: string) => s.replace(/[*?\\]/g, '\\$&');

export async function searchEmailIds(p: SearchParams): Promise<{ ids: string[]; total: number }> {
  const dateField = p.tab === 'sent' ? 'sentAt' : 'scheduledAt';
  const statuses = p.status && TAB_STATUSES[p.tab].includes(p.status) ? [p.status] : TAB_STATUSES[p.tab];
  const filter: object[] = [
    { term: { userId: p.userId } },
    { terms: { status: statuses } },
    { term: { trashed: false } },
    { term: { archived: p.archived } },
  ];
  if (p.senderId) filter.push({ term: { senderId: p.senderId } });
  if (p.starred) filter.push({ term: { starred: true } });
  if (p.from || p.to) filter.push({ range: { [dateField]: { ...(p.from ? { gte: p.from } : {}), ...(p.to ? { lte: p.to } : {}) } } });

  const q = p.q.trim();
  const res = await es.search({
    index: EMAILS_INDEX,
    from: (p.page - 1) * p.pageSize,
    size: p.pageSize,
    track_total_hits: true,
    query: {
      bool: {
        filter,
        should: [
          { multi_match: { query: q, fields: ['toEmail^3', 'subject^2', 'bodyText'], fuzziness: 'AUTO', operator: 'and' } },
          { wildcard: { 'toEmail.keyword': { value: `*${escapeWildcard(q.toLowerCase())}*` } } },
          { match_phrase_prefix: { subject: q } },
        ],
        minimum_should_match: 1,
      },
    },
    sort: [{ _score: { order: 'desc' } }, { [dateField]: { order: p.tab === 'sent' ? 'desc' : 'asc', unmapped_type: 'date' } }],
    _source: false,
  });

  const total = typeof res.hits.total === 'number' ? res.hits.total : (res.hits.total?.value ?? 0);
  return { ids: res.hits.hits.map((h) => h._id as string), total };
}
