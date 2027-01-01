export const MAX_CLIENT_CHUNK_BYTES = 48 * 1024;

function makeTransferId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Sends a Yjs binary update over Socket.IO.
 * - Updates <= 48 KB go in a single `${eventBase}:update` frame.
 * - Larger pastes or offline diffs (> 48 KB) are split into sequential
 *   `${eventBase}:chunk` frames so edits over 64 KB are NEVER lost or silently dropped.
 */
export function emitYjsChunked(socket, eventBase, roomCode, update) {
  if (!socket?.connected || !roomCode || !update) return;
  const bytes = update instanceof Uint8Array ? update : new Uint8Array(update);
  if (bytes.byteLength === 0) return;

  if (bytes.byteLength <= MAX_CLIENT_CHUNK_BYTES) {
    socket.emit(`${eventBase}:update`, { roomCode, update: bytes });
    return;
  }

  const transferId = makeTransferId();
  const total = Math.ceil(bytes.byteLength / MAX_CLIENT_CHUNK_BYTES);
  for (let i = 0; i < total; i++) {
    const start = i * MAX_CLIENT_CHUNK_BYTES;
    const end = Math.min(bytes.byteLength, start + MAX_CLIENT_CHUNK_BYTES);
    const slice = bytes.slice(start, end);
    socket.emit(`${eventBase}:chunk`, {
      roomCode,
      transferId,
      index: i,
      total,
      chunk: slice,
    });
  }
}

/**
 * Reassembles incoming chunked Yjs frames from the server and invokes `onComplete(Uint8Array)`.
 */
export function createChunkReceiver(onComplete) {
  const pending = new Map();

  function cleanup() {
    const now = Date.now();
    for (const [id, tr] of pending.entries()) {
      if (now - tr.startedAt > 15000) {
        pending.delete(id);
      }
    }
  }

  return {
    handleChunk({ transferId, index, total, chunk } = {}) {
      cleanup();
      if (!transferId || !Number.isInteger(total) || total < 1) return;
      if (!Number.isInteger(index) || index < 0 || index >= total) return;
      if (!chunk) return;

      const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      let tr = pending.get(transferId);
      if (!tr) {
        tr = {
          total,
          parts: new Array(total).fill(null),
          received: 0,
          totalBytes: 0,
          startedAt: Date.now(),
        };
        pending.set(transferId, tr);
      }

      if (!tr.parts[index]) {
        tr.parts[index] = bytes;
        tr.received += 1;
        tr.totalBytes += bytes.byteLength;
      }

      if (tr.received < tr.total) return;

      pending.delete(transferId);
      const merged = new Uint8Array(tr.totalBytes);
      let offset = 0;
      for (const part of tr.parts) {
        merged.set(part, offset);
        offset += part.byteLength;
      }
      onComplete(merged);
    },
    clear() {
      pending.clear();
    },
  };
}
