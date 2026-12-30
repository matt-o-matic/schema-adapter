// Finds the character set of a text file that does not name it. A wrong set changes letters without an error: "ó" of an
// old Mac is a dash in Windows-1252. So the words decide: a letter belongs beside letters, and a sign beside a number.

// The upper half of code page 850 of DOS, which TextDecoder does not know.
const DOS = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0';

const WEST = ['áéíóúüñ', 'àâæçéèêëîïôœùûüÿ', 'äöüß', 'ãõáéíóúâêôàçü', 'àèéìíòóùú', 'æøåé', 'åäöé', 'éèëïöüáóú', 'áéíóúýþæðö', 'àçèéíïòóúü'];
const CENTRAL = ['ąćęłńóśźż', 'áčďéěíňóřšťúůýž', 'áäčďéíĺľňóôŕšťúýž', 'áéíóöőúüű', 'čćđšž', 'ăâîşţ', 'äöüß'];
/** The sets with Latin letters, and the letters of the languages that use each of them. */
const LATIN = {
  'Windows-1252': WEST, 'Mac Roman': WEST, 'DOS 850': WEST, 'Windows-1250': CENTRAL,
  'Windows-1254': ['çğıöşüâîû'], 'Windows-1257': ['ąčęėįšųūž', 'āčēģīķļņšūž', 'äöõüšž']
};
/** The sets for one other script each: its letters, the ones that come most often, and their usual share of a text. */
const SCRIPTS = {
  'Windows-1251': [/\p{Script=Cyrillic}/u, 'оеаинтрсвл', 0.6], 'KOI8-R': [/\p{Script=Cyrillic}/u, 'оеаинтрсвл', 0.6], 'DOS 866': [/\p{Script=Cyrillic}/u, 'оеаинтрсвл', 0.6],
  'Windows-1253': [/\p{Script=Greek}/u, 'αοιετσνηυράόίέή', 0.8], 'Windows-1255': [/\p{Script=Hebrew}/u, 'יוהלארתבמש', 0.6],
  'Windows-1256': [/\p{Script=Arabic}/u, 'اليمنرتوبة', 0.6], 'Windows-874': [/\p{Script=Thai}/u, 'านรอกเงมยลว', 0.55]
};
const LABELS = { 'Mac Roman': 'macintosh', 'DOS 866': 'ibm866', 'Shift JIS': 'shift_jis', 'EUC-JP': 'euc-jp', 'EUC-KR': 'euc-kr', 'Big5': 'big5', 'GB 18030': 'gb18030' };

function decode(bytes, name, fatal = false) {
  if (name === 'DOS 850') return new TextDecoder('windows-1252').decode(bytes).replace(/[^\0-\x7f]/g, (_, at) => DOS[bytes[at] - 128]);
  return new TextDecoder(LABELS[name] ?? name.toLowerCase(), { fatal }).decode(bytes);
}

const LETTER = /\p{L}/u, UPPER = /\p{Lu}/u, LOWER = /\p{Ll}/u, LATIN_LETTER = /[a-z]/i;

