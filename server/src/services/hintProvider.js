/**
 * Server-only hint provider router for Phase 6.
 * Supports HINT_PROVIDER=gemini or HINT_PROVIDER=ollama:
 * - "gemini": calls GEMINI_HINT_MODEL (separate from GEMINI_MODEL) with GEMINI_API_KEY
 *   in a single request (no Gemini retry loops).
 *   * On 429: sets an in-memory cooldown until Gemini's retry time passes, switches to
 *     local Ollama immediately, and returns notice "Gemini limit reached, using local model".
 *     While in cooldown, requests go straight to Ollama until the retry window expires.
 *   * On 503 or timeout: uses local Ollama for THAT hint only, without setting a cooldown.
 * - "ollama": uses local Ollama only (never silently calls Gemini).
 * - If both providers are unavailable, throws HTTP 503 so no hint level is consumed.
 */

import { buildThinkingConfig } from './aiClient.js';
import { callOllamaHint, HintServiceError } from './ollamaClient.js';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_GEMINI_HINT_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_COOLDOWN_MS = 60_000;

export const GEMINI_LIMIT_FALLBACK_NOTICE =
  'Gemini limit reached, using local model';
export const GEMINI_BUSY_FALLBACK_NOTICE =
  'Gemini is temporarily busy, using local model';

// In-memory cooldown timestamp (epoch ms) set ONLY after a Gemini 429
let geminiCooldownUntil = 0;

export function getHintProviderConfig() {
  return {
    provider: (process.env.HINT_PROVIDER || 'ollama').trim().toLowerCase(),
    geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
    geminiHintModel: (
      process.env.GEMINI_HINT_MODEL || DEFAULT_GEMINI_HINT_MODEL
    ).trim(),
    ollamaBaseUrl: (process.env.OLLAMA_BASE_URL || 'http://localhost:11434')
      .trim()
      .replace(/\/+$/, ''),
    ollamaModel: (process.env.OLLAMA_MODEL || 'qwen2.5-coder:7b').trim(),
  };
}

export function getGeminiCooldownState(now = Date.now()) {
  const active = now < geminiCooldownUntil;
  return {
    active,
    cooldownUntil: active ? geminiCooldownUntil : 0,
    remainingMs: active ? geminiCooldownUntil - now : 0,
  };
}

export function resetGeminiCooldown() {
  geminiCooldownUntil = 0;
}

function sanitizeForLog(text, apiKey) {
  let clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (apiKey) {
    clean = clean.split(apiKey).join('[REDACTED]');
  }
  return clean;
}

/**
 * Extracts retry delay in ms from Gemini's 429 response headers or error body.
 * Checks Retry-After header, Google RetryInfo.retryDelay, and error message text.
 */
