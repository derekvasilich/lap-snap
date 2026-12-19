/**
 * Buyer emails. Each returns a subject, HTML (inline styles: email clients ignore stylesheets)
 * and a plain-text version. Every value put into the HTML is escaped.
 */
import type { TaxLine } from '@lapsnap/core';
import { formatPrice } from '../format';
import type { EmailMessage } from './mailer';

const BRAND = '#e4002b'; // globals.css --color-brand
const INK = '#111418'; // --color-ink
const MUTED = '#71717a';

export function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en-CA"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${escapeHtml(title)}</title></head>
<body style="margin:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:24px 12px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;padding:28px">
<tr><td>
<div style="font-size:22px;font-weight:900;letter-spacing:-0.5px">Lap<span style="color:${BRAND}">Snap</span></div>
${body}
</td></tr></table>
</td></tr></table>
</body></html>`;
}

function button(href: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0"><tr>
<td style="background:${BRAND};border-radius:8px"><a href="${escapeHtml(href)}" style="display:inline-block;padding:14px 28px;color:#ffffff;font-weight:700;text-decoration:none;font-size:16px">${escapeHtml(label)}</a></td>
</tr></table>`;
}

export interface OrderConfirmation {
  to: string;
  downloadUrl: string;
  lostLinkUrl: string;
  refundPolicyUrl: string;
  currency: string;
  subtotalCents: number;
  serviceFeeCents: number;
  taxLines: TaxLine[];
  totalCents: number;
  /** Photos by photographer and event. */
  groups: { photographerName: string; eventName: string; photoCount: number }[];
  /** Thumbnail URLs of the photos bought (the first few are shown). */
  thumbnails: string[];
}

const MAX_THUMBNAILS = 8;

export function orderConfirmationEmail(order: OrderConfirmation): EmailMessage {
  const money = (cents: number) => formatPrice(cents, order.currency);
  const count = order.groups.reduce((n, g) => n + g.photoCount, 0);
  const events = [...new Set(order.groups.map((g) => g.eventName))];
  const subject =
    events.length === 1
      ? `Your ${events[0]} photos are ready`
      : `Your race photos are ready (${plural(count, 'photo')})`;

  const thumbs = order.thumbnails.slice(0, MAX_THUMBNAILS);
  const more = count - thumbs.length;
  const thumbHtml = thumbs.length
    ? `<div style="margin:16px 0">${thumbs
        .map(
          (src) =>
            `<img src="${escapeHtml(src)}" alt="" width="120" style="width:120px;height:auto;border-radius:6px;margin:0 6px 6px 0;display:inline-block;vertical-align:top">`,
        )
        .join('')}${
        more > 0
          ? `<div style="color:${MUTED};font-size:13px">and ${plural(more, 'more photo')}</div>`
          : ''
      }</div>`
    : '';

  const row = (label: string, value: string, bold = false) =>
    `<tr><td style="padding:4px 0;${bold ? 'font-weight:700;border-top:1px solid #e4e4e7;padding-top:8px' : ''}">${escapeHtml(label)}</td><td align="right" style="padding:4px 0;${bold ? 'font-weight:700;border-top:1px solid #e4e4e7;padding-top:8px' : ''}">${escapeHtml(value)}</td></tr>`;
  const taxRows = order.taxLines.map((t) => [
    `${t.type.toUpperCase()} (${t.ratePpm / 10_000}%)`,
    money(t.amountCents),
  ]);

  const html = layout(
    subject,
    `<h1 style="font-size:22px;margin:20px 0 8px">Your photos are ready</h1>
<p style="margin:0;color:${MUTED}">Thanks for supporting race photographers. Download your full-size photos any time from this link:</p>
${button(order.downloadUrl, `Get your ${plural(count, 'photo')}`)}
${thumbHtml}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;margin-top:8px">
${order.groups.map((g) => row(`${plural(g.photoCount, 'photo')} by ${g.photographerName} · ${g.eventName}`, '')).join('')}
${row('Photos', money(order.subtotalCents))}
${row('LapSnap service fee', money(order.serviceFeeCents))}
${taxRows.map(([label, value]) => row(label!, value!)).join('')}
${row('Total', money(order.totalCents), true)}
</table>
<p style="font-size:13px;color:${MUTED};margin-top:24px">Photographers receive their full price. Keep this email: the button above is your link to download your photos again. Lost it? Get a new one at <a href="${escapeHtml(order.lostLinkUrl)}" style="color:${MUTED}">${escapeHtml(order.lostLinkUrl)}</a>. Something wrong with a photo? See our <a href="${escapeHtml(order.refundPolicyUrl)}" style="color:${MUTED}">refund policy</a>.</p>`,
  );

  const text = [
    'Your photos are ready',
    '',
    `Download your ${plural(count, 'photo')}: ${order.downloadUrl}`,
    '',
    ...order.groups.map(
      (g) => `${plural(g.photoCount, 'photo')} by ${g.photographerName} · ${g.eventName}`,
    ),
    '',
    `Photos: ${money(order.subtotalCents)}`,
    `LapSnap service fee: ${money(order.serviceFeeCents)}`,
    ...taxRows.map(([label, value]) => `${label}: ${value}`),
    `Total: ${money(order.totalCents)}`,
    '',
    `Keep this email: the link above is how you download your photos again. Lost it? ${order.lostLinkUrl}`,
    `Something wrong with a photo? Refund policy: ${order.refundPolicyUrl}`,
  ].join('\n');

  return { to: order.to, subject, html, text };
}

