// The lines at the top of a document: which of them can be the name of the company that wrote it.
import { datesIn, labelIn } from './labels.js';

const COMPANIES = 'inc|llc|ltd|limited|corp|corporation|co|company|gmbh|ag|plc|lp|llp|sa|srl|bv|pty|kg|oy|ab|sdn\\.?\\s?bhd|bhd|s\\/b|pte|pvt|ltda|sarl|nv';
export const COMPANY_SUFFIX = new RegExp(`^[\\s,]*(?:${COMPANIES})\\b`, 'i');
export const ENDS_AS_COMPANY = new RegExp(`[\\s,](?:${COMPANIES})\\.?$`, 'i');

const TITLE_WORDS = '(?:(?:sales?|(?:simplified\\s*)?tax|commercial|pro\\s?forma|final|customer|original|duplicate|copy|printed|cash|credit\\s*card|purchase|transaction|payment)\\s*)*';
/** "INVOICE", "Tax Invoice", "Guest Check": the title of the document. */
export const DOCUMENT_TITLE = new RegExp(`^\\W*(?:(?:${TITLE_WORDS}(?:invoices?|receipt|quot\\w+|estimate|credit\\s*(?:note|memo)|statement|bill|proposal|order|refund|voucher)(?:\\s+copy)?|(?:order|booking)\\s*confirmation|(?:guest|customer|dinner)\\s*check|work\\s*order|delivery\\s*(?:order|note)|packing\\s*(?:slip|list)|settlement\\s*report|receipt\\s*details?|cash\\s*sales?|facture|factura|fattura|rechnung|quittung|kassabon|kassenbon)\\W*){1,2}$`, 'i');

const GREETING = 'thank\\s*you\\s*for\\s*(?:choosing|visiting|(?:shopping|eating|dining)\\s*(?:at|with))';
/** What can stand in front of the name of a vendor, as a complete cell or in the same cell. "The Original", "Patient:" and "Bank:" are not here. */
export const VENDOR_INTRO = new RegExp(`^\\W*(?:(?:(?:sales|tax|commercial|pro\\s?forma|final|customer)\\s+)*(?:invoices?|receipt|quotation|estimate|credit\\s+(?:note|memo))(?:\\s+(?:from|by))?|welcome\\s+to|${GREETING}|(?:from|(?:issued|sold|billed|invoiced|own(?:ed)?|operated|managed)\\s+by))\\W*$`, 'i');
const VENDOR_CELL = /^\W*(?:(?:vendor|seller|supplier|merchant|company|business|store|shop|restaurant|provider|contractor)(?:\s+name)?|page|copy|customer\s+copy|posted|duplicate|reprint|(?:dine|eat)[\s-]*in|take[\s-]*(?:out|away)|to\s*go)\W*\d*\W*$/i;

/** "Thank you", "Your order number is", "Please come again": words to the customer. The name in "Welcome to Alder Cafe" is found with `greeted`. */
const TO_CUSTOMER = /^\W*(?:thank\s*you|thanks\W*$|tq\s+for|welcome\W*$|welcome\s+to\b|terima\s*kasih|(?:merci|gracias|danke|grazie|obrigado|bienvenue|bienvenid[oa]s?|willkommen)\W*$|(?:please\s*)?(?:call|come)\s*again|keep\s*your\s*receipt|see\s*back\s*of|(?:please\s*)?visit\s*us|goods?\s*sold|no\s*(?:refund|exchange|purchase)|(?:this\s*is\s*)?your\s*(?:order|guest|table|check|ticket|receipt)\b|your(?:order|guest)number|have\s*a\s*(?:nice|good|great)\b)/i;
const GREETED = new RegExp(`(?:welcome\\s+to|${GREETING})\\W*(.*)$`, 'i');
export const greeted = (text: string): string => GREETED.exec(text)?.[1]?.replace(/\W+$/, '') ?? '';

