import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { coalescingSolver, localTaggingQueue, taggingDir } from './local-tagging';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

describe('coalescingSolver', () => {
  it('runs one solve at a time per gallery and folds changes into one more run', async () => {
    const runs: string[] = [];
    const gates: ReturnType<typeof deferred>[] = [];
    const solver = coalescingSolver((g) => {
      runs.push(g);
      const gate = deferred();
      gates.push(gate);
      return gate.promise;
    });
    const first = solver.request('a');
    await solver.request('a'); // while it runs: queued, returns at once
    await solver.request('a'); // folded into the same follow-up
    void solver.request('b'); // other galleries don't wait
    expect(runs).toEqual(['a', 'b']);
    gates[0]!.resolve();
    await vi.waitFor(() => expect(runs).toEqual(['a', 'b', 'a']));
    gates[2]!.resolve();
    gates[1]!.resolve();
    await first;
    // Done: the next request runs right away.
    void solver.request('a');
    expect(runs).toEqual(['a', 'b', 'a', 'a']);
  });

  it('logs a failed solve and carries on', async () => {
    const log = vi.fn();
    const solver = coalescingSolver(() => Promise.reject(new Error('uv missing')), log);
    await solver.request('a');
    expect(log).toHaveBeenCalledWith('local tagging failed for a: Error: uv missing');
  });
});

describe('localTaggingQueue', () => {
  it('finds services/tagging from the web app or the repo root', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'lapsnap-'));
    mkdirSync(path.join(root, 'services/tagging'), { recursive: true });
    mkdirSync(path.join(root, 'apps/web'), { recursive: true });
    writeFileSync(path.join(root, 'services/tagging/pyproject.toml'), '');
    expect(taggingDir(path.join(root, 'apps/web'))).toBe(path.join(root, 'services/tagging'));
    expect(taggingDir(root)).toBe(path.join(root, 'services/tagging'));
    expect(taggingDir(path.join(root, 'services'))).toBeNull();
  });

  it('can be switched off', async () => {
    const queue = localTaggingQueue({ LOCAL_TAGGING: 'off' });
    await expect(queue.requestSolve('g')).resolves.toBeUndefined();
    await expect(queue.photoProcessed('p')).resolves.toBeUndefined();
    await expect(queue.fingerprintPhotos(['p'])).resolves.toBeUndefined();
  });
});
