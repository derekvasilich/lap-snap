import { describe, expect, it } from 'vitest';
import {
  claimConfirmationEmail,
  removalRequestEmail,
  escapeHtml,
  orderConfirmationEmail,
  orderLinksEmail,
  type OrderConfirmation,
} from './templates';

const order: OrderConfirmation = {
  to: 'racer@example.com',
  downloadUrl: 'https://lapsnap.example/downloads/tok123',
  lostLinkUrl: 'https://lapsnap.example/downloads',
  refundPolicyUrl: 'https://lapsnap.example/refunds',
  currency: 'CAD',
  subtotalCents: 3500,
  serviceFeeCents: 379,
  taxLines: [{ type: 'hst', ratePpm: 130_000, amountCents: 504 }],
  totalCents: 4383,
  groups: [{ photographerName: 'Lauren <Daniells>', eventName: 'Christie Cross', photoCount: 5 }],
  thumbnails: Array.from({ length: 10 }, (_, i) => `https://cdn.example/t${i}.jpg`),
};

describe('order confirmation email', () => {
  it('names the event, links the downloads, and shows the money', () => {
    const email = orderConfirmationEmail(order);
    expect(email.to).toBe('racer@example.com');
    expect(email.subject).toBe('Your Christie Cross photos are ready');
    expect(email.html).toContain('href="https://lapsnap.example/downloads/tok123"');
    expect(email.html).toContain('Get your 5 photos');
    for (const amount of ['$35.00', '$3.79', '$5.04', '$43.83', 'HST (13%)']) {
      expect(email.html).toContain(amount);
      expect(email.text).toContain(amount);
    }
    expect(email.text).toContain('https://lapsnap.example/downloads/tok123');
    expect(email.html).toContain('href="https://lapsnap.example/refunds"');
    expect(email.text).toContain('Refund policy: https://lapsnap.example/refunds');
  });

  it('shows up to 8 thumbnails and counts the rest', () => {
    const email = orderConfirmationEmail({
      ...order,
      groups: [{ ...order.groups[0]!, photoCount: 10 }],
    });
    expect(email.html.match(/<img /g)).toHaveLength(8);
    expect(email.html).toContain('and 2 more photos');
    expect(orderConfirmationEmail({ ...order, thumbnails: [] }).html).not.toContain('<img ');
  });

  it('escapes names in the HTML', () => {
    const email = orderConfirmationEmail(order);
    expect(email.html).toContain('Lauren &lt;Daniells&gt;');
    expect(email.html).not.toContain('<Daniells>');
  });

  it('counts photos across events when there are several', () => {
    const email = orderConfirmationEmail({
      ...order,
      groups: [
        { photographerName: 'A', eventName: 'Race 1', photoCount: 1 },
        { photographerName: 'B', eventName: 'Race 2', photoCount: 2 },
      ],
    });
    expect(email.subject).toBe('Your race photos are ready (3 photos)');
  });
});

describe('order links email', () => {
  it('lists each order with its link', () => {
    const email = orderLinksEmail('racer@example.com', [
      {
        paidAt: new Date('2026-10-26T15:00:00Z'),
        eventNames: ['Christie Cross'],
        photoCount: 5,
        downloadUrl: 'https://lapsnap.example/downloads/a',
      },
      {
        paidAt: new Date('2026-06-01T15:00:00Z'),
        eventNames: ['Hardwood', 'Thrill on the Hill'],
        photoCount: 1,
        downloadUrl: 'https://lapsnap.example/downloads/b',
      },
    ]);
    expect(email.subject).toBe('Your LapSnap photo links');
    expect(email.html).toContain('href="https://lapsnap.example/downloads/b"');
    expect(email.text).toContain('Hardwood, Thrill on the Hill: 1 photo, bought June 1, 2026');
    expect(email.text).toContain('Christie Cross: 5 photos, bought October 26, 2026');
  });

  it('uses the singular for one order', () => {
    const one = orderLinksEmail('r@example.com', [
      { paidAt: new Date(), eventNames: ['X'], photoCount: 2, downloadUrl: 'https://x/d/1' },
    ]);
    expect(one.subject).toBe('Your LapSnap photo link');
    expect(one.html).toContain('Here is your link');
  });

  it('escapes all the HTML special characters', () => {
    expect(escapeHtml(`<a href="x">Tom & Jerry's</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;',
    );
  });
});

describe('claim confirmation email', () => {
  it('shows the rider, links the confirmation, and escapes names', () => {
    const email = claimConfirmationEmail({
      to: 'jo@example.com',
      riderName: 'Jo <Peterborough>',
      eventName: 'Christie Cross',
      confirmUrl: 'https://lapsnap.example/claims/confirm?t=abc',
      cropUrl: 'https://lapsnap.example/api/riders/r1/crop?size=s',
      hours: 48,
    });
    expect(email.to).toBe('jo@example.com');
    expect(email.subject).toBe('Is this you, Jo <Peterborough>?');
    expect(email.html).toContain('Jo &lt;Peterborough&gt;');
    expect(email.html).toContain('href="https://lapsnap.example/claims/confirm?t=abc"');
    expect(email.html).toContain('src="https://lapsnap.example/api/riders/r1/crop?size=s"');
    expect(email.text).toContain('https://lapsnap.example/claims/confirm?t=abc');
    expect(email.text).toContain('48 hours');
  });
});

describe('removal request email', () => {
  it('gives support what it needs, escaped', () => {
    const email = removalRequestEmail({
      to: 'support@lapsnap.ca',
      photoUrl: 'https://lapsnap.example/photos/p1',
      requesterEmail: 'jo@example.com',
      reason: 'It’s me and I’d like it taken down',
      details: '<b>please</b>',
      eventName: 'Christie Cross',
      photographerName: 'Lauren',
    });
    expect(email.to).toBe('support@lapsnap.ca');
    expect(email.subject).toBe('Removal request: It’s me and I’d like it taken down');
    expect(email.html).toContain('&lt;b&gt;please&lt;/b&gt;');
    expect(email.html).toContain('href="https://lapsnap.example/photos/p1"');
    expect(email.text).toContain('From: jo@example.com');
    const bare = removalRequestEmail({
      ...{
        to: 's',
        photoUrl: 'u',
        requesterEmail: 'r',
        reason: 'x',
        details: null,
        eventName: 'e',
        photographerName: 'p',
      },
    });
    expect(bare.text).toContain('Details: (none)');
  });
});