const STREET = 'st|street|ave|avenue|rd|road|blvd|boulevard|ln|lane|dr|drive|way|ct|court|hwy|highway|pkwy|parkway|sq|square|pl|place|jalan|jln|lorong|rue|calle|via|avenida|rua|str|strasse|straße|straat';
const STATES = 'AL|AK|AZ|AR|CA|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|ON|QC|BC|AB|MB|SK|NS|NB';
const ADDRESS = [
  new RegExp(`^\\W*\\d+[a-z]?(?:[-/]\\d+[a-z]?)?,?\\s+\\p{L}.*?(?<!\\p{L})(?:${STREET})(?!\\p{L})`, 'iu'),
  /^\W*\d[\p{L}\d/-]*,?\s+(?:jalan|jln|lorong|rue|calle|avenida|rua|via)\s/iu, /^\W*\d+(?:st|nd|rd|th)\s+(?:floor|flr|level)(?!\p{L})/iu,
  // OCR can join the words: "3690Beltline Road", "18811BEARVALLEYRD".
  /^\W*\d{2,}\p{Lu}.*(?:street|avenue|ave|road|rd|blvd|boulevard|pkwy|hwy|highway|lane|drive|way)\W*$/iu,
  // "No. 76, Jalan Besar" and "Unit G-5B, Ground Floor". "No. 1 Noodle House" is a name.
  new RegExp(`^\\W*(?:lot|no|unit|level|suite|ste|floor|block|blk|p\\.?\\s?o\\.?\\s*box)(?!\\p{L})[\\s.:#-]*(?:p\\.?t\\.?\\s*)?[a-z]{0,2}-?\\d[\\p{L}\\d/-]*(?:\\W*$|\\s*,|.*(?<!\\p{L})(?:${STREET})(?!\\p{L}))`, 'iu'),
  /^\W*(?:\d+\s*-\s*)?(?:jalan|jln|lorong|rue|calle|avenida|taman|tmn)\s/i,
  // "10115 Berlin", "Poway, CA 92064" and "Springfield, IL".
  /^\W*\d{5}\s+\p{L}/u, new RegExp(`(?<!\\p{L})(?:${STATES})[\\s,.]*\\d{5}(?:-\\d{4})?\\W*$`), new RegExp(`^[\\p{L}. ]+,\\s*(?:${STATES})\\W*$`, 'u')
];
export const isAddress = (text: string): boolean => ADDRESS.some(pattern => pattern.test(text));

const FIELD_NAMES = 'tbl|covers|empl(?:oyee)?|tel(?:ephone)?|phone|ph|fax|mobile|gst|vat|tin|abn|store|shop|branch|outlet|table|terminal|term|shift|reg(?:ister)?|pos|till|station|cashier|server|served\\s*by|staff|operator|clerk|order|member|pump|check|chk|trans(?:action)?|trx|id|guests?|pax|time(?:\\s*in)?|date|warning';
/** "Tel: 03-555 0100", "Table 5" and "Store: REN". "Store: Alder Cafe" has a name. */
const FIELD = new RegExp(`^\\W*(?:${FIELD_NAMES})(?!\\p{Ll})(?:\\s*(?:no|number|id|ref|reg))*\\W*(?:[\\p{L}]{0,3}\\W*\\d[\\d\\s#/.()-]*|\\p{L}{1,3})\\W*$|^\\W*(?:${FIELD_NAMES})\\s*[:#]\\s*(?=\\S)(?!.*\\p{L}{4})`, 'iu');
const HEADERS = /^(?:qty|quantity|items?|description|desc|unit|price|amount|amt|total|subtotal|sub|tax|gst|vat|cash|change|credit|debit|card|visa|balance|due|net|grand|disc(?:ount)?|code|sales?|no|rm|usd|eur)$/i;
const isHeader = (text: string): boolean => { const words = text.match(/\p{L}+/gu) ?? []; return words.length > 0 && words.every(word => HEADERS.test(word)); };

