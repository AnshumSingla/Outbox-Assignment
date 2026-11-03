import { z } from 'zod';

export const EMAIL_STATUSES = ['SCHEDULED', 'SENDING', 'SENT', 'FAILED', 'CANCELLED'] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

/** RFC 5321 maximum length of an address. */
export const EMAIL_MAX_LENGTH = 254;

/**
 * Domain labels exclude '.', so every character of the input can be matched in exactly one way and
 * the engine never has to backtrack across label boundaries (a previous pattern whose classes both
 * accepted '.' took quadratic time on a hostile input, which is a denial of service on a single
 * threaded server). Labels must be non-empty and the final label at least two characters.
 */
export const EMAIL_REGEX = /^[^\s@<>()[\]\\,;:"]+@(?:[^\s@<>()[\]\\,;:".]+\.)+[^\s@<>()[\]\\,;:".]{2,}$/;

/**
 * The length is checked on the raw string BEFORE trim/lowercase/regex run. Zod evaluates every check of
 * one string schema even after one failed, so the cap has to live in a separate stage (`pipe` stops
 * when the first stage fails) or an oversized value would still reach the regex.
 */
export const emailAddress = z
  .string()
  .max(EMAIL_MAX_LENGTH + 64, 'Email address is too long')
  .pipe(z.string().trim().toLowerCase().max(EMAIL_MAX_LENGTH, 'Email address is too long').regex(EMAIL_REGEX, 'Enter a valid email address'));

/** Extracts unique, valid, lowercased addresses from free text (CSV, pasted list, one-per-line...). */
export function extractEmails(text: string): string[] {
  const seen = new Set<string>();
  // Tokenise first (linear), then test only short tokens: no regex ever scans the whole input.
  for (const token of text.split(/[\s,;:"'<>()[\]\\]+/)) {
    if (!token || token.length > EMAIL_MAX_LENGTH) continue;
    const e = token.toLowerCase();
    if (EMAIL_REGEX.test(e)) seen.add(e);
  }
  return [...seen];
}

/** Query-string booleans: "true"/"1" are true, anything else ("false", "0", "") is false. z.coerce.boolean() would make "false" true. */
const queryBoolean = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

// ---------- auth ----------
export const signupSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(80),
  email: emailAddress,
  password: z.string().min(8, 'Use at least 8 characters').max(128),
});
export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z.object({
  email: emailAddress,
  password: z.string().min(1, 'Password is required'),
});
export type LoginInput = z.infer<typeof loginSchema>;

// ---------- campaigns ----------
export const createCampaignSchema = z.object({
  senderId: z.string().min(1, 'Choose a sender'),
  subject: z.string().trim().min(1, 'Subject is required').max(200),
  bodyHtml: z.string().min(1, 'Write a message'),
  recipients: z.array(emailAddress).min(1, 'Add at least one recipient').max(5000, 'Max 5000 recipients per batch'),
  /** ISO timestamp. Omit to send as soon as possible. */
  startAt: z.string().datetime({ offset: true }).optional(),
  /** Gap between two emails, in seconds. */
  delaySeconds: z.number().min(0).max(3600),
  /** Max emails per hour for this batch. */
  hourlyLimit: z.number().int().min(1),
});
export type CreateCampaignInput = z.infer<typeof createCampaignSchema>;

// ---------- emails ----------
export const listEmailsQuerySchema = z.object({
  tab: z.enum(['scheduled', 'sent']).default('scheduled'),
  q: z.string().trim().max(200).optional(),
  status: z.enum(EMAIL_STATUSES).optional(),
  senderId: z.string().optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  starred: queryBoolean.optional(),
  archived: queryBoolean.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type ListEmailsQuery = z.infer<typeof listEmailsQuerySchema>;

export const patchEmailSchema = z
  .object({ starred: z.boolean().optional(), archived: z.boolean().optional() })
  .refine((v) => v.starred !== undefined || v.archived !== undefined, 'Nothing to update');
export type PatchEmailInput = z.infer<typeof patchEmailSchema>;
