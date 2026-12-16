'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { browserTransport } from '@/lib/browser-transport';
import {
  isJpeg,
  runPool,
  UPLOAD_CONCURRENCY,
  uploadPhoto,
  type UploadPhase,
} from '@/lib/upload-client';

type ItemState =
  | { status: 'queued' }
  | { status: UploadPhase; fraction: number }
  | { status: 'done' }
  | { status: 'duplicate' }
  | { status: 'failed'; error: string };

interface Item {
  id: number;
  file: File;
  state: ItemState;
}

const LABELS: Record<ItemState['status'], string> = {
  queued: 'Waiting',
  hashing: 'Checking',
  uploading: 'Uploading',
  finishing: 'Processing',
  done: 'Done',
  duplicate: 'Already uploaded',
  failed: 'Failed',
};

let nextId = 1;

export function Uploader({ galleryId }: { galleryId: string }) {
  const router = useRouter();
  const [items, setItems] = useState<Item[]>([]);
  const [rejected, setRejected] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [, startTransition] = useTransition();
  const input = useRef<HTMLInputElement>(null);

  const update = (id: number, state: ItemState) =>
    setItems((all) => all.map((it) => (it.id === id ? { ...it, state } : it)));

  async function process(batch: Item[]) {
    await runPool(batch, UPLOAD_CONCURRENCY, async (item) => {
      try {
        const outcome = await uploadPhoto(browserTransport, galleryId, item.file, (phase, f) =>
          update(item.id, { status: phase, fraction: f }),
        );
        update(item.id, { status: outcome.kind === 'duplicate' ? 'duplicate' : 'done' });
      } catch (err) {
        update(item.id, { status: 'failed', error: (err as Error).message });
      }
    });
    startTransition(() => router.refresh());
  }

  function add(files: FileList | File[]) {
    const list = Array.from(files);
    const jpegs = list.filter(isJpeg);
    setRejected(list.length - jpegs.length);
    if (jpegs.length === 0) return;
    const batch = jpegs.map((file) => ({
      id: nextId++,
      file,
      state: { status: 'queued' } as const,
    }));
    setItems((all) => [...all.filter((it) => it.state.status !== 'done'), ...batch]);
    void process(batch);
  }

  function retryFailed() {
    const failed = items.filter((it) => it.state.status === 'failed');
    failed.forEach((it) => update(it.id, { status: 'queued' }));
    void process(failed);
  }

  const counts = items.reduce<Record<string, number>>((acc, it) => {
    acc[it.state.status] = (acc[it.state.status] ?? 0) + 1;
    return acc;
  }, {});
  const active = items.filter((it) => !['done', 'duplicate', 'failed'].includes(it.state.status));

  return (
    <section aria-label="Upload photos" className="space-y-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          add(e.dataTransfer.files);
        }}
        className={`rounded-xl border-2 border-dashed p-8 text-center transition ${
          dragging ? 'border-brand bg-red-50' : 'border-zinc-300 bg-white'
        }`}
      >
        <p className="text-lg font-semibold">Drop your JPEGs here</p>
        <p className="mt-1 text-sm text-zinc-600">
          Full resolution, straight from the card. LapSnap reads capture times and places each photo
          on the right lap.
        </p>
        <button
          type="button"
          onClick={() => input.current?.click()}
          className="mt-4 rounded-lg bg-brand px-5 py-2 font-semibold text-white hover:bg-brand-dark"
        >
          Choose photos
        </button>
        <input
          ref={input}
          type="file"
          accept="image/jpeg,.jpg,.jpeg"
          multiple
          hidden
          data-testid="photo-input"
          onChange={(e) => {
            if (e.target.files) add(e.target.files);
            e.target.value = '';
          }}
        />
        {rejected > 0 && (
          <p className="mt-3 text-sm text-rose-600" role="alert">
            Skipped {rejected} file{rejected === 1 ? '' : 's'}: only JPEG photos can be uploaded.
          </p>
        )}
      </div>

      {items.length > 0 && (
        <div className="rounded-xl border border-zinc-200 bg-white p-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" role="status">
            <span className="font-semibold">
              {active.length > 0
                ? `Uploading ${active.length} of ${items.length}`
                : 'Uploads finished'}
            </span>
            {counts.done ? <span className="text-emerald-700">{counts.done} uploaded</span> : null}
            {counts.duplicate ? (
              <span className="text-zinc-500">{counts.duplicate} already in gallery</span>
            ) : null}
            {counts.failed ? <span className="text-rose-600">{counts.failed} failed</span> : null}
            {counts.failed && active.length === 0 ? (
              <button
                type="button"
                onClick={retryFailed}
                className="font-semibold text-brand hover:underline"
              >
                Retry failed
              </button>
            ) : null}
          </div>
          <ul className="mt-3 max-h-64 space-y-1 overflow-y-auto text-sm">
            {items.map((it) => (
              <li key={it.id} className="grid grid-cols-[1fr_auto] items-center gap-3">
                <span className="truncate">{it.file.name}</span>
                <span
                  className={
                    it.state.status === 'failed'
                      ? 'text-rose-600'
                      : it.state.status === 'done'
                        ? 'text-emerald-700'
                        : 'text-zinc-500'
                  }
                  title={it.state.status === 'failed' ? it.state.error : undefined}
                >
                  {LABELS[it.state.status]}
                  {it.state.status === 'uploading' && ` ${Math.round(it.state.fraction * 100)}%`}
                  {it.state.status === 'failed' && `: ${it.state.error}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
