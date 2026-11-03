import 'dotenv/config';
import { z } from 'zod';

const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
  ELASTICSEARCH_URL: z.string().min(1).default('http://localhost:9200'),
  ELASTICSEARCH_INDEX: z.string().min(1).default('emails'),

  API_PORT: positiveInt(4000),
  WEB_ORIGIN: z.string().url().default('http://localhost:5173'),
  API_PUBLIC_URL: z.string().url().default('http://localhost:4000'),

  SESSION_SECRET: z.string().min(16, 'SESSION_SECRET must be at least 16 chars'),
  APP_SECRET: z.string().min(16, 'APP_SECRET must be at least 16 chars'),

  GOOGLE_CLIENT_ID: z.string().default(''),
  GOOGLE_CLIENT_SECRET: z.string().default(''),
  GOOGLE_REDIRECT_URI: z.string().url().default('http://localhost:4000/api/auth/google/callback'),

  SLACK_CLIENT_ID: z.string().default(''),
  SLACK_CLIENT_SECRET: z.string().default(''),

  WORKER_CONCURRENCY: positiveInt(5),
  MIN_SEND_INTERVAL_MS: z.coerce.number().int().min(0).default(2000),
  MAX_EMAILS_PER_HOUR_PER_SENDER: positiveInt(50),
  SENDER_COUNT: positiveInt(3),
  MAX_ATTACHMENT_MB: positiveInt(5),
  // Per-user ceilings so one account cannot exhaust the shared sender pool, queue or disk.
  MAX_PENDING_EMAILS_PER_USER: positiveInt(20000),
  MAX_UPLOAD_MB_PER_USER: positiveInt(200),
  // Attempts per minute per client IP on sign-up and login.
  AUTH_RATE_LIMIT_PER_MINUTE: positiveInt(30),
  // Comma separated emails allowed to open /admin/queues. Empty means nobody (fail closed).
  ADMIN_EMAILS: z
    .string()
    .default('')
    .transform((s) => s.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  throw new Error(`Invalid environment configuration:\n${issues}`);
}

export const env = parsed.data;
export type Env = typeof env;
export const isProd = env.NODE_ENV === 'production';
