import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';
import { DATA_DIR } from './db.js';
import { RequestError } from './validation.js';

const lockDir = path.join(DATA_DIR, 'locks');

// Use OS-managed SQLite locks so HTTP and stdio serialize Docker changes together.
// The lock is separate from the application database and is released on process exit.
export async function withProjectLock<T>(projectId: string, run: () => Promise<T>): Promise<T> {
  fs.mkdirSync(lockDir, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(path.join(lockDir, projectId + '.db'));
  try {
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        lock.exec('BEGIN IMMEDIATE');
        break;
      } catch (error) {
        if (!(error instanceof Error) || !('errcode' in error) || error.errcode !== 5) throw error;
        if (Date.now() >= deadline) throw new RequestError('Another operation is active for this project', 409);
        await setTimeout(100);
      }
    }
    return await run();
  } finally {
    lock.close();
  }
}
