/**
 * Server-side hint reply sanitizer for Phase 6.
 * Runs on the COMPLETE model reply before anything is sent to the browser.
 * Removes BOTH fenced code blocks (```...``` / ~~~...~~~) AND unfenced code
 * lines/statements so asking "just give me the answer" still returns only a hint.
 */

// Patterns that strongly indicate a line is runnable source code (JS/Python/C++/Java)
const UNFENCED_CODE_PATTERNS = [
  /^\s*function\s+[a-zA-Z_$][\w$]*\s*\(/,
  /^\s*(export\s+)?(async\s+)?function\b/,
  /^\s*(const|let|var)\s+[a-zA-Z_$[\]{}][\w$\s,[\]{}]*=/,
  /^\s*def\s+[a-zA-Z_]\w*\s*\(/,
  /^\s*class\s+[a-zA-Z_$][\w$]*\s*(\{|extends)/,
  /^\s*(public|private|protected|static|int|void|bool|string|vector<)\s+\w+/,
  /^\s*(for|while|switch)\s*\([^)]*\)\s*\{?\s*$/,
  /^\s*(if|else\s+if)\s*\([^)]*\)\s*\{/,
  /^\s*(if|else\s+if)\s*\([^)]*\)\s+return\b/,
  /^\s*(if|else\s+if)\s*\([^)]*\)\s*$/,
  /^\s*(else|try|catch|finally)\s*(\([^)]*\))?\s*\{\s*$/,
  /^\s*return\s+.+;\s*$/,
  /^\s*return\s+(\[|\{|new\s+|true\b|false\b|null\b|[a-zA-Z_$][\w$]*\s*[.(+\-*/\[])/,
  /^\s*return\s+[a-zA-Z_$][\w$]*\s*$/,
  /^\s*[a-zA-Z_$][\w$]*\[[^=\n]+\]\s*=\s*[^=]/,
  /^\s*[\}\]);,]+\s*$/,
  /^\s*console\.(log|warn|error)\s*\(/,
  /^\s*print\s*\(/,
  /=>\s*\{/,
  /\bnew\s+(Map|Set|Array|Object)\s*\(/,
  /\.(push|pop|shift|unshift|splice|slice|forEach|reduce|set|get|has|add|delete|charAt|substring|indexOf|includes|split|join|sort)\s*\(/,
  /^\s*[a-zA-Z_$][\w$]*(\[[^\]]+\])?\s*(\+=|-=|\*=|\/=|\+\+|--)\s*/,
  /;\s*$/,
  /\{\s*$/,
  /^\s*\/\/\s*.*$/,
];

// Tests the inner text of a single `...` inline backtick span to detect runnable code statements
// (kept separate from simple identifiers like `nums`, `left`, `dp[i]`, or `O(n)`)
const INLINE_CODE_INNER_RE =
  /(?:=>|;|\b(?:return|const|let|var|function|for|while|if)\b|\bnew\s+(?:Map|Set|Array|Object)\b|\bMath\.\w+\s*\(|\.(?:push|pop|shift|unshift|splice|slice|set|get|has|add|delete|sort|map|filter|reduce|forEach)\s*\(|[a-zA-Z_$][\w$]*(?:\[[^\]]+\])?\s*(?:===|!==|==|!=|<=|>=|\+=|-=|\*=|\/=|=)\s*[^=\s])/i;

const INLINE_SENTINEL = '\u0000CODE_REMOVED\u0000';
const LIST_ITEM_RE = /^\s*(?:[-*•]|\d+[.)])\s+/;

// Lines/sentences that only serve as lead-ins to a stripped code block
const CODE_LEAD_IN_RE =
  /(?:here(?:'s| is) (?:the |how )?(?:you can )?(?:code|solution|implementation|modify|fix|update|write)|(?:fix|change|update|replace|modify)\b[^.!?:]*\b(?:line|code|loop|statement|condition)\b[^.!?:]*\b(?:to|with|as follows)|for example|like this|as follows)\s*:\s*$/i;

function looksLikeCodeLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return false;

  // Strip leading bullet/numbering ONLY to inspect whether the body itself is raw code
  const withoutBullet = trimmed.replace(/^([-*]|\d+[.)])\s+/, '');

  for (const re of UNFENCED_CODE_PATTERNS) {
    if (re.test(trimmed) || re.test(withoutBullet)) {
      return true;
    }
  }

  // Catch indented code blocks with assignment syntax like "    total = a + b"
  if (/^\s{2,}[a-zA-Z_$][\w$]*\s*=\s*[^=]/.test(line) && !/\[fill in/i.test(line)) {
    return true;
  }

  return false;
}

/**
 * Replaces runnable inline `...` code spans with a private sentinel (matching each
 * backtick pair independently so a closing backtick can never pair across prose),
 * then drops every affected sentence completely so "[code removed]" is never shown.
 */
function stripInlineCodeSentences(text) {
  let didFilter = false;
  const lines = text.split(/\r?\n/);
  const outLines = [];

  for (const line of lines) {
    if (!line.trim()) {
      outLines.push('');
      continue;
    }

    const marked = line.replace(/`([^`\n]+)`/g, (full, inner) => {
      if (INLINE_CODE_INNER_RE.test(inner)) {
        didFilter = true;
        return INLINE_SENTINEL;
      }
      return full;
    });

    if (!marked.includes(INLINE_SENTINEL)) {
      outLines.push(line);
      continue;
    }

    // Preserve any leading bullet/numbering prefix while filtering sentence by sentence
    const prefixMatch = marked.match(/^(\s*(?:[-*•]|\d+[.)])\s+)/);
    const prefix = prefixMatch ? prefixMatch[1] : '';
    const body = prefix ? marked.slice(prefix.length) : marked;

    const sentences = body.split(/(?<=[.!?])\s+/);
    const kept = sentences.filter((s) => s.trim() && !s.includes(INLINE_SENTINEL));

    if (kept.length > 0) {
      outLines.push(`${prefix}${kept.join(' ').trim()}`);
    }
    // If every sentence on this line contained inline code, drop the whole line
  }

  return { text: outLines.join('\n'), filtered: didFilter };
}

/**
 * Drops any lead-in sentence or line ending with ":" that has nothing following it
 * (for example, after a fenced/unfenced code block or inline-code line was removed).
 * Preserves valid list intros whose next line is immediately a bullet or numbered item.
 */
function dropDanglingLeadIns(text) {
  let didFilter = false;
  const lines = text.split(/\r?\n/);

  // Run backwards so dropping a line also catches an earlier line that becomes dangling
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    if (!trimmed.endsWith(':')) continue;

    // Look at the immediate next line and next non-empty line
    const nextLine = i + 1 < lines.length ? lines[i + 1] : '';
    const nextLineIsListItem = LIST_ITEM_RE.test(nextLine);
    let nextNonEmptyIdx = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim()) {
        nextNonEmptyIdx = j;
        break;
      }
    }

    const isAtEnd = nextNonEmptyIdx === -1;
    const followedByBlankNonList =
      !nextLine.trim() &&
      (nextNonEmptyIdx === -1 || !LIST_ITEM_RE.test(lines[nextNonEmptyIdx]));
    const isCodeLeadIn = CODE_LEAD_IN_RE.test(trimmed);

    if (isAtEnd || (!nextLineIsListItem && (followedByBlankNonList || isCodeLeadIn))) {
      // Drop only the trailing lead-in sentence if earlier clean sentences exist on the same line
      const prefixMatch = lines[i].match(/^(\s*(?:[-*•]|\d+[.)])\s+)/);
      const prefix = prefixMatch ? prefixMatch[1] : '';
      const body = prefix ? lines[i].slice(prefix.length) : lines[i];
      const sentences = body.split(/(?<=[.!?])\s+/);

      if (sentences.length > 1) {
        sentences.pop();
        lines[i] = `${prefix}${sentences.join(' ').trim()}`;
      } else {
        lines[i] = '';
      }
      didFilter = true;
    }
  }

  return { text: lines.join('\n'), filtered: didFilter };
}

export function countFillInGaps(text) {
  const matches = String(text || '').match(/\[fill in[^\]]*\]/gi);
  return matches ? matches.length : 0;
}

export function buildSafeFallbackHint(level, { title = 'this problem' } = {}) {
  if (level === 1) {
    return `Look closely at where your current code breaks on the failing case for ${title}. What problem rule or edge case is your current logic missing?`;
  }
  if (level === 2) {
    return `Trace a small failing input by hand through your current approach for ${title}. Pay close attention to the exact step where your intermediate values stop matching the problem's rules, and adjust that step before changing approaches.`;
  }
  return `1. Set up the initial state required by your approach for ${title}.\n2. Process the input step by step while preserving [fill in what problem rule or original information must be kept].\n3. At each step, evaluate [fill in the key condition needed for this step] and update your state accordingly.\n4. Return [fill in the final result required by the problem].`;
}

/**
 * Strips fenced and unfenced code from a complete hint reply.
 * Never shows "[code removed]" or dangling lead-ins: drops affected sentences cleanly,
 * and falls back to the generic hint for that level if too little useful text remains.
 * Returns `{ text, filtered, usedFallback, gapCount }`.
 */
export function filterHintReply(
  rawText,
  { level = 1, title = '', allowFallback = true } = {}
) {
  let text = String(rawText || '').trim();
  let filtered = false;
  let usedFallback = false;

  // 1. Remove all fenced code blocks (```...``` and ~~~...~~~)
  const withoutFences = text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '')
    // Handle any unclosed trailing fence cleanly
    .replace(/```[\s\S]*$/g, '')
    .replace(/~~~[\s\S]*$/g, '');

  if (withoutFences !== text) {
    filtered = true;
    text = withoutFences;
  }

  // 2. Remove unfenced code lines
  const lines = text.split(/\r?\n/);
  const keptLines = [];
  for (const line of lines) {
    if (looksLikeCodeLine(line)) {
      filtered = true;
      continue;
    }
    keptLines.push(line);
  }
  text = keptLines.join('\n');

  // 3. Drop any sentence containing runnable inline code statements (never show "[code removed]")
  const inlineRes = stripInlineCodeSentences(text);
  if (inlineRes.filtered) filtered = true;
  text = inlineRes.text;

  // 4. Drop dangling lead-in sentences/lines ending with ":" that have nothing after them
  const leadInRes = dropDanglingLeadIns(text);
  if (leadInRes.filtered) filtered = true;
  text = leadInRes.text.replace(/\n{3,}/g, '\n\n').trim();

  // 5. If filtering left too little useful text, fall back to the generic hint for this level
  const wordCount = text ? text.split(/\s+/).filter(Boolean).length : 0;
  if (text.length < 35 || wordCount < 6) {
    filtered = true;
    if (allowFallback) {
      usedFallback = true;
      text = buildSafeFallbackHint(level, { title });
    } else {
      text = '';
    }
  }

  return {
    text,
    filtered,
    usedFallback,
    gapCount: countFillInGaps(text),
  };
}
