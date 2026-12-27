/**
 * Server-only Groq Chat Completions client for Phase 6 hints and Phase 8 explanations.
 * - Uses one shared server-side GROQ_API_KEY and GROQ_MODEL (default: openai/gpt-oss-120b).
 * - Never exposes the API key to the browser or logs.
 * - Never falls back to Gemini under any circumstance.
 * - Handles reasoning model parameters per Groq docs (reasoning_effort + reasoning_format,
 *   never combining mutually exclusive reasoning_format and include_reasoning).
 * - Parses Groq 429 rate-limit headers so callers can tell the user when to retry
 *   without burning a hint level or daily quota.
 */

export const GROQ_CHAT_COMPLETIONS_URL =
  'https://api.groq.com/openai/v1/chat/completions';
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';

export class GroqServiceError extends Error {
  constructor(message, status = 500, code = 'GROQ_ERROR', meta = {}) {
    super(message);
    this.name = 'GroqServiceError';
    this.status = status;
    this.code = code;
    Object.assign(this, meta);
  }
}

export function getGroqConfig() {
  return {
    apiKey: (process.env.GROQ_API_KEY || '').trim(),
    model: (process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL).trim(),
  };
}

export function isReasoningModel(model) {
  const m = String(model || '').toLowerCase();
  return (
    m.includes('gpt-oss') ||
    m.includes('qwen3') ||
    m.includes('qwen-qwq') ||
    m.includes('qwq') ||
    m.includes('deepseek-r1')
  );
}

/**
 * Returns Groq-compatible reasoning parameters for reasoning models only.
 * Per Groq docs:
 * - openai/gpt-oss-* supports reasoning_effort: "low" | "medium" | "high" (not "none").
 * - reasoning_format: "hidden" hides chain-of-thought from content cleanly and is
 *   compatible with JSON mode (never pass include_reasoning alongside reasoning_format).
 * - Non-reasoning models must not receive reasoning_* fields.
 */
export function buildGroqReasoningParams(model) {
  if (!isReasoningModel(model)) {
    return {};
  }
  return {
    reasoning_effort: 'low',
    reasoning_format: 'hidden',
  };
}

function sanitizeForLog(text, apiKey) {
  let clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (apiKey) {
    clean = clean.split(apiKey).join('[REDACTED]');
  }
  return clean;
}

/**
 * Parses Groq duration strings like "7.66s", "2m59.56s", "1h2m3s", "500ms" into seconds.
 */
export function parseGroqDurationSeconds(raw) {
  const str = String(raw || '').trim();
  if (!str) return null;

  const numeric = Number(str);
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.ceil(numeric);
  }

  let totalSec = 0;
  let matched = false;
  const re = /(\d+(?:\.\d+)?)(ms|h|m|s)/gi;
  let m;
  while ((m = re.exec(str)) !== null) {
    matched = true;
    const val = Number(m[1]);
    const unit = m[2].toLowerCase();
    if (unit === 'h') totalSec += val * 3600;
    else if (unit === 'm') totalSec += val * 60;
    else if (unit === 's') totalSec += val;
    else if (unit === 'ms') totalSec += val / 1000;
  }

  if (!matched || totalSec <= 0) return null;
  return Math.max(1, Math.ceil(totalSec));
}

/**
 * Extracts retry wait time in seconds from Groq 429 headers or error body.
 */
export function parseGroqRetrySeconds(response, payload, now = Date.now()) {
  const retryAfter = response?.headers?.get?.('retry-after');
  if (retryAfter) {
    const secs = parseGroqDurationSeconds(retryAfter);
    if (secs) return secs;
    const dateMs = Date.parse(retryAfter);
    if (!Number.isNaN(dateMs) && dateMs > now) {
      return Math.max(1, Math.ceil((dateMs - now) / 1000));
    }
  }

  const resetTokens = response?.headers?.get?.('x-ratelimit-reset-tokens');
  const tokenSecs = parseGroqDurationSeconds(resetTokens);
  if (tokenSecs) return tokenSecs;

  const resetRequests = response?.headers?.get?.('x-ratelimit-reset-requests');
  const reqSecs = parseGroqDurationSeconds(resetRequests);
  if (reqSecs) return reqSecs;

  const msg = String(payload?.error?.message || '');
  const msgMatch = msg.match(
    /try again in\s+([0-9hms.\s]+)/i
  );
  if (msgMatch) {
    const msgSecs = parseGroqDurationSeconds(msgMatch[1]);
    if (msgSecs) return msgSecs;
  }

  return null;
}

export function formatRetryWait(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return 'in a moment';
  }
  if (seconds < 60) {
    return `in ${seconds} second${seconds === 1 ? '' : 's'}`;
  }
  const mins = Math.ceil(seconds / 60);
  if (mins < 60) {
    return `in ${mins} minute${mins === 1 ? '' : 's'}`;
  }
  const hrs = Math.ceil(mins / 60);
  return `in ${hrs} hour${hrs === 1 ? '' : 's'}`;
}

