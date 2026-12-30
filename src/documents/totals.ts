// Finds the total of a receipt from its amounts. A label can be damaged, missing, or printed one
// line away from its amount. The arithmetic does not depend on the labels: a subtotal and its tax
// add up to the total, cash less change is the total, and a card pays the total.
import { amountsIn, cellsAt, labelAt, labelIn, plainNumber, readsWhole } from './labels.js';
import type { Line } from './pages.js';

const word = (...words: string[]): RegExp => new RegExp(`(?<!\\p{L})(?:${words.join('|')})(?!\\p{L})`, 'iu');

const CARD = word('visa', 'master\\s?card', 'amex', 'american\\s?express', 'discover', 'debit', 'credit', 'eftpos', 'eft', 'e?bt', 'card', '(?<!service\\s)charged?', 'approved', 'authori[sz]ed', 'auth', 'purchase', '(?:fuel|gas)?\\s?(?<!on\\s)sales?', 'fuel\\s?total', 'fuel', 'bank', 'nets', 'maestro', 'carte?', 'tarjeta', 'girocard', 'pin', 'multibanco', 'mb\\s?way', 'cart[aã]o', 'cr[eé]dito', 'd[eé]bito', 'compra', 'bancomat', 'cb', 'bancontact', 'kartu');
const CASH = word('cash\\w*', 'tender(?:ed)?', 'tend', 'received', 'given', 'paid', 'payment', 'pay', 'efectivo', 'esp[eè]ces?', 'bar', 'gegeben', 'contanti?', 'kontant', 'tunai', 'accepted', 'c', 'espece', 'comptant', 'dinheiro', 'numer[aá]rio', 'esp[eé]cie', 'entregue', 'entregado', 'recebido', 'recibido', 'pago', 'pagado', 'pagato', 'pay[ée]', 'betaald', 'bezahlt', 'bayar', 'nakit', 'got[oó]wka', 'hotov[eě]', 'k[eé]szp[eé]nz', 'sularaha', 'k[aä]teinen', 'наличны\\p{L}*', 'μετρητ[αά]', 'metpht[aá]', '現金', '现金', '현금');
const GIVEN = /tender|receiv|accept|given|gegeben|\bcash\b|entregue|entregad|recebid|recibid/i;
const ONLY_TOTAL = /(?:^|[^\p{L}])(?:grand\s*)?total\W*$/iu;
/** "Total paid 20.00, Change 5.00" is the cash, and "Total paid 15.00" without a change is the total. */
const PAID = /(?<!\p{L})(?:paid|pago|pagado|pagato|pay[ée]|bezahlt|betaald)(?!\p{L})/iu;
const CHANGE = word('change\\w*', 'chn?g', 'cg', 'cash\\s?back', 'due\\s+back', 'rendu', 'return(?:ed)?', 'cambio', 'r[uü]ckgeld', 'kembali\\w*', 'vuelto', 'wisselgeld', 'wechselgeld', 'zur[uü]ck', 'ti\\s?l?bage', 'resto', 'reszta', 'monnaie', 'tr\\p{L}co', 'v[aä]xel', 'byttepenge', 'vekslepenger', 'vaihtoraha', 'tagasi', 'visszaj[aá]r[oó]', 'vr[aá]ceno', 'para\\s[uü]st[uü]', 'сдача', 'ρ[εέ]στα', '找零', 'お釣り?', '거스름돈', 'balance', 'bal');
const SAVED = /saving|\bsaved?\b|coupons?|\bcpns?\b|points?\b|rewards?|year\s*to\s*date|\bytd\b|could|would|earned|\bwin(?:ner)?\b|\bwas\b|reg(?:ular)?\s*price|normal\s*price|\blimit|\bnext\b|\bper\b|price\s*\/|\/\s*(?:gal|l\b|lb|kg|ltr)|\bvalue\b|\bup\s*to\b|\bmore\b|\bover\b|\bunder\b|\boff\b|\bmin|poupan|poupou|ahorr|risparmi|[ée]conomi[es]|ersparnis|hemat|\bsaldo\b|ganhou|acumulad/i;
/** "$500 gift card" is a prize, and "$2.00 off" is a price that is not paid. */
const PRIZE = /^\s*(?:\p{L}+\s)?(?:gift|reward|\boff\b|coupon|voucher|prize|bonus)/iu;
/** The capital and the registration of a company are not amounts of the sale. */
const REGISTERED = /\bcap(?:ital|\.)|\bc\.?\s?r\.?\s?c\b|matr[ií]c|regist[or]|\bconserv|\bcontrib/i;
/** "Tota", "otal" and "Toral": the word with one letter that is wrong or missing. */
const DAMAGED = /(?<!\p{L})(?:\p{L}?otal|t\p{L}?tal|to\p{L}?al|tot\p{L}?l|tota\p{L}?)(?!\p{L})/iu;
const EXCLUDED = /\b(?:excl\w*|ex|before|without|net\s*sales?|vatable|taxable|ohne|hors|sin|h\.?t)\b/i;
/** "Total net 100.00" comes before the tax. "Total net to pay" does not. */
const SUB = /s[uo][bdh][\s.-]{0,2}t[ot]|\bsubt|\btotal\s*[(-]?\s*nett?\b(?!\s+(?:to\s+pay|pay|due|payable))/i;
const TIP = /tips?\b|gratuity|gorjeta|trinkgeld|propina|pourboire|mancia/i;
const ROUND = /round|\bound|\brnd\b|\badj/i;
const TOTALS = new Set(['total', 'due']);
const PARTS = new Set(['tax', 'tip', 'fee', 'discount', 'rounding', 'savings', 'subtotal', 'total', 'due']);
const OTHERS = new Set(['savings', 'discount', 'change', 'count', 'tax', 'tax-included', 'part', 'previous', 'rounding', 'tip', 'fee', 'shipping', 'carry']);
/** "TOTAL EFTPOS 13.05" is what one card paid. */
const CARD_TOTAL = /total\W{0,3}(?:eft|visa|master|amex|debit|credit|card|cash)/i;
/** "Total number of items sold = 23" */
const COUNTED = /number|items?|qty|quantity|art[ií]c/i;
/** A receipt without cents can print these as "500". */
const SMALL = new Set(['tax', 'change', 'discount', 'rounding', 'fee', 'tip']);
const WHOLE_LABEL = new Set(['total', 'due', 'subtotal']);
const DUE = /\bt(?:ota|t)?l\s?(?:due\b|(?:aft|atf)(?:er)?(?:\b|r|a))/i;
/** "Amount: 14.00" on the slip of a card, "Fare 2.00" on a ticket. */
const AMOUNT = /(?:\b|auth|check|net|total|fare|paid)(?:amount|amt|importe?|betrag|montant|fare|(?:toll|total)\s?paid)(?:\s*(?:usd|eur|gbp|sgd|myr|rm))?[^\p{L}\p{N}]*$/iu;
/** A price for one unit, such as the price of fuel. */
const UNIT = /\b(?:ppg|ppu|ppl)\b|\/\s?g(?:al\w*)?\b|includes/i;
/** A receipt with more amounts is a statement or a list, and its sums say nothing about one total. */
const MOST = 400;
/** The amounts between a subtotal and its total, such as the taxes and the fees. */
const REACH = 9;

/** All values are whole cents. */
export interface Amount { words: string; /** The cell above the amount, in a row of amounts below a row of labels. */ head: string; line: number; value: number; concept: string | null; bare: boolean; total: boolean; sub: boolean; saved: boolean; excluded: boolean; change: boolean; shifted: boolean; due: boolean; cash: boolean; card: boolean; round: boolean; near: boolean; amount: boolean; unit: boolean; tip: boolean; paid: boolean; given: boolean; above: boolean }
interface Payment { cash: boolean; given: number; back: number; total: number; at: number; from: number }

export interface Candidate {
  value: number;
  points: number;
  /** The cash that pays it, if the document shows the change too. */
  paid: number[];
  label: boolean; nearLabel: boolean; /** The next line has only the label of a total, and no amount belongs to it. */ above: boolean; sum: boolean; split: boolean; change: boolean; items: boolean; card: boolean; lines: number; larger: number; other: boolean; sub: boolean;
  /** Each of these shows that the value is not the total. */
  /** The document shows no other amount, but for prices of one unit. */
  only: boolean; amount: boolean;
  /** Printed only among the items, above the first total. */
  early: boolean;
  /** Another amount is this one with the tip. */
  tip: boolean;
  given: boolean; rest: boolean; leads: boolean; less: boolean; round: boolean; saved: boolean;
  /** A payment of this value stands above a change of 0.00. */
  exact: boolean;
  /** Labeled totals that differ from this one in one digit, while the arithmetic shows this one. OCR misread them. */
  misread: number[];
}

/** True for a label in the header of a column, above an item with its own words and numbers. */
function farLabel(lines: Line[], index: number, label: number): boolean {
  // "Net | VAT | Total" above "100.00 | 20.00 | 120.00" is a row of sums. "Qty | Price | Total" is the header of the items.
  const [titles, row] = [lines[label]!.segments, lines[index]!.segments];
  if (index - label === 1 && titles.length > 1 && titles.length === row.length && !titles.some(({ text }) => ['description', 'quantity', 'price', 'code'].includes(labelIn(text, 'cell')?.concept ?? ''))) return false;
  return Math.abs(label - index) > 1 || (label < index && (/\p{L}{3}/u.test(lines[index]!.text) || (lines[index]!.text.match(/\d+(?:[.,]\d+)*/g)?.length ?? 0) > 2));
}

export function amountsOf(lines: Line[], mark: '.' | ',' | 'mixed' | null): Amount[] {
  // "Total 2545" has no cents. In a receipt that prints no cents at all, the last whole number of a line can be an amount.
  const bareDocument = !lines.some(line => line.segments.some(({ text }) => amountsIn(text).some(amount => amount.money)));
  let found = lines.flatMap((line, index) => {
    let from = '';
    return line.segments.flatMap(({ text }, segment) => {
      let at = 0;
      const amounts = amountsIn(text).flatMap(amount => {
        const words = `${from} ${text.slice(at, amount.start)}`.trim();
        at = amount.end; from = '';
        // "Change 500" on a receipt that prints "19,500".
        const last = !/\d/.test(text.slice(amount.end)) && !line.segments.slice(segment + 1).some(item => /\d/.test(item.text));
        const concept = (): string => labelAt(lines, index, segment, amount.start, 'money')?.concept ?? '';
        // "Please pay within 30 days" has no amount.
        const small = !amount.money && last && !/^\s*(?:(?:business|working|calendar)\s+)?(?:days?|weeks?|months?)\b/i.test(text.slice(amount.end)) && ((/^\d{1,3}$/.test(amount.number) && readsWhole() && (CHANGE.test(words) || SMALL.has(concept())))
          || (/^\d{2,7}$/.test(amount.number) && WHOLE_LABEL.has(concept()) && !COUNTED.test(words)) || (/^\d{3,7}$/.test(amount.number) && bareDocument));
        const plain = amount.money || small ? plainNumber(amount.number, mark) : null;
        if (plain === null) { from = `${words} `; return []; }
        // The digits of a code or of a payment slip.
        if (REGISTERED.test(words) || /^\d{8,}/.test(plain)) return [];
        const titles = lines[index - 1], head = titles && titles.page === line.page && titles.segments.length > 1 && line.segments.length > 1 && !titles.segments.some(item => amountsIn(item.text).some(({ money }) => money)) ? cellsAt(lines, index - 1, line.segments[segment]!, line.page) : [];
        return [{ head: head.length === 1 ? head[0]! : '', line: index, value: Math.round(Number(plain) * 100) * (amount.negative ? -1 : 1), concept: labelAt(lines, index, segment, amount.start, 'money')?.concept ?? null, words, behind: text.slice(amount.end, amount.end + 60), cents: /[.,]\d{2}$/.test(amount.number), bare: !/\p{L}{2}|%/u.test(words), far: farLabel(lines, index, labelAt(lines, index, segment, amount.start, 'money')?.index ?? index), unit: UNIT.test(words) || /\.\d{3}$/.test(plain) }];
      });
      from += ` ${text.slice(at)}`;
      return amounts;
    });
  });
  // OCR can lose the mark of an amount: "Total 165570" on a receipt with prices such as "8.45".
  const priced = found.filter(item => item.cents), most = Math.max(0, ...priced.map(item => Math.abs(item.value)));
  if (priced.length > 2) found = found.filter(item => item.cents || Math.abs(item.value) <= 20 * most || amountsIn(lines[item.line]!.text).some(amount => amount.money));
  const used = new Set(found.map(item => item.line));
  const wordsAt = (index: number): string => lines[index] && !used.has(index) ? lines[index]!.text : '';
  const list = found.map(({ words, behind, cents, ...item }) => {
    // An amount that stands alone can have its words on the line above it or below it.
    const around = item.bare && item.head ? [item.head] : item.bare ? [wordsAt(item.line - 1), wordsAt(item.line + 1)] : [words];
    const saved = SAVED.test(words) || PRIZE.test(behind) || (item.bare && item.concept !== null && SAVED.test(item.head || wordsAt(item.line - 1)));
    const [excluded, sub] = [EXCLUDED.test(words), SUB.test(words)];
    return {
      ...item, words, saved, excluded, sub,
      total: (TOTALS.has(item.concept ?? '') && !item.far && !saved && !excluded && !sub && !GIVEN.test(words)) || (!saved && !excluded && !sub && item.concept === null && DAMAGED.test(words)) || (item.concept === 'count' && cents && /total/i.test(words) && !/\b(?:hours?|hrs)\b/i.test(words) && !saved && !excluded) || /^\W*due\W*$/i.test(words) || (/\b(?:amount|amt)\b.*\bincl/i.test(words) && !/\btax\s*amount/i.test(words)) || DUE.test(words),
      amount: AMOUNT.test(words) && !/tax|gst|vat|change|tip|discount|cash/i.test(words), near: item.bare && item.concept === null && around.some(text => /total|amount|due/i.test(text) && !SUB.test(text) && !SAVED.test(text)),
      change: around.some(text => CHANGE.test(text)), shifted: CASH.test(words) && CHANGE.test(wordsAt(item.line + 1)), due: /\b(?:due|payable|a\s+pa\p{L}ar|da\s+pagare|[àa]\s+payer|zu\s+zahlen|te\s+betalen)(?!\p{L})/iu.test(words) || DUE.test(words), cash: around.some(text => CASH.test(text)), card: !saved && around.some(text => CARD.test(text)),
      tip: TIP.test(words) || (item.concept === 'tip' && !/servi[cs]/i.test(words)), paid: PAID.test(words), given: /total/i.test(words) && GIVEN.test(words) && !saved && !excluded && !sub, above: ONLY_TOTAL.test(wordsAt(item.line + 1)) && !(used.has(item.line + 2) && !/\p{L}{3}/u.test(lines[item.line + 2]!.text)), round: ROUND.test(words) || ROUND.test(item.bare && item.head ? item.head : wordsAt(item.line - 1))
    };
  });
  const values = new Set(list.map(item => item.value));
  // "Total cash 51.82" is the total if nothing else is, and no change follows.
  if (!list.some(item => item.total)) for (const [at, item] of list.entries()) if (item.given && !list.slice(at + 1, at + 4).some(other => other.change && other.value !== 0)) item.total = true;
  for (const [at, item] of list.entries()) if (item.total && item.paid && list.slice(at + 1, at + 4).some(other => other.change && other.value !== 0 && values.has(item.value - Math.abs(other.value)))) { item.total = false; item.cash = true; }
  for (const item of list) if (item.total && CARD_TOTAL.test(item.words) && list.some(other => other.total && other.value > item.value && !CARD_TOTAL.test(other.words))) item.total = false;
  // "Total 38.97 | 5.83 | 44.80": the net amount, the tax and the sum.
  for (const [at, item] of list.entries()) if (at > 1 && item.bare && !item.saved && list[at - 1]!.line === item.line && list[at - 2]!.line === item.line && item.value > list[at - 2]!.value && item.value > list[at - 1]!.value && /total/i.test(list[at - 2]!.words) && !list[at - 2]!.sub) item.near = true;
  // "Capital" on the line above an amount. "23.00 | 4.88 | 1.12" has a tax rate in front of its base and its tax.
  const isRate = (at: number): boolean => { const [rate, base, tax] = [list[at]!, list[at + 1], list[at + 2]]; return tax !== undefined && rate.value > 0 && rate.value <= 3000 && rate.value % 25 === 0 && base!.line === rate.line && tax.line === rate.line && tax.value > 0 && Math.abs(base!.value * rate.value / 10000 - tax.value) <= 1; };
  return list.filter((item, at) => !(item.bare && item.concept === null && REGISTERED.test(wordsAt(item.line - 1))) && !isRate(at));
}

/** Cash, change and the total that they give. The three amounts can stand alone, one below the other. */
function paymentsOf(list: Amount[]): Payment[] {
  const named = new Set(list.filter(item => item.total || item.sub).map(item => item.value));
  const values = new Set(list.map(item => item.value));
  /** Cash can be paid without the smallest coins: "Total 110.98, Cash 200.00, Change 89.00, Rounding 0.02". */
  const unrounded = (paid: number): number => values.has(paid) ? paid : list.find(item => item.round && item.value !== 0 && Math.abs(item.value) <= 5 && (values.has(paid - item.value) || values.has(paid + item.value)))?.value ?? 0;
  const payments = list.flatMap((given, from) => {
    const found: Payment[] = [];
    let changes = 0;
    for (let at = from + 1; at < Math.min(list.length, from + REACH); at++) {
      const back = list[at]!, exact = given.value - Math.abs(back.value), coins = back.change && given.cash ? unrounded(exact) : exact;
      const paid = coins === exact ? exact : values.has(exact - coins) ? exact - coins : exact + coins;
      const first = changes === 0;
      if (back.change) changes++;
      if (given.value <= 0 || paid <= 0 || back.value === 0 || (PARTS.has(back.concept ?? '') && !back.change && !back.shifted)) continue;
      const next = list[at + 1];
      if (!back.change && next && next.line === back.line && Math.abs(back.value) + Math.abs(next.value) === given.value) continue;
      // "Net 100.00, VAT 20.00, Amount 120.00", and below it the table "20% | 100.00 | 20.00".
      if (!back.change && Math.abs(back.value) !== paid && list.slice(Math.max(0, from - REACH), from).some(item => Math.abs(item.value) === Math.abs(back.value))) continue;
      const beside = at === from + 1 && back.bare;
      // "17.70 / Total 20.00 / Cash 2.30 / Change": each label is one line above its amount.
      const before = from > 0 && list[from - 1]!.value === paid;
      // "42.98 | 3.87 | 46.85" is the row of a table of taxes.
      if (from > 1 && list[from - 2]!.line === given.line && list[from - 2]!.value + list[from - 1]!.value === given.value) continue;
      if ((at <= from + 2 && back.shifted) || (at === from + 1 && before && back.cash && !back.change)) found.push({ cash: true, given: given.value, back: Math.abs(back.value), total: paid, at, from });
      else if ((back.change && first) || (beside && given.cash && !given.total) || (beside && (given.bare || given.change) && before)) found.push({ cash: !named.has(given.value) || (given.bare && given.cash && before && back.change), given: given.value, back: Math.abs(back.value), total: paid, at, from });
    }
    // "Payment 49.45, Change 0.55, Cash 50.00"
    for (let at = from - 1; at >= Math.max(1, from - 3); at--) {
      const back = Math.abs(list[at]!.value), paid = given.value - back;
      if (given.cash && !given.total && list[at]!.change && back > 0 && paid > 0 && list.slice(Math.max(0, at - REACH), at).some(item => item.value === paid)) found.push({ cash: true, given: given.value, back, total: paid, at: from, from });
    }
    return found;
  });
  // "52,000 / Cash 100,000 / Change 48,000": the change belongs to the cash.
  const cash = new Map<number, number>();
  for (const item of payments) if (list[item.from]!.cash) cash.set(item.at, Math.max(item.given, cash.get(item.at) ?? 0));
  // "Total 63.05, Cash 50.00, Visa 13.05", and "Cash 200, Cash 100, Change 34" for a total of 266.
  const pays = (item: Amount | undefined): boolean => item !== undefined && item.value > 0 && !item.total && !item.sub && !item.change && !item.saved && !PARTS.has(item.concept ?? '') && (item.cash || item.card);
  const split = list.flatMap((item, from) => {
    if (!pays(item) || !pays(list[from + 1]) || list[from + 1]!.line === item.line || (pays(list[from - 1]) && list[from - 1]!.line !== item.line)) return [];
    const given = item.value + list[from + 1]!.value, back = list[from + 2];
    const total = given - (back?.change ? Math.abs(back.value) : 0);
    return list.slice(Math.max(0, from - REACH), from).some(other => other.value === total && (other.total || other.sub || other.near)) ? [{ cash: false, given, back: 0, total, at: from + 1, from }] : [];
  });
  return [...payments.filter(item => list[item.from]!.cash || item.given >= (cash.get(item.at) ?? 0)), ...split];
}

/** True if the amounts between two amounts lead from the first to the second. A tax can be printed twice, or beside a rate. */
function leads(list: Amount[], from: number, to: number, value: number): boolean {
  const start = Math.abs(list[from]!.value), between: number[] = [];
  for (const item of list.slice(from + 1, to)) if (item.value !== 0 && Math.abs(item.value) !== start && item.value !== value && item.concept !== 'change' && !(item.concept === 'tendered' && item.cash)) between.push(item.concept === 'discount' ? -Math.abs(item.value) : item.value);
  const missing = value - start;
  if (list.slice(from + 1, to).some(item => item.tip)) return false;
  const sum = (items: number[]): number => items.reduce((all, item) => all + item, 0);
  const unique = [...new Set(between)];
  const all = sum(unique);
  return between.length > 0 && (sum(between) === missing || (value % 100 === 0 && missing !== 0 && Math.abs(sum(between) - missing) <= 50 && list.slice(from + 1, to).some(item => item.concept === 'tax')) || all === missing || unique.includes(missing) || (unique.length > 2 && unique.includes(all - missing)));
}

/** The amounts of a document as candidates for its total, the best one first. */
export function rankTotals(lines: Line[], mark: '.' | ',' | 'mixed' | null): Candidate[] {
  let count = 0;
  for (const line of lines) for (const { text } of line.segments) if ((count += amountsIn(text).filter(item => item.money).length) > MOST) return [];
  const list = amountsOf(lines, mark);
  const payments = paymentsOf(list);
  const places = new Map<number, number[]>();
  list.forEach((item, at) => { const value = Math.abs(item.value); places.set(value, [...places.get(value) ?? [], at]); });
  const values = [...places.keys()].sort((a, b) => b - a);
  // The last amount on each line, with and without the totals and the payment.
  const rows = list.map((item, at) => ({ item, at })).filter(({ item, at }) => list[at + 1]?.line !== item.line);
  const priced = rows.filter(({ item }) => !item.total && !item.sub && !item.change && !['subtotal', 'change', 'tendered'].includes(item.concept ?? ''));
  const addsUp = (from: typeof rows, at: number): boolean => {
    let sum = 0, count = 0, read = 0, last = 0, same = from === rows;
    for (let row = from.length - 1; row >= 0 && read < 80; row--) {
      const { item } = from[row]!;
      if (item.line >= list[at]!.line) continue;
      read++;
      if (!count && item.value === Math.abs(list[at]!.value)) continue;
      if (count && item.value !== last) same = false;
      sum += last = item.value;
      if (++count > 1 && !same && sum === Math.abs(list[at]!.value)) return true;
    }
    return false;
  };
  const refund = list.filter(item => item.value < 0).length * 2 > list.filter(item => item.value !== 0).length;
  const summary = list.findIndex(item => item.total || item.sub || (!item.saved && ['tax', 'subtotal', 'change', 'tendered'].includes(item.concept ?? '')));
  // "Total 75.00, Deposit 30.00, Amount due 45.00": the last amount is the rest after a payment.
  // "Current charges 75.00, Previous balance 50.00, Payments -50.00, Balance due 75.00": the same with an earlier balance.
  const rests = new Set(list.flatMap((item, at) => {
    if (!item.total || item.value <= 0) return [];
    const after = list.slice(at + 1, at + REACH).filter(other => other.value !== 0), paid = after.filter(other => other.cash || other.card || ['paid', 'tendered', 'previous'].includes(other.concept ?? '')).map(other => Math.abs(other.value));
    return [...paid.map(value => item.value - value), ...list.slice(Math.max(0, at - REACH), at + REACH).filter(other => other.concept === 'previous' && other.value !== 0).flatMap(other => [0, ...paid].map(value => item.value + other.value - value))];
  }));
  const tips = list.filter(item => item.tip && item.value > 0).map(item => item.value);
  // The total stands directly above its subtotal, and the parts below the subtotal add up to it.
  const reversed = new Map<number, number>();
  list.forEach(({ value }, at) => {
    const next = list[at + 1];
    if (!next?.sub || next.value <= 0 || value <= next.value) return;
    let rest = value - next.value;
    for (const item of list.slice(at + 2, at + REACH)) if ((rest -= item.value) === 0) reversed.set(value, next.value);
  });
  // The lines that speak about savings, counted from the top.
  let savings = 0;
  const saved = lines.map(line => savings += SAVED.test(line.text) ? 1 : 0);
  const candidates = values.map(value => {
    const at = places.get(value)!, own = at.map(index => list[index]!), first = at[0]!;
    const paid = payments.filter(item => item.total === value && item.at >= first);
    const result: Candidate = {
      value: value / 100, points: 0, paid: paid.map(item => item.given / 100), label: own.some(item => item.total && (value > 0 || item.concept !== 'due')), nearLabel: own.some(item => item.near || item.above), above: own.some(item => item.above), sum: false, split: false, change: paid.length > 0, items: at.some(index => addsUp(rows, index) || addsUp(priced, index)),
      card: own.some(item => item.card), lines: new Set(own.map(item => item.line)).size, larger: 0, other: !paid.length && !own.some(item => item.above) && own.every(item => OTHERS.has(item.concept ?? '') && !item.total), sub: own.some(item => item.sub) && !own.some(item => item.total),
      only: value > 0 && values.every(other => (other === 0 && !places.get(other)!.some(index => list[index]!.total || list[index]!.sub)) || other === value || places.get(other)!.every(index => list[index]!.unit || (other < value && list[index]!.saved))), amount: own.some(item => item.amount), early: at.at(-1)! < summary - 1, tip: tips.some(tip => places.has(value + tip)),
      given: payments.some(item => item.cash && item.given === value && places.has(item.total)), rest: own.some(item => item.due || item.concept === 'due' || item.concept === 'balance') && rests.has(value), leads: false, less: value > 0 && list.some((item, index) => item.value === -value && !item.cash && !item.card && list[index + 1]?.value === 0 && (list[index + 1]!.total || list[index + 1]!.sub)), round: false, misread: [], exact: at.some(index => (list[index]!.cash || list[index]!.card) && list.slice(index + 1, index + 3).some(item => item.change && item.value === 0 && item.concept === 'change')), saved: own.every(item => item.saved) || (!refund && own.every(item => item.value < 0))
    };
    const rounded = list.slice(Math.max(0, first - 4), first).some((item, from, all) => item.value !== value && Math.abs(item.value - value) <= 5 && (list[first]!.round || all.slice(from).some(other => other.round)));
    for (const i of at) {
      for (let from = i - 1; from >= Math.max(0, i - REACH) && !result.sum; from--) result.sum = list[from]!.value > 0 && list[from]!.value < value && leads(list, from, i, value);
      for (let to = i + 1; to < Math.min(list.length, i + REACH); to++) {
        const next = list[to]!, step = Math.abs(next.value - value);
        // "Subtotal 37.20, Discount 37.20, Total 0.00"
        if (next.value === 0 && (next.total || next.sub) && value > 0 && list.slice(i + 1, to).some(item => !item.cash && !item.card && Math.abs(item.value) === value && (item.value < 0 || item.concept === 'discount' || item.saved))) result.less = true;
        if (next.value <= 0) continue;
        if (value > 0 && next.value > value + 5 && !paid.some(item => item.given === next.value) && !(list[i]!.total && list.slice(i + 1, to).some(item => item.concept === 'previous')) && leads(list, i, to, next.value)) result.leads = true;
        // "Total 25.95, Discount 1.30-, Net 24.65"
        if (next.value < value - 5 && list.slice(i + 1, to).some(item => !item.cash && !item.card && (item.value < 0 || item.concept === 'discount' || item.concept === 'savings' || item.saved) && value - Math.abs(item.value) === next.value)) result.less = true;
        // "Total 12.98, Savings 1.00, To pay 11.98": the labels show it too, if a digit of the savings is not readable.
        if (next.due && next.total && next.value < value - 5 && list[i]!.total && !list[i]!.due && (saved[next.line]! > saved[list[i]!.line]! || list.slice(i + 1, to).some(item => item.concept === 'savings' || item.concept === 'discount')) && !list.slice(i + 1, to).some(item => item.cash || item.card || ['paid', 'tendered', 'previous'].includes(item.concept ?? ''))) result.less = true;
        // "Total 12.98, Rounding 0.02, Total 13.00": the later amount is the total. The cash that was given is not a rounded total.
        if (i === first && !rounded && step > 0 && step <= 5 && places.get(next.value)![0]! > i && !(next.cash && !next.total) && list.slice(i, to + 1).some(item => item.round || Math.abs(item.value) === step)) result.round = true;
      }
    }
    if (reversed.has(value)) result.sum = result.nearLabel = true;
    if (own.some(item => item.sub) && [...reversed.values()].includes(value)) result.leads = true;
    // A table of taxes below the total: "S 6% | 42.45 | 2.55".
    result.split = list.some((item, index) => { const next = list[index + 1]; return next !== undefined && index > first && next.line - item.line < 2 && next.value > 0 && next.value < item.value && item.value + next.value === value; });
    result.larger = values.filter(other => other > value + 5 && !paid.some(item => item.given === other || item.back === other) && !places.get(other)!.every(index => list[index]!.saved || list[index]!.value < 0)).length;
    // "Balance 32.60, Cash 32.60": without a change, the cash pays the total.
    if (!result.card && result.larger === 0 && !list.some(item => item.change && item.value !== 0)) result.card = own.some(item => item.cash) && own.some(item => !item.cash && !item.card && !item.bare && !item.change);
    result.points = pointsOf(result);
    return result;
  });
  const digits = (value: number): string => value.toFixed(2);
  if (lines.some(line => line.fromImage)) for (const item of candidates) if (item.sum && item.card && !item.label && item.value > 0) {
    const text = digits(item.value);
    for (const other of candidates) if (other.label && other.lines === 1 && !other.sum && !other.items && !other.card && !other.change && digits(other.value).length === text.length && [...digits(other.value)].filter((digit, at) => digit !== text[at]).length === 1) {
      item.misread.push(other.value);
      if (other.value > item.value) item.larger = Math.max(0, item.larger - 1);
      other.points = -99;
      item.points = pointsOf(item);
    }
  }
  return candidates.sort((a, b) => b.points - a.points);
}

/**
 * Says if the amounts show that a value is the total ("likely"), prove it with a sum or a payment
 * ("proven"), or show that another value is the total ("other").
 */
export function checkTotal(candidates: Candidate[], value: number): 'proven' | 'likely' | 'other' | undefined {
  const [best, second] = candidates;
  const same = (item: Candidate): boolean => Math.abs(item.value - Math.abs(value)) < 0.0051;
  if (!best) return undefined;
  if (!same(best)) return best.points - Math.max(candidates.find(same)?.points ?? 0, 0) >= 5 ? 'other' : undefined;
  // A tip can be a part of the total or not. A larger amount needs an explanation.
  const clear = !best.tip && (best.larger === 0 || best.label || best.change || best.card || best.amount || (best.items && (best.nearLabel || (best.sum && best.split))) || (best.sum && best.split && best.lines > 1));
  if (!clear || best.points < 4 || best.points - Math.max(second?.points ?? 0, 0) < 2) return undefined;
  if (best.lines > 1 && best.points - Math.max(second?.points ?? 0, 0) >= 5) return 'proven';
  const sums = +best.items + +best.sum + +best.split;
  return best.change || sums > 1 || (sums > 0 && (best.card || best.lines > 1 || (best.label && best.larger === 0))) ? 'proven' : 'likely';
}

function pointsOf(item: Candidate): number {
  if (item.saved || item.given || item.rest || (!item.change && (item.leads || item.less || item.round))) return -99;
  return (item.label ? 6 : 0) + (item.items ? 4 : 0) + (item.change ? 3 : 0) + (item.sum ? 2 : 0) + (item.card ? 2 : 0) + (item.split ? 1 : 0) + (item.above ? 3 : item.nearLabel ? 1 : 0) + (item.only && !item.other ? 3 : 0) + (item.amount ? 2 : 0) - (item.early ? 3 : 0) + (item.value === 0 ? 2 : 0) + (item.exact ? 2 : 0)
    + 1.5 * (item.lines > 4 && !item.label ? 0 : Math.min(item.lines, 4)) - 2 * Math.min(item.larger, 4) - (item.other ? 1 : 0) - (item.sub ? 1 : 0)
    // The sum of a few amounts can be a small amount by chance.
    - (item.larger > 1 && !item.label && !item.change ? 2 : 0);
}
