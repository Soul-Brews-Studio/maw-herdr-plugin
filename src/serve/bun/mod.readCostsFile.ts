import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

/**
 * Stream one session file line by line into `onLine`. The path is opened with
 * O_NOFOLLOW and O_NONBLOCK and the opened handle must be a regular file (a
 * file swapped for a FIFO or device after it was listed is refused rather than
 * waited on), then read from that same handle in 64 KiB chunks. The whole read
 * is raced against `deadline` and destroyed when it passes, so one file can
 * never hold the scan. Lines over `maxLine` characters are dropped and counted
 * through `onLong`; a leading byte-order mark is removed.
 */
export async function readCostsFile(path: string, deadline: number, maxLine: number, onLine: (line: string) => void, onLong: () => void): Promise<'ok' | 'unreadable' | 'timeout'> {
  let handle: import('node:fs/promises').FileHandle | undefined, timer: ReturnType<typeof setTimeout> | undefined, closed = false;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!(await handle.stat()).isFile()) return 'unreadable';
    const stream = handle.createReadStream({ encoding: 'utf8', highWaterMark: 64 << 10, autoClose: false, start: 0 });
    const loop = (async () => {
      let rest = '', dropping = false, first = true;
      for await (let chunk of stream as AsyncIterable<string>) {
        if (closed) return;
        if (first) { first = false; if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1); }
        let start = 0;
        for (;;) {
          const newline = chunk.indexOf('\n', start);
          if (newline < 0) {
            if (!dropping) { rest += chunk.slice(start); if (rest.length > maxLine) { rest = ''; dropping = true; onLong(); } }
            break;
          }
          if (dropping) dropping = false;
          else if (rest.length + newline - start > maxLine) onLong();
          else onLine(rest + chunk.slice(start, newline));
          rest = ''; start = newline + 1;
        }
      }
      if (!closed && !dropping && rest) onLine(rest);
    })();
    loop.catch(() => {});
    const timeout = new Promise<'timeout'>(done => { timer = setTimeout(() => done('timeout'), Math.max(0, deadline - Date.now())); });
    const result = await Promise.race([loop.then(() => 'ok' as const), timeout]);
    closed = true;
    if (result === 'timeout') stream.destroy();
    return result;
  } catch { closed = true; return 'unreadable'; }
  finally { closed = true; clearTimeout(timer); await handle?.close().catch(() => {}); }
}
