import nodemailer, { type Transporter } from 'nodemailer';
import type { Sender } from '@prisma/client';

const transports = new Map<string, Transporter>();

/** One pooled SMTP transport per sender, reused across jobs. */
export function transportFor(sender: Sender): Transporter {
  const cached = transports.get(sender.id);
  if (cached) return cached;
  const transport = nodemailer.createTransport({
    host: sender.smtpHost,
    port: sender.smtpPort,
    secure: sender.smtpSecure,
    auth: { user: sender.smtpUser, pass: sender.smtpPass },
    pool: true,
    maxConnections: 2,
    // keep a hung SMTP server from holding the sender slot past its 30 s lease
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  transports.set(sender.id, transport);
  return transport;
}

export function closeTransports(): void {
  for (const t of transports.values()) t.close();
  transports.clear();
}

export function previewUrlOf(info: unknown): string | null {
  const url = nodemailer.getTestMessageUrl(info as never);
  return url || null;
}
