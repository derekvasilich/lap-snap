import { SendEmailCommand } from '@aws-sdk/client-sesv2';
import { describe, expect, it, vi } from 'vitest';
import {
  consoleMailer,
  DEV_SENDER,
  mailerFromEnv,
  mailpitMailer,
  parseSender,
  sesMailer,
  type EmailMessage,
} from './mailer';

const message: EmailMessage = {
  to: 'racer@example.com',
  subject: 'Your photos',
  html: '<p>hi</p>',
  text: 'hi',
};

describe('mailers', () => {
  it('reads "Name <address>" senders', () => {
    expect(parseSender('LapSnap <orders@lapsnap.ca>')).toEqual({
      name: 'LapSnap',
      email: 'orders@lapsnap.ca',
    });
    expect(parseSender(' orders@lapsnap.ca ')).toEqual({ name: '', email: 'orders@lapsnap.ca' });
  });

  it('sends through SES with HTML and text bodies', async () => {
    const send = vi.fn().mockResolvedValue({});
    await sesMailer({ send } as never, 'LapSnap <orders@lapsnap.ca>').send(message);
    const command = send.mock.calls[0]![0] as SendEmailCommand;
    expect(command).toBeInstanceOf(SendEmailCommand);
    expect(command.input).toMatchObject({
      FromEmailAddress: 'LapSnap <orders@lapsnap.ca>',
      Destination: { ToAddresses: ['racer@example.com'] },
      Content: {
        Simple: {
          Subject: { Data: 'Your photos' },
          Body: { Html: { Data: '<p>hi</p>' }, Text: { Data: 'hi' } },
        },
      },
    });
  });

  it("posts to Mailpit's send API, and fails loudly when it refuses", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    await mailpitMailer('http://localhost:8025/', DEV_SENDER, fetchImpl).send(message);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('http://localhost:8025/api/v1/send');
    expect(JSON.parse(init.body)).toEqual({
      From: { Email: 'orders@lapsnap.test', Name: 'LapSnap' },
      To: [{ Email: 'racer@example.com' }],
      Subject: 'Your photos',
      HTML: '<p>hi</p>',
      Text: 'hi',
    });
    fetchImpl.mockResolvedValueOnce(new Response('no', { status: 500 }));
    await expect(mailpitMailer('http://m', DEV_SENDER, fetchImpl).send(message)).rejects.toThrow(
      /HTTP 500/,
    );
  });

  it('prints the email when nothing is set up', async () => {
    const log = { info: vi.fn() };
    await consoleMailer(log).send(message);
    expect(log.info.mock.calls[0]![0]).toContain('racer@example.com: Your photos');
  });

  it('picks Mailpit, then SES, then the console from the environment', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    await mailerFromEnv({ MAILPIT_URL: 'http://mailpit:8025' }).send(message);
    expect(fetchSpy.mock.calls[0]![0]).toBe('http://mailpit:8025/api/v1/send');
    fetchSpy.mockRestore();
    expect(mailerFromEnv({ EMAIL_FROM: 'orders@lapsnap.ca' })).toHaveProperty('send');
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await mailerFromEnv({}).send(message);
    expect(info).toHaveBeenCalledOnce();
    info.mockRestore();
  });
});
