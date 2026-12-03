/**
 * Text checks that keep recorded facts tied to what a page actually says.
 * Pure functions: no network, no model.
 */

const CURRENCY_CODE = "USD|EUR|GBP|SEK|NOK|DKK|CHF|CAD|AUD";
/** A currency amount: "$44.99", "€ 4", "495 kr", "EUR 24", "39,90 €". */
const MONEY = new RegExp(
  `(?:[$€£]\\s?\\d[\\d.,]*|\\d[\\d.,\\s]*\\s?(?:[€£$]|kr\\b|(?:${CURRENCY_CODE})\\b)|\\b(?:${CURRENCY_CODE})\\s?\\d[\\d.,]*)`,
  "i",
);
/** True when `text` carries a currency amount. */
export const hasMoney = (text: string): boolean => MONEY.test(text);

const BILLING_WORD = /\b(monthly|annual|annually|yearly|billed|per month|per year|\/\s?mo|\/\s?month|\/\s?year)\b/i;

/** Markdown reduced to readable lines: images dropped, links replaced by their text. */
export function cleanMarkdown(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    // A monthly and an annual price shown side by side arrive glued: "$2.001.70" is $2.00 and 1.70.
    .replace(/([$€£]\s?\d{1,4}([.,])\d{2})(?=\d{1,4}\2\d{2}(?!\d))/g, "$1 ")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

const clip = (line: string, max: number) => (line.length > max ? `${line.slice(0, max)}…` : line);

export interface PricePassages {
  /** The page's own lines around each price figure, in page order. */
  text: string;
  /** How many lines of the page carry a currency amount. */
  figures: number;
  /** True when the page has more price passages than fit in `text`. */
  truncated: boolean;
}

/**
 * Pulls the lines around every currency amount out of a cleaned page, word for
 * word, with the heading each one sits under. A pricing page can run to
 * 100,000 characters; this keeps the few thousand that state prices.
 */
export function extractPricePassages(cleaned: string, maxChars = 4000): PricePassages {
  const lines = cleaned.split("\n");
  // A long priced line seen before is a repeated table header, kept once. A bare
  // "$39.99" is kept every time: the same amount can be the price of two things.
  const repeated = new Set<string>();
  const priced = lines.flatMap((line, i) => {
    if (!MONEY.test(line)) return [];
    if (line.length > 60 && repeated.has(line)) return [];
    repeated.add(line);
    return [i];
  });
  if (priced.length === 0) return { text: "", figures: 0, truncated: false };

  const keep = new Set<number>();
  for (const i of priced) {
    for (let j = Math.max(0, i - 3); j <= Math.min(lines.length - 1, i + 3); j++) keep.add(j);
    // The plan name is usually the nearest heading above the price.
    for (let j = i - 1; j >= Math.max(0, i - 30); j--) {
      if (lines[j]!.startsWith("#")) {
        keep.add(j);
        break;
      }
    }
  }
  // A monthly/annual toggle near the top says what the paired prices mean.
  lines.slice(0, priced[0]! + 1).forEach((line, i) => {
    if (line.length <= 60 && BILLING_WORD.test(line)) keep.add(i);
  });

  const blocks: string[] = [];
  const seen = new Set<string>();
  let block: string[] = [];
  let previous = -2;
  const flush = () => {
    const text = block.join("\n");
    // Pricing tables are often repeated for mobile and desktop layouts.
    if (text && !seen.has(text)) {
      seen.add(text);
      blocks.push(text);
    }
    block = [];
  };
  const pricedLines = new Set(priced);
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (i !== previous + 1) flush();
    // Lines around a price are often long feature descriptions; the start is enough to place the price.
    block.push(clip(lines[i]!, pricedLines.has(i) ? 400 : 120));
    previous = i;
  }
  flush();

  let text = "";
  let truncated = false;
  for (const next of blocks) {
    const joined = text ? `${text}\n…\n${next}` : next;
    if (joined.length > maxChars) {
      truncated = true;
      if (!text) text = next.slice(0, maxChars);
      break;
    }
    text = joined;
  }
  return { text, figures: priced.length, truncated };
}

