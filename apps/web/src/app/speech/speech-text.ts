/** Most characters of a reply that are spoken; the full reply stays on screen. */
export const SPEECH_CHAR_LIMIT = 1500;
export const REST_ON_SCREEN = 'The rest is on screen.';
export const PROPOSAL_NOTICE =
  'I have proposed a change. Please review it on screen to approve or reject it.';
/** Some browsers cut off long utterances, so text is spoken in short chunks. */
const CHUNK_LIMIT = 200;

/**
 * Turns a reply (markdown) into plain words for speech, so no symbol is read
 * aloud: code blocks are skipped, inline code, headings, bold/italic markers,
 * links (their text is kept), images, list markers, rules and HTML go; tables
 * are read row by row ("Name: Ravi, Role: Developer."); bare web addresses
 * become "a link"; emojis and any other symbol that is not a letter, digit or
 * ordinary punctuation are dropped. Lines become sentences.
 */
export function speakableText(text: string): string {
  // Typographic quotes become plain ones ("I’m" would otherwise lose its apostrophe).
  let t = text.replace(/\r\n?/g, '\n').replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
  // The assistant's name is said as a word ("Eva"), never spelled out "E-V-A".
  t = t.replace(/\bEVA\b/g, 'Eva');
  t = t.replace(/```[\s\S]*?(```|$)/g, '\n(code omitted)\n');
  t = t.replace(/`[^`\n]*`/g, '');
  t = readTables(t);
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  t = t.replace(/https?:\/\/\S+/g, 'a link');
  t = t.replace(/<[^>]+>/g, '');
  t = t.replace(/^\s{0,3}#{1,6}\s*/gm, '');
  t = t.replace(/^\s*>\s?/gm, '');
  t = t.replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/gm, '');
  t = t.replace(/^\s*\d+[.)]\s+/gm, '');
  t = t.replace(/^\s*([-=*_]\s*){3,}$/gm, '');
  t = t.replace(/(\*{1,3}|_{1,3}|~~)(\S(?:[^\n]*?\S)?)\1/g, '$2');
  t = speakDates(t);
  t = speakWords(t);
  // Capitalised names that are words ("ACME", "JIRA") are said as words, not letter by
  // letter; short initialisms ("PR", "API") and ones without a vowel ("HTTP") stay.
  // Codes that cannot be said as a word ("RTRE": three consonants in a row) stay letters.
  t = t.replace(/\b[A-Z]{4,}\b/g, (w) =>
    /[AEIOU]/.test(w) && !/[^AEIOU]{3}/.test(w)
      ? w[0] + w.slice(1).toLowerCase()
      : w.split('').join(' '),
  );
  // Anything that is not a letter (any script, with its marks), a digit or ordinary
  // punctuation is not read: stars, hashes, pipes, arrows, emojis and other symbols.
  // (। and ॥ are Hindi full stops.)
  t = t.replace(/[^\p{L}\p{M}\p{N}\s.,!?;:'"()\-/%&₹$@।॥]/gu, ' ');
  // Each line is a sentence (list items and table rows often have no full stop).
  return t
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => /[\p{L}\p{N}]/u.test(line))
    .map((line) => line.replace(/[:;,]$/, ''))
    .map((line) => (/[.!?।॥]$/.test(line) ? line : `${line}.`))
    .join(' ');
}

const DAYS: Record<string, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};
const MONTHS: Record<string, string> = {
  jan: 'January',
  feb: 'February',
  mar: 'March',
  apr: 'April',
  jun: 'June',
  jul: 'July',
  aug: 'August',
  sep: 'September',
  sept: 'September',
  oct: 'October',
  nov: 'November',
  dec: 'December',
};

/**
 * Written shorthand said as words: ticket keys ("ACME-12" → "ACME 12", not "minus"),
 * labels ("size/L" → "size L"), "&", "e.g.", "i.e.", "vs".
 */
function speakWords(text: string): string {
  return (
    text
      .replace(/\b([A-Z][A-Z0-9]+)-(\d+)\b/g, '$1 $2')
      .replace(/(\p{L})\/(?=\p{L})/gu, '$1 ')
      .replace(/\s&\s/g, ' and ')
      .replace(/\be\.g\.(,)?/gi, 'for example$1')
      .replace(/\bi\.e\.(,)?/gi, 'that is$1')
      .replace(/\bvs\.?(?=\s)/gi, 'versus')
      // "#3" (a pull request or issue number) → "number 3", not just "3".
      .replace(/#(\d+)\b/g, 'number $1')
      // A dot inside a name ("Intl.NumberFormat", "github.com") is said "dot".
      .replace(/(\p{L}{2,})\.(?=\p{L}{2,})/gu, '$1 dot ')
  );
}

/** "15:00" → "3 PM", "11:30" → "11 30 AM" (voices read "15:00" as "fifteen hundred"). */
function spokenTime(hours: string, minutes: string): string {
  const h = Number(hours);
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}${minutes === '00' ? '' : ` ${minutes}`} ${h < 12 ? 'AM' : 'PM'}`;
}

