/**
 * Local development: the tagging queues' stand-in (services/tagging, run with uv). After
 * uploads, `lapsnap-tag --unread` reads the new photos' plates and solves their galleries;
 * after the photographer's tags change, `lapsnap-tag <id> --solve` re-solves the gallery. Runs
 * go in the background, one at a time per key; requests while one runs are folded into a single
 * follow-up run (which picks up every photo processed meanwhile).
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { TaggingQueue } from '@lapsnap/media';

export type RunSolve = (galleryId: string) => Promise<void>;

/** One solve at a time per gallery; requests while it runs → one more run after it. */
export function coalescingSolver(run: RunSolve, log: (msg: string) => void = console.error) {
  const state = new Map<string, 'running' | 'again'>();
  const loop = async (galleryId: string) => {
    do {
      state.set(galleryId, 'running');
      try {
        await run(galleryId);
      } catch (err) {
        log(`local tagging failed for ${galleryId}: ${String(err)}`);
      }
    } while (state.get(galleryId) === 'again');
    state.delete(galleryId);
  };
  return {
    /** Starts (or queues) a solve; resolves when this request's solve has finished. */
    request(galleryId: string): Promise<void> {
      if (state.has(galleryId)) {
        state.set(galleryId, 'again');
        return Promise.resolve();
      }
      return loop(galleryId);
    },
  };
}

/** services/tagging, from the web app's working directory (apps/web or the repo root). */
export function taggingDir(cwd = process.cwd()): string | null {
  for (const dir of [
    path.resolve(cwd, '../../services/tagging'),
    path.resolve(cwd, 'services/tagging'),
  ]) {
    if (existsSync(path.join(dir, 'pyproject.toml'))) return dir;
  }
  return null;
}

function uvTag(dir: string, uv: string, args: (key: string) => string[]): RunSolve {
  return (key) =>
    new Promise((resolve, reject) => {
      const child = spawn(uv, ['run', 'lapsnap-tag', ...args(key)], {
        cwd: dir,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
      child.on('error', reject);
      child.on('close', (code) =>
        code === 0 ? resolve() : reject(new Error(`exit ${code}: ${stderr.trim().slice(-500)}`)),
      );
    });
}

/**
 * The local stand-in for the tagging queues: plate reading and solves run in the background
 * (set LOCAL_TAGGING=off to skip them; UV_BIN if uv isn't on the PATH).
 */
export function localTaggingQueue(
  env: Record<string, string | undefined> = process.env,
): TaggingQueue {
  const dir = taggingDir();
  const on = dir && env.LOCAL_TAGGING !== 'off';
  const uv = env.UV_BIN || 'uv';
  const solver = on ? coalescingSolver(uvTag(dir, uv, (g) => [g, '--solve'])) : null;
  const reader = on ? coalescingSolver(uvTag(dir, uv, () => ['--unread'])) : null;
  return {
    async photoProcessed() {
      // Every unread photo, whichever gallery: one run picks up a whole upload batch.
      void reader?.request('unread');
    },
    async fingerprintPhotos() {
      // The same run fills in fingerprints wherever kit matching is on and they're missing.
      void reader?.request('unread');
    },
    async requestSolve(galleryId) {
      // Not awaited: tagging stays instant; the next page refresh shows the results.
      void solver?.request(galleryId);
    },
  };
}
