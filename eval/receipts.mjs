// Repeats the numbers for real receipts in the README: no model and no OCR, only the checks of the library on two public research sets.
//   node eval/receipts.mjs <folder with SROIE> <folder with WildReceipt> [held|work] [--show]
// SROIE: https://github.com/zzzDavid/ICDAR-2019-SROIE (data/box and data/key). WildReceipt: wildreceipt.tar of the MMOCR project (train.txt and test.txt).
// The sets are not in this repository. `held` is the half that was scored only at the end, and `work` is the half with which the rules were made.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { amountsIn, datesIn } from '../dist/documents/labels.js';
import { visualLines } from '../dist/documents/pages.js';
import { checkRecord } from '../dist/documents/verify.js';

const show = process.argv.includes('--show'), [sroieFolder, wildFolder, half = 'held'] = process.argv.slice(2).filter(item => !item.startsWith('--'));
if (!sroieFolder || !wildFolder) { console.error('Usage: node eval/receipts.mjs <SROIE> <WildReceipt> [held|work] [--show]'); process.exit(1); }
const FIELDS = { vendor: 'string', date: 'date', total: 'number' };
const schema = { name: 'receipt', columns: ['vendor:string', 'invoice_number:string', 'issue_date:date', 'due_date:date', 'currency:string', 'subtotal:number', 'tax:number', 'tip:number', 'total:number'].map(item => { const [name, type] = item.split(':'); return { name, type }; }) };
const squash = text => text.replace(/\s+/g, ' ').trim(), same = (one, two) => squash(one).toLowerCase().includes(squash(two).toLowerCase());
const linesOf = boxes => visualLines(boxes.filter(box => box.text.trim()).map(box => ({ words: [box] }))).map((segments, index) => ({ id: index + 1, page: 1, segments, text: segments.map(item => item.text).join('  '), fromImage: true }));

function sroie(folder) {
  return readdirSync(path.join(folder, 'data/box')).map(file => {
    const boxes = readFileSync(path.join(folder, 'data/box', file), 'latin1').split(/\r?\n/).filter(Boolean).map(line => { const parts = line.split(','), [x0, y0, , , x1, y1] = parts.slice(0, 8).map(Number); return { text: parts.slice(8).join(','), x0, y0, x1, y1 }; });
    const key = path.join(folder, 'data/key', file.replace('.csv', '.json')), { company, date, total } = existsSync(key) ? JSON.parse(readFileSync(key, 'latin1')) : {};
    return { name: file, lines: linesOf(boxes), truth: { vendor: company, date, total }, order: 'DMY' };
  });
}

// The texts of WildReceipt have no spaces, which OCR does not do. The usual words are separated again.
const WORDS = 'GRAND SALES? SUB ORDER AMOUNT BALANCE NET TOTAL CREDIT DEBIT GIFT CASH CHANGE GUEST WELCOME THANK FOR TAX TAKE EAT DINE INVOICE RECEIPT BILL STATE LOCAL CITY FOOD SERVICE CHARGE DUE PAID TO YOU CARD TENDERED TENDER TEND INCL EXCL GST VAT OUT IN COPY CUSTOMER MERCHANT CHECK NO NUMBER DATE TIME PAYMENT PURCHASE SALE ITEMS? SOLD QTY AMT TIP'.split(' ');
const RUN = new RegExp(`^(?:${WORDS.join('|')})+$`, 'i'), EACH = new RegExp(WORDS.join('|'), 'gi');
const spaced = text => text.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([,;:!])(?=\p{L})/gu, '$1 ').replace(/\p{L}+/gu, word => RUN.test(word) ? word.replace(EACH, '$& ').trim() : word);
function wildreceipt(folder) {
  return ['train', 'test'].flatMap(part => readFileSync(path.join(folder, `${part}.txt`), 'utf8').split('\n').filter(Boolean).map((line, index) => {
    const boxes = JSON.parse(line).annotations.map(({ box, text, label }) => { const xs = box.filter((_, at) => at % 2 === 0), ys = box.filter((_, at) => at % 2); return { text: spaced(text), label, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }; });
    // A field counts only if the set gives one answer for it.
    const one = label => { const found = [...new Set(boxes.filter(box => box.label === label).map(box => squash(box.text)))]; return found.length === 1 ? found[0] : undefined; };
    return { name: `${part}-${index}`, lines: linesOf(boxes), truth: { vendor: one(1), date: one(7), total: one(23) }, order: /^\D*(?:1[3-9]|2\d|3[01])[/.-]\d{1,2}[/.-]/.test(one(7) ?? '') ? 'DMY' : 'MDY' };
  }));
}

