// The lines at the top of a document: which of them can be the name of the company that wrote it.
import { amountsIn, datesIn, labelIn } from './labels.js';

const COMPANIES = 'inc|llc|ltd|limited|corp|corporation|co|company|gmbh|ag|plc|lp|llp|sa|s\\.\\s?a|srl|s\\.\\s?r\\.\\s?l|bv|b\\.\\s?v|pty|kg|ohg|oy|ab|aps|sdn\\.?\\s?bhd|bhd|s\\/b|pte|pvt|ltda|lda|sarl|s[.,]\\s?l|nv|n\\.\\s?v';
export const COMPANY_SUFFIX = new RegExp(`^[\\s,]*(?:${COMPANIES})\\b`, 'i');
/** Also "Q-PARK(NI)LTD" and "ALDERFOODSSDNBHD(583469-0)", if the spaces are lost. */
export const ENDS_AS_COMPANY = new RegExp(`(?:[\\s,)](?:${COMPANIES})|\\p{L}{4}(?:sdn\\.?bhd|gmbh))[.,]?(?:\\(\\s*[\\d-]{5,}\\s*-?\\s*[A-Z]?\\s*\\))?$`, 'iu');

const TITLE_WORDS = '(?:(?:sales?|(?:simplified\\s*)?tax|commercial|pro\\s?forma|final|customer|original|duplicate|copy|print(?:ed)?|cash|credit\\s*card|purchase|transaction|payment|retail|equipment|rental|merchant|parking|parcel)\\s*)*';
/** "INVOICE", "Tax Invoice", "Guest Check": the title of the document. */
export const DOCUMENT_TITLE = new RegExp(`^\\W*(?:(?:${TITLE_WORDS}(?:invoices?|receipt|quot\\w+|estimate|credit\\s*(?:note|memo)|statement|bill|proposal|order|refund|voucher)(?:\\s+copy|\\s*(?:[od]riginal|duplicate))?|(?:order|booking)\\s*confirmation|(?:guest|customer|dinner)\\s*check|work\\s*order|delivery\\s*(?:order|note)|packing\\s*(?:slip|list)|settlement\\s*report|receipt\\s*details?|cash\\s*sales?|facture|factura|fattura|rechnung|quittung|kassabon|kassenbon)\\W*){1,2}$`, 'i');

