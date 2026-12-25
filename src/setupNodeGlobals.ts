import { webcrypto } from 'node:crypto';
import * as webStreams from 'node:stream/web';

// The vmForks pool gives each test file a fresh jsdom window inside a shared process. That window
// lacks a few globals that browsers and Node both have, so hand them over from Node.
const missing: Record<string, unknown> = {
  crypto: globalThis.crypto?.subtle ? undefined : webcrypto,
  ReadableStream: webStreams.ReadableStream,
  WritableStream: webStreams.WritableStream,
  TransformStream: webStreams.TransformStream,
  CompressionStream: webStreams.CompressionStream,
  DecompressionStream: webStreams.DecompressionStream,
};
for (const [name, value] of Object.entries(missing)) {
  if (value && (name === 'crypto' || !(name in globalThis))) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
}