const amount = text => { const found = amountsIn(text ?? ''); return found.length === 1 ? Number(found[0].number.replace(/,(?=\d{3})/g, '').replace(',', '.')) : /^\D*[\d,.]+\D*$/.test(text ?? '') ? Number(text.replace(/[^\d.]/g, '')) : NaN; };
/** At most 12 items, spread over the list. */
const some = list => { const step = Math.max(1, list.length / 12); return Array.from({ length: Math.min(12, list.length) }, (_, index) => list[Math.floor(index * step)]); };
/** Asks the checks about one answer: the value that passes, or the reasons for a review. */
function ask(doc, field, value) {
  const { data, review } = checkRecord(schema, { fields: { [field]: [{ value, line: null, page: 1 }] }, children: {} }, doc.lines, [{ page: 1, lines: [] }], { dateOrder: doc.order, century: 2000, dollar: 'USD' }, null);
  const own = review.filter(entry => entry.path === field);
  return data[field] !== null && !own.length ? { passed: data[field] } : { passed: null, reasons: own };
}

for (const [set, docs] of [['SROIE', sroie(sroieFolder)], ['WildReceipt', wildreceipt(wildFolder)]]) {
  const part = docs.filter((_, index) => index % 2 === (half === 'held' ? 1 : 0));
  console.log(`${set}, ${half} half: ${part.length} receipts`);
  for (const kind of Object.keys(FIELDS)) {
    const field = kind === 'date' ? 'issue_date' : kind; let right = 0, review = 0, unprinted = 0, wrong = 0, passed = 0;
    for (const doc of part) {
      const truth = doc.truth[kind]; if (!truth) continue;
      const cells = doc.lines.flatMap(line => line.segments.map(({ text }) => text));
      const printed = kind === 'total' ? [...new Map(cells.flatMap(amountsIn).filter(item => item.money).map(item => [item.number, item.text])).values()]
        : kind === 'date' ? [...new Map(cells.flatMap(datesIn).map(item => [squash(item.text).toLowerCase(), item.text])).values()]
        : [...new Set(doc.lines.slice(0, 8).flatMap(line => line.segments.map(({ text }) => text)).filter(text => /\p{L}{3}/u.test(text)).map(squash))];
      const isRight = text => kind === 'total' ? amount(text) === amount(truth) : kind === 'date' ? same(truth, text) : same(truth, text) || same(text, truth);
      const value = kind === 'vendor' ? squash(truth) : printed.find(isRight), found = value === undefined ? null : ask(doc, field, value);
      // The set gives a value that is not printed like this on the receipt.
      if (!found || found.reasons?.some(entry => entry.reason === 'not-found')) unprinted += 1;
      else if (found.passed === null) { review += 1; if (show) console.log(`  review ${kind} ${doc.name}: ${value} (${found.reasons.map(entry => entry.message).join(' ')})`); } else right += 1;
      if (found) for (const text of some(printed.filter(item => !isRight(item)))) {
        const other = ask(doc, field, text).passed;
        // The same day in another form is not another value.
        if (other !== null && other === found.passed) continue;
        wrong += 1; if (other === null) continue;
        passed += 1; if (show) console.log(`  passed ${kind} ${doc.name}: ${text}, right: ${truth}`);
      }
    }
    console.log(`  ${kind.padEnd(7)} right without a review ${right} of ${right + review} (${(100 * right / (right + review)).toFixed(1)}%), other printed values that pass ${passed} of ${wrong}, not printed as given ${unprinted}`);
  }
}
