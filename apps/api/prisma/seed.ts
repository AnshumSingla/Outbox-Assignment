import nodemailer from 'nodemailer';
import { env } from '../src/config/env';
import { prisma } from '../src/lib/prisma';

/**
 * Creates Ethereal SMTP mailboxes (fake SMTP, nothing is delivered to real inboxes) until there are
 * SENDER_COUNT of them. Safe to run repeatedly.
 */
async function main() {
  let count = await prisma.sender.count();
  if (count >= env.SENDER_COUNT) {
    console.log(`Already have ${count} sender(s), nothing to do.`);
    return;
  }

  // Ethereal occasionally hands back an address we already stored, so retry a few times.
  for (let attempt = 0; attempt < env.SENDER_COUNT * 4 && count < env.SENDER_COUNT; attempt++) {
    const account = await nodemailer.createTestAccount();
    if (await prisma.sender.findUnique({ where: { email: account.user } })) continue;

    const name = `Sender ${count + 1}`;
    await prisma.sender.create({
      data: {
        name,
        email: account.user,
        smtpHost: account.smtp.host,
        smtpPort: account.smtp.port,
        smtpSecure: account.smtp.secure,
        smtpUser: account.user,
        smtpPass: account.pass,
      },
    });
    count++;
    console.log(`Created ${name}: ${account.user}`);
  }
  console.log("Sent mail is viewable via each message's preview link in the dashboard, or at https://ethereal.email/login.");
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
