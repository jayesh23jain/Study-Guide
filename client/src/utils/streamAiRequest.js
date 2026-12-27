import { authFetch } from './authFetch.js';

/**
 * Calls a streaming AI endpoint (Accept: application/x-ndjson) with JWT auth
 * so the UI displays live retry and fallback progress.
 */
export async function postAiWithProgress(url, body, { onProgress } = {}) {
  const response = await authFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/x-ndjson',
    },
    body: JSON.stringify(body),
  });

  const contentType = (response.headers.get('content-type') || '').toLowerCase();

  if (!contentType.includes('application/x-ndjson') || !response.body) {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const err = new Error(
        data.error || `AI request failed (HTTP ${response.status}).`
      );
      if (data.quota) err.quota = data.quota;
      if (data.code) err.code = data.code;
      throw err;
    }
    return data;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult = null;

  const processLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const event = JSON.parse(trimmed);
    if (event.type === 'progress') {
      onProgress?.(event.message);
    } else if (event.type === 'result') {
      finalResult = event;
    } else if (event.type === 'error') {
      const err = new Error(
        event.error || 'AI request failed. Please click Retry.'
      );
      if (event.quota) err.quota = event.quota;
      if (event.code) err.code = event.code;
      throw err;
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      processLine(line);
    }
  }

  if (buffer.trim()) {
    processLine(buffer);
  }

  if (!finalResult) {
    throw new Error('AI stream ended unexpectedly. Please click Retry.');
  }

  return finalResult;
}
