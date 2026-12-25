/**
 * Calls a streaming AI endpoint (Accept: application/x-ndjson) so the UI can
 * display live retry and fallback progress (e.g. 503/429 backoff updates).
 */
export async function postAiWithProgress(url, body, { onProgress } = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/x-ndjson',
    },
    body: JSON.stringify(body),
  });

  const contentType = (response.headers.get('content-type') || '').toLowerCase();

  // If the server returned a regular JSON response (e.g. 400 validation error)
  if (!contentType.includes('application/x-ndjson') || !response.body) {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || `AI request failed (HTTP ${response.status}).`);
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
      throw new Error(event.error || 'AI request failed. Please click Retry.');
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
