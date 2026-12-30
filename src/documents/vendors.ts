// Finds the name of the shop at the top of a receipt. No label names it, so several weak signs are
// counted: its place, a registration number or an address below it, the word "Ltd", its web address,
// and the same name in another place.
import { amountsIn, datesIn } from './labels.js';
import { COMPANY_SUFFIX, ENDS_AS_COMPANY, greeted, hasOwnLabel, isAddress, isIntro, isPlace, isRegistration, isScrap, isSlogan, letters, notName, sameBrand, withoutIntro } from './parties.js';
import type { Line } from './pages.js';

/** What a shop can be. OCR joins words, so the word can stand inside another one. */
const TRADE = /restaura|ristorant|caf[eé]|coffee|kaffee|kopi|bistro|brasserie|trattoria|taver|cantin|kitchen|diner|grill|burger|pizz|steak|sushi|noodle|bakery|b[aä]ckerei|boulangerie|padaria|pastelaria|patisserie|confection|barbecue|\bbbq|\bpub\b|\bbar\b|lounge|hotel|motel|resort|\binn\b|store|shop|boutique|mart\b|market|mercado|march[eé]|supermer|hiper|hyper|outlet|depot|warehouse|wholesale|trading|enterprise|industries|pharma|farmac|apotheke|drug|clinic|dental|hospital|optic|salon|spa\b|barber|laundry|cleaners|petrol|gasoline|station|fuel|garage|motors|auto|tyre|tire|parking|hardware|ferreter|electr|stationer|book|libr|toys|sport|fashion|jewel|flor|garden|supply|supplies|foods?\b|deli\b|catering|cinema|theat|museum|zoo|\bclub\b|gym|bank|post\s?office|services?\b|holdings|group|company|cash\s*&\s*carry|sons\b|brothers|bros\b/i;
/** The building or the place where a shop is. */
const SITE = /\bmall\b|airport|a[eé]roport|flughafen|terminal|plaza|cent(?:er|re)\b|centro\s+comercial|building|tower|\bpark\b|concourse|\bgate\b|district|village|county|branch|\bcity\b|\broad\b|\bstreet\b|avenue|highway|junction|\bjalan|taman|bandar|kuala|selangor/i;
/** The words of a slogan, a rule or an instruction. */
const SENTENCE = /(?<!\p{L})(?:your?|we|our|us|is|are|was|were|be|have|has|with|please|for|this|that|when|until|every|always|better|more|less|save|love|fresh(?:er)?|quality|best|taste|experience|celebrate|today|enjoy|keep|here|come|visit|see|call|follow|like|win|open|hours?|daily|only|not|no|all)(?!\p{L})/giu;
const INC = new RegExp(`(?<![\\p{L}])${COMPANY_SUFFIX.source.replace(/^\^\[\\s,\]\*/, '')}`, 'iu');
const MAIL = new Set(['gmail', 'yahoo', 'hotmail', 'outlook', 'facebook', 'instagram', 'twitter', 'google', 'youtube', 'icloud', 'live', 'www', 'http', 'https', 'mail', 'info', 'email', 'survey']);
const WEB = /(?:www\s?[.,]\s?|https?:\/\/|@)?(?<![\p{L}\p{N}])([\p{L}\p{N}][\p{L}\p{N}-]{2,40})\s?[.,]\s?(?:com?|net|org|info|biz|eu|my|sg|id|ph|th|in|pt|es|fr|de|it|nl|be|ch|at|uk|ie|us|ca|au|nz|za|br|mx)(?![\p{L}\p{N}])/giu;

