/**
 * Local development: run the gallery solve (services/tagging, `lapsnap-tag <id> --solve`)
 * after the photographer's tags change, like the solve queue does in AWS. Solves run in the
 * background, one at a time per gallery; changes made while one runs are folded into a single
 * follow-up run.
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
        log(`local gallery solve failed for ${galleryId}: ${String(err)}`);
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

function uvSolve(dir: string, uv: string): RunSolve {
  return (galleryId) =>
    new Promise((resolve, reject) => {
      const child = spawn(uv, ['run', 'lapsnap-tag', galleryId, '--solve'], {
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
 * The local stand-in for the tagging queues: solves run in the background (set
 * LOCAL_SOLVE=off to skip them; UV_BIN if uv isn't on the PATH). Plate reading for new
 * uploads still runs by hand: `uv run lapsnap-tag <gallery-id>`.
 */
export function localTaggingQueue(
  env: Record<string, string | undefined> = process.env,
): TaggingQueue {
  const dir = taggingDir();
  const solver =
    dir && env.LOCAL_SOLVE !== 'off' ? coalescingSolver(uvSolve(dir, env.UV_BIN || 'uv')) : null;
  return {
    async photoProcessed() {},
    async requestSolve(galleryId) {
      // Not awaited: tagging stays instant; the next page refresh shows the results.
      void solver?.request(galleryId);
    },
  };
}
