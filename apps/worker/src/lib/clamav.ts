import { createReadStream } from 'node:fs';
import net from 'node:net';

/**
 * Malware scanning via a clamd daemon (ClamAV), using its INSTREAM protocol:
 * the file is streamed to the daemon in length-prefixed chunks and the daemon
 * replies with a verdict. Nothing is written to a shared disk.
 *
 * Scanning is enabled by setting CLAMAV_HOST. Without it, uploads are marked
 * SKIPPED — visible in the database and the admin panel, never silently
 * reported as clean.
 */

export type ScanVerdict = { status: 'CLEAN' } | { status: 'INFECTED'; signature: string };

export interface ScannerConfig {
  host: string;
  port: number;
  timeoutMs?: number;
}

export function scanFile(file: string, config: ScannerConfig): Promise<ScanVerdict> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: config.host, port: config.port });
    const timeout = config.timeoutMs ?? 120_000;
    let response = '';
    let settled = false;

    const finish = (err: Error | null, verdict?: ScanVerdict) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(verdict!);
    };

    socket.setTimeout(timeout, () => finish(new Error('clamd timed out')));
    socket.on('error', (err) => finish(new Error(`clamd connection failed: ${err.message}`)));
    socket.on('data', (chunk) => {
      response += chunk.toString();
    });
    socket.on('end', () => {
      const reply = response.replace(/\0/g, '').trim();
      if (reply.endsWith('OK')) return finish(null, { status: 'CLEAN' });
      const found = /stream: (.+) FOUND$/.exec(reply);
      if (found) return finish(null, { status: 'INFECTED', signature: found[1]! });
      finish(new Error(`unexpected clamd reply: ${reply.slice(0, 200)}`));
    });

    socket.on('connect', () => {
      socket.write('zINSTREAM\0');
      const stream = createReadStream(file, { highWaterMark: 64 * 1024 });
      stream.on('data', (chunk) => {
        const data = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        const size = Buffer.alloc(4);
        size.writeUInt32BE(data.length, 0);
        // Respect backpressure so a large file is not buffered in memory.
        if (!socket.write(Buffer.concat([size, data]))) {
          stream.pause();
          socket.once('drain', () => stream.resume());
        }
      });
      stream.on('end', () => {
        // A zero-length chunk terminates the stream.
        socket.write(Buffer.alloc(4));
      });
      stream.on('error', (err) => finish(err));
    });
  });
}
