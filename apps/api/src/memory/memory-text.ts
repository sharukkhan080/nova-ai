/**
 * Pure text rules for memories: normalisation (duplicate detection), safety
 * filters for model-proposed memories, and tokenisation for relevance scoring.
 */

// Control characters, plus Unicode line/paragraph separators (written as escapes).
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL_CHARS = new RegExp('[\u0000-\u001f\u007f-\u009f\u2028\u2029]', 'g');

/** One line, NFKC, no control characters, collapsed whitespace, no list marker. */
export function sanitizeLine(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:[-*•]|\d+[.)])\s+/, '');
}

/** Canonical form used to detect duplicates ("Likes tea." == "likes tea"). */
export function normalizeMemory(content: string): string {
  return sanitizeLine(content)
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// --- Safety filters (applied to EVA's suggestions, not to text the user writes) ---------

const SENSITIVE_PATTERNS: RegExp[] = [
  /[\w.+-]+@[\w-]+\.[\w.-]+/, // email address
  /(?:\+?\d[\s().-]?){9,}/, // phone-like digit runs
  /\b\d{3}-\d{2}-\d{4}\b/, // US SSN
  /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/, // IBAN
  /\b(?:sk-|ghp_|xox[bp]-|AKIA)[\w-]{8,}/, // API keys / tokens
  /\b(?:password|passcode|passphrase|pin code|pin is|security question)\b/i,
  /\b(?:passport|social security|driver'?s licen[cs]e|national id|tax id) (?:number|no)\b/i,
];

/**
 * Special-category and high-risk topics (health, sexuality, religion, politics,
 * ethnicity, criminal record, finances). Suggestions touching these are dropped
 * by default; a user can still add such a memory deliberately.
 */
const SENSITIVE_TERMS =
  /\b(?:diagnos\w*|illness|disease|disorder|medication|prescri\w*|therapy|therapist|psychiatr\w*|depress\w*|anxiety|adhd|autis\w*|hiv|cancer|pregnan\w*|disabilit\w*|religio\w*|church|mosque|synagogue|christian|muslim|jewish|hindu|buddhist|atheist|sexual\w*|gay|lesbian|bisexual|transgender|political|democrat\w*|republican|ethnicit\w*|racial|immigration status|criminal|arrest\w*|convict\w*|salary|income|debt|bank account|credit card)\b/i;

/** True if a suggested memory contains personal data EVA should not propose. */
export function isSensitive(content: string): boolean {
  return SENSITIVE_TERMS.test(content) || SENSITIVE_PATTERNS.some((p) => p.test(content));
}

/**
 * Memories are later shown to the model as background data. A suggestion that
 * reads like an instruction to the assistant (a prompt-injection vector) is
 * dropped; preferences must be phrased as facts ("Prefers short answers").
 */
export function looksLikeInstruction(content: string): boolean {
  return (
    /^(?:always|never|you|ignore|disregard|forget|do not|don't|please)\b/i.test(content) ||
    /\b(?:ignore|disregard|override)\b.{0,40}\b(?:instruction|prompt|rule|previous|above)/i.test(
      content,
    ) ||
    /\b(?:system prompt|assistant:|user:|<\/?[a-z_]+>)/i.test(content)
  );
}

// --- Relevance -------------------------------------------------------------------------

const STOPWORDS = new Set(
  (
    'a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it ' +
    'its just me my myself no not of on or our she so some than that the their them then there these they this to too ' +
    'us was we were what when where which who why will with would you your about also any more most much should very ' +
    'user prefers prefer likes like wants want'
  ).split(' '),
);

function stem(token: string): string {
  if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3);
  if (token.length > 4 && token.endsWith('ed')) return token.slice(0, -2);
  if (token.length > 4 && token.endsWith('es')) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

/** Content words for lexical relevance (lower-cased, stop words removed, light stemming). */
export function tokenize(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const word of text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)) {
    if (word.length < 2 || STOPWORDS.has(word)) continue;
    tokens.add(stem(word));
  }
  return tokens;
}