const PAYER = 'customer|client|account|acct|holder|buyer|purchaser|payer|payor|renter|hirer|tenant|lessee|employer|member|guest|patient|subscriber|student|parent|guardian|homeowner|owner|donor|sponsor|exhibitor|advertiser|licensee|insured|policyholder|attendee|delegate|participant|applicant|borrower|debtor|recipient|addressee|principal|organi[sz]ation|organi[sz]er|occupier|occupant|resident|household';
const CUSTOMER_HEADING = new RegExp(`^\\W*(?:(?:\\p{L}+\\s+){0,2}(?:${PAYER})(?:\\s+(?:name|details|information|address|account))?|(?:commissioned|ordered|booked|engaged|hired|rented|requested|purchased|bought|reserved|authori[sz]ed)\\s+by|(?:(?:please|kindly)\\s+)?(?:bill|billed|billing|invoice|invoiced|invoicing|charge|charged|sold|rendered|submitted|addressed|issued|prepared|rented|leased|hired)(?:\\s+\\p{L}+){0,2}\\s+(?:to|for))\\W*$`, 'iu');
const OTHER_HEADING = /\b(?:manager|rep\w*|services|support|care|relations|copy|signature|bank|dear|valued|ship\w*|deliver\w*|vendor|supplier|seller|merchant|remit\w*|previous|former|contact|attn|attention)\b/i;
/** "Account holder", "Commissioned by" and "BILL FREIGHT TO" head the block of the customer. They say this only if a name and its address stand below, because "Account" is also the name of a number. */
export const isCustomerHeading = (text: string): boolean => text.length < 50 && !/\d/.test(text) && CUSTOMER_HEADING.test(text) && !OTHER_HEADING.test(text) || CUSTOMER_NUMBER.test(text);
/** "CUSTOMER 6063" above the name. */
const CUSTOMER_NUMBER = /^\W*(?:customer|client)\s+(?:n[o°º]\.?\s*|#\s*)?\d[\d-]{2,}\W*$/i;

/** "WELECOME TO" and "Welcom to" too. */
const WELCOME = 'wel+e?come?\\s*to';
const GREETING = 'thank\\s*you\\s*for\\s*(?:choosing|visiting|(?:shopping|eating|dining)\\s*(?:at|with))';
/** What can stand in front of the name of a vendor, as a complete cell or in the same cell. "The Original", "Patient:" and "Bank:" are not here. */
export const VENDOR_INTRO = new RegExp(`^\\W*(?:(?:(?:sales|tax|commercial|pro\\s?forma|final|customer)\\s+)*(?:invoices?|receipt|quotation|estimate|credit\\s+(?:note|memo))(?:\\s+(?:from|by))?|${WELCOME}|${GREETING}|(?:from|(?:issued|sold|billed|invoiced|own(?:ed)?|operated|managed)\\s*by|dimiliki(?:\\s+oleh)?))\\W*$`, 'i');
/** "Welcome to Alder Cafe" and "Operated by: Alder Ltd" as an answer: the name is behind these words. */
const INTRODUCED = /^\W*(?:welcome\s*to|(?:own(?:ed)?|operated|managed)\s*by|dimiliki(?:\s+oleh)?(?!\p{L})|(?:restaurant|store|shop|merchant|vendor|company)\s*:)\W*(?=\p{L}{2})/iu;
/** "Owned by" and "Dimiliki oleh": the company that runs the shop is behind or below these words. */
export const OWNER = /(?<!\p{L})(?:own(?:ed)?|operated|managed)\s*by\W*$|(?<!\p{L})dimiliki(?:\s+oleh)?\W*$/iu;
export const withoutIntro = (name: string): string => name.replace(INTRODUCED, '');
export const letters = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const VENDOR_CELL = /^\W*(?:(?:vendor|seller|supplier|merchant|company|business|store|shop|restaurant|provider|contractor)(?:\s+name)?|page|(?:(?:customer|merchant|guest)\s*)?(?:copy\W*)+|posted|duplicate|reprint|original|purchase|sale|parcel|(?:dine|eat|seat|walk)[\s-]*in|take[\s-]*(?:out|away)|to\s*go|delivery|drive[\s-]*(?:thru|through)|(?:transaction|customer|sales)\s*record|table|host(?:ess)?|operator|#?\d*\s*operator|(?:\p{L}+\s*)?(?:demo|training)\s*(?:system|mode)|[\p{L} ]*error)\W*\d*\W*$/iu;

/** "Thank you", "Your order number is", "Please come again": words to the customer. The name in "Welcome to Alder Cafe" is found with `greeted`. */
const TO_CUSTOMER = /^\W*(?:thank\s*you|thanks\W*$|tq\s+for|welcome\W*$|welcome\s*to(?!\p{Ll})|terima\s*kasih|(?:merci|gracias|danke|grazie|obrigado|bienvenue|bienvenid[oa]s?|willkommen)\W*$|(?:please\s*)?(?:call|come)\s*again|call\s*us\W*(?:at|on|now|today)?\W*$|keep\s*your\s*receipt|see\s*back\s*of|(?:please\s*)?visit\s*us|(?:our|your)\s*(?:store|shop|restaurant)\W*$|goods?\s*sold|no\s*(?:refund|exchange|purchase)|(?:this\s*is\s*)?your\s*(?:order|guest|table|check|ticket|receipt)\b|your(?:order|guest)number|have\s*a\s*(?:nice|good|great)\b)/iu;
const GREETED = new RegExp(`(?:${WELCOME}|${GREETING})\\W*(.*)$`, 'i');
/** "Thank you for choosing" and "Welcome to" without a name: the name is on the next line. */
export const isGreeting = (text: string): boolean => GREETED.exec(text)?.[1] === '';
export const greeted = (text: string): string => GREETED.exec(text)?.[1]?.replace(/\W+$/, '') ?? '';

const STREET = 'st|street|ave|avenue|rd|road|blvd|boulevard|ln|lane|dr|drive|way|ct|court|hwy|highway|pkwy|parkway|sq|square|pl|place|jalan|jln|lorong|rue|calle|via|avenida|rua|str|strasse|straße|straat';
const STATES = 'AL|AK|AZ|AR|CA|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|ON|QC|BC|AB|MB|SK|NS|NB';
const ADDRESS = [
  new RegExp(`^\\W*\\d+[a-z]?(?:[-/]\\d+[a-z]?)?,?\\s+\\p{L}.*?(?<!\\p{L})(?:${STREET})(?!\\p{L})`, 'iu'),
  /^\W*\d[\p{L}\d/-]*,?\s+(?:jalan|jln|lorong|rue|calle|avenida|rua|via)\s/iu, /^\W*\d+(?:st|nd|rd|th)\s+(?:floor|flr|level)(?!\p{L})/iu,
  // OCR can join the words: "3690Beltline Road", "18811BEARVALLEYRD".
  /^\W*\d{2,}[\d-]*\p{Lu}.*(?:street|avenue|ave|road|rd|blvd|boulevard|pkwy|parkway|hwy|highway|lane|drive|way|parade|terrace|gate(?:\s?\d+\p{L}?)?|st\.|dr\.|tr\.|pl\.|sq\.)(?:[\s,]*(?:#|suite|ste|unit)\W*\w+)?\W*$/iu, /^\W*\d{3,}\p{Lu}{4,}ST\W*$/u,
  // "KARLSGATE18c" and "HOOFDSTRAAT 12": the number of the house is behind the street.
  /^\W*\p{L}{3,}(?:gate|gatan|straat|strasse|straße|laan|weg|vej|vägen|veien)\s?\d+\s?\p{L}?\W*$/iu, /^\W*(?:rua|av\.?|avenida|rue|calle|via|viale|corso|largo|praça|plaça|piazza|estrada|strada)\s+\p{L}.*\d/iu, /,\s*\d{5}\s+\p{L}{3}/u,
  // "No. 76, Jalan Besar" and "Unit G-5B, Ground Floor". "No. 1 Noodle House" is a name.
  new RegExp(`^\\W*(?:lot|no|unit|level|suite|ste|floor|block|blk|p\\.?\\s?o\\.?\\s*box)(?!\\p{L})[\\s.:#-]*(?:p\\.?t\\.?\\s*)?[a-z]{0,2}-?\\d[\\p{L}\\d/-]*(?:\\W*$|\\s*,|.*(?<!\\p{L})(?:${STREET})(?!\\p{L}))`, 'iu'),
  /^\W*(?:\d+\s*-\s*)?(?:jalan|jln|lorong|rue|calle|avenida|taman|tmn)\s/i, /^\W*(?:route|chemin|impasse|boulevard|quai|all[ée]e)\s+(?:d[eu]s?|la|les?|d['’])\s?(?:l['’])?\p{L}{3}/iu,
  // "Hwy 12", "10115 Berlin", "Leeds LS1 4DY", "Ottawa K1A 0B1", "Poway, CA 92064" and "Springfield, IL".
  /^\W*(?:hwy|highway)\s?\d{1,4}\W*$/i, /^\W*\d{5}\s+\p{L}/u, /(?<![\p{L}\d])(?:[A-Z]{1,2}\d[A-Z\d]?\s\d[A-Z]{2}|[A-Z]\d[A-Z]\s\d[A-Z]\d)\W*$/u, new RegExp(`(?<!\\p{L})(?:${STATES})[\\s,.]*\\d{5}(?:-\\d{4})?\\W*$`), new RegExp(`^[\\p{L}. ]+,\\s*(?:${STATES})\\W*$`, 'u')
];
const STREET_END = new RegExp(`(?<!\\p{L})(?:${STREET})\\W*$`, 'iu');
/** "Kings Court" and "Harbour Road": a street without a number. */
export const isStreet = (text: string): boolean => STREET_END.test(text);
export const isAddress = (text: string): boolean => text.length <= 300 && ADDRESS.some(pattern => pattern.test(text));

/** A line below a name that says where the name is: an address, or a place with its postal code, such as "Thane 400604", "Leeds LS9 8AG" and "Dunedin 9016". */
const PLACE = /^\W*\p{Lu}[\p{L}.'’ -]{2,40}(?:,?\s+[A-Z]{2,3})?[\s,-]+(?:\d{4}|\d{6}|\d{3}\s\d{3}|[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}|[A-Z]\d[A-Z]\s?\d[A-Z]\d|[A-Z]\d[\dW]\s?[A-Z\d]{4})\W*$/u;
/** "London ON N6A 979": the province shows that the code is a postal code, also if OCR read a letter of it as a digit. */
const PROVINCE = /^\W*\p{Lu}[\p{L}.'’ -]{2,40},?\s+(?:AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT)[\s,]+[A-Z]\d[A-Z\d]\s?\d[A-Z\d]\d\W*$/u;
/** "1012 AB Amsterdam" and "8001 Zürich": the code stands before the town. */
const TOWN = /^\W*(?:\d{4}\s?[A-Z]{2}\s+\p{Lu}|(?:[A-Z]{1,2}-)?\d{4}\s+\p{Lu}\p{L}{2,}(?:[ -]\p{L}{2,}){0,2}\W*$)/u;
/** "Shop 6, Laxmi Market" and "Plot 14, Industrial Area". */
const PREMISES = /^\W*(?:shop|plot|flat|office|warehouse|shed|gala|villa|house|building|bldg|door|gate)(?!\p{L})[\s.:#-]*(?:no\b[\s.:#-]*)?[a-z]?-?\d[\p{L}\d/-]*\s*,\s*\p{L}{2}/iu;
export const isPlace = (text: string): boolean => isAddress(text) || (text.length <= 300 && PREMISES.test(text)) || (text.length <= 80 && (PLACE.test(text) || PROVINCE.test(text) || TOWN.test(text)) && !(['money', 'date', 'code'] as const).some(kind => labelIn(text, kind)));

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
/** True for a field that stands beside a name and is no name: "Amount Due $1,787.48", "Due date: 5 May 2026", and "Amount enclosed $" for the hand of the customer. */
export function isFilledField(text: string): boolean {
  if (hasOwnValue(text) || /\p{L}[^\p{L}]*(?:[:$€£]|_{2,})\W*$/u.test(text) || /^\W*(?:bill|ship|sold|invoice|deliver)(?:ed|ing|ped|ping|d)?\s+to\W*$/i.test(text)) return true;
  const label = labelIn(text, 'money'), amounts = amountsIn(text);
  return label !== null && amounts.length === 1 && !/\p{L}{3}/u.test(text.slice(0, label.start) + text.slice(label.end, amounts[0]!.start) + text.slice(amounts[0]!.end));
}
const isVendorLabel = (text: string): boolean => VENDOR_INTRO.test(text) || VENDOR_CELL.test(text) || DOCUMENT_TITLE.test(text);
/** True for a text that can stand in front of the name of the vendor. */
export const isIntro = (text: string): boolean => (!/\p{L}{2,}/u.test(text) && !/\bc\/o\b/i.test(text)) || hasOwnValue(text) || isVendorLabel(text) || FIELD.test(text);

/** True for the text around a name that is not a part of it: "3768 Alder Cafe Mission Blvd", "Alder Cafe #0134", "Alder Cafe Phone 555-0100", "2026-01-02 Alder Cafe 12:48 PM". */
export const isExtra = (before: string, after: string): boolean => (/^[^\p{L}]*$/u.test(before) || VENDOR_INTRO.test(before) || isAddress(before) || (/\d\W*$/.test(before) && FIELD.test(before)))
  && (/^[^\p{L}]*$/u.test(after) || /^\W*(?:#|\d|(?:tel|phone|ph|fax|store|branch|outlet|unit|lot|gst|vat|nif)(?!\p{Ll}))|^\s+[-–]\s/iu.test(after) || STREET_END.test(after) || isAddress(after) || TO_CUSTOMER.test(after));

const VOWEL = /[aeiouy]/g;
/** One word in capitals, in small letters or with one capital in front, also "McDonald" and "Baker's". */
const CASED = /^(?:[A-Z]+(?:'[A-Z]*)?(?:'?s)?|[A-Z]+(?:[A-Z][a-z]{2,})+|[a-z]+(?:'[a-z]+)?|(?:Mc|Mac|De|La|Le|O')?[A-Z][a-z]+(?:'[A-Za-z]+)?|(?:[A-Z][a-z]{2,})+)$/;
/** Short words that are a part of many names. */
const LINK = /^(?:the|of|de|del|la|las|le|les|el|al|and|at|in|on|by|di|da|do|du|des|van|der|den|and|und|et|y|e|co|ltd|pte|pty|sdn|bhd|inc|llc|mr|mrs|dr|st|no)$/i;
/** True for text that OCR makes from a logo, a fold, a hand or a table: "ee TE Lp", "ORRRRRER ERR", "laa". Use it only for text from an image. */
export function isScrap(text: string): boolean {
  // "Lp" behind other scraps is not a company.
  if (text.length > 200 || (ENDS_AS_COMPANY.test(text) && /\p{L}{3}/u.test(text))) return false;
  // "Get Go#3601" and "Fox-214" have the number of the store behind the name, and "ABC/DE" has the sign of a second brand.
  if (/^\W*(?:\p{Lu}\p{L}{2}[\p{L}'’. ]*(?:#\s?|-)\d{3,5}|(?=\p{Lu}*[AEIOUY]|\p{Lu}{3}\/)\p{Lu}{3,}\/\p{Lu}{2}\p{L}?)\W*$/u.test(text)) return false;
  let good = 0, bad = 0;
  for (const [read] of text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[’‘`]/g, "'").matchAll(/[\p{L}\p{N}']+/gu)) {
    // "Alder1184" is a name with the number of the store.
    const word = read.replace(/^\d+(?=[A-Za-z']{3,}\d*$)|(?<=^\d*[A-Za-z']{3,})\d+$/g, '');
    const size = word.length, vowels = word.toLowerCase().match(VOWEL)?.length ?? 0;
    // A script that is not Latin has other rules.
    if (/[^A-Za-z\d']/.test(word)) { good += size; continue; }
    if (/\d/.test(word)) { if (/[A-Za-z]{2}/.test(word)) bad += size; continue; }
    if (LINK.test(word) && CASED.test(word)) continue;
    const sound = vowels > 0 && vowels < size && !/(.)\1\1/i.test(word) && (size > 12 ? vowels / size > 0.2 : !/[^aeiouy']{6}/i.test(word));
    // "KFC" and "IGA" are names, "ERR" and "aa" are not.
    if (CASED.test(word) && !/(.)\1$/.test(word.length < 4 ? word : '') && ((size > 3 && sound) || (size === 3 && /^[A-Z]/.test(word)))) good += size;
    else bad += size;
  }
  return good < 3 || good <= 1.5 * bad || (good === 3 && !/[A-Z]{3}|\p{L}\s+\p{L}/u.test(text));
}

/** "Customer Copy", "DUPLICATE" and "Original for recipient": which copy of the document this is. */
const COPY = /^\W*(?:(?:original|duplicate|triplicate|quadruplicate|first|second|third|extra|additional)(?:\s+(?:copy|invoice))?(?:\s*(?:for|[-–:/])\s*(?:the\s+)?(?:recipient|buyer|customer|consignee|receiver|transporter|supplier|seller|assessee|accounts?|office|file|records?))?|(?:(?:the|for)\s+)?(?:customer|client|buyer|office|file|accounts?|accounting|store|merchant|driver|warehouse|vendor|supplier|your|our|original|duplicate)(?:['’]?s)?\s+copy|for\s+(?:your|our)\s+records?|(?:re-?print|copy)(?:\s+(?:\d+|of\s+(?:the\s+)?(?:invoice|original)|for\s+(?:your\s+)?records?))?)\W*$/i;

/** Why a text cannot be the name of a company, or null. */
export function notName(text: string): string | null {
  if (DOCUMENT_TITLE.test(text)) return 'This is the title of the document and not a name.';
  if (isAddress(text) || (/,\s*$/.test(text) && !ENDS_AS_COMPANY.test(text.replace(/[\s,]+$/, '')))) return 'This is an address and not a name.';
  if (COPY.test(text)) return 'This says which copy of the document it is, and not a name.';
  if (TO_CUSTOMER.test(text) || VENDOR_CELL.test(text) || isSlogan(text)) return 'These are words to the reader and not a name.';
  const label = labelIn(text, 'code');
  // "Cracker Barrel Store #337" has a name in front of the label.
  const numbered = label !== null && /\p{L}/u.test(text.slice(label.start, label.end)) && !/\p{L}{3}/u.test(text.slice(0, label.start)) && /\d\W*$/.test(text);
  if (numbered || PERSON.test(text) || FIELD.test(text) || isHeader(text) || isRegistration(text) || OTHER_FIELD.test(text) || datesIn(text).length) return 'This is another field of the document and not a name.';
  return null;
}

/** "PREMIO" above "Premio Stationery Ltd" is the same company. */
export const sameBrand = (one: string, two: string): boolean => {
  const [a, b] = [letters(one), letters(two)];
  return Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a));
};

/** "Server: Ann" and "CASHIER [ANN]": a person who works in the shop. */
const PERSON = /^\W*(?:server|cashier|operator|clerk|staff|waiter|waitress|manager|mgr|host(?:ess)?|served\s*by|employee|agent|teller|attendant)\s*(?:name)?\s*[:#[(]\W*\p{L}/iu;

/** "Quality you can trust since 1984" and "Family owned and operated" are no names. "House of Garden and Home" is one. */
export function isSlogan(text: string): boolean {
  // "Sweepstakesperiodendsonthedate" is a sentence without its spaces. The words of a joined name keep their capitals.
  if (/^\W*\p{L}\p{Ll}{23,}/u.test(text) && !ENDS_AS_COMPANY.test(text)) return true;
  const words = text.match(/[\p{L}\p{N}'’]+/gu) ?? [];
  if (words.length < 4 || words.length > 14 || ENDS_AS_COMPANY.test(text) || !/^\W*\p{Lu}/u.test(text)) return false;
  return /(?<!\p{L})(?:you|your|yours|we|our|us)(?!\p{L})/iu.test(text) || words.filter(word => /^\p{Ll}{3,}$/u.test(word) && !LINK.test(word)).length > 1;
}

/** "Pay with Aldervouchers!" names the shop "Alder" in a sentence. */
const isNamed = (text: string, name: string): boolean => letters(name).length > 5 && letters(text).includes(letters(name)) && !ENDS_AS_COMPANY.test(text);

/** True for a line above a name that can be the name of the vendor too. */
export function isRivalName(text: string, name: string): boolean {
  if (/^\W*c\/o\W*$/i.test(text)) return true;
  if (text.replace(/[^\p{L}]/gu, '').length <= 3 || sameBrand(text, name) || isNamed(text, name) || isSlogan(text) || COPY.test(text)) return false;
  const host = greeted(text);
  if (host) return host.replace(/[^\p{L}]/gu, '').length > 3 && !sameBrand(host, name);
  if (isIntro(text) || isAddress(text) || TO_CUSTOMER.test(text) || PERSON.test(text) || (/\d/.test(text) && labelIn(text, 'code')) || hasOwnLabel(text)) return false;
  // "7-Eleven" is a name. "4410 9921 K" is not.
  return !/\d/.test(text.replace(/^\W*\d{1,2}(?=-?\p{L})/u, ''));
}

/** "(894996-D)" and "Company reg. no. 1118258": the number of a company in a public register. A tax number is not here, because it can be the number of the customer. */
export const isRegistration = (text: string): boolean => /^\W*(?:[Nn][Oo]\.?\s*)?\d{5,}\s*-?\s*[A-Z]?\W*$/.test(text) || /^\W*\([A-Z]{1,3}\d{5,}\s*-?\s*[A-Z]?\)\W*$/.test(text) || /^\W*(?:co(?:mpany)?|business|roc|ssm|reg(?:istration|istered)?)\b[\s.]*(?:(?:reg|registration|rfg|no|number|nr|id)\b[\s.]*)*[:#]?\s*\(?\d{4,}/i.test(text);

/** "Alder Ltd 12 Main Street Dayton, OH 45402" on a scan: OCR lost the points between the parts, or read them as other signs. */
export const isAddressBehind = (text: string): boolean => {
  const words = text.trim().split(/\s+/);
  // "Unit 7, Mill Lane Cairns QLD 4870": the town stands at the end.
  if (AT_STREET.test(text) && [2, 3, 4, 5].some(count => words.length > count + 1 && isPlace(words.slice(-count).join(' ')))) return true;
  const [first = '', ...rest] = text.split(/\s*[·•|+*«».]\s+|\s[–-]\s|(?<=\d)\s+(?=\p{Lu}\p{Ll}+,?\s)/u).map(part => part.replace(/^[^\p{L}\p{N}]+/u, '')).filter(Boolean);
  return AT_STREET.test(first) && [first, ...rest].some(isPlace);
};
/** The first words of an address: "12", "Unit 7", "P.O. Box 881". */
const AT_STREET = /^\W*(?:\d|(?:unit|suite|ste|level|floor|shop|flat|apt|building|bldg|p\.?\s?[o0]\.?\s?box)\b\.?\s*[\dA-Z])/i;
/** True for the sender in one line, "Alder Ltd · 12 Main Street · Dayton, OH 45402", also if OCR reads the points as "+" or ":". */
export const isSenderLine = (text: string): boolean => {
  const [, mark] = /^[^\d:+*«».|·•]{4,60}?(\s*[·•|+*«».:]\s+|\s[–-]\s)/u.exec(text) ?? []; if (mark !== undefined && isAddressBehind(text.slice(text.indexOf(mark) + mark.length).replaceAll(mark, ' · '))) return true;
  // OCR lost all of the points: "Alder Tool Hire Limited Unit 7, Mill Lane 8001 Zürich".
  const at = text.search(/\s(?:\d|(?:unit|suite|level|floor|shop|p\.?\s?[o0]\.?\s?box)\s)/i);
  return at > 5 && /\p{L}{3}/u.test(text.slice(0, at)) && !isAddress(text.slice(0, at)) && isAddressBehind(text.slice(at));
};
/** "Alder Ltd - 12 Main Street - Dayton, OH 45402": the sender in one line, often above the window of an envelope. */
export function isReturnAddress(text: string): boolean {
  const [name, ...rest] = text.split(/\s*[·•|]\s*|\s[–-]\s|,\s|\s{2,}/);
  // "Dayton, OH 45402" is a town.
  return rest.length > (/\s[·•|–-]\s|\s{2}/.test(text) ? 0 : 1) && text.length < 200 && /\p{L}{3}/u.test(name!) && !isPlace(name!) && rest.some(isPlace);
}