/** 1 if the sign fits between its neighbours, -1 if not, and 0 if it says nothing. */
function signFits(sign, before, after) {
  const [last, next] = [before.at(-1) ?? '', after[0] ?? ''];
  const inside = LETTER.test(last) && LETTER.test(next);
  if (sign === '\u00a0') return inside ? 0 : 1;
  if (sign === '’' || sign === '´') return /(?:^|[^\p{L}])(?:[cdjlmnst]|qu|dell|all|dall|un)$/iu.test(before) || /^(?:s|t|d|m|ll|re|ve)(?!\p{L})/iu.test(after) || (LETTER.test(last) && !LETTER.test(next)) ? 1 : -1;
  if ('°ºª'.includes(sign)) return /\d\s?$/.test(before) || /(?:^|[^\p{L}])[nN]$/u.test(before) || /^\s?[CF]\b/.test(after) ? 1 : -1;
  if ('²³¹'.includes(sign)) return /(?:\d|(?:^|[^\p{L}])(?:[kdcm]?m|ft|in|yd))$/iu.test(before) ? 1 : -1;
  if (sign === 'µ') return /(?:^|[\d\s(])$/.test(before) && /^\p{L}/u.test(after) ? 1 : -1;
  if ('€£¥¢'.includes(sign)) return /\d\s?$/.test(before) || /^\s?\d/.test(after) ? 1 : -1;
  if ('±×÷'.includes(sign)) return inside ? -1 : 1;
  if ('½¼¾®™©“”„‘«»…•·–—¿¡'.includes(sign)) return inside ? sign === '—' || sign === '·' ? 0 : -1 : /[®™©]/.test(sign) || !/[¿¡“„‘«]/.test(sign) || !LETTER.test(last) ? 1 : -1;
  return -1;
}

/** Letters that stand as this alphabet writes them count 1, letters of another language half against, and the rest against. */
function latinScore(words, alphabets) {
  const all = new Set(alphabets.join(''));
  let signs = 0, count = 0;
  const found = [];
  for (const word of words) for (let at = 0; at < word.length; at++) {
    const sign = word[at];
    if (sign <= '\x7f') continue;
    count += 1;
    const [before, after] = [word.slice(Math.max(0, at - 6), at), word.slice(at + 1, at + 7)];
    if (!LETTER.test(sign) || 'ºªµ'.includes(sign)) { signs += signFits(sign, before, after); continue; }
    const [last, next] = [before.at(-1) ?? '', after[0] ?? ''];
    // "MÈquina" and "5ö" are no words. "ESPAñOL" is a word that a program changed.
    const context = (UPPER.test(sign) && LOWER.test(last)) || /\d/.test(last + next) ? -1 : LOWER.test(sign) && UPPER.test(last) && UPPER.test(next) ? 0.5 : LETTER.test(last + next) ? 1 : 0;
    found.push([sign.toLowerCase(), context]);
  }
  const of = letters => found.reduce((sum, [letter, context]) => sum + (letters.has(letter) ? context : all.has(letter) ? Math.min(context, -0.5) : -1), 0);
  return { score: count ? (signs + Math.max(...alphabets.map(letters => of(new Set(letters))))) / count : 0, kinds: new Set(found.map(([letter]) => letter)).size };
}

function scriptScore(words, [letter, common, share]) {
  let fits = 0, often = 0, count = 0;
  for (const word of words) for (let at = 0; at < word.length; at++) {
    const sign = word[at];
    if (sign <= '\x7f') continue;
    count += 1;
    const last = word[at - 1] ?? '';
    if (!letter.test(sign)) { if (/[\p{L}\p{C}]/u.test(sign)) fits -= 1; continue; }
    fits += LATIN_LETTER.test(last + (word[at + 1] ?? '')) || (UPPER.test(sign) && LOWER.test(last)) ? -1 : 1;
    if (common.includes(sign.toLowerCase())) often += 1;
  }
  // Two sets of one byte give letters of two alphabets. The right one has the letters that come most often.
  return count ? fits / count * Math.min(1.2, often / count / share) : 0;
}

/** The sets of East Asia use two bytes for a character. The first of them shows which set it is. */
function eastAsian(sample) {
  const read = name => { try { return decode(sample, name, true); } catch { return ''; } };
  const share = (text, sign) => { const high = text.match(/[^\0-\x7f]/gu) ?? []; return high.length >= 4 ? high.filter(item => sign.test(item)).length / high.length : 0; };
  const besideLatin = text => (text.match(/[a-z][^\0-\x7f]|[^\0-\x7f][a-z]/giu)?.length ?? 0) > (text.match(/[^\0-\x7f]/gu)?.length ?? 0) * 0.3;
  const firsts = [], seconds = [];
  for (let at = 0; at < sample.length; at++) if (sample[at] > 0x80) { firsts.push(sample[at]); seconds.push(sample[++at] ?? 0); }
  const between = (list, low, high) => list.filter(byte => byte >= low && byte <= high).length / (list.length || 1);
  const KANA = /[\u3041-\u30fe]/u, JAPANESE = /[\u3000-\u30fe\u4e00-\u9fff\uff00-\uff60]/u;
  for (const name of ['Shift JIS', 'EUC-JP']) { const text = read(name); if (share(text, KANA) >= 0.15 && share(text, JAPANESE) >= 0.9 && !besideLatin(text)) return name; }
  const korean = read('EUC-KR');
  if (share(korean, /[\uac00-\ud7a3]/u) >= 0.95 && !besideLatin(korean)) return 'EUC-KR';
  for (const [name, fits] of [['Big5', between(firsts, 0xa4, 0xc6) >= 0.9 && between(seconds, 0x40, 0x7e) >= 0.15], ['GB 18030', between(firsts, 0xb0, 0xd7) >= 0.7 && between(seconds, 0xa1, 0xfe) >= 0.9]]) {
    const text = fits ? read(name) : '';
    if (share(text, /[\u3000-\u303f\u4e00-\u9fff\uff00-\uff60]/u) >= 0.9 && !besideLatin(text)) return name;
  }
  return null;
}

const FIELDS = 3000;
/** The fields with bytes above 127. No byte below 64 is a part of a character of two bytes, so a comma always ends a field. */
function fieldsOf(bytes) {
  const parts = [];
  let start = 0, high = false, count = 0;
  for (let at = 0; at <= bytes.length && count < FIELDS; at++) {
    const byte = bytes[at] ?? 10;
    if (byte > 127) high = true;
    if (byte !== 10 && byte !== 13 && byte !== 9 && byte !== 44 && byte !== 59 && byte !== 34) continue;
    if (high) { parts.push(bytes.subarray(start, Math.min(at, start + 400)), Uint8Array.of(10)); count += 1; }
    start = at + 1;
    high = false;
  }
  return Buffer.concat(parts);
}

/** UTF-16 without its mark: the commas, digits and line ends of a table have a zero as one of their two bytes. */
export function wide(bytes) {
  const zeros = [0, 0], end = Math.min(bytes.length, 20000) & ~1;
  for (let at = 0; at < end; at++) if (!bytes[at]) zeros[at & 1] += 1;
  const [big, little] = zeros;
  if (bytes.length % 2 || Math.max(big, little) * 20 < end || Math.min(big, little) * 20 > Math.max(big, little)) return null;
  const name = big > little ? 'UTF-16BE' : 'UTF-16LE';
  // A few zeros in a damaged file of one byte per character are not enough: the text must have line ends, and no control characters.
  const text = decode(bytes.subarray(0, end), name);
  return /[\r\n]/.test(text) && !/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) ? name : null;
}

