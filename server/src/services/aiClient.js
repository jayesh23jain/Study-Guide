/**
 * Server-only Google Gemini REST client (zero external SDK dependencies).
 * - Uses Node 22's built-in fetch() and passes GEMINI_API_KEY via header.
 * - Uses low thinking where supported:
 *     - Gemini 3+: thinkingConfig.thinkingLevel = "low"
 *     - Gemini 2.5: thinkingConfig.thinkingBudget = 0 (fast) or 512 (low)
 * - Retries up to 3 times with increasing delays (1s, 2s, 4s) on 503 / 429.
 * - On 503 after retries, falls back to GEMINI_FALLBACK_MODEL from server/.env.
 * - Logs real HTTP status & stage durations on the server without EVER logging the API key.
 */

const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
const DEFAULT_GEMINI_FAST_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
export const DEFAULT_RETRY_DELAYS_MS = [1000, 2000, 4000];

export class AiServiceError extends Error {
  constructor(message, status = 500, code = 'AI_ERROR') {
    super(message);
    this.name = 'AiServiceError';
    this.status = status;
    this.code = code;
  }
}

export function getGeminiConfig() {
  return {
    apiKey: (process.env.GEMINI_API_KEY || '').trim(),
    fastModel: (process.env.GEMINI_FAST_MODEL || DEFAULT_GEMINI_FAST_MODEL).trim(),
    model: (process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim(),
    fallbackModel: (process.env.GEMINI_FALLBACK_MODEL || '').trim(),
  };
}

/**
 * Returns the model-appropriate low-thinking config per Gemini REST docs:
 * - Gemini 3+ uses thinkingLevel (never mix with thinkingBudget)
 * - Gemini 2.5 uses thinkingBudget (0 disables thinking for ultra-fast extraction)
 */
export function buildThinkingConfig(model, thinkingMode = 'low') {
  const lower = String(model || '').toLowerCase();

  if (lower.startsWith('gemini-3')) {
    return { thinkingLevel: thinkingMode === 'minimal' ? 'minimal' : 'low' };
  }

  if (lower.startsWith('gemini-2.5')) {
    return { thinkingBudget: thinkingMode === 'minimal' ? 0 : 512 };
  }

  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Defensive scrub so an upstream message can never leak the API key into logs.
function sanitizeForLog(text, apiKey) {
  let clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (apiKey) {
    clean = clean.split(apiKey).join('[REDACTED]');
  }
  return clean;
}

// Strip accidental ```json ... ``` wrappers if the model adds them.
function parseJsonResponse(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    throw new AiServiceError(
      'AI returned malformed JSON. Please click Retry.',
      502,
      'INVALID_JSON'
    );
  }
}

// Translate Gemini HTTP/JSON errors into clear, actionable messages for the UI.
function buildFriendlyGeminiError(status, payload, model) {
  const apiMessage = payload?.error?.message || '';
  const apiStatus = payload?.error?.status || '';
  const detailsText = JSON.stringify(payload?.error?.details || '');
  const combined = `${apiStatus} ${apiMessage} ${detailsText}`.toLowerCase();

  if (
    status === 401 ||
    status === 403 ||
    combined.includes('api_key_invalid') ||
    combined.includes('api key not valid') ||
    combined.includes('invalid api key') ||
    combined.includes('permission_denied')
  ) {
    // Never return HTTP 401 for an upstream Gemini key error so the browser
    // does not treat it as an expired user login session.
    return new AiServiceError(
      'Invalid Gemini API key. Check GEMINI_API_KEY in server/.env and restart the server.',
      502,
      'INVALID_API_KEY'
    );
  }

  if (
    status === 429 ||
    combined.includes('resource_exhausted') ||
    combined.includes('rate limit') ||
    combined.includes('quota')
  ) {
    return new AiServiceError(
      'Gemini API rate limit or quota reached after retries. Wait a moment and click Retry.',
      429,
      'RATE_LIMIT'
    );
  }

  if (status === 404 || combined.includes('not found')) {
    return new AiServiceError(
      `Gemini model "${model}" was not found. Check GEMINI_MODEL / GEMINI_FAST_MODEL in server/.env.`,
      400,
      'MODEL_NOT_FOUND'
    );
  }

  if (
    status === 503 ||
    combined.includes('unavailable') ||
    combined.includes('high demand') ||
    combined.includes('overloaded')
  ) {
    return new AiServiceError(
      'Gemini is temporarily busy due to high demand. Wait a few seconds and click Retry.',
      503,
      'SERVICE_BUSY'
    );
  }

  return new AiServiceError(
    apiMessage
      ? `Gemini request failed: ${apiMessage}`
      : `Gemini request failed (HTTP ${status}). Please try again.`,
    502,
    'UPSTREAM_ERROR'
  );
}

function buildRequestBody({ systemPrompt, parts, temperature, model, thinkingMode }) {
  const generationConfig = {
    responseMimeType: 'application/json',
    temperature,
  };

  const thinkingConfig = buildThinkingConfig(model, thinkingMode);
  if (thinkingConfig) {
    generationConfig.thinkingConfig = thinkingConfig;
  }

  return JSON.stringify({
    systemInstruction: {
      parts: [{ text: systemPrompt }],
    },
    contents: [
      {
        role: 'user',
        parts,
      },
    ],
    generationConfig,
  });
}

async function callSingleModelWithRetries({
  apiKey,
  model,
  systemPrompt,
  parts,
  temperature,
  thinkingMode,
  stageName,
  onProgress,
  retryDelaysMs,
}) {
  const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
  const requestBody = buildRequestBody({
    systemPrompt,
    parts,
    temperature,
    model,
    thinkingMode,
  });

  const maxRetries = retryDelaysMs.length;
  const maxAttempts = maxRetries + 1;

  let lastStatus = 500;
  let lastPayload = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt === 0) {
      onProgress?.(`Calling Gemini (${model})...`);
    }

    let response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: requestBody,
        // Prevent a stalled upstream model from hanging indefinitely
        signal: AbortSignal.timeout(35000),
      });
    } catch (networkError) {
      const isTimeout = networkError?.name === 'TimeoutError';
      const safeMsg = sanitizeForLog(
        isTimeout ? 'Request timed out after 35s' : networkError.message,
        apiKey
      );
      console.error(
        `[Gemini] stage=${stageName} model=${model} attempt=${attempt + 1}/${maxAttempts} status=${isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR'} message=${safeMsg}`
      );
      if (isTimeout) {
        // Treat upstream hang like 503 so retries / GEMINI_FALLBACK_MODEL can recover
        lastStatus = 503;
        lastPayload = { error: { status: 'UNAVAILABLE', message: safeMsg } };
        if (attempt < maxRetries) {
          const delayMs = retryDelaysMs[attempt];
          onProgress?.(
            `Gemini (${model}) timed out — retrying ${attempt + 1}/${maxRetries} in ${delayMs / 1000}s...`
          );
          await sleep(delayMs);
          continue;
        }
        break;
      }
      throw new AiServiceError(
        `Could not reach Gemini API: ${safeMsg}`,
        503,
        'NETWORK_ERROR'
      );
    }

    const payload = await response.json().catch(() => null);

    if (response.ok) {
      return { ok: true, payload, model };
    }

    lastStatus = response.status;
    lastPayload = payload;

    const apiStatus = payload?.error?.status || 'UNKNOWN';
    const apiMessage = sanitizeForLog(
      payload?.error?.message || response.statusText,
      apiKey
    );

    // Log real HTTP status & message safely (API key is NEVER logged)
    console.warn(
      `[Gemini] stage=${stageName} model=${model} attempt=${attempt + 1}/${maxAttempts} status=${response.status} apiStatus=${apiStatus} message=${apiMessage}`
    );

    const isRetryable = response.status === 503 || response.status === 429;
    if (isRetryable && attempt < maxRetries) {
      const delayMs = retryDelaysMs[attempt];
      const reason =
        response.status === 503 ? 'busy (503)' : 'rate limited (429)';
      onProgress?.(
        `Gemini (${model}) ${reason} — retrying ${attempt + 1}/${maxRetries} in ${delayMs / 1000}s...`
      );
      await sleep(delayMs);
      continue;
    }

    break;
  }

  return { ok: false, status: lastStatus, payload: lastPayload, model };
}

