/** How much of the text a reader sees was translated in front of them. */

const plain = (text) =>
  text
    .toLowerCase()
    .replace(/\[\[\s*\d+\s*\]\]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');

const GRAM = 7;
const grams = (text) => {
  const out = [];
  for (let i = 0; i + GRAM <= text.length; i++)
    out.push(text.slice(i, i + GRAM));
  return out;
};

/**
 * A paragraph counts when at least 60% of it was in something translated and
 * shown. Not all of it: a footnote mark, a code span or an inline citation is
 * left out on purpose by both extensions.
 */
export function coverage(paragraphs, sources) {
  const known = new Set(sources.flatMap((s) => grams(plain(s))));
  const missed = [];
  let translated = 0;
  let counted = 0;
  for (const paragraph of paragraphs) {
    const own = grams(plain(paragraph));
    if (own.length === 0) continue;
    counted++;
    const hit = own.filter((g) => known.has(g)).length / own.length;
    if (hit >= 0.6) translated++;
    else missed.push(paragraph);
  }
  return {
    paragraphs: counted,
    translated,
    share: counted ? translated / counted : 0,
    missed,
  };
}
