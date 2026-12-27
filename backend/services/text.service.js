/**
 * Text helpers shared by the query planner and the aggregator.
 *
 *  norm()     lower-case, NFKC, collapsed whitespace          "Kanpur  Central" -> "kanpur central"
 *  compact()  letters+digits only                             "WAP-7" -> "wap7"  (so WAP7 / WAP-7 / wap 7 are one key)
 *  words()    word tokens                                      "WAP-7" -> ["wap","7"]
 *  stem()     very light English stemmer (braking~brake, faults~fault, overheated~overheat)
 *  stems()    tokens of a text, stemmed
 */
export const norm = (value) => String(value ?? '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
export const compact = (value) => norm(value).replace(/[^\p{L}\p{N}]+/gu, '');
export const words = (value) => norm(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

const VOWELS = /[aeiou]/;
export function stem(word) {
  let w = String(word);
  if (!w || /\d/.test(w) || w.length <= 3) return w;          // identifiers / codes / short words stay as typed
  if (w.endsWith('ies') && w.length > 4) w = `${w.slice(0, -3)}y`;
  else if (w.endsWith('sses')) w = w.slice(0, -2);
  else if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) w = w.slice(0, -1);
  if (w.endsWith('ing') && w.length > 5 && VOWELS.test(w.slice(0, -3))) w = w.slice(0, -3);
  else if (w.endsWith('ed') && w.length > 4 && VOWELS.test(w.slice(0, -2))) w = w.slice(0, -2);
  if (w.length > 4 && w.at(-1) === w.at(-2) && !'lsz'.includes(w.at(-1))) w = w.slice(0, -1); // tripp -> trip
  if (w.endsWith('e') && w.length > 3) w = w.slice(0, -1);                                      // brake -> brak
  return w;
}
export const stems = (value) => words(value).map(stem);
/** Stemmed text padded with spaces so a phrase can be tested with a single includes(" a b "). */
export const stemHay = (value) => { const s = stems(value); return s.length ? ` ${s.join(' ')} ` : ''; };
export const phraseNeedle = (stemList) => ` ${stemList.join(' ')} `;

/** Natural-order string compare used for stable, human-friendly ordering of ids (2 < 10). */
export const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
