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
  && [...ocr].some((sign, at) => /\p{L}/u.test(sign) && /\d/.test(ocr[at + 1] ?? '') && (/\d/.test(ocr[at - 1] ?? '') || shape(sign) === ocr[at + 1]) && ocr.slice(0, at) + ocr.slice(at + 1) === model);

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
export function hasOtherDigit(a: string, b: string): boolean {
  if (a.length !== b.length || a.length < 5) return false;
  const other = [...a].flatMap((sign, at) => sign === b[at] ? [] : [[sign, b[at]!].sort().join('')]);
  return other.length === 1 && LIKE.includes(other[0]!);
}
/** True if one of the scanned pages shows the number with signs too many or too few or with another digit, and at least three other pages show it well. */
export function isMisreadOnce(number: string, ocr: string, spots: { text: string; page: number }[]): boolean {
  const key = (text: string): string => text.replace(/\s+/g, '').toUpperCase();
  if (!hasExtraSigns(key(number), key(ocr)) && !hasExtraSigns(key(ocr), key(number)) && !hasOtherDigit(key(number), key(ocr))) return false;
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

/** Letters that OCR takes for each other in small or worn print. */
const SAME_FORM: [RegExp, string][] = [[/rn/g, 'm'], [/cl/g, 'd'], [/vv/g, 'w'], [/[l1tfj]/g, 'i'], [/[0cea]/g, 'o'], [/v/g, 'u'], [/[rh]/g, 'n'], [/5/g, 's'], [/8/g, 'b'], [/2/g, 'z']];
export const formOfWord = (text: string): string => SAME_FORM.reduce((all, [letters, form]) => all.replace(letters, form), text.toLowerCase());
/** True if a word can be a misread form of the other one: "VAI" for "VAT", "Io" for "To" and "Paicl" for "Paid". Use it only for a word that something else shows too. */
export const hasSameForm = (a: string, b: string): boolean => formOfWord(a) === formOfWord(b);
