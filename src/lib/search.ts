// Forgiving search used across SyncStock.
//  - Ignores case and punctuation, so "qmf" finds "Q.M.F" and "x plode" finds "X-Plode".
//  - Every word you type must appear somewhere, in any order, so "jaws trace 35"
//    finds "Mikado JAWS Titanium Wire Trace Leader ... 35cm".
//  - A word also matches across gaps in the text, so "shinju1004" finds "Shinju 1004".

const clean = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

/** Lowercase words with punctuation turned into spaces. */
export function searchWords(s: string): string[] {
  return clean(s).replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
}

/** True when every word of the query is found in the fields. An empty query matches all. */
export function matchesSearch(query: string, ...fields: (string | null | undefined)[]): boolean {
  const words = searchWords(query);
  if (!words.length) return true;
  const text = fields.filter(Boolean).map((f) => clean(String(f))).join(" ");
  const spaced = " " + text.replace(/[^a-z0-9]+/g, " ") + " ";
  const joined = text.replace(/[^a-z0-9]+/g, "");
  return words.every((w) => spaced.includes(w) || joined.includes(w));
}

/** Higher is a better match: whole-word hits and hits near the start of the name rank first. */
export function searchScore(query: string, name: string): number {
  const words = searchWords(query);
  const n = " " + searchWords(name).join(" ") + " ";
  let score = 0;
  for (const w of words) {
    if (n.includes(` ${w} `)) score += 3;
    else if (n.includes(` ${w}`)) score += 2;
    else score += 1;
    const at = n.indexOf(w);
    if (at >= 0 && at < 25) score += 1;
  }
  return score;
}
