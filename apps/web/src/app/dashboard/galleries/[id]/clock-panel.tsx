'use client';

import { useActionState } from 'react';
import { clockOverrideAction, type ClockState } from './photo-actions';

export interface CameraClockView {
  camera: string;
  photos: number;
  summary: string;
  detail: string | null;
  manual: boolean;
}

function OverrideForm({ galleryId, clock }: { galleryId: string; clock: CameraClockView }) {
  const [state, action, pending] = useActionState<ClockState, FormData>(clockOverrideAction, {});
  return (
    <form action={action} className="mt-2 space-y-1">
      <input type="hidden" name="galleryId" value={galleryId} />
      <input type="hidden" name="camera" value={clock.camera} />
      <div className="flex items-center gap-1 text-sm">
        <span className="text-zinc-600">Clock was</span>
        <input
          name="amount"
          placeholder="1:00:00"
          aria-label={`How far off ${clock.camera} was`}
          className="w-20 rounded-md border border-zinc-300 px-2 py-1 placeholder:text-zinc-400"
        />
        <select
          name="direction"
          aria-label="Slow or fast"
          className="rounded-md border border-zinc-300 px-1 py-1"
        >
          <option value="slow">slow</option>
          <option value="fast">fast</option>
        </select>
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-ink px-2 py-1 text-xs font-semibold text-white disabled:opacity-60"
        >
          Set
        </button>
        {clock.manual && (
          <button
            type="submit"
            name="mode"
            value="auto"
            disabled={pending}
            className="text-xs font-semibold text-brand hover:underline"
          >
            Auto
          </button>
        )}
      </div>
      {state.error && (
        <p className="text-xs text-rose-600" role="alert">
          {state.error}
        </p>
      )}
      {state.ok && (
        <p className="text-xs text-emerald-700" role="status">
          {state.ok}
        </p>
      )}
    </form>
  );
}

/** Solved camera clock offsets, with a manual override ("my camera was an hour ahead"). */
export function ClockPanel({
  galleryId,
  clocks,
}: {
  galleryId: string;
  clocks: CameraClockView[];
}) {
  if (clocks.length === 0) return null;
  return (
    <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4">
      <div>
        <h2 className="font-bold">Camera clocks</h2>
        <p className="text-xs text-zinc-500">
          Worked out from plate reads and the timing data, so photos land on the right lap.
        </p>
      </div>
      <ul className="space-y-3">
        {clocks.map((clock) => (
          <li key={clock.camera} data-testid="camera-clock">
            <p className="flex justify-between gap-2 text-sm">
              <span className="font-semibold">{clock.camera}</span>
              <span className="tabular">{clock.summary}</span>
            </p>
            <p className="text-xs text-zinc-500">
              {clock.photos} photo{clock.photos === 1 ? '' : 's'}
              {clock.detail && ` · ${clock.detail}`}
            </p>
            <OverrideForm galleryId={galleryId} clock={clock} />
          </li>
        ))}
      </ul>
    </section>
  );
}
