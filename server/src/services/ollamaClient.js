/**
 * Server-only local Ollama client for Phase 6 hints (zero external libraries).
 * Calls http://localhost:11434/api/chat with `stream: false` so the complete
 * reply is received and code-filtered BEFORE anything is sent to the browser.
 *
 * Hard rule: If Ollama is not running, surface a clear error and NEVER
 * silently fall back to Gemini.
 */

const DEFAULT_OLLAMA_BASE_URL = 'http://localhost:11434';
const DEFAULT_OLLAMA_MODEL = 'qwen2.5-coder:7b';

export class HintServiceError extends Error {
  constructor(message, status = 500, code = 'HINT_ERROR', meta = {}) {
    super(message);
    this.name = 'HintServiceError';
    this.status = status;
    this.code = code;
    Object.assign(this, meta);
  }
}

export function getHintConfig() {
  return {
    provider: (process.env.HINT_PROVIDER || 'ollama').trim().toLowerCase(),
    baseUrl: (process.env.OLLAMA_BASE_URL || DEFAULT_OLLAMA_BASE_URL)
      .trim()
      .replace(/\/+$/, ''),
    model: (process.env.OLLAMA_MODEL || DEFAULT_OLLAMA_MODEL).trim(),
  };
}

/**
 * Sends a single non-streaming chat completion request to local Ollama.
 */
export async function callOllamaHint({
  systemPrompt,
  userPrompt,
  temperature = 0.25,
  timeoutMs = 120000,
}) {
  const { baseUrl, model } = getHintConfig();

  const endpoint = `${baseUrl}/api/chat`;
  const startedAt = Date.now();

  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        options: {
          temperature,
          num_predict: 320,
        },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError';
    if (isTimeout) {
      throw new HintServiceError(
        `Ollama took too long to respond (>${timeoutMs / 1000}s). Try again once the model is loaded.`,
        504,
        'OLLAMA_TIMEOUT'
      );
    }

    throw new HintServiceError(
      `Ollama is not running at ${baseUrl}. Start Ollama (or run "ollama serve") and try again.`,
      503,
      'OLLAMA_OFFLINE'
    );
  }

  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    const apiErr = String(payload?.error || response.statusText || '');
    if (
      response.status === 404 ||
      apiErr.toLowerCase().includes('not found') ||
      apiErr.toLowerCase().includes('try pulling')
    ) {
      throw new HintServiceError(
        `Ollama model "${model}" is not installed. Run: ollama pull ${model}`,
        503,
        'OLLAMA_MODEL_MISSING'
      );
    }
    throw new HintServiceError(
      `Ollama error (HTTP ${response.status}): ${apiErr || 'Request failed.'}`,
      502,
      'OLLAMA_ERROR'
    );
  }

  const content = String(payload?.message?.content || '').trim();
  const durationMs = Date.now() - startedAt;

  if (!content) {
    throw new HintServiceError(
      'Ollama returned an empty hint. Please try again.',
      502,
      'OLLAMA_EMPTY'
    );
  }

  console.log(`[Ollama] model=${model} durationMs=${durationMs}`);

  return {
    content,
    model,
    durationMs,
  };
}
