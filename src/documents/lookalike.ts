// Compares two readings of the same printed word. OCR reads letters as digits that look the same.

/** How many letters or digits must change to turn one text into the other. It stops above `most`. */
export function distance(a: string, b: string, most = 8): number {
  if (Math.abs(a.length - b.length) > most || a.length > 80 || b.length > 80) return most + 1;
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row.at(-1)!;
}

// Letters and digits that look the same in many fonts.
const SHAPES: Record<string, string> = { O: '0', o: '0', Q: '0', D: '0', I: '1', l: '1', i: '1', '|': '1', '!': '1', '[': '1', ']': '1', S: '5', s: '5', B: '8', Z: '2', z: '2', G: '6' };
/** OCR can write one sign two times, as a letter and as a digit: "P0O-6220" for "PO-6220", and "YO1l 7HH". */
export const once = (text: string): string => text.replace(/(?:0[Oo]|[Oo]0)(?![\p{L}\p{N}])/gu, 'O').replace(/(?:1[lI|]|[lI|]1)(?![\p{L}\p{N}])/gu, '1');
export const shape = (text: string): string => [...once(text)].map(sign => SHAPES[sign] ?? sign.toUpperCase()).join('');

/** True if OCR read one letter too many between digits, or beside the digit that looks like it: "A8B69436" for "A869436", "Al1872" for "A1872". */
export const hasExtraLetter = (model: string, ocr: string): boolean => ocr.length === model.length + 1
  && [...ocr].some((sign, at) => (/\d/.test(sign) && /\p{L}/u.test(ocr[at - 1] ?? '') && shape(ocr[at - 1]!) === sign && ocr.slice(0, at) + ocr.slice(at + 1) === model) || (/\p{L}/u.test(sign) && /\d/.test(ocr[at + 1] ?? '') && (/\d/.test(ocr[at - 1] ?? '') || shape(sign) === ocr[at + 1] || (sign === 'T' && ocr[at + 1] === '7')) && ocr.slice(0, at) + ocr.slice(at + 1) === model));

/** True if OCR read one or two signs too many: "1060-94372" for "10-94372". */
export function hasExtraSigns(number: string, ocr: string): boolean {
  if (number.length < 5 || ocr.length <= number.length || ocr.length > number.length + 2) return false;
  let at = 0;
  for (const sign of ocr) if (sign === number[at]) at += 1;
  return at === number.length;
}
/** Digits that OCR takes for each other on a worn or a dark print. */
const LIKE = ['38', '35', '56', '68', '08', '06', '09', '17', '27', '14', '49', '89', '39', '58'];
/** True if two numbers have one other digit, and the two digits look alike: "90313" and "90813". */
export const hasOtherDigit = (a: string, b: string): boolean => a.length >= 5 && isMisreadDigit(a, b);
/** The same for short numbers, such as the number of a page: "16" and "18". */
export function isMisreadDigit(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const other = [...a].flatMap((sign, at) => sign === b[at] ? [] : [[sign, b[at]!].sort().join('')]);
  return other.length === 1 && LIKE.includes(other[0]!);
}
/** True if OCR read one or two digits of the text as another digit or a sign, or a letter as a digit: "560FT" or "5@0FT" for "500FT", "1407" for "14OZ", "560LB" for "50LB". */
export function hasOtherDigits(text: string, ocr: string): boolean {
  const [a, b] = [text, ocr].map(item => [...item.replace(/\s+/g, '').toUpperCase()]) as [string[], string[]];
  const isLike = (one: string, two = ''): boolean => one === two || LIKE.includes([one, two].sort().join(''));
  if (b.length === a.length + 1) { const at = b.findIndex((sign, index) => sign !== a[index]); return [at, at - 1].some(spot => spot > 0 && /\d/.test(b[spot]!) && [b[spot - 1], b[spot + 1]].some(next => /\d/.test(next ?? '') && isLike(b[spot]!, next)) && b.toSpliced(spot, 1).join('') === a.join('')); }
  if (a.length !== b.length) return false;
  const other = a.flatMap((sign, at) => sign === b[at] ? [] : [[sign, b[at]!] as const]);
  // "S@OFT" for "500FT": "S" and "O" have the shape of the digits.
  return other.length > 0 && other.length <= 4 && other.filter(([sign, read]) => shape(read) !== sign).length <= 2 && other.every(([sign, read]) => /\d/.test(sign) ? (/\d/.test(read) ? isLike(sign, read) : shape(read) === sign || !/[\p{L}\s]/u.test(read) || (sign === '0' && read === 'E')) : /\d/.test(read) && (shape(sign) === read || (sign === 'Z' && read === '7')));
}
/**
 * True if `right` stands between the numbers of the other documents, and `wrong`, with one digit that looks like it, is far away from them:
 * "0686601", "0686732" and "0686754" beside "0686611", which OCR reads as "0586611". The next number, "0686650" after "0686649", is not far.
 */