/** An address on the internet, a time, an amount, a telephone number, or a value behind a label such as "Server: Ann". */
const OTHER_FIELD = /^\W*(?:www\.|https?:)|\S@\S+\.\p{L}|\d:\d\d|[$€£]\s?\d|^\W*(?:tel|fax|ph)(?!\p{Ll}).*\d[\d\s().-]{7,}\d|^[\p{L}#./ -]{2,24}:/iu;

/** "Invoice No. A-1" and "Date: 2026-02-03" have their own value, so they say nothing about the name beside them. */
export const hasOwnLabel = (text: string): boolean => ['invoice', 'receipt', 'quote', 'document'].includes(labelIn(text, 'code')?.concept ?? '');
const hasOwnValue = (text: string): boolean => (datesIn(text).length > 0 && labelIn(text, 'date') !== null) || (/\d\W*$/.test(text) && hasOwnLabel(text));
const isVendorLabel = (text: string): boolean => VENDOR_INTRO.test(text) || VENDOR_CELL.test(text) || DOCUMENT_TITLE.test(text);
/** True for a text that can stand in front of the name of the vendor. */
export const isIntro = (text: string): boolean => (!/\p{L}{2,}/u.test(text) && !/\bc\/o\b/i.test(text)) || hasOwnValue(text) || isVendorLabel(text) || FIELD.test(text);

/** Why a text cannot be the name of a company, or null. */
export function notName(text: string): string | null {
  if (DOCUMENT_TITLE.test(text)) return 'This is the title of the document and not a name.';
  if (isAddress(text) || /,\s*$/.test(text)) return 'This is an address and not a name.';
  if (TO_CUSTOMER.test(text) || VENDOR_CELL.test(text)) return 'These are words to the reader and not a name.';
  const label = labelIn(text, 'code');
  // "Cracker Barrel Store #337" has a name in front of the label.
  const numbered = label !== null && /\p{L}/u.test(text.slice(label.start, label.end)) && !/\p{L}{3}/u.test(text.slice(0, label.start)) && /\d\W*$/.test(text);
  if (numbered || FIELD.test(text) || isHeader(text) || isRegistration(text) || OTHER_FIELD.test(text) || datesIn(text).length) return 'This is another field of the document and not a name.';
  return null;
}

const letters = (text: string): string => text.toLowerCase().replace(/[^\p{L}\d]/gu, '');
/** "PREMIO" above "Premio Stationery Ltd" is the same company. */
export const sameBrand = (one: string, two: string): boolean => {
  const [a, b] = [letters(one), letters(two)];
  return Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a));
};

/** True for a line above a name that can be the name of the vendor too. */
export function isRivalName(text: string, name: string): boolean {
  if (/^\W*c\/o\W*$/i.test(text)) return true;
  if (text.replace(/[^\p{L}]/gu, '').length <= 3 || sameBrand(text, name)) return false;
  const host = greeted(text);
  if (host) return host.replace(/[^\p{L}]/gu, '').length > 3 && !sameBrand(host, name);
  if (isIntro(text) || isAddress(text) || TO_CUSTOMER.test(text) || (/\d/.test(text) && labelIn(text, 'code')) || hasOwnLabel(text)) return false;
  // "7-Eleven" is a name. "4410 9921 K" is not.
  return !/\d/.test(text.replace(/^\W*\d{1,2}(?=-?\p{L})/u, ''));
}

/** "(894996-D)" and "Company reg. no. 1118258": the number of a company in a public register. A tax number is not here, because it can be the number of the customer. */
export const isRegistration = (text: string): boolean => /^\W*(?:no\.?\s*)?\d{5,}\s*-?\s*[A-Z]?\W*$/.test(text) || /^\W*(?:co(?:mpany)?|business|roc|ssm|reg(?:istration|istered)?)\b[\s.]*(?:(?:reg|registration|rfg|no|number|nr|id)\b[\s.]*)*[:#]?\s*\(?\d{4,}/i.test(text);