function numberPattern(value: number): RegExp | null {
  if (!Number.isFinite(value) || value < 0) return null;
  const [whole = "0", fraction = ""] = value.toFixed(2).split(".");
  const cents = fraction.replace(/0+$/, "");

  // Thousands may be grouped by a comma, dot, apostrophe or (non-breaking) space.
  const groups: string[] = [];
  for (let end = whole.length; end > 0; end -= 3) groups.unshift(whole.slice(Math.max(0, end - 3), end));
  const wholePattern = groups.join("[,.'\\u00a0\\u202f ]?");

  const fractionPattern = cents === "" ? "(?:[.,]0{1,2})?" : `[.,]${cents}${cents.length === 1 ? "0?" : ""}`;
  return new RegExp(`(?<![\\d.,])${wholePattern}${fractionPattern}(?![.,]?\\d)`);
}

/** Where `value` is written in `text`, or -1. See `mentionsNumber` for what counts. */
export function findNumber(text: string, value: number): number {
  return numberPattern(value)?.exec(text)?.index ?? -1;
}

/**
 * True when `value` is written in `text` in any common notation:
 * 6.5 matches "6.50" and "6,5"; 1295 matches "1,295", "1 295" and "1295".
 * It does not match inside a longer number: 5 is not found in "15" or "5.50".
 */
export function mentionsNumber(text: string, value: number): boolean {
  return findNumber(text, value) !== -1;
}