/** The text of a file, and a warning if the character set is a guess. `named` is a set that the file names itself. */
export function readText(bytes, named = null) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: decode(bytes, 'UTF-16LE') };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: decode(bytes, 'UTF-16BE') };
  const guess = (name, text = decode(bytes, name)) => ({ text, warning: `The file is not UTF-8, so it was read as ${name}. Check accented characters.` });
  const pairs = wide(bytes);
  if (pairs) return guess(pairs);
  try { return { text: decode(bytes, 'UTF-8', true) }; } catch { /* another set */ }
  if (named) try { return { text: new TextDecoder(named, { fatal: true }).decode(bytes) }; } catch { /* an unknown name, or a wrong one */ }
  // A few damaged bytes in a file that is UTF-8 everywhere else.
  const loose = decode(bytes, 'UTF-8');
  const damaged = loose.match(/\ufffd/g).length;
  if ((loose.match(/[^\0-\x7f\ufffd]/gu)?.length ?? 0) >= Math.max(8, damaged * 4)) return { text: loose, warning: `${damaged} ${damaged === 1 ? 'character is' : 'characters are'} damaged in the file and show as \ufffd. The rest is UTF-8.` };
  const sample = fieldsOf(bytes);
  const east = eastAsian(sample);
  if (east) try { return guess(east, decode(bytes, east, true)); } catch { /* only the sample fits */ }
  const words = name => decode(sample, name).split('\n');
  const usual = latinScore(words('Windows-1252'), LATIN['Windows-1252']).score;
  let best = 'Windows-1252', most = usual;
  const consider = (name, score) => { if (score >= 0.5 && score > most && score >= usual + 0.25) { best = name; most = score; } };
  for (const [name, alphabets] of Object.entries(LATIN)) {
    const { score, kinds } = latinScore(words(name), alphabets);
    // One letter alone, such as a dash between two words, proves little.
    if (kinds >= 2 || usual < 0) consider(name, score);
  }
  for (const [name, script] of Object.entries(SCRIPTS)) consider(name, scriptScore(words(name), script));
  return guess(best);
}