/**
 * Calls Gemini generateContent requesting JSON output with low thinking.
 * Retries up to 3 times on 503/429 with increasing delays, and falls back to
 * GEMINI_FALLBACK_MODEL when the selected model stays busy (503).
 */
export async function callGeminiJson({
  systemPrompt,
  userPrompt,
  file = null,
  temperature = 0.2,
  modelOverride = null,
  thinkingMode = 'low',
  stageName = 'ai',
  onProgress = null,
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
}) {
  const { apiKey, model: defaultModel, fallbackModel } = getGeminiConfig();
  const primaryModel = (modelOverride || defaultModel).trim();

  if (!apiKey) {
    throw new AiServiceError(
      'GEMINI_API_KEY is missing in server/.env. Add your Gemini API key and restart the server.',
      503,
      'MISSING_API_KEY'
    );
  }

  const parts = [{ text: userPrompt }];
  if (file?.base64 && file?.mimeType) {
    parts.push({
      inlineData: {
        mimeType: file.mimeType,
        data: file.base64,
      },
    });
  }

  const startedAt = Date.now();

  let outcome = await callSingleModelWithRetries({
    apiKey,
    model: primaryModel,
    systemPrompt,
    parts,
    temperature,
    thinkingMode,
    stageName,
    onProgress,
    retryDelaysMs,
  });

  // For 503 after retries, try GEMINI_FALLBACK_MODEL if configured and distinct
  if (
    !outcome.ok &&
    outcome.status === 503 &&
    fallbackModel &&
    fallbackModel !== primaryModel
  ) {
    console.warn(
      `[Gemini] stage=${stageName} primary "${primaryModel}" stayed busy (503) — trying fallback "${fallbackModel}".`
    );
    onProgress?.(
      `${primaryModel} stayed busy (503) — trying fallback model ${fallbackModel}...`
    );

    outcome = await callSingleModelWithRetries({
      apiKey,
      model: fallbackModel,
      systemPrompt,
      parts,
      temperature,
      thinkingMode,
      stageName,
      onProgress,
      retryDelaysMs,
    });
  }

  if (!outcome.ok) {
    throw buildFriendlyGeminiError(
      outcome.status,
      outcome.payload,
      outcome.model
    );
  }

  const durationMs = Date.now() - startedAt;
  console.log(
    `[Gemini] stage=${stageName} model=${outcome.model} durationMs=${durationMs}`
  );

  const candidate = outcome.payload?.candidates?.[0];
  const textPart = candidate?.content?.parts?.find(
    (p) => typeof p.text === 'string'
  );

  if (!textPart?.text) {
    const blockReason =
      outcome.payload?.promptFeedback?.blockReason ||
      candidate?.finishReason ||
      'empty response';
    console.warn(
      `[Gemini] stage=${stageName} model=${outcome.model} empty response reason=${blockReason}`
    );
    throw new AiServiceError(
      `Gemini returned no output (${blockReason}). Please try again.`,
      502,
      'EMPTY_RESPONSE'
    );
  }

  return parseJsonResponse(textPart.text);
}
