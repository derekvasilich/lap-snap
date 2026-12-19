/**
 * Sending email: SES in AWS, Mailpit locally (inbox at http://localhost:8025), or the console
 * when neither is set up. Templates live in ./templates.ts.
 */
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface Mailer {
  send(message: EmailMessage): Promise<void>;
}

/** "LapSnap <orders@lapsnap.ca>" → name and address. */
export function parseSender(from: string): { name: string; email: string } {
  const match = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(from);
  return match ? { name: match[1]!, email: match[2]! } : { name: '', email: from.trim() };
}

export function sesMailer(client: Pick<SESv2Client, 'send'>, from: string): Mailer {
  return {
    async send(message) {
      await client.send(
        new SendEmailCommand({
          FromEmailAddress: from,
          Destination: { ToAddresses: [message.to] },
          Content: {
            Simple: {
              Subject: { Data: message.subject, Charset: 'UTF-8' },
              Body: {
                Html: { Data: message.html, Charset: 'UTF-8' },
                Text: { Data: message.text, Charset: 'UTF-8' },
              },
            },
          },
        }),
      );
    },
  };
}

/** Mailpit's HTTP send API (docker compose): every email lands in its local inbox. */
export function mailpitMailer(baseUrl: string, from: string, fetchImpl = fetch): Mailer {
  const sender = parseSender(from);
  return {
    async send(message) {
      const res = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/api/v1/send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          From: { Email: sender.email, Name: sender.name },
          To: [{ Email: message.to }],
          Subject: message.subject,
          HTML: message.html,
          Text: message.text,
        }),
      });
      if (!res.ok) throw new Error(`Mailpit refused the email: HTTP ${res.status}`);
    },
  };
}

export function consoleMailer(log: Pick<Console, 'info'> = console): Mailer {
  return {
    async send(message) {
      log.info(
        `[email not sent: no EMAIL_FROM] to ${message.to}: ${message.subject}\n${message.text}`,
      );
    },
  };
}

export const DEV_SENDER = 'LapSnap <orders@lapsnap.test>';

export function mailerFromEnv(env: Record<string, string | undefined> = process.env): Mailer {
  if (env.MAILPIT_URL) return mailpitMailer(env.MAILPIT_URL, env.EMAIL_FROM ?? DEV_SENDER);
  if (env.EMAIL_FROM) return sesMailer(new SESv2Client({}), env.EMAIL_FROM);
  return consoleMailer();
}
