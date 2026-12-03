import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAnswer, cleanMarkdown, containsQuote, extractPricePassages, mentionsNumber } from "../src/prices";

test("mentionsNumber accepts the notations a price is written in, and nothing longer", () => {
  assert.equal(mentionsNumber("Core $6.50 per user", 6.5), true);
  assert.equal(mentionsNumber("ab 6,5 € pro Nutzer", 6.5), true);
  assert.equal(mentionsNumber("Lite $5 per user", 5), true);
  assert.equal(mentionsNumber("Lite $5.00 per user", 5), true);
  assert.equal(mentionsNumber("EUR 24,- per month.", 24), true);
  assert.equal(mentionsNumber("1 295 kr/mån", 1295), true);
  assert.equal(mentionsNumber("$1,295.00 a year", 1295), true);
  assert.equal(mentionsNumber("1.295 kr", 1295), true);

  assert.equal(mentionsNumber("$15 per user", 5), false);
  assert.equal(mentionsNumber("$5.50 per user", 5), false);
  assert.equal(mentionsNumber("$44.99", 44.9), false);
  assert.equal(mentionsNumber("$1,295", 295), false);
  assert.equal(mentionsNumber("no numbers here", 0), false);
});

test("containsQuote ignores case, markdown and spacing, and follows an ellipsis", () => {
  const text = "The **European** market\nwas worth “USD 2.89 billion” in 2026 — up from 2.5.";
  assert.equal(containsQuote(text, 'european market was worth "USD 2.89 billion"'), true);
  assert.equal(containsQuote(text, "European market ... in 2026 - up"), true);
  assert.equal(containsQuote(text, "worth USD 3 billion"), false);
  assert.equal(containsQuote(text, "..."), false);
});

test("price passages keep each price with its plan heading and drop the rest of the page", () => {
  const cleaned = cleanMarkdown(
    [
      "![logo](https://x.test/logo.png)", "# Pricing", "Monthly  Annual", "", "[Start free](https://x.test/signup)", "Text 1", "Text 2", "Text 3", "Text 4",
      "## Basic", "For small teams", "€30", "/ month billed monthly", "- Includes 6 employees.", "- €4/m for each additional user",
      "Filler A", "Filler B", "Filler C", "Filler D", "Filler E", "Filler F", "Filler G", "Filler H", "## Footer", "About us",
    ].join("\n"),
  );
  const passages = extractPricePassages(cleaned);
  assert.equal(passages.figures, 2);
  assert.equal(passages.truncated, false);
  assert.match(passages.text, /^Monthly Annual\n…\n/);
  assert.match(passages.text, /## Basic\nFor small teams\n€30\n\/ month billed monthly\n- Includes 6 employees\.\n- €4\/m for each additional user/);
  assert.doesNotMatch(passages.text, /logo|Text 1|Filler E|Footer/);
});

test("a repeated table header is kept once, and a page without prices gives nothing", () => {
  const header = "| | Free €0 / month | Basic €30 / month | Premium €75 / month | Enterprise On request |";
  const rows = (n: number) => Array.from({ length: 8 }, (_, i) => `| Feature ${n}.${i} | | | | |`);
  const passages = extractPricePassages([header, ...rows(1), header, ...rows(2), header, ...rows(3)].join("\n"));
  assert.equal(passages.figures, 1);
  assert.doesNotMatch(passages.text, /Feature 2\.|Feature 3\./);

  assert.deepEqual(extractPricePassages("# Pricing\nContact sales for a quote."), { text: "", figures: 0, truncated: false });
});

test("passages over the limit are cut at a block boundary and marked", () => {
  const page = Array.from({ length: 40 }, (_, i) => [`## Plan ${i}`, "x", "x", "x", "x", `$${i + 10}.00`, "per month", "y", "y", "y", "y", "y", "y", "y"]).flat().join("\n");
  const passages = extractPricePassages(page, 300);
  assert.equal(passages.figures, 40);
  assert.equal(passages.truncated, true);
  assert.ok(passages.text.length <= 300);
  assert.match(passages.text, /\$10\.00/);
});

test("two prices glued together by the page are read as two prices", () => {
  const cleaned = cleanMarkdown("### Premium\n$2.001.70\nper user per month\n### Business\n$4.003.40\n€1.234,50, $1,234.50 and 11.614.000 stay as they are");
  assert.match(cleaned, /\$2\.00 1\.70/);
  for (const price of [2, 1.7, 4, 3.4]) assert.equal(mentionsNumber(cleaned, price), true, String(price));
  assert.match(cleaned, /€1\.234,50, \$1,234\.50 and 11\.614\.000 stay/);
  assert.equal(extractPricePassages(cleaned).figures >= 2, true);
});

test("the answer check ignores text that only sits between two quotations", () => {
  const page = "56302 Kahvilat ja kahvibaarit 1 010 194 791 1 743\nBaarit ja kahvilat yhteensa";
  const answer =
    'It lists "56302 Kahvilat ja kahvibaarit 1 010" (for enterprises in 2022 from Appendix 2, or "Baarit ja kahvilat yhteensa" if asking for a total) and "an invented sentence that is nowhere".';
  const check = checkAnswer(answer, page);
  assert.deepEqual(check.missing, ['"an invented sentence that is nowhere"']);
  assert.match(check.passages, /56302 Kahvilat ja kahvibaarit 1 010/);
});
