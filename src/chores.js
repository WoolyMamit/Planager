// What Compass does by itself while it runs: today's backup, a few seconds
// after it opens, and a look at Canvas if that is connected. It comes back to
// both every half hour, because in the system tray it can stay open for days, a
// USB stick can be plugged in at any time, and teachers post things at any hour.

import { Worker } from 'node:worker_threads';
import { ON_OPENING } from './core/canvas.js';
import { UserError } from './core/errors.js';
import { noteCopy } from './restore.js';

const WORKER = new URL('./backup-worker.js', import.meta.url);

/** `canvas` is the connection from core/canvas.js, which knows by itself when the next look is due. */
export function createChores(db, { canvas } = {}) {
  let timers = [];
  let last = Promise.resolve();

  const work = (now) =>
    new Promise((resolve, reject) => {
      const worker = new Worker(WORKER, { workerData: { file: db.file, now } });
      worker.once('message', (m) => (m.error ? reject(new UserError(`The backup failed: ${m.error}`)) : resolve(m.done)));
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('the backup stopped before it was done')));
    });

  /** One backup at a time. `now` makes a copy even if today has one. */
  const backup = ({ now = false } = {}) => {
    if (!db.file || db.file === ':memory:') return Promise.resolve({ made: null, second: null });
    const job = last.then(() => work(now)).then((done) => {
      if (done.second?.copied) noteCopy(db);
      return done;
    });
    last = job.catch(() => {});
    return job;
  };

  return {
    backup,
    start({ first = 4000, every = 30 * 60 * 1000 } = {}) {
      const run = (canvasAge) => {
        backup().catch((err) => console.error('Compass could not make its daily backup:', err));
        canvas?.checkIfDue(canvasAge).catch((err) => console.error('Compass could not look at Canvas:', err.message));
      };
      // You open Compass to see what is due, so that look at Canvas should be a fresh one.
      timers = [setTimeout(() => run(ON_OPENING), first), setInterval(() => run(), every)];
      for (const t of timers) t.unref?.();
    },
    stop() {
      for (const t of timers) clearTimeout(t);
      timers = [];
    },
  };
}
