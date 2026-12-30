// Finds the subtotal and the tax of a receipt from its total: the two amounts that add up to it. A label
// can be damaged or stand one line away, so the words near the amounts are only signs.
import type { Line } from './pages.js';
import { amountsOf, type Amount } from './totals.js';

/** OCR joins words, so "SLSTAX" and "971.94VAT7%" have the word too. */
const TAX = /tax(?!i)|\bta?\s?ax?\b|\btx|vat|gst|hst|pst|qst|tps|tvq|sst|\biva|i\.v\.a|tva|t\.v\.a|mwst|m\.w\.s\.t|mw\s?st|\bust\b|btw|moms|\bmva|k[aä]ibem|cukai|pajak|\bppn|\bpb\s?1|p\.?\s?rest|impuesto|imposto|impost|alv\b|\bdph\b|\bpdv\b|afa\b|kdv|\b(?:city|state|county|local)\b/i;
const INCLUDED = /incl|\bin\s+t(?:ota|t)l|enth/i;
const NET = /\bnet\b|netto|\bnet\s?to|nett|\bneto|\bh\.?t\b|\bht\b|base|excl|before|taxable|\bhors|\bohne|\bsin\b|items?\b|goods|food|amount|sales?/i;
const SUB = /s[uo][bdh][\s.-]{0,3}t[ot]|\bsubt|sub\s?tot|zwischensumme|sous[\s-]*tot|subtoal|\bst\b|jumlah/i;
/** Only the label of a subtotal, and no words of an item. */
const ONLY_SUB = /^\W*(?:sub\W*tota?l?|subtl|sttl|zwischensumme|sous\W*total)\W*(?:rm|usd|eur|gbp)?\W*$/i;
const OTHER = /tips?\b|gratuity|service|svc|srv|serv\b|fee\b|deliver|shipping|freight|carriage|postage|haulage|discount|\bdisc\b|coupon|round|change|cash|tender|visa|master|card|sav(?:ed|ing)|points|deposit|donation/i;
const RATE = /(\d{1,2}(?:[.,]\d{1,4})?)\s*%/g;

/** The points for each sign that the smaller amount is the tax, and that the larger one is the subtotal, from a fit on real receipts. */
const TAX_POINTS = { row: 5, taxNear: 5, taxOwn: 4, rate: 4, subOwn: 3, netOwn: 2, last: 2, subNear: 1, next: 1, order: 1, price: -2, twice: -2, rateBad: -3, pair: -3, other: -5 };
const NET_POINTS = { subOwn: 7, netOwn: 4, taxNear: 3, subNear: 2, order: 2, rate: 1, next: 1, netTwice: 1, mixed: 1, rateBad: -1, chain: -1, price: -2, twice: -2, equal: -5, rival: -8 };
const PROVEN = { tax: 5, subtotal: 6 }, MARGIN = 2;
type Sign = keyof typeof TAX_POINTS | keyof typeof NET_POINTS | 'included';
type Signs = Partial<Record<Sign, boolean>>;
export interface Pair { net: number | null; tax: number | null; signs: Signs }

const pointsOf = (points: Partial<Record<Sign, number>>, signs: Signs): number => Object.entries(signs).reduce((sum, [sign, on]) => sum + (on ? points[sign as Sign] ?? 0 : 0), 0);

/** Says if the amounts prove that a value is the subtotal or the tax ("proven"), or that another amount is ("other"). */
export function checkPart(pairs: Pair[], concept: 'subtotal' | 'tax', value: number): 'proven' | 'other' | undefined {
  const best = new Map<number, number>();
  for (const { net, tax, signs } of pairs) {
    const [part, points] = concept === 'tax' ? [tax, pointsOf(TAX_POINTS, signs)] : [net, pointsOf(NET_POINTS, signs)];
    if (part !== null) best.set(part, Math.max(points, best.get(part) ?? -Infinity));
  }
  const [first, second] = [...best].sort((one, two) => two[1] - one[1]);
  if (!first || first[1] < PROVEN[concept] || first[1] - (second?.[1] ?? -Infinity) < MARGIN) return undefined;
  return Math.abs(first[0] - Math.abs(value)) < 0.0051 ? 'proven' : 'other';
}

/** The amounts that add up to the total, with their signs. */
export function pairsOf(lines: Line[], mark: '.' | ',' | 'mixed' | null, total: number): Pair[] {
  const list = amountsOf(lines, mark), end = Math.round(total * 100);
  // "Total 16.54, Rounding 0.01, To pay 16.55": the parts add up to the amount before the rounding.
  const before = new Set(list.filter(item => item.value !== end && Math.abs(item.value - end) <= 5 && item.value > 5).map(item => item.value));
  return [end, ...before].flatMap(whole => pairsFor(lines, list, whole));
}

