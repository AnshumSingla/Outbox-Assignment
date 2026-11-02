import { prisma } from '../lib/prisma';
import { es, EMAILS_INDEX } from '../lib/elastic';
import { ensureIndex, indexEmailById } from '../modules/search/search.service';

/** Rebuilds the Elasticsearch index from Postgres (the source of truth). */
async function main() {
  await es.indices.delete({ index: EMAILS_INDEX }, { ignore: [404] });
  await ensureIndex();

  let cursor: string | undefined;
  let count = 0;
  for (;;) {
    const rows = await prisma.email.findMany({
      select: { id: true },
      orderBy: { id: 'asc' },
      take: 500,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (rows.length === 0) break;
    await Promise.all(rows.map((r) => indexEmailById(r.id)));
    count += rows.length;
    cursor = rows[rows.length - 1]!.id;
  }
  await es.indices.refresh({ index: EMAILS_INDEX });
  console.log(`Reindexed ${count} emails`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