function stripThinkBlocks(text) {
  return String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
}

/**
 * Sends a single non-streaming chat completion request to Groq.
 * Used by BOTH Phase 6 hints and Phase 8 explanations (never falls back to Gemini).
 */
export async function callGroqChat({
  systemPrompt,
  userPrompt,
  temperature = 0.25,
  maxCompletionTokens = 360,
  jsonMode = false,
  timeoutMs = 30000,
  fetchImpl = fetch,
  nowFn = Date.now,
}) {
  const { apiKey, model } = getGroqConfig();

  if (!apiKey) {
    throw new GroqServiceError(
      'GROQ_API_KEY is not configured on the server. Add GROQ_API_KEY to server/.env and restart the server.',
      500,
      'MISSING_GROQ_API_KEY'
    );
  }

  const reasoningParams = buildGroqReasoningParams(model);
  // Reasoning models spend part of max_completion_tokens on hidden chain-of-thought,
  // so give them enough headroom that the visible reply is never cut off.
  const effectiveMaxTokens = isReasoningModel(model)
    ? Math.max(maxCompletionTokens, jsonMode ? 1800 : 1200)
    : maxCompletionTokens;

  const body = {
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature,
    max_completion_tokens: effectiveMaxTokens,
    ...reasoningParams,
  };

  if (jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  const startedAt = nowFn();
  let response;
  try {
    response = await fetchImpl(GROQ_CHAT_COMPLETIONS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError';
    const safeMsg = sanitizeForLog(
      isTimeout ? `Timed out after ${timeoutMs / 1000}s` : err?.message,
      apiKey
    );
    console.error(
      `[Groq] model=${model} status=${isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR'} message=${safeMsg}`
    );
    throw new GroqServiceError(
      isTimeout
        ? 'Groq took too long to respond. Please try again.'
        : 'Could not reach Groq right now. Please try again shortly.',
      isTimeout ? 504 : 503,
      isTimeout ? 'GROQ_TIMEOUT' : 'GROQ_NETWORK_ERROR'
    );
  }

  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    const errCode = String(payload?.error?.code || '').toLowerCase();
    const errType = String(payload?.error?.type || '').toLowerCase();
    const apiMessage = sanitizeForLog(payload?.error?.message || '', apiKey);
    const combined = `${errCode} ${errType} ${apiMessage}`.toLowerCase();

    console.error(
      `[Groq] model=${model} status=${response.status} code=${errCode || 'unknown'}`
    );

    if (
      response.status === 401 ||
      response.status === 403 ||
      combined.includes('invalid_api_key') ||
      combined.includes('invalid api key') ||
      combined.includes('unauthorized')
    ) {
      // Never return HTTP 401 for an upstream API key error so the browser
      // never mistakes it for an expired user login session.
      throw new GroqServiceError(
        'Groq API key is invalid or unauthorized. Please check GROQ_API_KEY in server/.env.',
        502,
        'GROQ_AUTH_ERROR'
      );
    }

    if (
      response.status === 404 ||
      combined.includes('model_not_found') ||
      combined.includes('model_decommissioned') ||
      combined.includes('decommissioned') ||
      combined.includes('does not exist') ||
      combined.includes('not available')
    ) {
      throw new GroqServiceError(
        `Groq model "${model}" is unavailable or deprecated. Update GROQ_MODEL in server/.env (for example, ${DEFAULT_GROQ_MODEL}).`,
        503,
        'GROQ_MODEL_UNAVAILABLE'
      );
    }

    if (
      response.status === 429 ||
      combined.includes('rate_limit') ||
      combined.includes('too many requests')
    ) {
      const retryAfterSeconds = parseGroqRetrySeconds(
        response,
        payload,
        nowFn()
      );
      const waitLabel = formatRetryWait(retryAfterSeconds);
      throw new GroqServiceError(
        `Groq rate limit reached. Please try again ${waitLabel}.`,
        429,
        'GROQ_RATE_LIMIT',
        { retryAfterSeconds }
      );
    }

    if (response.status >= 500) {
      throw new GroqServiceError(
        'Groq is temporarily unavailable. Please try again in a moment.',
        503,
        'GROQ_UNAVAILABLE'
      );
    }

    throw new GroqServiceError(
      apiMessage
        ? `Groq request failed: ${apiMessage}`
        : `Groq request failed (HTTP ${response.status}).`,
      502,
      'GROQ_ERROR'
    );
  }

  const rawContent = payload?.choices?.[0]?.message?.content;
  const content = stripThinkBlocks(rawContent);
  const durationMs = Math.max(0, nowFn() - startedAt);

  if (!content) {
    throw new GroqServiceError(
      'Groq returned an empty response. Please try again.',
      502,
      'GROQ_EMPTY'
    );
  }

  console.log(`[Groq] model=${model} durationMs=${durationMs}`);

  return {
    content,
    model,
    durationMs,
  };
}