export function fitsSeries(right: string, wrong: string, others: Iterable<string>): boolean {
  if (!hasOtherDigit(right, wrong)) return false;
  const form = (text: string): string => text.replace(/\d/g, '9'), value = (text: string): number => Number(text.replace(/\D/g, ''));
  const [own, misread] = [value(right), value(wrong)], gap = Math.abs(own - misread);
  const same = [...new Set(others)].filter(number => number !== right && number !== wrong && form(number) === form(right)).map(value);
  const near = same.filter(number => Math.abs(number - own) * 10 < gap), other = same.filter(number => Math.abs(number - misread) * 10 < gap);
  const [first, last] = [Math.min(...near), Math.max(...near)], range = Math.max(50, last - first);
  return near.length >= 3 && other.length * 3 <= near.length && own >= first - range && own <= last + range && gap > 10 * range;
}
/** True if one of the scanned pages shows the number with signs too many or too few or with another digit, and at least three other pages show it well. */
export function isMisreadOnce(number: string, ocr: string, spots: { text: string; page: number }[]): boolean {
  const key = (text: string): string => text.replace(/\s+/g, '').toUpperCase();
  // "P0496-0" for "P049610": a sign stands in the place of a digit.
  const hasSign = key(number).length >= 5 && key(ocr).length === key(number).length && [...key(ocr)].filter((sign, at) => sign !== key(number)[at] && !(/\d/.test(key(number)[at]!) && /[^\p{L}\p{N}]/u.test(sign))).length === 0;
  if (!hasSign && !hasExtraSigns(key(number), key(ocr)) && !hasExtraSigns(key(ocr), key(number)) && !hasOtherDigit(key(number), key(ocr))) return false;
  const pagesWith = (wanted: string): number => new Set(spots.filter(({ text }) => key(text) === key(wanted)).map(({ page }) => page)).size;
  return pagesWith(ocr) === 1 && pagesWith(number) >= 3;
}

/** The number with the letters of a form, if its digits look like these letters: "I0016219" for "10016219" and the form "I9999999". */
export function withLetters(number: string, form: string): string | null {
  if (number.length !== form.length) return null;
  const signs = [...number].map((sign, at) => /\p{L}/u.test(form[at]!) && /\d/.test(sign) && shape(form[at]!) === sign ? form[at]! : sign);
  const found = signs.join('');
  return found !== number && found.replace(/\d/g, '9') === form ? found : null;
}

/** True if OCR saw the same signs, and read a letter as the digit that looks like it. Two different digits never match. */
export function looksSame(model: string, ocr: string): boolean {
  const [a, b] = [once(model.replace(/\s+/g, '')), once(ocr.replace(/\s+/g, ''))];
  if (a === b) return true;
  if (a.length !== b.length || shape(a) !== shape(b)) return false;
  return [...a].every((sign, at) => sign === b[at] || /\d/.test(sign) !== /\d/.test(b[at]!) || sign.toUpperCase() === b[at]!.toUpperCase());
}

/** True for "2210912025" as the reading of "22/09/2025". OCR reads a slash as a thin sign, and all digits of the date agree. */
export const isDateWithoutSlashes = (date: string, ocr: string): boolean => date.length === ocr.length && /^\d{1,4}\/\d{1,2}\/\d{2,4}$/.test(date)
  && [...date].every((sign, at) => sign === ocr[at] || (sign === '/' && /[1lI|7]/.test(ocr[at]!)));

/** True for "2026/7361" as the reading of "2026/361": OCR reads the slash two times, as a slash and as a digit. */
export const hasDoubleSlash = (number: string, ocr: string): boolean => ocr.length === number.length + 1 && number.length > 5
  && [...ocr].some((sign, at) => /[17lI|]/.test(sign) && (ocr[at - 1] === '/' || ocr[at + 1] === '/') && ocr.slice(0, at) + ocr.slice(at + 1) === number);

/** True for "KBI25/0856" as the reading of "KB/25/0856": all other signs of the two numbers agree. */
export const hasThinSlash = (number: string, ocr: string): boolean => number.length === ocr.length && number !== ocr && number.length > 5
  && [...number].every((sign, at) => sign === ocr[at] || (sign === '/' && /[1lI|!]/.test(ocr[at]!)));

/** Letters that OCR takes for each other in small or worn print. */
const SAME_FORM: [RegExp, string][] = [[/rn/g, 'm'], [/cl/g, 'd'], [/vv/g, 'w'], [/[l1tfj]/g, 'i'], [/[0cea]/g, 'o'], [/v/g, 'u'], [/[rh]/g, 'n'], [/5/g, 's'], [/8/g, 'b'], [/z/g, 's'], [/2/g, 'z']];
export const formOfWord = (text: string): string => SAME_FORM.reduce((all, [letters, form]) => all.replace(letters, form), text.toLowerCase());
/** True if a word can be a misread form of the other one: "VAI" for "VAT", "Io" for "To" and "Paicl" for "Paid". Use it only for a word that something else shows too. */
export const hasSameForm = (a: string, b: string): boolean => formOfWord(a) === formOfWord(b);

/** Letters that the English model of the OCR engine does not know, and what it reads instead. */
const UNKNOWN_LETTERS: Record<string, string> = { ß: 'ß|[fli]3|[fl]\\)|[fli]s|ss|[flI]|3|8|B|R', ä: 'ä|a|&|4|d', ö: 'ö|o|6|0', ü: 'ü|u|ii|il|li|i|0', å: 'å|a|4|&', ø: 'ø|o|0|6|@', æ: 'æ|ae|2|a|e' };
/** True for "reinwei3" and "warmweif3" as the readings of "reinweiß" and "warmweiß": all letters that OCR knows agree. */
export function hasUnknownLetters(text: string, ocr: string): boolean {
  if (text.length > 200 || !/[^\x00-\x7f]/.test(text)) return false;
  let known = 0;
  const pattern = [...text.normalize('NFC').toLowerCase()].map(sign => {
    const base = sign.normalize('NFD').replace(/\p{M}/gu, '');
    if (sign === base && !UNKNOWN_LETTERS[sign]) { known += 1; return sign.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
    return `(?:${UNKNOWN_LETTERS[sign] ?? `${sign}|${base}`})`;
  });
  return known >= 2 && new RegExp(`^${pattern.join('')}$`, 'iu').test(ocr.normalize('NFC'));
}
