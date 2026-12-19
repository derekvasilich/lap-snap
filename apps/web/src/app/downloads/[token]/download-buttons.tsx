'use client';
import { useEffect, useRef, useState } from 'react';

const button =
  'block w-full rounded-lg bg-brand py-2 text-center text-sm font-semibold text-white hover:bg-brand-dark disabled:opacity-60';

/** Phones and tablets whose browser can hand a photo to the share sheet ("Save Image"). */
function canSaveToPhotos(): boolean {
  if (typeof navigator === 'undefined' || !navigator.canShare) return false;
  if (!window.matchMedia('(pointer: coarse)').matches) return false;
  try {
    return navigator.canShare({ files: [new File([''], 'x.jpg', { type: 'image/jpeg' })] });
  } catch {
    return false;
  }
}

type SaveState = 'idle' | 'fetching' | 'tap-again' | 'saved';

/**
 * One bought photo. On phones: "Save to Photos" through the share sheet, because a download
 * lands in the Files app on iPhones, not in Photos. Elsewhere: a plain download.
 */
export function SavePhotoButton({ href, fileName }: { href: string; fileName: string }) {
  const [shareable, setShareable] = useState(false);
  const [state, setState] = useState<SaveState>('idle');
  const file = useRef<File | null>(null);
  useEffect(() => setShareable(canSaveToPhotos()), []);

  if (!shareable) {
    return (
      <a href={href} download={fileName} className={button}>
        Download full size
      </a>
    );
  }

  async function share(photo: File) {
    try {
      await navigator.share({ files: [photo] });
      setState('saved');
    } catch (err) {
      // iOS only shares straight after a tap; a big photo can take longer to fetch than that.
      // Anything else (usually the buyer closing the share sheet) just resets the button.
      setState((err as Error).name === 'NotAllowedError' ? 'tap-again' : 'idle');
    }
  }

  async function save() {
    if (file.current) return share(file.current);
    setState('fetching');
    try {
      const res = await fetch(href);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      file.current = new File([blob], fileName, { type: blob.type || 'image/jpeg' });
    } catch {
      // Couldn't fetch it here: fall back to a normal download.
      setState('idle');
      window.location.href = href;
      return;
    }
    await share(file.current);
  }

  const label = {
    idle: 'Save to Photos',
    fetching: 'Getting your photo…',
    'tap-again': 'Ready: tap to save',
    saved: 'Saved ✓ Save again',
  }[state];
  return (
    <button type="button" onClick={save} disabled={state === 'fetching'} className={button}>
      {label}
    </button>
  );
}

interface ZipFileLink {
  name: string;
  url: string;
  lastModified: string | null;
}

type SaveFilePicker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileSystemFileHandle>;

type ZipState =
  | { step: 'idle' }
  | { step: 'zipping'; done: number; total: number }
  | { step: 'saved' }
  | { step: 'failed' };

/**
 * "Download all": the browser fetches each original straight from S3 and zips it as it
 * arrives (stored, not compressed: JPEGs don't shrink). Chrome and Edge write the zip straight
 * to the file the buyer picks; other browsers build it in memory, then save it.
 */
export function DownloadAllButton({
  token,
  zipName,
  label,
}: {
  token: string;
  zipName: string;
  label: string;
}) {
  const [state, setState] = useState<ZipState>({ step: 'idle' });

  async function start() {
    // Ask where to save first, while the click still counts as the buyer's own action.
    const picker = (window as unknown as { showSaveFilePicker?: SaveFilePicker })
      .showSaveFilePicker;
    let writable: FileSystemWritableFileStream | null = null;
    if (picker) {
      try {
        const handle = await picker({
          suggestedName: zipName,
          types: [{ description: 'Zip file', accept: { 'application/zip': ['.zip'] } }],
        });
        writable = await handle.createWritable();
      } catch (err) {
        if ((err as Error).name === 'AbortError') return; // closed the save dialog
      }
    }
    try {
      const res = await fetch(`/api/downloads/${token}/files`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { files } = (await res.json()) as { files: ZipFileLink[] };
      setState({ step: 'zipping', done: 0, total: files.length });
      const { downloadZip, makeZip } = await import('client-zip');

      // One photo at a time: the zip asks for the next only when the last is written.
      async function* entries() {
        for (const [i, file] of files.entries()) {
          setState({ step: 'zipping', done: i, total: files.length });
          const photo = await fetch(file.url);
          if (!photo.ok) throw new Error(`HTTP ${photo.status} for ${file.name}`);
          yield {
            input: photo,
            name: file.name,
            lastModified: file.lastModified ? new Date(file.lastModified) : new Date(),
          };
        }
      }

      if (writable) {
        await makeZip(entries()).pipeTo(writable);
      } else {
        const blob = await downloadZip(entries()).blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = zipName;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
      setState({ step: 'saved' });
    } catch {
      await writable?.abort().catch(() => undefined);
      setState({ step: 'failed' });
    }
  }

  const zipping = state.step === 'zipping';
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={start}
        disabled={zipping}
        className="rounded-lg bg-ink px-5 py-3 font-semibold text-white hover:bg-black disabled:opacity-60"
      >
        {zipping
          ? `Zipping ${Math.min(state.done + 1, state.total)} of ${state.total}…`
          : state.step === 'saved'
            ? 'Saved ✓ Download again'
            : label}
      </button>
      {zipping && (
        <p className="text-xs text-zinc-500">Keep this page open until your zip is saved.</p>
      )}
      {state.step === 'failed' && (
        <p className="text-sm text-rose-600" role="alert">
          The zip didn&apos;t finish. Try again, or save the photos one at a time below.
        </p>
      )}
    </div>
  );
}