function parseNumber(written: string): number {
  if (/^\d{1,3}(?:[.,' \u00a0\u202f]\d{3})+$/.test(written)) return Number(written.replace(/\D/g, ""));
  // The last separator is a decimal mark; any before it group thousands.
  const match = /^(.*?)(?:[.,](\d{1,2}))?$/.exec(written)!;
  return Number(`${match[1]!.replace(/\D/g, "")}.${match[2] ?? "0"}`);
}

/** Amounts written with a currency in `text`, however small: "$5" is 5, "4,50 €" is 4.5. */
function moneyAmountsIn(text: string): Array<{ value: number; written: string }> {
  const out: Array<{ value: number; written: string }> = [];
  const pattern = new RegExp(`[$€£]\\s?(\\d[\\d.,]*\\d|\\d)|(\\d[\\d.,]*\\d|\\d)\\s?(?:[€£$]|kr\\b|(?:${CURRENCY_CODE})\\b)|\\b(?:${CURRENCY_CODE})\\s?(\\d[\\d.,]*\\d|\\d)`, "gi");
  for (const match of text.matchAll(pattern)) {
    const written = match[1] ?? match[2] ?? match[3]!;
    const value = parseNumber(written);
    if (Number.isFinite(value) && value > 0) out.push({ value, written: match[0] });
  }
  return out;
}

/**
 * The figures written in `text`, as values: "11,614" and "11.614" are 11614,
 * "2.89" and "2,89" are 2.89. Left out, because they match too much to tell
 * anything: whole numbers under 10 and years.
 */
export function numbersIn(text: string): Array<{ value: number; written: string }> {
  const out = new Map<number, string>();
  // Space-grouped thousands ("6 675") first, so they are not read as two numbers.
  for (const [written] of text.matchAll(/(?<!\d)\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?!\d)|\d[\d.,']*\d|\d/g)) {
    const value = parseNumber(written);
    if (!Number.isFinite(value)) continue;
    const isYear = Number.isInteger(value) && value >= 1900 && value <= 2100 && /^\d{4}$/.test(written);
    if (isYear || (Number.isInteger(value) && value < 10)) continue;
    if (!out.has(value)) out.set(value, written);
  }
  return [...out].map(([value, written]) => ({ value, written }));
}

/**
 * True when `quote` states `amount` in digits, allowing for a scale word:
 * "USD 2.89 billion" states 2890000000, "11.614 Cafés" states 11614.
 */
export function quoteStatesAmount(quote: string, amount: number): boolean {
  if (!Number.isFinite(amount) || amount <= 0) return false;
  if (mentionsNumber(quote, amount)) return true;
  const tolerance = amount * 0.005;
  // Whole numbers under 10 and year-like numbers are skipped by numbersIn, but "3 billion" still states a figure.
  const candidates = [...numbersIn(quote).map((n) => n.value), ...[...quote.matchAll(/(?<![\d.,])\d(?![\d.,]\d)/g)].map((m) => Number(m[0]))];
  return candidates.some((n) => [1, 1e3, 1e6, 1e9, 1e12].some((scale) => Math.abs(n * scale - amount) <= tolerance));
}

const squash = (text: string) =>
  text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/[*_`|#>\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * True when `quote` appears in `text`, ignoring case, markdown marks and
 * spacing. A quote shortened with "..." matches when each part appears, in order.
 */
export function containsQuote(text: string, quote: string): boolean {
  const parts = quote.split(/\.{3,}|\u2026/).map(squash).filter((part) => part.length > 0);
  if (parts.length === 0) return false;
  const haystack = squash(text.replace(/\u2026/g, " "));
  let from = 0;
  for (const part of parts) {
    const at = haystack.indexOf(part, from);
    if (at === -1) return false;
    from = at + part.length;
  }
  return true;
}

const window = (line: string, at: number, radius = 170): string => {
  if (line.length <= radius * 2) return line;
  const start = Math.max(0, at - radius);
  const end = Math.min(line.length, at + radius);
  return `${start > 0 ? "…" : ""}${line.slice(start, end)}${end < line.length ? "…" : ""}`;
};

export interface AnswerCheck {
  /** The page's own lines, word for word, that carry the answer's figures and quotations. */
  passages: string;
  /** Figures and quoted phrases in the answer that the page's text does not contain. */
  missing: string[];
}

/**
 * Checks an answer a model wrote about a page against the page itself. Every
 * figure and every quoted phrase in the answer is looked up in the page's
 * text: found ones come back as the page's own lines, the rest as `missing`.
 */
export function checkAnswer(answer: string, page: string, maxChars = 1600): AnswerCheck {
  const lines = page.split("\n");
  const kept = new Map<number, string>();
  const missing: string[] = [];

  const figures = new Map<number, string>();
  for (const { value, written } of [...moneyAmountsIn(answer), ...numbersIn(answer)]) {
    if (!figures.has(value)) figures.set(value, written);
  }
  for (const [value, written] of figures) {
    let found = 0;
    for (let i = 0; i < lines.length && found < 2; i++) {
      const at = findNumber(lines[i]!, value);
      if (at === -1) continue;
      found++;
      if (!kept.has(i)) kept.set(i, window(lines[i]!, at));
    }
    if (found === 0) missing.push(written);
  }

  // A quoted phrase starts and ends on a word: text between a closing mark and the next opening one does not.
  for (const [, phrase] of answer.matchAll(/["\u201c]([^\s"\u201c\u201d][^"\u201c\u201d\n]{13,398}[^\s"\u201c\u201d(])["\u201d]/g)) {
    const i = lines.findIndex((line) => containsQuote(line, phrase!));
    if (i !== -1) {
      const at = lines[i]!.toLowerCase().indexOf(phrase!.trim().slice(0, 12).toLowerCase());
      if (!kept.has(i)) kept.set(i, window(lines[i]!, Math.max(0, at), 220));
    } else if (!containsQuote(page, phrase!)) {
      missing.push(`"${phrase!.length > 70 ? `${phrase!.slice(0, 70)}…` : phrase}"`);
    }
  }

  let passages = "";
  for (const i of [...kept.keys()].sort((a, b) => a - b)) {
    const next = passages ? `${passages}\n${kept.get(i)}` : kept.get(i)!;
    if (next.length > maxChars) break;
    passages = next;
  }
  return { passages, missing };
}

/** The page's own lines that contain any of `terms` (a word, a phrase or a number), word for word. */
export function linesMatching(page: string, terms: string[], maxChars = 2500): string {
  const wanted = terms.map((term) => term.trim()).filter((term) => term.length > 0);
  const out: string[] = [];
  let size = 0;
  for (const line of page.split("\n")) {
    const lower = line.toLowerCase();
    let at = -1;
    for (const term of wanted) {
      at = lower.indexOf(term.toLowerCase());
      if (at === -1) {
        const numbers = numbersIn(term);
        if (numbers.length === 1 && /^[\d.,'\s]+$/.test(term)) at = findNumber(line, numbers[0]!.value);
      }
      if (at !== -1) break;
    }
    if (at === -1) continue;
    const text = window(line, at, 200);
    if (size + text.length > maxChars) break;
    out.push(text);
    size += text.length + 1;
  }
  return out.join("\n");
}