export function parseGeminiRetryDelayMs(
  response,
  payload,
  { now = Date.now(), defaultMs = DEFAULT_COOLDOWN_MS } = {}
) {
  // 1. Standard HTTP Retry-After header (seconds or HTTP date)
  const retryAfterHeader = response?.headers?.get?.('retry-after');
  if (retryAfterHeader) {
    const asSeconds = Number(retryAfterHeader);
    if (Number.isFinite(asSeconds) && asSeconds > 0) {
      return Math.ceil(asSeconds * 1000);
    }
    const parsedDate = Date.parse(retryAfterHeader);
    if (!Number.isNaN(parsedDate) && parsedDate > now) {
      return Math.max(1000, parsedDate - now);
    }
  }

  // 2. Google RPC RetryInfo detail (e.g. { "@type": "...RetryInfo", "retryDelay": "42s" })
  const details = Array.isArray(payload?.error?.details)
    ? payload.error.details
    : [];
  for (const detail of details) {
    const rawDelay = detail?.retryDelay;
    if (typeof rawDelay === 'string') {
      const secMatch = rawDelay.match(/^(\d+(?:\.\d+)?)s$/i);
      if (secMatch) {
        return Math.max(1000, Math.ceil(Number(secMatch[1]) * 1000));
      }
      const minSecMatch = rawDelay.match(/^(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/i);
      if (minSecMatch && (minSecMatch[1] || minSecMatch[2])) {
        const mins = Number(minSecMatch[1] || 0);
        const secs = Number(minSecMatch[2] || 0);
        if (mins > 0 || secs > 0) {
          return Math.max(1000, Math.ceil((mins * 60 + secs) * 1000));
        }
      }
    }
  }

  // 3. Fallback: parse "Please retry in 38.5s" from error message
  const msg = String(payload?.error?.message || '');
  const msgMatch = msg.match(/retry\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*(s|sec|seconds?)/i);
  if (msgMatch) {
    return Math.max(1000, Math.ceil(Number(msgMatch[1]) * 1000));
  }

  return defaultMs;
}

/**
 * Sends a single plain-text hint request to Gemini (no retries).
 */
export async function callGeminiHint({
  systemPrompt,
  userPrompt,
  temperature = 0.25,
  timeoutMs = 25000,
  fetchImpl = fetch,
  nowFn = Date.now,
}) {
  const { geminiApiKey: apiKey, geminiHintModel: model } = getHintProviderConfig();

  if (!apiKey) {
    throw new HintServiceError(
      'GEMINI_API_KEY is missing in server/.env.',
      500,
      'MISSING_GEMINI_API_KEY'
    );
  }

  const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
  const generationConfig = {
    temperature,
    maxOutputTokens: 320,
  };
  const thinkingConfig = buildThinkingConfig(model, 'low');
  if (thinkingConfig) {
    generationConfig.thinkingConfig = thinkingConfig;
  }

  const startedAt = nowFn();
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemPrompt }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: userPrompt }],
          },
        ],
        generationConfig,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError';
    const safeMsg = sanitizeForLog(
      isTimeout ? `Timed out after ${timeoutMs / 1000}s` : err?.message,
      apiKey
    );
    console.error(
      `[Gemini Hint] model=${model} status=${isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR'} message=${safeMsg}`
    );
    throw new HintServiceError(
      `Gemini hint request ${isTimeout ? 'timed out' : 'failed'}.`,
      503,
      isTimeout ? 'GEMINI_TIMEOUT' : 'GEMINI_NETWORK_ERROR'
    );
  }

  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    const apiStatus = String(payload?.error?.status || '');
    const apiMessage = sanitizeForLog(payload?.error?.message || '', apiKey);
    const combined = `${apiStatus} ${apiMessage}`.toLowerCase();

    console.error(
      `[Gemini Hint] model=${model} status=${response.status} apiStatus=${apiStatus || 'UNKNOWN'}`
    );

    if (
      response.status === 429 ||
      combined.includes('resource_exhausted') ||
      combined.includes('rate limit') ||
      combined.includes('quota')
    ) {
      const retryAfterMs = parseGeminiRetryDelayMs(response, payload, {
        now: nowFn(),
      });
      throw new HintServiceError(
        'Gemini API rate limit reached.',
        429,
        'GEMINI_RATE_LIMIT',
        { retryAfterMs }
      );
    }

    if (
      response.status === 503 ||
      response.status === 504 ||
      combined.includes('unavailable') ||
      combined.includes('overloaded') ||
      combined.includes('high demand')
    ) {
      throw new HintServiceError(
        'Gemini is temporarily busy.',
        503,
        'GEMINI_BUSY'
      );
    }

    if (
      response.status === 401 ||
      response.status === 403 ||
      combined.includes('api_key_invalid') ||
      combined.includes('api key not valid')
    ) {
      throw new HintServiceError(
        'Invalid GEMINI_API_KEY in server/.env.',
        401,
        'GEMINI_AUTH_ERROR'
      );
    }

    throw new HintServiceError(
      apiMessage
        ? `Gemini hint request failed: ${apiMessage}`
        : `Gemini hint request failed (HTTP ${response.status}).`,
      502,
      'GEMINI_ERROR'
    );
  }

  const parts = payload?.candidates?.[0]?.content?.parts || [];
  const content = parts
    .map((p) => (typeof p?.text === 'string' ? p.text : ''))
    .join('')
    .trim();

  if (!content) {
    throw new HintServiceError(
      'Gemini returned an empty hint.',
      502,
      'GEMINI_EMPTY'
    );
  }

  const durationMs = Math.max(0, nowFn() - startedAt);
  console.log(`[Gemini Hint] model=${model} durationMs=${durationMs}`);

  return {
    content,
    model,
    durationMs,
  };
}

