// What the words next to a printed value mean, and where values are printed. All rules are
// strict: a value that they do not understand goes to review.
import { normalizeName } from '../names.js';
import { conceptOfName, conceptOfPair, labelWithDigits } from './label-names.js';
import type { Line } from './pages.js';
import { isPlace, notName } from './parties.js';

export type Kind = 'money' | 'date' | 'code' | 'party' | 'cell';

const TAX = '(?:tax(?:es)?|vat|gst|hst|sst|mwst|ust|iva|tva|btw)';
const ALL = '(?:total\\w*|totl|totaal|gesamt\\w*|summ[ae]|sum(?!\\s*[\\p{L}])|somme|somma|suma|toplam|razem|celkem|kokku|ukupno|jumlah|yhteens[aä]|[oö]sszesen|v[eé]g[oö]sszeg|fizetend[oő]|итого|всего|σ[υύ]νολο|合計|合计|總計|总计|합계)';
const OF_AMOUNT = '(?:\\s+(?:amount|amt|sales?|price|cost|rm|usd|eur|gbp))*';

// In each list, a specific label comes before a general one that it contains.
const LEXICON: Record<Kind, [string, RegExp][]> = {
  money: [
    ['subtotal', new RegExp(`(?:sub[\\s-]?totals?|(?:total\\w*|amount|gesamt\\w*)${OF_AMOUNT})[\\s(,]+(?:before|ex(?:c\\w*)?|ohne|zzgl)\\s*\\.?\\s*(?:of\\s+)?(?:[\\d.,]+\\s*%\\s*)?(?:sales\\s+)?${TAX}|sub[\\s.-]?total(?:s|e)?(?:[\\s(,]+(?:before|after|ex(?:cl\\w*)?|net)\\.?(?:\\s+(?:of\\s+)?(?:discounts?|shipping))?)?|s[\\s-]total|sub?\\s?t?tl|nett?\\s+(?:amount|amt|total)|(?:goods|merchandise)\\s+(?:sub[\\s-]?)?total|zwischensumme|sous[\\s-]total|nettobetrag`)],
    // "Total includes GST 0.74" is the tax, and "Total (includes GST) 13.10" is the total.
    ['tax-included', new RegExp(`${ALL}${OF_AMOUNT}\\s+(?:includes|contains)\\s+(?:of\\s+)?(?:[\\d.,]+\\s*%\\s*)?${TAX}|${TAX}[\\s@]*(?:[\\d.,]+\\s*%)?[\\s(]*(?:is\\s+)?incl\\w*\\.?\\s+in\\s+(?:the\\s+|your\\s+)?(?:above\\s+)?(?:sub-?)?(?:totals?|prices?|amount|bill)`)],
    ['total', new RegExp(`${ALL}${OF_AMOUNT}[\\s(,]+(?:(?:incl?\\w*|inkl\\w*|with|after)\\s*\\.?\\s*(?:of\\s+)?(?:all\\s+)?(?:[\\d.,]+\\s*%\\s*)?(?:sales\\s+)?${TAX}|incl?\\w*\\.?\\s*(?:shipping|postage|freight|delivery)|(?:sales\\s+)?${TAX}\\s+incl?\\w*|(?:after|incl?\\w*)\\s+(?:round\\w*|adj\\w*)(?:\\s+incl?\\w*\\.?\\s*(?:of\\s+)?${TAX})?)(?:\\s+(?:payable|due))?`)],
    ['tax-included', new RegExp(`(?:incl\\w*|includes|contains|enth\\w+|davon|inkl)\\.?\\b.*?${TAX}`)],
    ['tax', new RegExp(`(?:total\\s+)?(?:sales\\s+)?(?:${TAX}|pst|qst)(?:\\s+(?:total|amount|payable|due))?`)],
    ['count', /lines?\s+total|total\s+(?:number\s+of\s+)?(?:items?|lines?|qty|quantity|units|hours|pieces)|(?:items?|pieces)\s+(?:total|sold|count)/],
    // "Total 0% supplies 12.00" is a part of the total.
    ['part', /(?:total\s+)?(?:[\d.,]+\s*%|zero|standard|reduced|nil)[\s-]*(?:rated?\s+)?(?:supplies|supply|sales)|(?:total\s+)?(?:non[\s-]?)?taxable\s+(?:supplies|sales|amount|total|value)/],
    ['rounding', /(?:total\s+)?(?:rounding|round\s+off|rnd)(?:\s+(?:adj\w*|amount|amt|value|diff\w*))?/],
    ['savings', /(?:total\s+)?(?:savings?|you\s+saved|poupan[çc]as?|poupou|ahorros?|risparmi\w*|[ée]conomies?|ersparnis|hemat)/u],
    ['discount', /(?:total\s+)?(?:discounts?|(?<!(?:payment|remittance|return)\s)coupon|rabatt|remise|descuentos?|descontos?|scont[oi]|korting|diskon|potongan)(?:\s+(?:total|amount))?/],
    ['shipping', /shipping(?:\s*(?:&|and)\s*handling)?|freight|delivery|postage|carriage|versand|(?:haul(?:age|ing)?|cartage|drayage|parcel|courier|trucking|transport(?:ation)?)\s+(?:fees?|charges?|costs?|post|service)/],
    ['previous', /(?:previous|prior|opening|last)\s+balance|balance\s+(?:forward|brought\s+forward)/],
    ['carry', /(?:(?:sub)?total\s+|amount\s+|balance\s+)?(?:carried|brought)\s+(?:forward|over|down)|(?:carr(?:y|ied)\s+|(?:sub)?total\s+)?(?:to|from)\s+(?:the\s+)?(?:next|previous|prior|last|preceding|following)\s+(?:page|sheet)|page\s+(?:sub)?total|(?:sub)?total\s+(?:of|for)\s+(?:this\s+)?page|continued|[uü]bertrag|suma\s+y\s+sigue|a\s+reportar|da\s+riportare|report\s+[aà]\s+nouveau/u],
    ['paid', /(?:(?:amount|total|already)\s+)?(?<!\b(?:until|unless|be)\s+(?:fully\s+)?)paid|payments?(?:\s+(?:received|made))?|deposit(?:\s+(?:paid|received))?|prepaid|total\s+(?:pago|pagado|pagato|pay[ée]|bezahlt|betaald)/u],
    ['balance', /balance(?:\s+(?:due|owing|remaining|outstanding))?|remaining(?:\s+balance)?|(?:still|left|remaining)\s+to\s+(?:be\s+)?pa(?:y|id)/],
    ['due', /(?:total|amount|amt\.?|net|payment)\s*(?:now\s+)?(?:[do]ue|payable|owing|owed|outstanding)|(?:please|you)\s+pay|(?:(?:total|amount|amt)\s+)?to\s*(?:be\s+)?pa(?:y|id)|payable|zu\s*zahlen|te\s+betalen|(?:net\s+)?[aà]\s+payer|da\s+pagare|a\s+pagar/],
    // "Total freight billed" and "Total service fees" are the total of an invoice for this work. "Total labor billed", "Total setup charges" and "Total late fees" can be a part of it.
    ['total', /total\s+(?:freight|haul(?:age|ing)|cartage|transport(?:ation)?|services?|rental|hire|professional|legal|consulting|subscription|tuition)\s+(?:billed|invoiced|fees|charges)/],
    ['tip', /tips?|gratuity|service\s+charge/],
    ['change', /change(?:\s+due)?|cash\s+back|r[uü]ckgeld|wechselgeld|wisselgeld|troco|vuelto|kembali(?:an)?|reszta/],
    ['tendered', /cash|bar\s?gegeben|gegeben|contante?|comptant|efectivo|esp[eè]ces|contanti|dinheiro|numer[aá]rio|multibanco|tunai|tender(?:ed)?|visa|master\s?card|amex|american\s+express|discover|debit|credit\s+card|card|auth\w*/],
    ['fee', /(?:handling|late|service|processing|convenience|rush)?\s*(?:fees?|surcharge)/],
    ['total', new RegExp(`(?:grand|invoice|order|quote|receipt|credit|estimated?|bill)?\\s*${ALL}(?:\\s+(?:amount|amt|cost|price))?|(?:grand|invoice|bill)\\s+am(?:oun)?t|ttl(?:\\s*due)?|importe\\s+total|rechnungsbetrag`)]
  ],
  date: [
    ['due', /(?:payment\s+|date\s+)?due(?:\s+(?:date|by|on))?|pay(?:able)?\s+(?:by|before)|f[aä]llig\w*/],
    ['valid', /valid(?:\s+(?:until|through|till|to|thru))?|expir\w+(?:\s+(?:date|on))?|good\s+(?:until|through)|offer\s+ends/],
    ['ship', /(?:ship(?:ped|ping|ment)?|deliver(?:y|ed)|dispatch(?:ed)?)(?:\s+(?:date|on|by))?/],
    ['order', /(?:order(?:ed)?|p\.?o\.?)\s+(?:date|on)/],
    ['period', /service\s+dates?|(?:billing|statement)\s+dates|(?:service|billing|statement)\s+(?:period|from|to)|period|through|from/],
    ['paid', /(?:paid|payment)\s+(?:on|date|received)|date\s+paid/],
    ['birth', /birth\s*date|date\s+of\s+birth|dob/],
    ['issue', /(?:issued?|invoice|bill(?:ing)?|quote|quotation|estimate|receipt|transaction|purchase|sale|document|credit(?:\s+(?:note|memo))?|statement)\s+date|date\s+(?:of\s+(?:issue|invoice)|issued)|issued(?:\s+on)?|dated|rechnungsdatum/],
    ['date', /(?:biz|bill)?\s?date|datum|fecha|data|tarih|tarikh|tanggal|tgl|dato|p[aä]iv[aä]m[aä][aä]r[aä]|kelt|(?:bill?\s?)?dt/]
  ],
  code: [
    // The number that the vendor gave to the work. The purchase order of the customer has another number.
    ['job', /(?:sales\s+order|work\s+order|(?:work|job|service)\s+ticket|(?<!\p{L})our\s+order|job)(?:\s*(?:number|num|no|nbr|#|id|ref))?/u],
    ['order', /(?:purchase\s+order|p\s?[./]?\s?o\.?)\s+(?:supplied|given|quoted|provided|received|used|cited|on\s+file|code)|(?:purchase\s+order|p\s?[./]?\s?o(?:\.|\b)|order)(?:\s*(?:number|num|no|nbr|#|id|ref))?/],
    ['customer', /(?:customer|client|account|acct|cust|member)(?:\s*(?:number|num|no|nbr|#|id))?/],
    ['tax-id', /(?:tax|vat|gst|sst|btw|ust|tva|iva|tin|ein|abn|acn|uen|federal|company|co|business|br|crn)[\s.-]*(?:(?:id|reg\w*|number|num|no|nr|#)[\s./:-]*(?:(?:id|no|nr|number|gst|vat|tax)(?!\p{L}))?)+|ein\b|abn(?=\d)|siret|siren|regist(?:ered|ration)\s+(?:in|at)\s+[\p{L}\s&]{3,40}[\s,;:(-]+(?:company\s+|reg\w*\.?\s+)?(?:number|num|no|nr|#)/u],
    ['phone', /phone|tel\b|fax|mobile/],
    ['terminal', /(?:reg(?:ister)?|terminal|table|store|cashier|server|auth\w*|approval|card|visa|check)(?:\s*(?:number|no|#|id))?/],
    ['original', /(?:original|related|applies\s+to|against|for|(?:correction|amendment|adjustment|revision|cancell?ation|reversal|refund|replacement|credit|return|payment|reminder|response|addendum|supplement)\s+(?:of|to|on|against|from)|amends|adjusts|reverses|refunds|ref(?:erence)?(?:\s+to)?|credited|previous|prior|last|next|old|parent|master|see|replac(?:es|ed|ing)|supersed\w*|cancel\w*|corrects|correcting|void\w*)\s+(?:tax\s+)?invoice(?:\s*(?:number|num|no|#))?/],
    ['reference', /(?:your\s+|our\s+)?ref(?:erence)?(?:\s*(?:number|no|#))?/],
    ['quote', /(?:quote|quotation|estimate|proposal|bid|offer)(?:\s*(?:number|num|no|nbr|#|id|ref))?/],
    ['receipt', /(?:receipt|transaction|trans|ticket)(?:\s*(?:number|num|no|nbr|#|id))?/],
    ['invoice', /(?:tax\s+)?(?:invoice|inv\.?|bill|credit\s+(?:note|memo)|rechnungs?|factur[ae]|fatt?ura)(?:\s*(?:number|num|no|nbr|nr|n[°ºo]|#|id|nummer|ref(?:erence)?|n[uú]m[eé]ro))?/],
    // "Suite # 400" and "Locker # 12" are not document numbers.
    ['place', /(?:suite|ste|unit|apt|apartment|box|building|bldg|floor|room|lot|dock|tracking|routing)\.?\s*(?:number|no|nr|#)?/],
    ['document', /doc(?:ument)?(?:\s*(?:number|no|#))?|(?<!\p{L}[\s.]*)(?:number|no|nr)(?!\W*\d[\p{L}\d/-]*,\s*\p{L}{2})|(?<![\p{L}\p{N}#*,)][\s.(-]*)#(?!\s*[(#])/u]
  ],
  party: [
    ['customer', /(?:bill(?:ed|ing)?|sold|invoiced?|charged?)\s*(?:and|&|\/|\+)\s*(?:ship(?:ped|ping)?|deliver(?:ed|y)?)\s*to|(?:ship(?:ped|ping)?|deliver(?:ed|y)?)\s*(?:and|&|\/|\+)\s*(?:bill(?:ed|ing)?|sold|invoiced?|charged?)\s*to/],
    ['ship-to', /(?:ship(?:ped|ping)?|deliver(?:ed|y)?)\s*(?:to|address)|consignee/],
    ['customer', /(?:bill(?:ed|ing)?|sold|invoiced?|charge)\s*(?:to|address)|(?:quote|quotation|estimate|proposal|prepared|invoice|credit(?:\s+(?:note|memo))?|statement|receipt|bill)\s+(?:for|to)|(?:customer|client)(?!['’]?s?\W*(?:copy|copies|billing|receipt|service|survey|care|support|relations|satisfaction|loyalty|hotline|signature|feedback|comments?|check\s*out))|buyer|purchaser|^to\s*:|^to$/],
    // The person or the department at the customer.
    ['contact', /attn|attention|accounts\s+payable/],
    ['vendor', /remit(?:tance)?(?:\s+(?:payment\s+)?to|\s+address)?|(?:pay(?:able)?|checks?\s+payable|make\s+(?:all\s+)?checks?(?:\s+payable)?)\s+to|(?:bill|invoice|quote|prepared|sold|issued)\s*(?:from|by)|vendor|seller|supplier|merchant|^from\s*:|^from$/]
  ],
  // Column headers of line items.
  cell: [
    ['price', /(?:unit|each|per)\s*(?:price|cost|rate|amount)|price\s+(?:each|per\s+unit)|(?:unit\s+)?price|rate|cost|each/],
    ['quantity', /qty|qy|quantity|units?|hours?|hrs|count|pieces|pcs|shipped|ordered|gallons|lit(?:re|er)s|kwh|therms/],
    ['tax', /tax|vat|gst/],
    ['discount', /disc(?:ount)?/],
    ['code', /sku|(?:part|item|product|catalog)\s*(?:number|no|#|code|id)|part|code|model/],
    ['date', /date/],
    ['amount', /(?:line\s+|ext(?:ended)?\s+|net\s+)?(?:amount|total)|ext(?:ended|ension)?(?:\s+price)?|sum/],
    ['description', /description|items?|service|details?|product|particulars|activity|work|material/]
  ]
};
const COMPILED = Object.fromEntries(Object.entries(LEXICON).map(([kind, list]) => [kind, list.map(([concept, pattern]) => [concept, new RegExp(`(?<![\\p{L}])(?:${pattern.source})(?![\\p{L}])`, 'giu')])])) as Record<Kind, [string, RegExp][]>;

export interface Header { concept: string; x0: number; x1: number }
/** The columns of a line such as "Description, Qty, Price, Total", or null if the line is not the header of a table. */
export function headerOf(line: Line): Header[] | null {
  if (line.segments.length < 2) return null;
  const cells = line.segments.flatMap(({ text, x0, x1 }) => { const label = labelIn(text, 'cell'); return label && !/\d/.test(text) ? [{ concept: label.concept, x0, x1 }] : []; });
  // "Qty, Unit, Amount": here the unit is the price of one.
  if (cells.filter(cell => cell.concept === 'quantity').length === 2) line.segments.forEach(({ text }, at) => { if (/^\W*unit\W*$/i.test(text) && cells[at]) cells[at]!.concept = 'price'; });
  if (cells.length !== line.segments.length || new Set(cells.map(cell => cell.concept)).size < 2) return null;
  // "Tax, Total" and "Invoice Date, Invoice Total" are the header of a summary and not of items.
  const summary = !cells.some(cell => ['description', 'quantity', 'price', 'code'].includes(cell.concept)) && (!cells.some(cell => cell.concept === 'date') || line.segments.some(({ text }) => /\b(?:total|due)\b/i.test(text)));
  return summary ? null : cells;
}

/** True for "Items, Tax, Total" above "3 items, 5.00, 45.00". It looks like the header of a table, but it is the summary of a document. */
export function isSummary(lines: Line[], index: number): boolean {
  const [head, row, next] = [lines[index]!, lines[index + 1], lines[index + 2]];
  if (!row || head.segments.some(({ text }) => !/^\W*(?:(?:no\.?\s+of\s+|total\s+)?items?|qty|quantity|units?|hours?|pieces|pcs)\W*$/i.test(text) && !/\b(?:tax|vat|gst|hst|total|amount|due)\b/i.test(text))) return false;
  const counted = (line: Line | undefined): boolean => /^\W*\d+(?:[.,]\d+)?\s*(?:items?|pcs|pieces|units?|hours?|hrs?|ea)?\W*$/i.test(line?.segments[0]?.text ?? '');
  return counted(row) && !row.segments.slice(1).some(({ text }) => hasWords(text)) && !(counted(next) && next!.segments.length === row.segments.length);
}

export interface Label { concept: string; start: number; end: number }

/** OCR reads "TOTAL" as "T0TAL". The text keeps its length. */
const letterO = (text: string): string => /\p{L}0\p{L}/u.test(text) ? text.replace(/(?<=\p{L})0(?=\p{L})/gu, 'O') : text;

/** The labels and the amounts of the cells that one step read. Most steps read the same cells many times. */
export interface Memory { labels: Record<Kind, Map<string, Label | null>>; amounts: Map<string, readonly Amount[]>; whole: Map<string, readonly Amount[]> }
let memory: Memory | null = null;
export const newMemory = (): Memory => ({ labels: { money: new Map(), date: new Map(), code: new Map(), party: new Map(), cell: new Map() }, amounts: new Map(), whole: new Map() });
/** Runs a step that reads each cell once. The step is synchronous, so no text of a document stays here after it. Steps that read the same lines can share a memory. */
export function remembering<T>(run: () => T, shared?: Memory): T {
  const before = memory;
  memory ??= shared ?? newMemory();
  try { return run(); } finally { memory = before; }
}
/** A fee for the way of the goods. Without another amount for the shipping, it is the shipping. */
export const TRANSPORT = /\b(?:fuel|transport\w*|travel|haul\w*|mileage)\b/i;
/** The label nearest to the end of the text, or null. */
export function labelIn(text: string, kind: Kind): Label | null {
  const known = memory?.labels[kind].get(text);
  if (known !== undefined) return known;
  const label = findLabel(text, kind);
  memory?.labels[kind].set(text, label);
  return label;
}

/** The parts of a text between numbers, colons, brackets and wide spaces. Each part can be a complete label. */
const BETWEEN = /\s{2,}|[\p{N}:;|()[\]=*_•]+/gu;
function findLabel(text: string, kind: Kind): Label | null {
  if (text.length > 400) text = text.slice(-400);
  text = letterO(text);
  let best: Label | null = null;
  for (const [concept, pattern] of COMPILED[kind]) {
    for (const match of text.matchAll(pattern)) {
      const found = { concept, start: match.index, end: match.index + match[0].length };
      // A label that holds the other one is the more specific one.
      if (!best || (found.end > best.end && found.start > best.start) || (found.start <= best.start && found.end >= best.end && found.end - found.start > best.end - best.start)) best = found;
    }
  }
  // "Settle by" is a label if it is the complete text in front of a value. In a sentence, these words say nothing.
  let from = 0;
  for (const { index, 0: gap } of [...text.matchAll(BETWEEN), { index: text.length, 0: '' }]) {
    const part = text.slice(from, index), concept = /\p{L}/u.test(part) ? (part.length < 50 ? conceptOfName(part, kind) : null) ?? (part.length < 80 && part.includes('/') ? conceptOfPair(part, kind) : null) : null;
    const start = from + part.search(/[\p{L}#]/u), end = from + part.trimEnd().length;
    if (concept && (!best || end > best.end || (start <= best.start && end >= best.end))) best = { concept, start, end };
    from = index + gap.length;
  }
  // "Total (net)" is not a total.
  const complete = /[()/]/.test(text) && text.length < 50 && !/\d/.test(text) ? conceptOfName(text, kind) : null;
  return complete ? { concept: complete, start: Math.max(0, text.search(/\p{L}/u)), end: text.replace(/[\s:]+$/, '').length } : best;
}

/** What a target column is for, from its name and aliases. */
export function conceptOf(names: string[], kind: Kind): string | null {
  for (const name of names) {
    const label = labelIn(normalizeName(name), kind);
    if (label) return label.concept;
  }
  return null;
}

// OCR can put a space behind the decimal mark. "6, 76" that stands alone is one amount.
const NUMBER = String.raw`(?<=^\W*)\d{1,6}[.,] \d{2}(?=[\s)]*\p{Sc}?\s*$)|\d{1,3}(?:[ '’´\u0060\u00a0]\d{3})+(?:[.,]\d{1,2})?(?!\d)|\d+(?:[.,]\d+)*|(?<=(?:^|RM|[-−–﹣－\p{Sc}])\s*)[.,]\d{2}(?=\s*$)`;
// Every currency sign of Unicode, and "R$" and "zł", so that a sign in front of them is found.
// "RM 45.00" is an amount in ringgit, and "RM 204" can be a room. "DH-3301" and "DH3301" are the codes of an item or an invoice. "Euro 5" is a class of engines. "R15.00" and "P15.00" are rand and pesos. "Rs" is the rupee of several countries.
const SYMBOL = String.raw`(?<![A-Z])[A-Z]{1,3}\$|\p{Sc}|zł|Kč|(?:RM|Eur(?:os?)?|EUROS?)(?!\p{L}|\s*\d+(?![\d.,]))|R[sp](?!\p{L})\.?|R[Pp]\.?(?=\s?\d{1,3}[.,]\d{3})|đ(?!\p{L})|(?<![\p{L}\p{N}])[RPKQLN](?=\d[\d.,]*[.,]\d{2}(?!\d))|(?<=\d\s?)[円원元]|(?<!\p{L})(?:(?:P[Hh][Pp]|K[Ss][Hh]s?)(?!\p{L}|[-–]\d+(?![\d.,]))|(?:D[Hh]s?|T[Kk])(?!\p{L}|[-–]?\d+(?![\d.,])))\.?|(?<=\d[.,\s]\d{3}\s?)Ft(?!\p{L})|(?<![\p{L}\p{N}])(?:L\.?E\.?|R\.?[Oo]\.?|SR|QR|TL|[KBJ]D|EGP|QAR|TRY|KWD|BHD|OMR|JOD|LKR|PKR|KES|NGN|GHS|MAD|TND|COP|PEN|ARS|RSD|BGN|ISK)(?=\s?\d[\d.,]*[.,]\d{2,3}(?!\d))|(?<=\d[.,]\d{2}\s?)(?:L\.?E\.?|SR|QR|TL|EGP|QAR|TRY|LKR|PKR|KES|NGN|GHS|MAD|COP|PEN|ARS|RSD|BGN)(?!\p{L})|(?:USD|CAD|AUD|NZD|EUR|GBP|CHF|JPY|CNY|INR|MXN|SEK|NOK|DKK|PLN|SGD|HKD|TWD|KRW|THB|MYR|IDR|PHP|VND|ILS|AED|SAR|CZK|HUF|RON|BRL|ZAR|CLP)(?:(?![\p{L}\d_])|(?=\d[\d.,]*[.,]\d{2}(?!\d)))`;
// Codes such as ALL, TOP and PEN are words too, so they count only where a currency is expected.
export const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
// Each optional part takes the spaces after it, so that a long run of spaces has one reading only.
const AMOUNT = new RegExp(`(?<![\\p{L}\\p{N}.,/#-])(?:(?<open>\\()\\s*)?(?:(?<minus>[-−–﹣－])\\s*)?(?:(?<symbol>${SYMBOL})\\s*)?(?:(?<minus2>[-−–﹣－])\\s*)?(?<number>${NUMBER})\\s?(?:(?<after>${SYMBOL})(?!\\s?\\d[\\d,]*[.,]\\d{2}(?!\\d)))?(?<close>\\)|-(?![\\p{L}\\p{N}]))?(?!\\s*%|[\\p{N}/]|[.,:]\\d|-\\p{N}|-\\p{L})`, 'gu');
// A minus directly in front of a number is part of it, also after a word and a space.
const LETTERS = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** The names of the months in the languages of Europe, in Indonesian, Malay and Turkish, without accents. */
const MONTHS = new Map([
  'january januar januari janvier janv enero janeiro gennaio janner jaenner stycznia ocak jan ene',
  'february februar februari fevrier fevr febrero fevereiro febbraio pebruari lutego subat feb fev',
  'march marz maerz maart mars marzo marco maret marca mart mar mrz mrt',
  'april avril abril aprile kwietnia nisan apr avr abr',
  'may mai mayo maio maggio mei maj maja mayis mag',
  'june juni juin junio junho giugno czerwca haziran jun giu',
  'july juli juillet juil julio julho luglio julai lipca temmuz jul lug',
  'august aout agosto augustus augusti agustus ogos sierpnia agustos aug ago agt ogo',
  'september septembre septiembre setiembre setembro settembre wrzesnia eylul sept sep set',
  'october oktober octobre octubre outubro ottobre pazdziernika ekim oct okt out ott',
  'november novembre noviembre novembro nopember listopada kasim nov nop',
  'december dezember decembre diciembre dezembro dicembre desember disember grudnia aralik dec dez dic des dis'
].flatMap((names, index) => names.split(' ').map(name => [name, index + 1] as const)));
/** These short names are words too: "1 SET 25" is a meal with its price. */
const PLAIN_MONTH = new Set(['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'okt', 'fev', 'avr', 'dez']);
const DAY_PREFIX = /^(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?(?=\p{L}{3})|^(?:lun|mar|mer|jeu|ven|sam|dim)(?:di|anche)(?=\p{L}{3})/u;
const APOSTROPHE = "['’‘´′`]";
const YEAR = String.raw`(?:(?:19|20)\d{2}(?=\d{1,2}:\d{2}|(?!\d))|\d{2}(?=\d{2}:\d{2}|(?!\d|[.,:]\d|\s*(?:%|[ap]m)|\s?${APOSTROPHE}\s?\d{2}(?!\d)|[\s.,/-]{1,3}(?:19|20)\d{2}(?!\d))))`;
const DATE = new RegExp([
  String.raw`(?<!\p{N})\d{4}(?<year>[-/.])\d{1,2}\k<year>(?:\d{2}(?=\d{2}:\d{2})|\d{1,2}(?!\p{N}))`,
  // OCR can join the year and the time: "4/4/20127:33AM".
  String.raw`(?<!\p{N})\d{1,2}(?<day>[-/.])\d{1,2}\k<day>(?:(?:19|20)\d{2}(?=\d{1,2}:\d{2})|(?:19|20)\d{2}(?!\p{N})|\d{2}(?=\d{2}:\d{2})|\d{4}(?!\p{N})|\d{2}(?!\p{N}))`,
  // "2017. 12. 30", "30. 12. 2017", "12 / 30 / 2017"
  String.raw`(?<!\p{N}|\p{N}[.,/-])(?:19|20)\d{2}\s?(?<gap>[-/.])\s?(?:0?[1-9]|1[0-2])\s?\k<gap>\s?(?:0?[1-9]|[12]\d|3[01])(?!\p{N}|[.,/-]\p{N})`,
  String.raw`(?<!\p{N}|\p{N}[.,/-])(?:0?[1-9]|[12]\d|3[01])\s?(?<space>[-/.])\s?(?:0?[1-9]|[12]\d|3[01])\s?\k<space>\s?(?:19|20)\d{2}(?!\p{N}|[.,/-]\p{N})`,
  // "2017年12月30日", "24 二月 15"
  String.raw`(?<!\p{N})(?<y4>(?:19|20)?\d{2})\s?[年년]\s?(?<m4>\d{1,2}|[一二三四五六七八九十]{1,2})\s?[月월]\s?(?<d4>\d{1,2})\s?[日일]?(?!\p{N})`,
  String.raw`(?<!\p{N})(?<d5>\d{1,2})\s?(?<m5>[一二三四五六七八九十]{1,2}|\d{1,2})\s?月\s?(?<y5>(?:19|20)?\d{2})(?!\p{N}|\s?日)`,
  // "Date: 20180428"
  String.raw`(?<=(?:date|datum|fecha|data|tarih|\bdt)\W{0,3})(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?!\p{N})`,
  // "20180428/191204" has the time behind it.
  String.raw`(?<=^\W*)(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?=\s*[/T-]\s*(?:[01]\d|2[0-3])[0-5]\d[0-5]\d(?!\d)|\s+\d{1,2}:\d{2})`,
  // "05 May 2018", "18AVR2014", "15Aug-2016", "01APR'17", "3 de mayo de 2018"
  String.raw`(?<!\p{N}|\p{N}[.,/-])(?<d>\d{1,2})(?:st|nd|rd|th|er|\.)?(?<a>[\s\-/.,\\]{0,3})(?:(?:de|of)\s+)?(?<m>\p{L}{3,12})\.?,?(?<b>[\s\-/.,\\]{0,3})(?:(?:de|del|of)\s+)?(?:${APOSTROPHE}\s?)?(?<y>${YEAR})`,
  // "May 5, 2018", "Dec06'15", "MONMAY11.2015", "Jul-28-2015"
  // "Feb 11 13:16:47 2017"
  String.raw`(?<!\p{L})(?<m3>\p{L}{3,9})\s+(?<d3>\d{1,2})\s+\d{1,2}:\d{2}(?::\d{2})?\s+(?:[A-Z]{3,4}\s+)?(?<y3>(?:19|20)\d{2})(?!\d)`,
  String.raw`(?<!\p{L})(?<m2>\p{L}{3,20})(?<a2>[\s\-/.,\\]{0,3}|${APOSTROPHE})(?<d2>\d{2}(?=(?:19|20)\d{2}(?!\d))|\d{1,2})(?:st|nd|rd|th)?(?<b2>[\s\-/.,\\]{0,3})(?<q>\s?${APOSTROPHE}\s?)?(?<y2>${YEAR})`
].join('|'), 'giu');

/** Year, month and day of a date with the name of a month, or of "20180428". The year can have two digits. Null for all others. */
export function namedDate(text: string): { year: string; month: number; day: number } | null {
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
  if (compact) return { year: compact[1]!, month: Number(compact[2]), day: Number(compact[3]) };
  const [match] = text.matchAll(DATE);
  return match ? monthOf(match) : null;
}
/** "十二" is 12. */
const signNumber = (text: string): number => /^\d+$/.test(text) ? Number(text) : [...text].reduce((sum, sign) => sum + '一二三四五六七八九十'.indexOf(sign) + 1, 0);
function monthOf(match: RegExpMatchArray): { year: string; month: number; day: number; skip: number } | null {
  const { d, a, m, b, y, m2, a2, d2, b2, q, y2, m3, d3, y3, y4, m4, d4, y5, m5, d5 } = match.groups!;
  if (m4 ?? m5) {
    const month = signNumber((m4 ?? m5)!), day = Number(d4 ?? d5);
    return month > 0 && month < 13 && day > 0 && day < 32 ? { year: (y4 ?? y5)!, month, day, skip: 0 } : null;
  }
  const word = LETTERS(m ?? m2 ?? m3 ?? '');
  if (!word) return null;
  const skip = m2 && !MONTHS.has(word) ? DAY_PREFIX.exec(word)?.[0].length ?? 0 : 0;
  const name = word.slice(skip), month = MONTHS.get(name), day = Number(d ?? d2 ?? d3);
  if (!month || day < 1 || day > 31) return null;
  if ((y ?? y2 ?? y3)!.length === 2) {
    if (m ? !PLAIN_MONTH.has(name) && name.length < 4 && !/[-/.]/.test(a! + b!) : !q && !/,/.test(b2!) && !(/[-/.]/.test(a2!) && a2 === b2) && !/^\s+\d{1,2}:\d{2}/.test(match.input!.slice(match.index! + match[0].length))) return null;
  }
  return { year: (y ?? y2 ?? y3)!, month, day, skip };
}

export const withoutCurrency = (text: string): string => text.replace(new RegExp(SYMBOL, 'gu'), ' ').replace(/\b[A-Z]{3}\b/g, word => CURRENCIES.has(word) ? ' ' : word);
/** True if the text has a word. A currency such as "USD" is not a word. */
export const hasWords = (text: string): boolean => /\p{L}{2,}/u.test(withoutCurrency(text));

const ONLY_SYMBOL = new RegExp(`^(?:${SYMBOL})$`, 'u');
const USUAL_CODES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'CHF', 'INR', 'JPY', 'CNY', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'ZAR', 'SGD', 'HKD', 'MXN', 'BRL', 'AED', 'SAR', 'ILS', 'TRY', 'THB', 'MYR', 'PHP', 'IDR', 'KRW', 'NGN', 'KES'];
/** True for a common currency that stands alone, such as "$" or "USD". */
export const isCurrency = (text: string | undefined): boolean => ONLY_SYMBOL.test(text?.trim() ?? '');
/** A percent sign or a currency in its own segment belongs to the number next to it. */
export function joinMarks(line: Line, index: number, lines: readonly Line[]): Line {
  if (!line.segments.some(({ text }) => /^%/.test(text) || isCurrency(text))) return line;
  // "Terms | Currency" above "Net 15 | EUR": the currency is the value of its own header.
  const alone = (cell: Line['segments'][number]): boolean => index > 0 && cellsAt(lines as Line[], index - 1, cell, line.page).some(text => CURRENCY_HEADER.test(text));
  const segments: Line['segments'] = [];
  let waiting: Line['segments'][number] | null = null;
  for (const [at, segment] of line.segments.entries()) {
    const before = segments.at(-1);
    if (!waiting && isCurrency(segment.text) && alone(segment)) { segments.push(segment); continue; }
    if (waiting) { segments.push({ ...segment, text: `${waiting.text.trim()} ${segment.text}`, x0: Math.min(waiting.x0, segment.x0) }); waiting = null; }
    else if (isCurrency(segment.text) && /^\s*[-−–(]?\s*\d/.test(line.segments[at + 1]?.text ?? '') && !datesIn(line.segments[at + 1]!.text).length) waiting = segment;
    else if (before && (/^%/.test(segment.text) || isCurrency(segment.text)) && /\d\s*$/.test(before.text) && amountsIn(before.text).length) segments[segments.length - 1] = { ...before, text: `${before.text} ${segment.text}`, x1: segment.x1 };
    else segments.push(segment);
  }
  return { ...line, segments };
}

const TENDER = COMPILED.money.find(([concept]) => concept === 'tendered')![1];
/** Words that can turn an amount around. A credit card does not. */
const CREDIT = /\b(?:cr|credit(?:s|ed|or)?(?!\s*(?:cards?|terms?|sales?|purchases?)\b)|refund\w*|revers\w*|void\w*|cancel\w*|overpa\w*|minus|negative)\b/i;
export const creditWord = (text: string): string | null => CREDIT.exec(text)?.[0] ?? null;
/** Words around the label of a total that do not change what the amount is. "Page", "to date" and "plus" are not here. */
const HARMLESS = /\b(?:(?:eat|dine)[\s-]?in|take[\s-]?(?:out|away)|carry[\s-]?out|to[\s-]?(?:go|stay)|for\s*\d+\s*items?|drive[\s-]?thr(?:u|ough)|for\s+here|check|grand|invoiced?|orders?|quot(?:e|ed|ation)|receipt|bill(?:ed)?|estimated?|proposal|document|purchase|project|products?|final|new|overall|gross|nett?(?=\s+total)|current|combined|full|charges?|charged|sales?|price|cost|value|amounts?|amt|sum|total|the|this|these|your|our|you|we|is|are|of|for|in|to|and|on|by|at|all|please|pay|payable|due|owing|owed|outstanding|now|today|immediately|upon|items?|pieces|incl\w*|with|after\s+round\w*|tax(?:es)?|vat|gst|hst|mwst|dollars?|currency|rounded|thank|thanks|only)\b/giu;
/** Words that make another amount out of a tax, a discount or another amount, such as "Tax exempt". "Tax 3.60 on 45.00" is a tax, so fewer words count behind the amount. */
const OTHER_BEHIND = String.raw`exempt\w*|basis|base|free|not|exclud\w*|deduct\w*|relief|adjust\w*|withh\w*|rebates?|savings?|reclaim\w*|recover\w*|taxable|purchases`;
const OTHER = new RegExp(String.raw`\b(?:${OTHER_BEHIND}|rate|weight|before|after|excl|without|non|pre|net|on|eligible|available|if|subject|appli\w*)\b`, 'i');
const BEHIND = new RegExp(String.raw`\b(?:${OTHER_BEHIND})\b`, 'i');
export const otherAmount = (text: string, behind = false): string | null => (behind ? BEHIND : OTHER).exec(text.replace(/\brate\b[\s:]*[\d.,]+\s*%/gi, ' '))?.[0] ?? null;
/** A short cell beside, above or below a total that changes what it is: "YTD", "per month", "in thousands" or "excl. VAT". */
const QUALIFIER = /^\W*(?:estimated\s+)?(?:[+]|\b(?:[ymq]td|per\s+\d+|carried|brought|continued|page\s+total|sub-?\s?total|net|deposit|(?:year\s+)?to\s+date|(?:this|for|per|each|every|a)\s+(?:the\s+|this\s+)?(?:page|section|month|year|week|day|night|hour|unit|item|person|period|quarter|option)|month(?:ly)?|week(?:ly)?|annual(?:ly)?|yearly|quarterly|daily|hourly|previous|prior|last|next|contract(?:ed)?|deferred|running|cumulative|partial|minimum|maximum|past\s+due|overdue|unpaid|option(?:al)?|section|taxable|non[\s-]?taxable|ex|exc|excl\w*|before|after|without|not(?!\s+an?\s+(?:tax\s+)?(?:invoice|receipt))|plus|less|minus|(?:tax|vat|gst|shipping)\s+(?:extra|excl\w*|not)|(?:in\s+)?(?:[a-z]{3}\s+)?(?:thousands?|millions?|billions?|hundreds?|cents|dozens?|000s?)|refund\w*|credit(?!\s*(?:cards?|purchase|sale|terms?)\b)\w*|void\w*|cancel\w*)(?![\p{L}\d]))/iu;
export function qualifier(text: string): string | null {
  // A cell with its own amount or a longer sentence is about something else.
  if (text.trim().split(/\s+/).length > 5 || amountsIn(text).some(amount => amount.money && !/^\W*[+]/.test(text))) return null;
  return QUALIFIER.exec(text.replace(/\bnet\s+\d+(?:\s+days?)?\b/gi, ' '))?.[0].trim() ?? null; // "Net 30" is a payment term
}
/** "PAID", "DELIVERY" and "Pickup" above "Date:" can be the state or the type of the order. This is so only if the document has one date, and nothing about the payment or the delivery is near. */
const ORDER_TYPE = /^\W*(?:paid|delivery|pick-?\s?up|payment)\W*$/i;
const EVENT_DETAIL = /\b(?:method|amount|ref\w*|cards?|visa|master\s?card|amex|che(?:ck|que)|cash|bank|transfer\w*|driver|address|carrier|track\w*|route|slot|window|sched\w*|deliver\w*|ship\w*|pick\w*|receiv\w*|location|instructions?|contact|due|terms)\b/i;
function isOrderType(lines: Line[], index: number, cell: string): boolean {
  if (!ORDER_TYPE.test(cell)) return false;
  const near = lines.slice(Math.max(0, index - 2), index + 3).filter(line => line.page === lines[index]!.page).flatMap(line => line.segments).filter(({ text }) => !ORDER_TYPE.test(text) && !amountsIn(text).some(amount => amount.money));
  if (near.some(({ text }) => EVENT_DETAIL.test(text))) return false;
  let dates = 0;
  for (const line of lines) for (const { text } of line.segments) { dates += datesIn(text).filter(item => possibleDate(item.text)).length; if (dates > 1) return false; }
  return dates === 1;
}
/** A short cell beside or above a date label that makes it another date, such as "Printed:" or "Coverage starts". */
const DATE_CELL = /^\W*(?:(?:re)?print(?:ed)?|effective|due|(?:\w+\s+)?(?:starts?|started|begins?|ends?|ended)|expir\w+|valid\s+(?:from|until)|paid(?:\s+in\s+full)?|deliver(?:y|ed)|ship(?:ping|ped|ment)|pick-?\s?up|check-?\s?(?:in|out)|dob|birth|renew\w*|tax\s+point|fulfilled|install\w*|(?:last\s+)?payment(?:\s+received)?|(?:work\s+)?completed|return(?:\s+by)?|scheduled|requested|order(?:ed|\s+placed)|date\s+of\s+service|(?:service|invoice|billing)\s+period|previous|next|last|prior|revised|updated|received|(?:final\s+(?:installment|payment)|(?:first|second|third|initial|early|minimum|partial|down|past)(?:\s+(?:installments?|payments?))?)|installments?|deposit|discount|signature|signed(?:\s+by)?|(?:accepted|approved|authori[sz]ed)(?:\W+\p{L}+){0,2}|contract|lease|agreement|policy|membership|permit|loan|warranty|event|booking|reservation|subscription|licen[cs]e|project|trip|flight|exam|incident|accident|loss|claim|hire|application|registration)\W*$/iu;

/** The words behind an amount, without the label of the next amount. "Paid" and "Visa" behind a total are harmless. */
export function wordsBehind(text: string): string {
  const next = amountsIn(text)[0];
  const words = next ? text.slice(0, next.start) : text;
  const label = next ? labelIn(words, 'money') : null;
  return (label ? words.slice(0, label.start) : words).replace(TENDER, ' ').replace(/\bpaid(?:\s+in\s+full)?\b/gi, ' ');
}
/** The first word that is not a currency or a harmless word. A total next to it goes to review. */
export function unknownWord(text: string): string | null {
  let rest = withoutCurrency(letterO(text));
  for (const date of datesIn(rest).reverse()) rest = `${rest.slice(0, date.start)} ${rest.slice(date.end)}`;
  for (const [concept, pattern] of COMPILED.money) if (['total', 'due', 'tax-included'].includes(concept)) rest = rest.replace(pattern, ' ');
  // "Net 30" is a payment term, and "06:43 PM" is the time of a sale.
  rest = rest.replace(/\bnet\s+\d+(?:\s+days?)?\b/gi, ' ').replace(/\b\d{1,2}[:.]\d{2}(?:[:.]\d{2})?\s*[ap](?:\.?m)?\b\.?/gi, ' ');
  // "45.00 + tax" and "45.00 + 10%" are not the complete total.
  return (/[+](?:\s*[\d.,]+\s*%?)?(?:\s*\p{L}+)?/u.exec(text) ?? /\p{L}+/u.exec(rest.replace(HARMLESS, ' ')))?.[0] ?? null;
}

const ANY_SYMBOL = new RegExp(`(?<!\\p{L})(?:${SYMBOL})`, 'gu');
const CURRENCY_NAME = /\b(?:(?:us|u\.s\.|american|canadian|australian|new\s+zealand|hong\s+kong|singapore|taiwan)\s+dollars?|euros?|(?:british\s+)?pounds?(?:\s+sterling)?|(?:swiss\s+)?francs?|(?:japanese\s+)?yen|yuan|renminbi|(?:indian\s+)?rupees?|(?:mexican\s+)?pesos?|kron(?:a|e|er|or)|korun[ay]|zloty|reais|rand|won|baht|(?:turkish\s+)?lira|(?:peruvian\s+)?soles|(?:uae\s+)?dirhams?|riyals?|rials?|dinars?|ringgit|shekels?|forint|hryvnia|naira|rupiah|tenge|cedis?|shillings?|rubles?|roubles?)\b/i;
const NAMED: [RegExp, string][] = [
  [/^(?:us|u\.s\.|american)\s/, 'USD'], [/^canadian/, 'CAD'], [/^australian/, 'AUD'], [/^new\s+zealand/, 'NZD'], [/^hong/, 'HKD'], [/^singapore/, 'SGD'], [/^taiwan/, 'TWD'], [/^euro/, 'EUR'], [/^british|sterling$/, 'GBP'],
  [/^swiss/, 'CHF'], [/yen$/, 'JPY'], [/^(?:yuan|renminbi)$/, 'CNY'], [/^indian/, 'INR'], [/^mexican/, 'MXN'], [/^zloty$/, 'PLN'], [/^reais$/, 'BRL'], [/^rand$/, 'ZAR'], [/^won$/, 'KRW'], [/^baht$/, 'THB'],
  [/^turkish/, 'TRY'], [/soles$/, 'PEN'], [/^uae/, 'AED'], [/^ringgit$/, 'MYR'], [/^shekel/, 'ILS'], [/^forint$/, 'HUF'], [/^hryvnia$/, 'UAH'], [/^naira$/, 'NGN'], [/^rupiah$/, 'IDR'], [/^tenge$/, 'KZT']
];
/** "Euro" is EUR. "Pesos" stays as it is, because several countries have them. */
const codeOfName = (name: string): string => NAMED.find(([pattern]) => pattern.test(name.toLowerCase()))?.[1] ?? name.toUpperCase();
const CURRENCY_HEADER = /^\W*(?:currency|curr?|ccy)(?:\s+code)?\W*$/i;
/** OCR can lose the space in "All amounts". */
const AMOUNT_WORD = String.raw`\b(?:all|the)?(?:amounts?|payable|payments?|prices?|priced|totals?|invoiced|billed|quoted|charged|values?|figures|currency)\b`;

/** Every currency that a line declares, such as "Currency: eur (Euro)", "Prices in CHF" or "Total (EUR) 45.00". */
export function declaredCurrencies(lines: Line[], index: number): string[] {
  const line = lines[index]!, next = lines[index + 1], known = declared.get(line);
  if (known && known.next === next && known.whole === whole) return known.found;
  const found = findCurrencies(lines, index);
  declared.set(line, { next, whole, found });
  return found;
}
/** The currencies of a line depend on the line below it only. A document is checked many times, and most of its lines stay the same. */
const declared = new WeakMap<Line, { next: Line | undefined; whole: boolean; found: string[] }>();
function findCurrencies(lines: Line[], index: number): string[] {
  const found = new Set<string>();
  const line = lines[index]!;
  const { text, segments } = line;
  const labeled = labelIn(text, 'money') !== null;
  for (const [at, { text: cell }] of segments.entries()) {
    if (cell.replace(/[\d.,]+/g, ' ').trim().split(/\s+/).length > 5) continue;
    // OCR reads a spot as "¢" or "¥". On a scan, a sign without an amount beside it or below it is no currency.
    if (line.fromImage && /^\W*\p{Sc}\W*$/u.test(cell)) {
      const below = (lines[index + 1]?.segments ?? []).filter(item => item.x0 < segments[at]!.x1 && item.x1 > segments[at]!.x0);
      if (![segments[at - 1], segments[at + 1], ...below].some(item => /^\W*\d[\d.,\s]*\W*$/.test(item?.text ?? ''))) continue;
    }
    // "EUR", "Total (EUR)" or "Amount EUR" as a header or a label. "CAD drawings" is not one.
    const header = (isCurrency(cell) && cell.trim() !== 'RM') || labelIn(cell, 'money') || new RegExp(AMOUNT_WORD, 'i').test(cell) || (!/\d/.test(cell) && ['amount', 'price'].includes(labelIn(cell, 'cell')?.concept ?? ''));
    if (header) for (const [symbol] of cell.matchAll(ANY_SYMBOL)) found.add(symbol);
    for (const [, symbol] of cell.matchAll(new RegExp(`\\(\\s*(${SYMBOL})\\s*\\)`, 'gu'))) found.add(symbol!);
    // Codes such as PEN are words too, so they count only in brackets, alone, or at the number of a labeled amount.
    if (labeled) for (const [, code] of cell.matchAll(/(?:^|(?<=[\s(\d]))([A-Z]{3})(?=[\s)]*$|\)|\s*[-−–(]?\s*\d)/gu)) if (code !== 'ALL' && CURRENCIES.has(code!) && (/^\W*[A-Z]{3}\W*$/.test(cell) || /[\d(]/.test(cell))) found.add(code!);
  }
  /** Adds the code or the name at the start of the text. */
  const code = (rest: string, after: boolean): boolean => {
    const match = /^\W*([a-z]{3})\b/i.exec(rest);
    if (!match) return false;
    const [word, upper] = [match[1]!, match[1]!.toUpperCase()];
    const words = /^[ \t]\p{L}/u.test(rest.slice(match[0].length));
    // In "Currency: All prices in EUR" the first word is not the Albanian lek, and "prices in all shops" has no currency.
    const good = CURRENCIES.has(upper) && (isCurrency(word) || (after ? isCurrency(upper) || !words || (word === upper && word !== 'ALL') : !words && (word === upper || isCurrency(upper))));
    if (good) found.add(upper);
    return good;
  };
  const known = (text: string): boolean => isCurrency(text) || CURRENCIES.has(text.trim().toUpperCase()) || CURRENCY_NAME.test(text) || ONLY_SYMBOL.test(text);
  segments.forEach((segment, at) => {
    for (const match of segment.text.matchAll(/\bcurrency\b(?:\s+code)?\s*[:=]?\s*/gi)) {
      let value = segment.text.slice(match.index + match[0].length).trim();
      if (!/[\p{L}\p{Sc}]/u.test(value)) {
        // The currency is in the next cell, or below the header "Currency".
        const next = segments[at + 1]?.text ?? '';
        // "Currency | Department" above "USD | Facilities".
        const under = cellsAt(lines, index + 1, segment, line.page)[0] ?? '';
        const header = next && ((['money', 'date', 'code', 'party', 'cell'] as const).some(kind => labelIn(next, kind)) || (!known(next) && known(under)));
        value = next && !header ? next : under;
        if (value.split(/\s+/).length > 6 || (value && !header && !next && !code(value, true) && !CURRENCY_NAME.test(value) && !ONLY_SYMBOL.test(value))) continue;
      } else if (!/[:=]\s*$/.test(match[0]) && !code(value, true) && !CURRENCY_NAME.test(value)) continue;
      // OCR reads "USD" as "usb". One usual currency has two of the three letters in their places.
      const misread = line.fromImage && /^\W*\p{L}{3}\W*$/u.test(value) && !known(value) ? USUAL_CODES.filter(item => [...item].filter((letter, place) => letter === value.replace(/\P{L}/gu, '').toUpperCase()[place]).length === 2) : [];
      // "uUsD" has one letter two times.
      const once = line.fromImage && /^\W*\p{L}{4}\W*$/u.test(value) ? value.replace(/\P{L}/gu, '').toUpperCase().replace(/(.)\1/, '$1') : '';
      if (misread.length === 1) value = misread[0]!; else if (USUAL_CODES.includes(once)) value = once;
      const name = code(value, true) ? null : CURRENCY_NAME.exec(value)?.[0];
      if (name) found.add(codeOfName(name));
      // "Currency: Peruvian soles" is a currency too, but nobody can convert it without a person.
      else if (/\p{L}/u.test(value) && ![...value.matchAll(/\p{L}+/gu)].some(([item]) => isCurrency(item) || found.has(item.toUpperCase())) && !ONLY_SYMBOL.test(value)) found.add(/^\W*dollars?\b/i.test(value) ? '$' : value.slice(0, 30).toUpperCase());
    }
  });
  for (const match of text.matchAll(/\b(?:in|as)\s*:?\s+/gi)) if (new RegExp(AMOUNT_WORD, 'i').test(text.slice(0, match.index))) {
    const rest = text.slice(match.index + match[0].length);
    const name = CURRENCY_NAME.exec(rest);
    if (!code(rest, false) && name && name.index < 12) found.add(codeOfName(name[0]));
  }
  // "Prices in USD / EUR" and "Currency: US dollars or euros" declare two.
  const from = found.size ? text.search(/\bcurrency\b|\b(?:in|as)\b/i) : -1;
  const rest = from < 0 ? '' : text.slice(from);
  if (rest && rest.split(/\s+/).length <= 9) {
    for (const [symbol] of rest.matchAll(ANY_SYMBOL)) found.add(symbol);
    for (const [item] of rest.matchAll(new RegExp(CURRENCY_NAME.source, 'gi'))) found.add(codeOfName(item));
  }
  return [...found].map(item => item.toUpperCase());
}

export interface Printed { start: number; end: number; text: string }
export interface Amount extends Printed { number: string; negative: boolean; symbol: string | null; /** It has cents or a currency, so it is money and not a count. */ money: boolean }

export function datesIn(text: string): Printed[] {
  // A date has three digits or more.
  if (text.length < 5 || text.replace(/\D+/g, '').length < 3) return [];
  const found: Printed[] = [];
  DATE.lastIndex = 0;
  for (let match = DATE.exec(text); match; match = DATE.exec(text)) {
    const { m, m2, m3, m4, m5 } = match.groups!, named = m ?? m2 ?? m3 ?? m4 ?? m5 ? monthOf(match) : undefined;
    // After "12 Marble 10", the search goes on behind the first number.
    if (named === null) { DATE.lastIndex = match.index + (/^\d+|^\p{L}+/u.exec(match[0])?.[0].length ?? 1); continue; }
    const start = match.index + (named?.skip ?? 0);
    found.push({ start, end: match.index + match[0].length, text: text.slice(start, match.index + match[0].length) });
  }
  return found;
}

/** "2017. 12. 30" as "2017.12.30". */
export const joinedDate = (text: string): string => text.replace(/\s?([-/.])\s?/g, '$1');

/** False for "41-52-24", "2019-37-08" and "91.1.15", which no order of day, month and year can explain. */
export function possibleDate(spaced: string): boolean {
  const text = joinedDate(spaced);
  const [, month, day] = (/^\d{4}\D(\d{1,2})\D(\d{1,2})$/.exec(text) ?? []).map(Number);
  if (month !== undefined && day !== undefined) return month > 0 && month <= 12 && day > 0 && day <= 31;
  const [, a, b] = (/^(\d{1,2})\D(\d{1,2})\D\d+$/.exec(text) ?? []).map(Number);
  return a === undefined || b === undefined || (a > 0 && b > 0 && Math.min(a, b) <= 12 && Math.max(a, b) <= 31);
}

const WHOLE = /^[1-9]\d{0,2}(?:[.,]\d{3})+$/;
/** True while the amounts of a document without cents are read. */
let whole = false;
/** True while a document from India or a neighbor is read. There, "3,60,265.79" is 360265.79. */
let lakhs = false;
const INDIAN = /₹|৳|\b(?:INR|PKR|BDT|NPR|LKR|GSTIN|CGST|SGST|IGST|lakhs?|lacs?|crores?|rupees?|paise|taka)\b|\bRs\b/i;
export const readsWhole = (): boolean => whole;
/**
 * Runs the checks of one document. "45.000" is an amount in a document that prints no cents, and a
 * count or an unclear number in all others. The checks run in one go, so the setting holds for all of them.
 */
export function readAmounts<T>(lines: Line[], run: () => T): T {
  return remembering(() => {
    const before = [whole, lakhs] as const;
    whole = wholeAmounts(lines) !== null;
    lakhs = lines.some(({ text }) => INDIAN.test(text));
    try { return run(); } finally { [whole, lakhs] = before; }
  });
}

export function amountsIn(text: string): readonly Amount[] {
  const read = whole ? memory?.whole : memory?.amounts;
  const known = read?.get(text);
  if (known) return known;
  const found = findAmounts(text);
  read?.set(text, found);
  return found;
}
function findAmounts(text: string): Amount[] {
  const dates = datesIn(text);
  return [...text.matchAll(AMOUNT)].filter(match => !dates.some(date => match.index < date.end && match.index + match[0].length > date.start)).map(match => {
    const { open, close, minus, minus2, symbol, after } = match.groups!;
    const number = match.groups!.number!.replace(/(?<=[.,]) /, '');
    const lead = match[0].length - match[0].trimStart().length;
    const sign = Boolean(minus ?? minus2) || (Boolean(open) && close === ')') || close === '-';
    return {
      start: match.index + lead, end: match.index + match[0].length, text: match[0].trim(), number, negative: sign,
      symbol: symbol ?? after ?? null, money: Boolean(symbol ?? after) || /[.,]\d{2}$/.test(number) || (whole && WHOLE.test(number))
    };
  });
}

/** Dinars and the rial of Oman have three decimals, and the countries that use them print a point in front of them. */
const THREE_PLACES = /^(?:KWD|BHD|OMR|JOD|[KBJ]D|R\.?O\.?)$/i;
const POINT = /^\d+\.\d{1,2}$|,\d{3}\.\d|^\d+\.\d{4,}$/, COMMA = /^\d+,\d{1,2}$|\.\d{3},\d|^\d+,\d{4,}$/;

/** The decimal mark that the amounts of a document use, or null if nothing shows it. */
export function decimalMark(lines: Line[]): '.' | ',' | 'mixed' | null {
  let point = false, comma = false;
  for (const line of lines) for (const { text } of line.segments) for (const { number, money, symbol } of amountsIn(text)) {
    if (!money) continue;
    if (POINT.test(number) || (symbol && THREE_PLACES.test(symbol) && /^\d+\.\d{3}$/.test(number))) point = true;
    if (COMMA.test(number)) comma = true;
  }
  return point && comma ? 'mixed' : point ? '.' : comma ? ',' : wholeAmounts(lines);
}

/** Currencies with three decimals, so "1.250" can be one and a quarter. */
const THREE_DECIMALS = /\b(?:KWD|BHD|OMR|JOD|TND|LYD|IQD|[Dd]inars?|DINARS?|fils|baisa|millimes?)\b|\d\s?(?:K\.?D|B\.?D|J\.?D|D\.?T)\b|\b(?:K\.?D|B\.?D|J\.?D|D\.?T|R\.?[Oo])\.?\s?\d{1,3}[.,]\d{3}(?!\d)/;
/** Weights and volumes have three decimals too. */
const MEASURED = /(?<!\p{L})(?:kgs?|kilo\w*|weight|gewicht|poids|peso|lit(?:er|re)s?|lbs?|tons?|tonnes?|[mc]m|m[²³23])(?!\p{L})/iu;
/** Currencies that print no cents. */
const NO_CENTS = /^(?:Ft|R[Pp]\.?|IDR|VND|KRW|JPY|[đ₫₩円원元])$/;
/** "4.00 items" and "2.00 x" are counts. */
const COUNTED = /^\s*(?:x\s*)?(?:items?|pcs|pieces|qty|x)(?!\p{L})|^\s*\p{L}{2}/iu;
/**
 * The decimal mark of a document that prints its amounts in groups of three digits and never prints cents, such as
 * "45.000" in rupiah. Null for all others. A reader can mix up the two marks, so "45.000" and "45,000" can be on one receipt.
 */
export function wholeAmounts(lines: Line[]): '.' | ',' | null {
  const found = new Set<string>();
  const clear = new Set<string>();
  const rates = new Set<string>();
  let [points, commas, rounded, large, measured, currency, foreign] = [0, 0, 0, false, false, false, false];
  for (const line of lines) for (const { text } of line.segments) {
    if (THREE_DECIMALS.test(text)) return null;
    measured ||= MEASURED.test(text);
    for (const { number, symbol, start, end } of amountsIn(text)) {
      // "USD @21.080000" is a rate, and its mark is not the mark of the groups.
      if (/^\d+[.,]\d{4,}$/.test(number) && /@\s*$/.test(text.slice(0, start))) { rates.add(number.replace(/\d/g, '')); continue; }
      // "( 27.17 EUR)" below "8.150 Ft" is the same amount in a currency with cents.
      if (/[.,]\d{2}$/.test(number) && symbol && !NO_CENTS.test(symbol)) { foreign = true; continue; }
      if (/[.,](?:\d{1,2}|\d{4,})$|^0[.,]/.test(number)) { if (!symbol && (/^0[.,]00?$/.test(number) || (/^\d{1,3}[.,]00?$/.test(number) && (COUNTED.test(text.slice(end)) || /(?:qty|quantity)\W*$/i.test(text.slice(0, start)))))) continue; return null; }
      if (!WHOLE.test(number)) continue;
      if (number.includes('.')) points++;
      if (number.includes(',')) commas++;
      if (symbol && NO_CENTS.test(symbol)) currency = true;
      // "1.000" and "2.000" can be quantities.
      if (/^\d{2}|[.,].*[.,]/.test(number)) large = true;
      if (/^\d{2}|[1-9]0?0?$/.test(number)) clear.add(number.replace(/\d/g, '')[0]!);
      const digits = number.replace(/\D/g, '');
      if (!found.has(digits) && digits.endsWith('00')) rounded++;
      found.add(digits);
    }
  }
  const count = points + commas;
  if ((points && rates.has('.')) || (commas && rates.has(',')) || (foreign && !currency)) return null;
  if ((!large && !currency) || measured || count < 2) return null;
  if (points && commas ? count < 3 || clear.size < 2 : points && !currency && rounded * 3 < found.size) return null;
  return points > commas ? ',' : '.';
}

/** "8.150 Ft" is 8150, also if other amounts of the document have cents. */
export const isWhole = ({ number, symbol }: Amount): boolean => symbol !== null && NO_CENTS.test(symbol) && WHOLE.test(number);

/** The number as JavaScript writes it, or null if the marks can have two meanings. */
export function plainNumber(number: string, mark: '.' | ',' | 'mixed' | null): string | null {
  const text = number.replace(/[ '’´`\u00a0]/g, '').replace(/^(?=[.,])/, '0'); // ".05"
  if (/^\d+$/.test(text)) return text;
  if (whole && WHOLE.test(text)) return text.replace(/[.,]/g, '');
  if (lakhs && /^\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d+)?$/.test(text)) return text.replace(/,/g, '');
  const own = POINT.test(text) ? '.' : COMMA.test(text) ? ',' : mark;
  if (own !== '.' && own !== ',') return null;
  if (mark && mark !== 'mixed' && own !== mark) return null;
  const shape = own === '.' ? /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/ : /^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?$/;
  if (!shape.test(text)) return null;
  return own === '.' ? text.replace(/,/g, '') : text.replace(/\./g, '').replace(',', '.');
}

/** Words that a date label can have. "Next invoice date", "Print date" and "Deposit due" are other dates. */
const WEEKDAY = 'mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?'
  + '|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo'
  + '|luned[iì]|marted[iì]|mercoled[iì]|gioved[iì]|venerd[iì]|sabato|domenica|maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag|isnin|selasa|rabu|khamis|jumaat|sabtu|ahad';
const ISSUE_WORDS = `inv|vat|gst|hst|proforma|final|page|date|dated|datum|fecha|de|la|le|du|der|del|vom|van|dal|factura|fatura|fattura|recibo|ricevuta|re[çc]u|ticket|cupom|vente|venta|venda|vendita|verkauf|opera[çc][aã]o|operaci[oó]n|e[mn]i[s5]{1,2}(?:[aãâáà][o0]|[oó]n|one)|e[mn]itid[oa]|ausgestellt|[ée]mise?|hora|heure|uhr|uhrzeit|zeit|ora|jam|masa|waktu|tijd|kelt|dnia|tanggal|tgl|tarikh|taggal|facturation|rechnung|rechnungsdatum|of|on|the|this|our|your|is|and|time|issued?|issue|invoiced?|bill(?:ed|ing)?|quot(?:e|ed|ation)|estimated?|proposal|receipt|transaction|trans|purchase|sales?|commercial|document|doc|credit|note|memo|statement|tax|prepared|created|no|number|utc|gmt|[ecmp][sd]t|local|supply|pro|forma|${WEEKDAY}`;
const DUE_WORDS = `due|date|by|on|before|until|payments?|pay|payable|please|kindly|invoice|bill|total|amount|balance|net|in|full|is|are|the|this|your|no|later|than|or|latest|must|be|terms?|upon|receipt|days?|${WEEKDAY}`;
const VALID_WORDS = `valid|until|through|till|to|thru|by|on|date|expir\\w+|good|quot(?:e|ation)|estimate|offer|ends?|proposal|prices?|pricing|is|are|this|the|our|your|for|days?|${WEEKDAY}`;
const DATE_WORDS: Record<string, RegExp> = Object.fromEntries(([['issue', ISSUE_WORDS], ['date', ISSUE_WORDS], ['due', DUE_WORDS], ['valid', VALID_WORDS]] as const).map(([concept, words]) => [concept, new RegExp(`(?<!\\p{L})(?:${words})(?!\\p{L})`, 'giu')]));
/** The person or the device of a sale, which a receipt prints in front of its date. */
const STAFF = /\b(?:cashier|served\s?by|server|clerk|operator|user|staff|waiter|host)\s*:\s*[\p{L}\d._-]+(?:\s\p{Lu}\.?)?(?=\s|$)/giu;
/** "(YYYY-MM-DD)" says how the date is written, not which date it is. */
const FORMAT_HINT = /[([]?\b(?:y{2,4}|m{1,3}|d{1,2})(?:[-/. ](?:y{2,4}|m{1,3}|d{1,2})){1,2}\b[)\]]?/gi;
/** The concept of a date label, or `another` if the label has a word that makes it a different date. */
export function dateLabel(text: string, label: Label): string {
  const known = DATE_WORDS[label.concept];
  if (!known) return label.concept;
  text = letterO(text);
  // In "Cashier: VICKY P Date: 04/03/2017" the name belongs to the cashier.
  text = text.slice(0, label.start).replace(STAFF, staff => ' '.repeat(staff.length)) + text.slice(label.start);
  // The words in front of the label, back to the last mark. "Invoice no. A-1 Date" is the date of the invoice, and "Check #12 date" is not.
  const lead = /[^,;:|()]*$/.exec(text.slice(0, label.start))![0].split(/\s{2,}/).at(-1)!.trim().split(/\s+/).filter(word => !/\d/.test(word)).slice(-3).join(' ');
  return /\p{L}{2,}/u.test(`${lead} ${text.slice(label.end)}`.replace(FORMAT_HINT, ' ').replace(known, ' ')) ? 'another' : label.concept;
}
/** Words of other dates in the cell beside or above a date. A name can stand there too, so only these words count. */
const OTHER_DATE = /\b(?:print\w*|report\w*|run|start\w*|begin\w*|end\w*|effective|receiv\w*|requir\w*|renew\w*|install\w*|clos\w*|open\w*|updat\w*|modif\w*|scan\w*|fax\w*|sent|return\w*|check\s?-?(?:in|out)|arriv\w*|depart\w*|travel\w*|visit\w*|read|signed|approv\w*|revis\w*|last|next|previous|prior|until|since|paid|payment|orders?|ordered|service|deposit|pick-?\s?up|tax\s+point|re-?print\w*|fulfil\w*|complet\w*|schedul\w*|request\w*|deliver\w*|ship\w*)\b/i;
/** "REG CASHIER 09-16-2015" and "Served by: Anna 2/4/2017" are the date of a sale. */
const SALE = /\b(?:cashier|served\s?by|server|clerk|operator|register|reg|pos|till|slip|rcpt|receipt|invoice|rechnung|bill|memo|trans(?:action)?)(?!\p{L})/iu;
const LAST_WEEKDAY = new RegExp(`(?<!\\p{L})(?:${WEEKDAY})[^\\p{L}\\d]*$`, 'iu');
/** The day of the week in front of a date belongs to it. Behind a time, as in "19:13 Thursday", the words are not only the day. */
export const withoutWeekday = (text: string): string => { const rest = text.replace(LAST_WEEKDAY, ''); return /\d/.test(rest) ? text : rest; };
/** True for "Printed:" or "Start" directly in front of a date that has no label, or in the cell `beside` it. */
/** Words of a date that is not the date of the sale: when something ends, when it is delivered, or when a law was made. */
const NOT_SALE = /(?<!\p{L})(?:exp?i?r\w*|exp|valid\w*|due|venc\w*|valab\w*|g[uü]ltig\w*|ablauf|fecha\s+l[ií]mite|best\s+before|use\s+by|birth\w*|dob|born|appoint\w*|meeting|event|session|concert|flight|reserv\w*|book(?:ed|ing)|deliver\w*|ship\w*|dispatch\w*|schedul\w*|request\w*|requir\w*|renew\w*|install\w*|warrant\w*|guarant\w*|member\w*|since|until|through|thru|till|before|by|ends?|ending|offers?|promo\w*|return\w*|effective|next|last|previous|prior|period|report|updat\w*|revis\w*|version|law|act|decreto|lei|licen[cs]\w*|certif\w*|program\w*|regist\w*|mfg|manufact\w*|arriv\w*|depart\w*|travel\w*|signed|approv\w*|started|win\w*|draw\w*|survey|starts?|partir|desde|disp\w*|availab\w*|hasta|jusqu\w*|at[eé]|fino|dal|ab|bis|tot|hingga|sehingga)(?!\p{Ll})/iu;
/** What happens at the sale, so that its day is the day of the receipt if the receipt shows no other day. */
const SAME_DAY = /(?<!\p{L})(?:(?:re)?print\w*|start\w*|open\w*|clos\w*|creat\w*|settle\w*|suspend\w*|paid|pag[o0]|payment|entry|entrada|exit|sa[ií]da|orders?|ordered|drderdate|service|visit\w*|check\s?-?(?:in|out)|complet\w*|receiv\w*|in|out|time)(?!\p{Ll})/iu;
export const notSale = (text: string): boolean => NOT_SALE.test(text);
export const sameDay = (text: string): boolean => SAME_DAY.test(text);
export const strangeDate = (text: string, beside: string[] = []): boolean => {
  // "Print time: Monday, 11 December" has its own word in front of the day of the week.
  const before = text.replace(LAST_WEEKDAY, ' ');
  return (/\p{L}{2,}/u.test(/[^.,;:|()\d]*$/.exec(before.replace(/[\s:.,#–-]+$/, ''))![0].replace(DATE_WORDS.issue!, ' ')) && !(SALE.test(before) && !OTHER_DATE.test(before.replace(/\border(?=\b)/gi, ' ')))) || beside.some(cell => OTHER_DATE.test(cell) && !/\d/.test(cell) && cell.trim().split(/\s+/).length <= 2);
};

/** Words in front of "Invoice # 1001" that make it the number of another invoice. */
const REFERENCE = /\b(?:orig|prev|re|regarding|per|replac\w*|supersed\w*|cancel\w*|correct\w*|amend\w*|adjust\w*|revers\w*|refund\w*|void\w*|credit\w*|appl(?:y|ies|ied)|relat\w*|refer\w*|original|previous|prior|last|next|old|parent|master|see|(?:payment|paid|pays)\s+(?:for|against|on|to))(?:\s+(?:of|to|for|by|on|against|with|from))?[\s.:–-]*(?:(?:the|your|our|tax|sales|commercial|proforma)\s+)*$/i;
/** One word, or "reissue of", that makes "Invoice #" the number of another document. */
const LEADS = /^\W*(?:ref|link(?:ed)?|vendor(?:['’]?s)?|supplier(?:['’]?s)?|seller(?:['’]?s)?|manufacturer(?:['’]?s)?|re-?issued?(?:\s+(?:of|from|for))?|associated|source|base|main|disputed|short-?paid|open|unpaid|paid|matching|duplicate\s+of|copy\s+of|return(?:ed)?|deposit|advance|import|purchase|freight|carrier|third\s+party|3rd\s+party|sub-?contractor)\.?$/iu;
const REFERENCE_ABOVE = /^\W*(?:replac\w*|supersed\w*|cancels|corrects|correction|amends|amendment|adjusts|adjustment|reverses|reversal|refund|applies|credit|voids|see|last|next|previous|prior|related|payment\s+for|paid\s+against)(?:\s+(?:of|to|for|by|against))?\W*$/i;
/** Words that can stand in front of "Invoice #". After any other word, as in "Linked Invoice #", it is the number of another document. */
const PLAIN_LEAD = /(?<!\p{L})(?:tax|vat|gst|hst|sales?|cash|commercial|official|proforma|pro|forma|final|simplified|service|rental|our|your|this|the|e|new|current|duplicate|copy|customer|store|shop|and|date|total|no|nr|number)(?!\p{L})/giu;
const CREDIT_TITLE = /^\W*(?:(?:tax|vat|gst|sales)\s+)?credit\s*(?:note|memo(?:randum)?)\W*$/i;
const CREDIT_NUMBER = /^\W*(?:(?:tax|vat|gst|sales)\s+)?credit\s*(?:note|memo(?:randum)?)\s*(?:#|(?:no|nr|num|number|id)(?!\p{L}))/iu;
const INVOICE_LABEL = /^\W*(?:(?:tax|vat|gst|sales)\s+)?(?:inv|bill)/i, INVOICE_TITLE = /^\W*(?:(?:tax|vat|gst|sales)\s+)?invoice\W*$/i, PLAIN_NUMBER = /^\W*(?:#|(?:no|nr|number)(?!\p{L}))[\s.:#]*[\p{L}\p{N}][\p{L}\p{N}./-]*$/iu;
/** "Credit No." and "CN No." are such numbers too, below the title of a credit note. */
const SHORT_CREDIT = /^\W*(?:credit|c\/?n|cr)\s*(?:#|(?:no|nr|num|number)(?!\p{L}))/iu;
/** True for the title of an invoice or of a credit note. */
export const isInvoiceTitle = (text: string): boolean => INVOICE_TITLE.test(text) || CREDIT_TITLE.test(text);
/** True on a credit note that has its own number: "Credit Note No: CN-12", or "# CN-12" below the title. "Invoice No: 1001" is then the invoice that it corrects. */
function isCredited(lines: Line[], index: number): boolean {
  const { page } = lines[index]!;
  let title = -1, numbered = false, short = false, invoice = false;
  for (let at = Math.max(0, index - 40); at < lines.length && at <= index + 15; at++) if (lines[at]!.page === page) for (const { text } of lines[at]!.segments) {
    if (CREDIT_TITLE.test(text)) title = at;
    // Another document can start below a credit note.
    else if (title >= 0 && at > title && at < index && lines[at]!.segments.length === 1 && INVOICE_TITLE.test(text)) return false;
    if (CREDIT_NUMBER.test(text) || (title >= 0 && at - title <= 4 && /\d/.test(text) && PLAIN_NUMBER.test(text))) numbered = true;
    if (INVOICE_TITLE.test(text)) invoice = true;
    if (SHORT_CREDIT.test(text)) short = true;
  }
  return (numbered || (short && title >= 0)) && (title >= 0 || !invoice);
}
/** True if the words in front of a document label, in its cell, beside it or above it, refer to another document. */
function isReference(lines: Line[], index: number, segment: number, start: number, valueLine = index): boolean {
  const { segments, page } = lines[index]!;
  const own = segments[segment]!;
  const front = own.text.slice(0, start);
  if (INVOICE_LABEL.test(own.text.slice(start)) && isCredited(lines, index)) return true;
  // "Vendor Invoice # 77", but not "Table 5 Invoice # 77" or "Cashier: Anna  Invoice # 77".
  if (/[\p{L}\p{N}]/u.test(front)) return REFERENCE.test(front) || LEADS.test(front.split(/[\d:|,;/()]|\s{2,}/).at(-1)!.replace(PLAIN_LEAD, ' ').trim());
  const beside = segments[segment - 1]?.text ?? '';
  // "Reference | Invoice #" above "Job 12 | 1001" are the headers of two columns.
  const column = valueLine !== index && segment > 0 && cellsAt(lines, valueLine, segments[segment - 1]!, page).length > 0;
  if (!column && (REFERENCE.test(beside) || LEADS.test(beside.replace(/[\s:.]+$/, '')) || labelIn(beside, 'code')?.concept === 'original')) return true;
  const above = lines[index - 1];
  return Boolean(above?.page === page && above.segments.some(({ text, x0, x1 }) => x0 < own.x1 && x1 > own.x0 && REFERENCE_ABOVE.test(text)));
}

/** The cells of a line that stand above or below a cell. */
export const cellsAt = (lines: Line[], index: number, { x0, x1 }: { x0: number; x1: number }, page: number): string[] => lines[index]?.page === page ? lines[index]!.segments.filter(item => item.x0 < x1 && item.x1 > x0).map(item => item.text) : [];

export interface LabelAt {
  concept: string;
  /** The line and the cell of the label. */
  index: number;
  segment: number;
  /** All words that belong to the value: the cell of the label, and what stands between the label and the value. */
  text: string;
  /** The words in front of the label, and the words between the label and the value. */
  lead: string;
  rest: string;
}
/** The title of the slip that the customer sends back with the payment. OCR can put a space in a word: "PAYM ENT ADVICE". */
const SLIP = /^(?:your)?(?:payment|remittance|remit)(?:advice|slip|stub|coupon|voucher|form|section|portion)|^remittance$|(?:detach|tearoff|cut(?:here|along)|return(?:this|the)?(?:bottom|lower|slip|stub|coupon|portion|section)|(?:include|send|enclose|return)this(?:slip|stub|coupon|portion|section|part)?with)/;
export const isSlipTitle = (text: string): boolean => text.length < 120 && SLIP.test(text.toLowerCase().replace(/[^\p{L}]/gu, ''));
/** True for a line on such a slip. There "To:" stands before the vendor, and "From:" before the customer. */
export function onSlip(lines: Line[], index: number): boolean {
  for (let up = index; up >= 0 && up >= index - 12 && lines[up]!.page === lines[index]!.page; up--) if (lines[up]!.segments.some(({ text }) => isSlipTitle(text))) return true;
  return false;
}
const SENDER: Record<string, string> = { to: 'vendor', from: 'customer' };

const DISCOUNT_DATE = /\d\s*%|\bdiscounts?\b|\bsave\b|\boff\b/i;

const KINDS = ['money', 'date', 'code', 'party'] as const;
/** True for a heading such as "Bill From" with its own block below it: a name, and then its address. A name far to the right has another heading, or none. */
export function headsBlock(lines: Line[], index: number, segment: number): boolean {
  const { page, segments } = lines[index]!, { x0 } = segments[segment]!;
  const below = (step: number): string => (lines[index + step]?.page === page ? lines[index + step]!.segments.find(item => Math.abs(item.x0 - x0) < 15)?.text : undefined) ?? '';
  return /\p{L}{2}/u.test(below(1)) && !isPlace(below(1)) && !/:\s*$/.test(below(1)) && !labelIn(below(1), 'party') && [2, 3, 4].some(step => isPlace(below(step)));
}

/** "Acct 6532" or "Customer No: C-118" alone in a cell. */
const ACCOUNT_NUMBER = /^\W*(?:acct|account|cust(?:omer)?|client)\.?\s*(?:no|number|num|nbr|id)?[\s.:#]*[A-Z]{0,3}-?\d[\dA-Z-]*\W*$/i;

/** Finds the meaning of a value from the words before it, beside it, or above it. With `nameOnly`, a party label must stand directly at the value. */
export function labelAt(lines: Line[], index: number, segment: number, start: number, kind: Kind, nameOnly = false): LabelAt | null {
  const { segments, page } = lines[index]!;
  const own = segments[segment]!;
  // "Wed 16 Jul 2025": the day of the week belongs to the date.
  const before = kind === 'date' ? withoutWeekday(own.text.slice(0, start)) : own.text.slice(0, start);
  const found = (at: number, cell: number, text: string, label: Label, between: string): LabelAt => {
    let concept = label.concept;
    if (kind === 'party') { const turned = SENDER[text.slice(label.start, label.end).replace(/[^\p{L}]/gu, '').toLowerCase()]; if (turned && onSlip(lines, at)) concept = turned; }
    if (kind === 'code' && ['invoice', 'document', 'quote', 'receipt'].includes(concept) && isReference(lines, at, cell, label.start, index)) concept = 'original';
    if (kind === 'date') {
      concept = dateLabel(`${text} ${between}`, label);
      // "Printed: Date: 2026-02-03", also with "Printed:" in the cell beside or above it.
      const front = text.slice(0, label.start);
      // "Tax Point | Invoice Date" above two dates: the first header has its own date.
      const beside = lines[at]!.segments[cell - 1], ownValue = at !== index && beside !== undefined && cellsAt(lines, index, beside, page).some(item => datesIn(item).length > 0 || (/[\p{L}\p{N}]/u.test(item) && !/\d:\d\d/.test(item)));
      // "Due | 21 May 2026" on the line above has its own value.
      const over = lines[at - 1]?.page === page ? lines[at - 1]!.segments.filter(({ text, x0, x1 }, spot, all) => { const own = lines[at]!.segments[cell]!, next = all[spot + 1]; return x0 < own.x1 && x1 > own.x0 && (at !== index || !next || !/[\p{L}\p{N}]/u.test(next.text) || KINDS.some(kind => labelIn(next.text, kind))); }).map(item => item.text) : [];
      const near = /\p{L}/u.test(front) ? [front] : [ownValue ? '' : beside?.text ?? '', ...(at === index || lines[at]!.segments.length === 1 ? over : [])];
      if (['date', 'issue', 'due'].includes(concept) && near.some(item => DATE_CELL.test(item) && !isOrderType(lines, index, item))) concept = 'another';
      // "Pay by 2026-02-03 for a discount" is not the date when the invoice is due. A tax rate on the line is no discount.
      const later = segments.slice(segment + 1).map(item => item.text).join('  ').replace(/\b(?:tax|vat|gst|hst)\b[^%]{0,12}%/gi, ' ');
      // "Net due date" is the day for the full amount, also beside "1% 10 Net 30".
      if (concept === 'due' && !/^\W*net\b/i.test(text) && (DISCOUNT_DATE.test(own.text.slice(start)) || /\d\s*%|\bsave\b|\boff\b|\b(?:for|with|to|and|get|less|if)\b.*\bdiscounts?\b/i.test(later) || cellsAt(lines, index + 1, own, page).some(item => /^\W*(?:for|with|to|and|get|less|if)\b.*(?:\bdiscounts?\b|\bsave\b|\d\s*%)/i.test(item)))) concept = 'another';
    }
    return { concept, index: at, segment: cell, text: `${text}  ${between}`, lead: text.slice(0, label.start), rest: `${text.slice(label.end)}  ${between}` };
  };
  const inside = labelIn(before, kind);
  // "No. 76, Jalan Besar" is an address.
  if (inside && kind === 'code' && inside.concept === 'document' && /^\W*no\W*$/i.test(before) && /^[\p{L}\d/-]+,\s*\p{L}{2}/u.test(own.text.slice(start))) return found(index, segment, before, { ...inside, concept: 'place' }, '');
  if (inside) return found(index, segment, before, inside, '');
  // "TERMS | Invoice No" above "30 days from invoice date | 2026/600": the words beside the number are the value of another header.
  const [header, more] = kind === 'code' || kind === 'date' ? cellsAt(lines, index - 1, own, page) : [];
  const title = header && more === undefined && lines[index - 1]!.segments.length > 1 ? labelIn(header, kind) : null, headed = title !== null && !/[\p{L}\p{N}]/u.test(header!.slice(title.end));
  let skipped = before;
  for (let i = segment - 1; i >= 0; i--) {
    const { text } = segments[i]!;
    // A value of the same kind between them takes the label.
    if ((kind === 'date' && datesIn(text).length) || (kind === 'money' && amountsIn(text).some(amount => amount.money))) break;
    const label = labelIn(text, kind);
    // "Customer | Harbor Hotel | Ship Tc | Fenwick Ltd": the label names the first of the two companies.
    if (kind === 'party' && !label && /\p{L}{5}/u.test(text) && !/\d|:\s*$/.test(text)) break;
    if (headed && label && /[\p{L}\p{N}]/u.test(text.slice(0, label.start) + text.slice(label.end)) && conceptOfName(text, kind) === null) { skipped = `${text}  ${skipped}`; continue; }
    // "18 Dock Street" beside a number is an address, and not the number of a dock.
    if (label?.concept === 'place' && /^\W*\p{L}/u.test(text.slice(label.end))) continue;
    // "with your payment. | Net: | 45.00": the label of the amount is not known, and the words in front of it are another text.
    if (kind === 'money' && !label && skipped === before && /^\W*\p{L}[^\d]*\p{L}\W*$/u.test(text) && !isCurrency(text) && i > 0 && segments[i]!.x0 - segments[i - 1]!.x1 > 60) break;
    if (label && (kind !== 'code' || !/\p{N}/u.test(text.slice(label.end))) && kind !== 'party') {
      const at = found(index, i, text, label, skipped);
      // "Bill of lading no." is not the label of a bill.
      return kind === 'code' && /\p{L}/u.test(text.slice(label.end)) ? { ...at, concept: 'another' } : at;
    }
    skipped = `${text}  ${skipped}`;
    if (kind === 'party' && label && /^[\s:]*$/.test(text.slice(label.end))) { if (headsBlock(lines, index, i)) break; return found(index, i, text, label, ''); }
  }
  if (/\p{L}/u.test(before) && kind !== 'party') return null;
  const reach = kind === 'party' ? 7 : 2;
  for (let up = index - 1; up >= 0 && up >= index - reach; up--) {
    const line = lines[up]!;
    if (line.page !== page) break;
    let above = line.segments.filter(item => item.x0 < own.x1 && item.x1 > own.x0);
    // OCR reads dirt beside a label as a sign or a letter: "Sold To | *".
    if (line.fromImage && above.length > 1) { const clear = above.filter(({ text }) => !text.trim() || !/^[^\p{L}\p{N}\p{Sc}#]*\p{L}?[^\p{L}\p{N}\p{Sc}#]*$/u.test(text)); if (clear.length) above = clear; }
    // "USD | 45.00" under "Currency | Total" is one amount under two headers.
    if (kind === 'money' && above.length > 1) above = above.filter(item => !CURRENCY_HEADER.test(item.text));
    if (above.length !== 1) { if (above.length > 1) break; continue; }
    if (kind === 'money' && isCurrency(above[0]!.text)) continue; // "Total", "EUR" and "45.00" on three lines
    if (kind === 'party' && ACCOUNT_NUMBER.test(above[0]!.text)) continue; // "Bill to", "Acct 6532" and the name on three lines
    const label = labelIn(above[0]!.text, kind);
    // "VAT @ 20%", "Tax (8.25%)", "VAT Reduced Rate 5%" and "Includes GST of" are complete labels.
    const rest = label ? withoutCurrency(above[0]!.text.slice(label.end)).replace(kind === 'date' ? FORMAT_HINT : kind === 'money' ? /^[^\p{L}\d]*(?:(?:standard|normal|full|reduced|lower|higher|low|high|intermediate)(?:\s+rate)?\b)?[^\p{L}\d]*(?:\d{1,2}(?:[.,]\d{1,3})?\s?%)?(?:\s*(?:of|cf|0f)\b)?/iu : /$^/, ' ') : '';
    // "Prepared by: | Rosa Delgado" above a name has its own value.
    const beside = kind === 'party' && label ? line.segments[line.segments.indexOf(above[0]!) + 1]?.text : undefined;
    if (beside && /\p{L}{2}/u.test(beside) && !KINDS.some(kind => labelIn(beside, kind)) && notName(beside) === null && !headsBlock(lines, up, line.segments.indexOf(above[0]!))) break;
    if (label && !/[\p{L}\p{N}]/u.test(rest)) return found(up, line.segments.indexOf(above[0]!), above[0]!.text, label, before);
    // "Date acquired" above a date is the label of another date.
    if (label && kind === 'date' && !/\p{N}/u.test(rest) && above[0]!.text.trim().split(/\s+/).length <= 5) return found(up, line.segments.indexOf(above[0]!), above[0]!.text, label, before);
    // "Bill to: Acme" is followed by the address of Acme, which is not a name.
    if (nameOnly) return null;
    // "Prepared by: Rosa Delgado" says nothing about the names below it.
    if (label && kind === 'party' && /^\W*prepared\s+by\b/i.test(above[0]!.text)) break;
    if (label && kind === 'party') return found(up, line.segments.indexOf(above[0]!), above[0]!.text, label, '');
    if (kind === 'party' ? (['money', 'date', 'code'] as const).some(other => labelIn(above[0]!.text, other) && /:|#/.test(above[0]!.text)) : true) break;
  }
  return null;
}
export const labelFor = (...args: Parameters<typeof labelAt>): string | null => labelAt(...args)?.concept ?? null;

export interface Spot { line: Line; index: number; segment: number; start: number; concept: string; text: string }

/** A whole number such as "Total 100" is money if a label stands directly next to it and nothing follows it. */
function wholeAmount(lines: Line[], index: number, segment: number, { start, end }: Printed): boolean {
  const { segments, page } = lines[index]!;
  const own = segments[segment]!;
  // In "Total | 24 | 473.30" the first number is a count.
  if (/[\p{L}\p{N}]/u.test(own.text.slice(end)) || segments.slice(segment + 1).some(({ text }) => amountsIn(text).some(amount => amount.money) && !labelIn(text, 'money'))) return false;
  const clean = (text: string): boolean => { const label = labelIn(text, 'money'); return Boolean(label && label.concept !== 'count' && !/[\p{L}\p{N}]/u.test(text.slice(label.end))); };
  const before = own.text.slice(0, start);
  // "Payment method: Visa 4242" has the number of a card.
  if (/\b(?:method|type|ending)\b/i.test(before)) return false;
  if (/\p{L}/u.test(before)) return clean(before);
  if (segment > 0) return clean(segments[segment - 1]!.text);
  const above = index > 0 && lines[index - 1]!.page === page ? lines[index - 1]!.segments.filter(item => item.x0 < own.x1 && item.x1 > own.x0) : [];
  return segments.length === 1 && above.length === 1 && lines[index - 1]!.segments.length === 1 && clean(above[0]!.text);
}

/** Every labeled value of a kind in the lines. */
export function spots(lines: Line[], kind: 'money' | 'date'): Spot[] {
  const found: Spot[] = [];
  lines.forEach((line, index) => line.segments.forEach(({ text }, segment) => {
    const values = kind === 'date' ? datesIn(text) : amountsIn(text).filter(amount => amount.money || wholeAmount(lines, index, segment, amount));
    for (const value of values) {
      const concept = labelFor(lines, index, segment, value.start, kind);
      if (concept) found.push({ line, index, segment, start: value.start, concept, text: value.text });
    }
  }));
  return found;
}

/** More groups of digits after a number: "2026 0781" is one number, and "2026 9" is too if nothing follows it. */
const moreDigits = (rest: string): string => (/^(?: \d+)+(?=\s*$)/.exec(rest) ?? /^(?: \d{2,}(?![\p{L}\p{N}.,:/-]))+/u.exec(rest))?.[0] ?? '';
const EXPLICIT = /[#]|\b(?:number|num|no|nbr|nr|id|nummer|n[uú]m[eé]ro)$|\bn[°º]$|\b(?:invoice|bill|factur[ae]|fatt?ura|rechnungs?)\s*ref(?:erence)?$/i;
/** OCR reads "No" as "N0". */
const CODE = /^[\s:#.\-]*(?:(?:number|num|n[o0]|nbr|nr|id)\b[\s:#.]*)?([\p{L}\p{N}][\p{L}\p{N}\-/._]*)/iu;

/** True for "Total this invoice". "Tax Invoice No" names a number. */
const namesAmount = (text: string): boolean => labelIn(text.replace(/\b(?:tax|vat|gst)\s+(?=inv|receipt|bill)/gi, ''), 'money') !== null;

/** Labeled document numbers: "Invoice No: 1001", or the label above or beside the number. */
export function codeSpots(lines: Line[], concepts: string[]): Spot[] {
  const found: Spot[] = [];
  lines.forEach((line, index) => line.segments.forEach((own, segment) => {
    for (const [concept, pattern] of COMPILED.code) {
      if (!concepts.includes(concept)) continue;
      for (const match of own.text.matchAll(pattern)) {
        // In "PO-4086" and "INV2210" the letters are a part of the number.
        if (/^[-/_]?\d/.test(own.text.slice(match.index + match[0].length))) continue;
        const label = labelIn(own.text.slice(0, match.index + match[0].length), 'code');
        const from = match.index + match[0].length;
        // "Reference | PO #" above "8459 | WB762": the words beside the label are the header of another number.
        const header = index + 1 < lines.length && !/[\p{L}\p{N}]/u.test(own.text.slice(from)) && cellsAt(lines, index + 1, own, line.page).length === 1 ? index + 1 : index;
        if (label?.concept !== concept || isReference(lines, index, segment, match.index, header)) continue;
        // "Date of Invoice 24 May 2026" has no number.
        if (datesIn(own.text).some(date => { const first = from + /^[^\p{L}\p{N}]*/u.exec(own.text.slice(from))![0].length; return date.start <= first && date.start + date.text.length > first; })) continue;
        const value = CODE.exec(own.text.slice(from));
        // In "Invoice No: INV 1001" the letters are a part of the number too.
        // The label can stand in the segment before it or on the line above it.
        const above = index > 0 && lines[index - 1]!.page === line.page ? lines[index - 1]!.segments.filter(item => item.x0 < own.x1 && item.x1 > own.x0) : [];
        const lead = own.text.slice(0, match.index).trim() ? own.text.slice(0, match.index) : [line.segments[segment - 1]?.text ?? '', above.length === 1 ? above[0]!.text : ''].find(text => labelIn(text, 'code')) ?? '';
        const outer = labelIn(lead, 'code');
        const between = outer ? lead.slice(outer.end) : '';
        if (outer && value && /^\s+\d/.test(own.text.slice(from)) && [concept, 'document'].includes(outer.concept) && (/^\s*[:#]\s*$/.test(between) || (/^\.?\s*[:#]?\s*$/.test(between) && (/^inv$/i.test(match[0]) || EXPLICIT.test(lead.slice(outer.start, outer.end)))))) {
          found.push({ line, index, segment, start: match.index, concept, text: `${match[0]} ${value[1]!.replace(/[._/-]+$/, '')}${moreDigits(own.text.slice(from + value[0].length))}` });
          continue;
        }
        // "Purchase Order" alone above a number is a complete label.
        const explicit = EXPLICIT.test(match[0]) || /^\s*[:#]/.test(own.text.slice(from)) || (concept === 'order' && conceptOfName(own.text, 'code') === concept);
        // In "Total for this invoice 45.00" the number is an amount.
        if (value && !explicit && /^\d[\d.,]*[.,]\d{2}$/.test(value[1]!)) continue;
        // "Total this invoice: 36,168.53"
        if (value && namesAmount(own.text.slice(0, from)) && amountsIn(own.text).some(amount => amount.money && amount.start === from + value[0].length - value[1]!.length)) continue;
        // "Tota1" is a word.
        if (value && line.fromImage && labelWithDigits(value[1]!)) continue;
        if (value && /\d/.test(value[1]!) && !datesIn(value[1]!).length) {
          const more = moreDigits(own.text.slice(from + value[0].length));
          found.push({ line, index, segment, start: from + value[0].length - value[1]!.length, concept, text: value[1]!.replace(/[._/-]+$/, '') + more });
        } else if (explicit && !namesAmount(own.text.slice(0, from)) && !/[\p{L}\p{N}]/u.test(own.text.slice(from))) {
          const below = lines[index + 1]?.page === line.page ? lines[index + 1]!.segments.filter(item => item.x0 < own.x1 && item.x1 > own.x0) : [];
          for (const [other, item] of [[segment + 1, line.segments[segment + 1]], [-1, below[0]]] as const) {
            const next = item && /^(?::\s*)?#?\s*([\p{L}\p{N}][\p{L}\p{N}\-/._]*)$/u.exec(item.text);
            if (!next || !/\d/.test(next[1]!) || datesIn(next[1]!).length || (line.fromImage && labelWithDigits(next[1]!))) continue;
            const at = other === -1 ? index + 1 : index;
            found.push({ line: lines[at]!, index: at, segment: lines[at]!.segments.indexOf(item), start: item.text.indexOf(next[1]!), concept, text: next[1]! });
            break;
          }
        }
      }
    }
  }));
  return found;
}

const OF = String.raw`(?:of|von|van|sur|de|di|af|av|\/)`;
const PAGE = new RegExp(String.raw`(?<!\p{L})(?:page|pg|seite|p[aá]gina|p[aá]g|strona)\.?\s*(?:no\b\.?|number|#)?\s*:?\s*(\d{1,3})(?:\s*${OF}\s*(\d{1,3}))?(?![\d.,])`, 'iu');
/** "Sheet 4" can be a drawing, and "Side 2" a part of a record, so these need the word "of". The count can be lost on a scan. */
const SHEET = new RegExp(String.raw`(?<!\p{L})(?:sheet|side|sida|blatt|blad|feuille|folio|hoja)\s*(?:no\b\.?|number|#)?\s*:?\s*(\d{1,3})\s*(?:${OF}\s*(\d{1,3})(?![\d.,])|of\b)`, 'iu');
/** "Page 2 of 3", "2/3" after the word page, "Sheet 2 of 3", "- 2 of 3 -", or "Page 2". */
export function pageOf(text: string): { n: number; of: number | null } | null {
  const position = printedPage(text);
  return !position || position.n < 1 || (position.of !== null && position.n > position.of) ? null : position;
}
/** "Page 30 of 3" is impossible, so OCR misread it. It is page `wanted` if it has the right count and the digits of that page. */
export function isMisreadPage(text: string, wanted: { n: number; of: number }): boolean {
  const printed = printedPage(text);
  return printed !== null && printed.of === wanted.of && printed.n > wanted.of && wanted.n <= wanted.of && String(printed.n).includes(String(wanted.n));
}
function printedPage(text: string): { n: number; of: number | null } | null {
  const match = PAGE.exec(text) ?? SHEET.exec(text) ?? /^[\s([|·•–—-]*(\d{1,3})\s+of\s+(\d{1,3})[\s)\]|·•–—-]*$/i.exec(text);
  return match && { n: Number(match[1]), of: match[2] ? Number(match[2]) : null };
}
