/** Display formatting for race data. All inputs are integer milliseconds. */

/** 3_203_495 → "53:23.5"; 3_723_000 → "1:02:03.0". Tenths are truncated, like timing systems. */
export function formatDuration(ms: number | null | undefined): string {
  if (ms == null) return '—';
  const sign = ms < 0 ? '-' : '';
  const abs = Math.abs(ms);
  const tenths = Math.floor(abs / 100) % 10;
  const totalSeconds = Math.floor(abs / 1000);
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60) % 60;
  const h = Math.floor(totalSeconds / 3600);
  const ss = String(s).padStart(2, '0');
  return h > 0
    ? `${sign}${h}:${String(m).padStart(2, '0')}:${ss}.${tenths}`
    : `${sign}${m}:${ss}.${tenths}`;
}

/** Gap to the leader: "+12.3", "+1:04.0", or "Leader" at zero. */
export function formatGap(ms: number | null | undefined): string {
  if (ms == null) return '—';
  if (ms === 0) return 'Leader';
  if (ms < 60_000) return `+${(Math.floor(ms / 100) / 10).toFixed(1)}`;
  return `+${formatDuration(ms)}`;
}

/** 1 → "1st", 2 → "2nd", 11 → "11th", 22 → "22nd". */
export function ordinal(n: number | null | undefined): string {
  if (n == null) return '—';
  const mod100 = n % 100;
  const suffix =
    mod100 >= 11 && mod100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
  return `${n}${suffix}`;
}

const STATUS_LABELS: Record<string, string> = {
  finished: '',
  pulled: 'Pulled',
  lapped: 'Lapped',
  dnf: 'DNF',
  dns: 'DNS',
  dsq: 'DSQ',
  unknown: '',
};

/** Result column: "3rd", "DNF", "Pulled (−2 laps)". */
export function resultLabel(p: {
  status: string;
  finalPlace: number | null;
  lapsCompleted: number | null;
  leaderLaps?: number | null;
}): string {
  if (p.status === 'finished' && p.finalPlace != null) return ordinal(p.finalPlace);
  const label = STATUS_LABELS[p.status] ?? p.status.toUpperCase();
  if (p.status === 'pulled') {
    const down = (p.leaderLaps ?? 0) - (p.lapsCompleted ?? 0);
    const place = p.finalPlace != null ? `${ordinal(p.finalPlace)} · ` : '';
    return down > 0
      ? `${place}${label} (−${down} ${down === 1 ? 'lap' : 'laps'})`
      : `${place}${label}`;
  }
  return label || '—';
}

/** "2025-10-05" → "Sun, Oct 5, 2025" (dates are calendar dates, not instants). */
export function formatEventDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Intl.DateTimeFormat('en-CA', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** Prices: 1099 → "$10.99". */
export function formatPrice(cents: number, currency = 'CAD'): string {
  return new Intl.NumberFormat('en-CA', { style: 'currency', currency }).format(cents / 100);
}

const DISCIPLINES: Record<string, string> = {
  cx: 'Cyclocross',
  xc_mtb: 'XC MTB',
  xcc_mtb: 'XCC MTB',
  enduro: 'Enduro',
  dh: 'Downhill',
  crit: 'Criterium',
  road: 'Road',
  gravel: 'Gravel',
  track: 'Track',
  other: 'Cycling',
};

/** Timing companies by the site their results are on, so a results link can credit them. */
const TIMERS: [RegExp, string][] = [
  [/(^|\.)zone4\.ca$/, 'Zone4'],
  [/(^|\.)racetiming\.ca$/, 'racetiming.ca'],
  [/(^|\.)raceresult\.com$/, 'RaceResult'],
  [/(^|\.)timeral\.(info|ca)$/, 'Timer Al'],
];

/**
 * "Official results by Timer Al" for a results link, or plain "Official results" when the
 * host isn't a timing company (CrossMgr pages live on clubs' own sites).
 */
export function resultsLinkLabel(url: string): string {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return 'Official results';
  }
  const timer = TIMERS.find(([re]) => re.test(host))?.[1];
  return timer ? `Official results by ${timer}` : 'Official results';
}

export function disciplineLabel(d: string | null | undefined): string {
  return (d && DISCIPLINES[d]) || 'Cycling';
}

export const GALLERY_STATE_LABELS: Record<string, string> = {
  draft: 'Draft',
  uploading: 'Uploading',
  processing: 'Processing',
  review: 'Ready for review',
  published: 'Published',
  archived: 'Archived',
};

/** Time of day a photo was taken, in the event's time zone, e.g. "10:12:33". */
export function formatCaptureTime(at: Date | null, timeZone = 'America/Toronto'): string {
  if (!at) return 'No capture time';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(at);
}

/** Clock time of a start, in the event's time zone, e.g. "10:30 a.m.". */
export function formatStartTime(at: Date, timeZone = 'America/Toronto'): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, hour: 'numeric', minute: '2-digit' }).format(
    at,
  );
}

/** A camera clock correction for people: +3_620_000 → "1:00:20 slow"; -45_000 → "0:45 fast". */
export function describeClockOffset(offsetMs: number | null): string {
  if (offsetMs === null) return 'Not solved yet';
  const s = Math.round(Math.abs(offsetMs) / 1000);
  if (s === 0) return 'Correct';
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  const sec = String(s % 60).padStart(2, '0');
  const amount = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
  // The correction is added to camera time: positive means the camera was behind.
  return `${amount} ${offsetMs > 0 ? 'slow' : 'fast'}`;
}

/** 187_400_000 → "187 MB"; 950_000 → "0.9 MB". */
export function formatMegabytes(bytes: number): string {
  const mb = bytes / 1_000_000;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb).toString()} MB`;
}