/**
 * Routes a single hint request according to HINT_PROVIDER, handling:
 * - Gemini 429 -> cooldown + Ollama fallback ("Gemini limit reached, using local model")
 * - Gemini 503 / timeout -> Ollama fallback for this hint ONLY (no cooldown)
 * - Both unavailable -> clear 503 error so no hint level is consumed
 */
export async function requestHintFromProvider({
  systemPrompt,
  userPrompt,
  temperature = 0.25,
  callGeminiImpl = callGeminiHint,
  callOllamaImpl = callOllamaHint,
  nowFn = Date.now,
}) {
  const { provider } = getHintProviderConfig();

  if (provider !== 'gemini' && provider !== 'ollama') {
    throw new HintServiceError(
      `Unsupported HINT_PROVIDER="${provider}". Set HINT_PROVIDER=gemini or HINT_PROVIDER=ollama in server/.env.`,
      500,
      'INVALID_HINT_PROVIDER'
    );
  }

  // Local-only mode: never silently call Gemini
  if (provider === 'ollama') {
    const res = await callOllamaImpl({ systemPrompt, userPrompt, temperature });
    return {
      content: res.content,
      provider: 'ollama',
      model: res.model,
      durationMs: res.durationMs,
      fallbackNotice: null,
    };
  }

  const now = nowFn();

  // 1. If Gemini is currently in a 429 cooldown window, go straight to Ollama
  if (now < geminiCooldownUntil) {
    const remainingSec = Math.max(1, Math.ceil((geminiCooldownUntil - now) / 1000));
    try {
      const res = await callOllamaImpl({ systemPrompt, userPrompt, temperature });
      return {
        content: res.content,
        provider: 'ollama',
        model: res.model,
        durationMs: res.durationMs,
        fallbackNotice: GEMINI_LIMIT_FALLBACK_NOTICE,
      };
    } catch (ollamaErr) {
      throw new HintServiceError(
        `Both hint providers are unavailable: Gemini limit reached (retry in ~${remainingSec}s), and local Ollama failed (${ollamaErr.message}). No hint level was used.`,
        503,
        'ALL_HINT_PROVIDERS_UNAVAILABLE'
      );
    }
  }

  // 2. Cooldown passed (or never set): try Gemini once
  try {
    const res = await callGeminiImpl({
      systemPrompt,
      userPrompt,
      temperature,
      nowFn,
    });
    geminiCooldownUntil = 0;
    return {
      content: res.content,
      provider: 'gemini',
      model: res.model,
      durationMs: res.durationMs,
      fallbackNotice: null,
    };
  } catch (geminiErr) {
    const isRateLimit = geminiErr?.code === 'GEMINI_RATE_LIMIT';
    const isTransient =
      geminiErr?.code === 'GEMINI_BUSY' ||
      geminiErr?.code === 'GEMINI_TIMEOUT' ||
      geminiErr?.code === 'GEMINI_NETWORK_ERROR';

    if (!isRateLimit && !isTransient) {
      throw geminiErr;
    }

    let fallbackNotice = GEMINI_BUSY_FALLBACK_NOTICE;
    let geminiReason = 'Gemini is temporarily busy/timed out';

    if (isRateLimit) {
      const retryMs = Number(geminiErr.retryAfterMs) || DEFAULT_COOLDOWN_MS;
      geminiCooldownUntil = nowFn() + retryMs;
      fallbackNotice = GEMINI_LIMIT_FALLBACK_NOTICE;
      geminiReason = `Gemini limit reached (retry in ~${Math.ceil(retryMs / 1000)}s)`;
    }

    // Fall back to local Ollama (without setting cooldown for 503/timeout)
    try {
      const res = await callOllamaImpl({ systemPrompt, userPrompt, temperature });
      return {
        content: res.content,
        provider: 'ollama',
        model: res.model,
        durationMs: res.durationMs,
        fallbackNotice,
      };
    } catch (ollamaErr) {
      throw new HintServiceError(
        `Both hint providers are unavailable: ${geminiReason}, and local Ollama failed (${ollamaErr.message}). No hint level was used.`,
        503,
        'ALL_HINT_PROVIDERS_UNAVAILABLE'
      );
    }
  }
}