function pairsFor(lines: Line[], list: Amount[], whole: number): Pair[] {
  const pairs: Pair[] = [];
  // One cent, or one unit on a receipt without cents.
  const step = list.every(item => item.value % 100 === 0) ? 100 : 1;
  const places = new Map<number, number[]>();
  list.forEach((item, at) => places.set(item.value, [...places.get(item.value) ?? [], at]));
  const near = (at: number): string => { const { line } = list[at]!; return [line - 1, line, line + 1].map(index => lines[index]?.text.slice(0, 300) ?? '').join(' '); };
  /** The words in front of the amount, or its label in the row above: "Net | VAT | Total" above "100.00 | 20.00 | 120.00". */
  const own = ({ bare, head, words }: Amount): string => bare && head ? head : words;
  const some = (at: number[], pattern: RegExp, around = false): boolean => at.some(index => pattern.test(around ? near(index) : own(list[index]!)));
  const rates = (at: number[]): number[] => at.flatMap(index => [...near(index).matchAll(RATE)].map(match => Number(match[1]!.replace(',', '.')) / 100));
  const ends = places.get(whole) ?? [], end = ends.at(-1) ?? -1;
  const signsOf = (from: number[], at: number[], net: number | null, tax: number): Signs => {
    const rate = rates([...at, ...from]), fits = (value: number): boolean => net === null ? Math.abs(whole * value / (1 + value) - tax) <= 1.01 * step : Math.abs(net * value - tax) <= 1.01 * step;
    return {
      taxOwn: some(at, TAX), taxNear: some(at, TAX, true), rate: rate.some(fits), rateBad: rate.length > 0 && !rate.some(fits),
      subOwn: from.some(index => list[index]!.sub) || some(from, SUB), subNear: some(from, SUB, true), netOwn: some(from, NET), other: some(at, OTHER) && !some(at, TAX),
      order: at.some(index => index < end && from.some(first => first < index)), next: at.some(index => from.includes(index - 1)), row: at.some(index => from.some(first => list[first]!.line === list[index]!.line)), last: at.some(index => list[index + 1]?.value === whole),
      twice: at.length > 1, netTwice: from.length > 1, price: at.some(index => /\p{L}{3}/u.test(list[index]!.words) && !TAX.test(list[index]!.words))
    };
  };
  // "Subtotal 39.20, Loyalty -15.00, Tax 1.82, Total 26.02": an amount alone on its line with this label is the subtotal. If the label is one line off, that amount is the tax.
  const labeled = list.filter(item => ONLY_SUB.test(item.words) && item.value > 0 && item.value !== whole && list.every(other => other === item || other.line !== item.line)).map(item => item.value);
  const rival = (net: number, tax: number | null): boolean => labeled.length > 0 && !labeled.includes(net) && labeled.some(value => value !== tax);
  // "Total 116.24 | Paid 29.06 | Amount due 87.18" adds up too.
  const isPaid = (at: number[], more: string[] = []): boolean => at.every(index => ['paid', 'balance', 'previous', 'change', ...more].includes(list[index]!.concept ?? ''));
  for (const [tax, at] of places) {
    if (isPaid(at) && isPaid(places.get(whole - tax) ?? [], ['due', 'total'])) continue;
    if (tax <= 0 || tax > whole * 0.35) continue;
    const net = whole - tax, from = places.get(net);
    if (from) pairs.push({ net: net / 100, tax: tax / 100, signs: { ...signsOf(from, at, net, tax), pair: true, rival: rival(net, tax) } });
    // "10,455 + 1,046 = 11,500" and "10.02 + 0.70 = 10.70": the total is rounded, and the rate shows that the two belong together.
    const rounded = from ? undefined : [...places.keys()].find(value => value > tax && Math.abs(value - net) <= (step === 100 ? Math.max(100, whole / 1000) : 5));
    const signs = rounded === undefined ? undefined : signsOf(places.get(rounded)!, at, rounded, tax);
    if (signs?.rate) pairs.push({ net: rounded! / 100, tax: tax / 100, signs: { ...signs, pair: true, rival: rival(rounded!, tax) } });
    else if (!from) { const signs = signsOf([], at, null, tax), told = at.some(index => TAX.test(list[index]!.words) && INCLUDED.test(list[index]!.words)); if ((signs.rate && signs.taxNear) || told) pairs.push({ net: null, tax: tax / 100, signs: { ...signs, rateBad: signs.rateBad && !told, included: true } }); }
  }
  // "Subtotal 100.00, Service 10.00, Tax 11.00, Rounding 0.05, Total 121.05"
  for (const [net, from] of places) for (const first of from) {
    if (net <= 0 || net >= whole) continue;
    const last = ends.find(index => index > first + 2 && index <= first + 9);
    if (last === undefined) continue;
    const between = [...new Set(list.slice(first + 1, last).map((item, at) => first + 1 + at).filter(index => ![0, net, whole].includes(list[index]!.value) && !list[index]!.cash && !list[index]!.change))];
    const values = new Map(between.map(index => [list[index]!.value, index]));
    if (values.size < 2 || [...values.keys()].reduce((sum, value) => sum + value, 0) !== whole - net) continue;
    const taxes = [...values.values()].filter(index => some([index], TAX) || (list[index]!.bare && !list[index]!.head && some([index], TAX, true)));
    const tax = taxes.length === 1 ? list[taxes[0]!]!.value : null;
    pairs.push({ net: net / 100, tax: tax !== null && tax > 0 ? tax / 100 : null, signs: { ...(tax !== null ? signsOf([first], taxes, net, tax) : signsOf([first], [], net, 0)), chain: true, rival: rival(net, tax) } });
    break;
  }
  // "Subtotal 24.00, Total 24.00"
  const same = ends.filter(index => list[index]!.sub || SUB.test(list[index]!.words)), beside = ends.filter(index => SUB.test(near(index)));
  if (beside.length) pairs.push({ net: whole / 100, tax: null, signs: { equal: true, rival: labeled.some(value => !places.has(whole - value)), subOwn: same.length > 0, subNear: true, netTwice: ends.length > 1, mixed: ends.some(index => !beside.includes(index)) } });
  return pairs;
}
