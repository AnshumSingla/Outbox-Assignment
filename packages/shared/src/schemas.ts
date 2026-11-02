import { z } from 'zod';

export const EMAIL_STATUSES = ['SCHEDULED', 'SENDING', 'SENT', 'FAILED', 'CANCELLED'] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

export const EMAIL_REGEX = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;

export const emailAddress = z.string().trim().toLowerCase().regex(EMAIL_REGEX, 'Enter a valid email address');

/** Extracts unique, valid, lowercased addresses from free text (CSV, pasted list, one-per-line...). */
export function extractEmails(text: string): string[] {
  const found = text.match(/[^\s@<>()[\]\\,;:"']+@[^\s@<>()[\]\\,;:"']+\.[^\s@<>()[\]\\,;:"']{2,}/g) ?? [];
  const seen = new Set<string>();
  for (const raw of found) {
    const e = raw.toLowerCase();
    if (EMAIL_REGEX.test(e)) seen.add(e);
  }
  return [...seen];
}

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
  starred: z.coerce.boolean().optional(),
  archived: z.coerce.boolean().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type ListEmailsQuery = z.infer<typeof listEmailsQuerySchema>;

export const patchEmailSchema = z
  .object({ starred: z.boolean().optional(), archived: z.boolean().optional() })
  .refine((v) => v.starred !== undefined || v.archived !== undefined, 'Nothing to update');
export type PatchEmailInput = z.infer<typeof patchEmailSchema>;
