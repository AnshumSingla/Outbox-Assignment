import { describe, expect, it } from 'vitest';
import { EMAIL_REGEX, emailAddress, extractEmails, listEmailsQuerySchema, loginSchema } from './schemas';

describe('email validation', () => {
  it('accepts ordinary addresses and normalises them', () => {
    expect(emailAddress.parse('  Alice@Example.COM ')).toBe('alice@example.com');
    expect(emailAddress.parse('a.b+tag@sub.example.co.uk')).toBe('a.b+tag@sub.example.co.uk');
  });

  it.each(['plain', 'a@b', 'a@b.c', 'a@@b.co', 'a b@c.co', 'a@b..co', 'a@.co', '<a@b.co>', 'a@b.co,c@d.co'])('rejects %s', (bad) => {
    expect(emailAddress.safeParse(bad).success).toBe(false);
  });

  it('rejects addresses longer than 254 characters without evaluating the regex on them', () => {
    const long = `${'a'.repeat(300)}@example.com`;
    expect(emailAddress.safeParse(long).success).toBe(false);
  });

  it('is immune to catastrophic backtracking (regression for the quadratic pattern)', () => {
    // 'a@' + many dots + a forbidden character made the previous regex run in O(n^2): ~minutes at 1 MB.
    const hostile = `a@${'.'.repeat(200_000)},`;
    const t0 = performance.now();
    expect(EMAIL_REGEX.test(hostile)).toBe(false);
    expect(emailAddress.safeParse(hostile).success).toBe(false);
    expect(loginSchema.safeParse({ email: hostile, password: 'x' }).success).toBe(false);
    expect(performance.now() - t0).toBeLessThan(250);
  });

  it('stays linear on other hostile shapes', () => {
    for (const hostile of [`a@${'b.'.repeat(100_000)},`, `${'a'.repeat(100_000)}`, `a@${'a'.repeat(100_000)}.`, `${'.'.repeat(100_000)}@`]) {
      const t0 = performance.now();
      EMAIL_REGEX.test(hostile);
      expect(performance.now() - t0).toBeLessThan(250);
    }
  });
});

describe('extractEmails', () => {
  it('finds unique addresses in CSV and free text', () => {
    const csv = 'name,email\nAnn,ann@x.com\nBob,"bob@y.org"\nAnn again,ANN@x.com\nnot an address\nCarl <carl@z.io>';
    expect(extractEmails(csv).sort()).toEqual(['ann@x.com', 'bob@y.org', 'carl@z.io']);
  });

  it('handles a huge input without hanging', () => {
    const t0 = performance.now();
    expect(extractEmails(`${'x'.repeat(2_000_000)} ok@x.com`)).toEqual(['ok@x.com']);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe('listEmailsQuerySchema booleans', () => {
  it('treats "false" as false (z.coerce.boolean() turned it into true)', () => {
    const q = listEmailsQuerySchema.parse({ tab: 'sent', starred: 'false', archived: 'true' });
    expect(q.starred).toBe(false);
    expect(q.archived).toBe(true);
  });
  it('rejects arbitrary values', () => {
    expect(listEmailsQuerySchema.safeParse({ tab: 'sent', starred: 'yes' }).success).toBe(false);
  });
});