/** A name is looked for on these lines. */
export const TOP = 12;
/** The place of each line, without the lines above it that OCR made from a logo or from the table around the paper. */
export function depthOf(lines: Line[]): number[] {
  let depth = 0;
  return lines.slice(0, 4 * TOP).map(line => line.fromImage && line.segments.every(({ text }) => /\p{L}/u.test(text) && isScrap(text)) ? depth : depth++);
}
/** A name without the times, dates, telephone numbers and store numbers in the same cell. */
const bare = (text: string): string => datesIn(text).reduce((rest, date) => rest.replace(date.text, ' '), text).replace(/(?<!\d)\d{1,2}:\d\d(?::\d\d)?(?:\s*[ap]\.?m\b\.?)?/gi, ' ').replace(/(?<!\p{L})(?:tel|phone|ph|fax)(?!\p{Ll}).*$/iu, ' ').replace(/^[\s\W]*#\S+\s/, ' ').trim();

/** The points for each sign, from a fit on real receipts. */
const POINTS = {
  first: 11, second: 0, third: -2, fourth: -4, later: -5, low: -4, alone: 6, company: 4, registered: 4, legal: 4, trade: 2, shop: 2, address: 4, below: 3, web: 3, again: 1,
  sentence: -2, site: -2, scrap: -8, short: -3, digits: -5, code: -4, plain: -3, small: -2
};
type Signs = Partial<Record<keyof typeof POINTS, number | boolean>>;
/** `place`: "7000 Chur" and "200 Boul. Cavendish". It is no name, but it stands where the name can be. */
export interface Name { index: number; segment: number; text: string; points: number; signs: Signs; place: boolean }

/** The cells at the top of a document that can be the name of a shop, with points for each sign. */
export function rankNames(lines: Line[]): Name[] {
  const web = new Set<string>(), hosts: string[] = [], keys: string[] = [];
  for (const { text } of lines.slice(0, 400)) {
    keys.push(letters(text).slice(0, 300));
    if (text.length > 400) continue;
    const host = greeted(text);
    if (host) hosts.push(letters(host));
    for (const match of text.matchAll(WEB)) { const name = letters(match[1]!); if (name.length > 2 && !MAIL.has(name) && /\p{L}{3}/u.test(name)) web.add(name); }
  }
  /** "alder" and "aldercafe" are the same name, "al" and "aldercafe" are not. */
  const same = (one: string, two: string): boolean => Math.min(one.length, two.length) > 3 && (one.startsWith(two) || two.startsWith(one));
  const found: Name[] = [], depths = depthOf(lines);
  // One odd word is a name such as "H&M". Three of them come from a bad picture.
  const scraps = lines.slice(0, TOP).filter(line => line.fromImage).flatMap(line => line.segments).filter(({ text }) => /\p{L}/u.test(text) && isScrap(text)).length;
  depths.forEach((depth, index) => depth < TOP && lines[index]!.segments.slice(0, TOP).forEach(({ text: cell }, segment) => {
    const line = lines[index]!;
    if (cell.length > 200) return;
    const scrap = scraps > 2 && line.fromImage && isScrap(cell);
    const named = greeted(cell) || (letters(withoutIntro(cell)).length > 3 ? withoutIntro(cell) : cell), text = bare(named), key = letters(text);
    if (text.length > 120 || (text.match(/\p{L}/gu)?.length ?? 0) < 2 || notName(text) || isSlogan(text) || isIntro(text) || hasOwnLabel(text) || amountsIn(text).some(amount => amount.money)) return;
    const next = lines.slice(index + 1, index + 3).map(item => item.text);
    const company = ENDS_AS_COMPANY.test(text) || INC.test(text);
    const registered = [...line.segments.slice(segment + 1).map(item => item.text), next[0] ?? ''].some(isRegistration) || /\(\s*[\d-]{5,}\s*-?\s*[A-Z]?\s*\)/.test(text);
    const linked = key.length > 2 && [...web].some(name => name === key || same(name, key) || (name.length > 5 && key.includes(name)) || (key.length > 5 && name.includes(key)));
    const host = named !== cell || hosts.some(name => same(name, key));
    // "We love good food" does not say what the shop is.
    const sentence = Math.min(3, text.match(SENTENCE)?.length ?? 0), trade = sentence < 2 && TRADE.test(text);
    const place = /\d/.test(text) && !company && !trade && isPlace(text);
    const signs: Signs = {
      [(['first', 'second', 'third', 'fourth'] as const)[found.filter(name => !name.signs.scrap && !name.place).length] ?? 'later']: true, scrap, low: depth > 4, alone: line.segments.every((item, at) => at === segment || (line.fromImage && isScrap(item.text))), trade,
      address: next.some(isAddress), below: isAddress(next[0] ?? ''), company, registered, legal: company && registered, web: linked, code: /(?<![(#\d-])\d{5,}/.test(text), shop: found.some(name => !name.place) && (company || trade || registered),
      again: linked || host || (key.length > 3 && keys.some((other, at) => at !== index && other.includes(key))),
      plain: !(company || trade || registered || linked || host), small: /^\W*\p{Ll}/u.test(text), sentence, site: SITE.test(text), short: key.length < 4, digits: /\d/.test(text.replace(/\W*\d+\W*$/, ''))
    };
    found.push({ index, segment, text, place, points: Object.entries(signs).reduce((sum, [sign, count]) => sum + POINTS[sign as keyof typeof POINTS] * Number(count), 0), signs });
  }));
  return found;
}

/** How much stronger the signs of this name are than the signs of the best other name. The brand and the company "Alder" and "Alder Foods Ltd" are one name. */
export function leadOf(names: Name[], value: string, cells: Array<{ index: number; segment: number; whole: boolean }>): { points: number; exact: number; rival?: string } | null {
  const wanted = letters(value);
  // "Welcome to Shell" above "Packards Shell" is the same company.
  const own = (name: Name): boolean => { const key = letters(name.text); return cells.some(cell => cell.index === name.index && cell.segment === name.segment) || sameBrand(key, wanted) || (key.length > 4 && wanted.includes(key)) || (wanted.length > 4 && key.includes(wanted)); };
  const best = (list: Name[]): Name | undefined => list.reduce<Name | undefined>((top, name) => !top || name.points > top.points ? name : top, undefined);
  const here = (name: Name): boolean => cells.some(cell => cell.whole && cell.index === name.index && cell.segment === name.segment);
  const longer = (name: Name): boolean => !here(name) && letters(name.text).length > letters(value).length;
  // A text with digits, such as "SIM 1x5", is not surely a name, so the address of a shop is a rival for it.
  const mine = best(names.filter(own)), rival = best(names.filter(name => !own(name) && (!name.place || /\d/.test(value))));
  const than = Math.max(0, rival?.points ?? 0);
  // "Alder" in a footer is only a part of "Alder Electric Inc." at the top.
  return mine ? { points: mine.points - than, exact: (best(names.filter(here))?.points ?? 0) - Math.max(than, best(names.filter(name => own(name) && longer(name)))?.points ?? 0), rival: rival?.text } : null;
}