/**
 * Times, ranges and short dates as they are said: "15:00–16:00" → "3 PM to 4 PM",
 * "2–8 November" → "2 to 8 November", "Mon 2 Nov" → "Monday 2 November".
 */
function speakDates(text: string): string {
  const time = /\b([01]?\d|2[0-3]):([0-5]\d)\b(?!\s*[AaPp]\.?[Mm])/g;
  let t = text.replace(time, (_m, h: string, m: string) => spokenTime(h, m));
  // A dash between numbers or times is a range.
  // (Not a bare hyphen: 2026-11-02 and 3-1 are not ranges.)
  t = t.replace(/(\d(?: [AP]M)?)(?:\s*[–—]\s*|\s+-\s+)(?=\d)/g, '$1 to ');
  // Any other dash, and the middle dot, separate parts of a sentence.
  t = t.replace(/\s[–—]\s|\s?·\s?/g, ', ');
  t = t.replace(
    /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b\.?(?=,?\s+\d)/g,
    (d) => DAYS[d.replace('.', '').toLowerCase()],
  );
  t = t.replace(
    /(\d\s+)(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\b\.?/g,
    (_m, n: string, mon: string) => n + MONTHS[mon.toLowerCase()],
  );
  return t;
}

/** Markdown tables become sentences: one per row, each cell with its column name. */
function readTables(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  const cells = (line: string) =>
    line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((c) => c.trim());
  const isRow = (line: string | undefined) => !!line && /^\s*\|?.*\|.*\|?\s*$/.test(line);
  const isRule = (line: string | undefined) =>
    !!line && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
  for (let i = 0; i < lines.length; i++) {
    if (isRow(lines[i]) && isRule(lines[i + 1])) {
      const header = cells(lines[i]);
      i += 2;
      while (i < lines.length && isRow(lines[i]) && !isRule(lines[i])) {
        const row = cells(lines[i]);
        out.push(
          row
            .map((cell, k) => (header[k] && cell ? `${header[k]}: ${cell}` : cell))
            .filter(Boolean)
            .join(', ') + '.',
        );
        i++;
      }
      i--;
      continue;
    }
    out.push(lines[i]);
  }
  return out.join('\n');
}

/**
 * Prepares a completed reply for speech: plain words only (see speakableText),
 * at most SPEECH_CHAR_LIMIT characters are spoken (cut at a sentence or word
 * boundary), and the result is split into short chunks. The visible reply is
 * never changed.
 */
export function speechChunks(text: string, limit = SPEECH_CHAR_LIMIT): string[] {
  let spoken = speakableText(text);
  let truncated = false;
  if (spoken.length > limit) {
    const head = spoken.slice(0, limit);
    const sentenceEnd = Math.max(
      head.lastIndexOf('. '),
      head.lastIndexOf('! '),
      head.lastIndexOf('? '),
    );
    const cut = sentenceEnd > limit * 0.5 ? sentenceEnd + 1 : head.lastIndexOf(' ');
    spoken = head.slice(0, cut > 0 ? cut : limit).trim();
    truncated = true;
  }
  const chunks = splitSentences(spoken).flatMap(splitLong);
  if (truncated) chunks.push(REST_ON_SCREEN);
  return chunks.filter((c) => c.length > 0);
}

function splitSentences(text: string): string[] {
  // A sentence ends at . ! or ? followed by a space: "4.2" and "Jn.Rd" stay whole.
  return text
    .split(/(?<=[.!?]["')\]]*)\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function splitLong(sentence: string): string[] {
  if (sentence.length <= CHUNK_LIMIT) return [sentence];
  const parts: string[] = [];
  let rest = sentence;
  while (rest.length > CHUNK_LIMIT) {
    const window = rest.slice(0, CHUNK_LIMIT);
    const at = Math.max(window.lastIndexOf(', '), window.lastIndexOf(' '));
    const cut = at > CHUNK_LIMIT * 0.3 ? at + 1 : CHUNK_LIMIT;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}