export interface OrderLink {
  paidAt: Date;
  eventNames: string[];
  photoCount: number;
  downloadUrl: string;
}

/** "Lost your link?": every paid order for an email address. */
export function orderLinksEmail(to: string, orders: OrderLink[]): EmailMessage {
  const date = (d: Date) =>
    d.toLocaleDateString('en-CA', { year: 'numeric', month: 'long', day: 'numeric' });
  const subject = orders.length === 1 ? 'Your LapSnap photo link' : 'Your LapSnap photo links';
  const items = orders
    .map(
      (o) =>
        `<tr><td style="padding:12px 0;border-top:1px solid #e4e4e7">
<div style="font-weight:700">${escapeHtml(o.eventNames.join(', '))}</div>
<div style="color:${MUTED};font-size:13px">${escapeHtml(`${plural(o.photoCount, 'photo')} · bought ${date(o.paidAt)}`)}</div>
<a href="${escapeHtml(o.downloadUrl)}" style="color:${BRAND};font-weight:700;font-size:14px">Download your photos</a>
</td></tr>`,
    )
    .join('');
  const html = layout(
    subject,
    `<h1 style="font-size:22px;margin:20px 0 8px">Here ${orders.length === 1 ? 'is your link' : 'are your links'}</h1>
<p style="margin:0 0 12px;color:${MUTED}">Someone (hopefully you) asked for the download links for photos bought with this email address.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${items}</table>
<p style="font-size:13px;color:${MUTED};margin-top:24px">Didn't ask for this? You can ignore it: the links only go to this inbox.</p>`,
  );
  const text = [
    subject,
    '',
    ...orders.flatMap((o) => [
      `${o.eventNames.join(', ')}: ${plural(o.photoCount, 'photo')}, bought ${date(o.paidAt)}`,
      o.downloadUrl,
      '',
    ]),
    "Didn't ask for this? You can ignore it: the links only go to this inbox.",
  ].join('\n');
  return { to, subject, html, text };
}

export interface ClaimConfirmation {
  to: string;
  riderName: string;
  eventName: string;
  /** Confirms the claim (a page with a button: mail scanners open links). */
  confirmUrl: string;
  /** A crop of the rider they said is them. */
  cropUrl: string;
  hours: number;
}

/** "That's me": the rider confirms it from their inbox before it goes to the photographer. */
export function claimConfirmationEmail(claim: ClaimConfirmation): EmailMessage {
  const subject = `Is this you, ${claim.riderName}?`;
  const ignore =
    "Didn't ask for this? Ignore it: nothing is sent to the photographer unless you confirm.";
  const html = layout(
    subject,
    `<h1 style="font-size:22px;margin:20px 0 8px">${escapeHtml(subject)}</h1>
<p style="margin:0 0 12px;color:${MUTED}">You said this rider at ${escapeHtml(claim.eventName)} is you. Confirm it and we'll ask the photographer to tag you, so the photo shows up in your Race Story.</p>
<img src="${escapeHtml(claim.cropUrl)}" alt="The rider you said is you" width="160" style="display:block;border-radius:8px;max-width:160px">
${button(claim.confirmUrl, "Yes, it's me")}
<p style="font-size:13px;color:${MUTED}">The link works for ${claim.hours} hours. ${escapeHtml(ignore)}</p>`,
  );
  const text = [
    subject,
    '',
    `You said a rider at ${claim.eventName} is you. Confirm it and we'll ask the photographer to tag you:`,
    claim.confirmUrl,
    '',
    `The link works for ${claim.hours} hours. ${ignore}`,
  ].join('\n');
  return { to: claim.to, subject, html, text };
}

export interface RemovalRequestNotice {
  /** Support's inbox. */
  to: string;
  photoUrl: string;
  requesterEmail: string;
  reason: string;
  details: string | null;
  eventName: string;
  photographerName: string;
}

/** To support: someone asked for a photo to come down. Handled by hand for now. */
export function removalRequestEmail(notice: RemovalRequestNotice): EmailMessage {
  const subject = `Removal request: ${notice.reason}`;
  const rows: [string, string][] = [
    ['From', notice.requesterEmail],
    ['Reason', notice.reason],
    ['Details', notice.details ?? '(none)'],
    ['Event', notice.eventName],
    ['Photographer', notice.photographerName],
    ['Photo', notice.photoUrl],
  ];
  const html = layout(
    subject,
    `<h1 style="font-size:22px;margin:20px 0 8px">${escapeHtml(subject)}</h1>
<table role="presentation" cellpadding="0" cellspacing="0" style="font-size:14px">${rows
      .map(
        ([k, v]) =>
          `<tr><td style="padding:4px 12px 4px 0;color:${MUTED};vertical-align:top">${k}</td><td style="padding:4px 0">${escapeHtml(v)}</td></tr>`,
      )
      .join('')}</table>
${button(notice.photoUrl, 'See the photo')}
<p style="font-size:13px;color:${MUTED}">Hide it from the photographer's gallery if it should come down, tell the photographer why, and reply to the requester.</p>`,
  );
  const text = [subject, '', ...rows.map(([k, v]) => `${k}: ${v}`)].join('\n');
  return { to: notice.to, subject, html, text };
}
