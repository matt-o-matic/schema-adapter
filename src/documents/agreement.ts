// Compares independent readings of the picture of a receipt. Two equal readings and the rules for labels and sums prove a value.
// If a rule has a doubt, for example because no label names the total, a third reading must give the same value too.
// A value on which the readings do not agree goes to a person.
import { AdapterError } from '../errors.js';
import { normalizeName } from '../names.js';
import type { ModelProvider, ModelResponse, SchemaColumn, TableSchema } from '../types.js';
import { amountsIn, conceptOf, datesIn, decimalMark, labelIn, plainNumber, readAmounts } from './labels.js';
import { distance } from './lookalike.js';
import type { Line, Page } from './pages.js';
import type { Reading } from './second-look.js';
import { pool } from './split.js';
import { checkTotal, rankTotals } from './totals.js';
import { readFields, readTranscript } from './transcript.js';
import { dayOf, type Assume, type CheckedRecord, type RawRecord, type RecordReview, type ReviewReason } from './verify.js';

/** The answer of one reading. `names` are the other names of the business that this reading found. */
interface Answer { value: string | null; names: string[] }
/** `value` is undefined if the readings do not agree. `agreed` is true if no reading gave another value and at least three readings looked.
 * `rivals` are the values of the readings that differ. `misread` is true if they differ in one digit or letter only.
 * `backed` is true if something other than a reading of the model proves the value. */
interface Decision { value: string | null | undefined; agreed: boolean; rivals: string[]; misread: boolean; backed?: boolean; /** The readings spell a name in different ways. */ spelling?: boolean }

/** Reasons that a third reading can settle. "Which is the day and which is the month" is not one of them. */
const DOUBT = new Set<ReviewReason>(['not-found', 'not-readable', 'partial-text', 'label-mismatch', 'no-label', 'conflict', 'maybe-missed', 'total-mismatch', 'same-source']);
/** Reasons to think that a page has more than one document. */
const SEVERAL = new Set<ReviewReason>(['several-documents', 'side-by-side', 'page-missing', 'uncertain-boundary']);
const PAGE_NUMBER = /\b(?:page|pg\.?|seite|p[áa]gina)\s*\d+\s*(?:of|\/|von|de)\s*\d+/i;

const isNumeric = ({ type }: SchemaColumn): boolean => type === 'number' || type === 'integer';
const isDate = ({ type }: SchemaColumn): boolean => type === 'date' || type === 'datetime';
const isExact = (column: SchemaColumn): boolean => isNumeric(column) || isDate(column);
const isCurrency = ({ name }: SchemaColumn): boolean => /\bcurrency\b/.test(normalizeName(name));
const isNamed = (column: SchemaColumn, concept: string, kind: 'party' | 'money'): boolean => conceptOf([column.name, ...(column.aliases ?? [])], kind) === concept;
const isTotal = (column: SchemaColumn): boolean => isNumeric(column) && isNamed(column, 'total', 'money');
const lettersOf = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** The value alone: "2026-03-13 21:18" is a day, and "8.150 Ft (27.17 EUR)" is the first amount. */
function plain(column: SchemaColumn, text: string): string {
  if (isDate(column)) return datesIn(text)[0]?.text ?? text;
  const amounts = isNumeric(column) ? amountsIn(text) : [];
  return amounts.length > 1 ? amounts[0]!.text : text;
}
/** What two correct readings of one value have in common. */
function keyOf(column: SchemaColumn, text: string): string {
  if (isNumeric(column)) {
    const amount = amountsIn(text)[0];
    return `${amount?.negative ? '-' : ''}${(amount?.number ?? text).replace(/[.,]0{1,2}$/, '').replace(/\D/g, '').replace(/^0+(?=\d)/, '')}`;
  }
  if (!isDate(column)) return lettersOf(text);
  return plain(column, text).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+|(?<=\p{N})(?=\p{L})|(?<=\p{L})(?=\p{N})/u).filter(Boolean).map(part => part.replace(/^0+(?=\d)/, '')).join('-');
}

/** Compares the readings of one receipt. */
class Votes {
  constructor(private readonly assume: Assume, private readonly printed: Line[], private readonly copied: Line[]) {}

  private day(column: SchemaColumn, text: string): string | null {
    if (!isDate(column)) return null;
    try { return dayOf(plain(column, text), this.assume); } catch { return null; }
  }
  /** "Alder" and "Alder Cafe" are one name, and "5 May 2018" and "05/05/18" are one day. */
  same(column: SchemaColumn, a: string, b: string): boolean {
    const [one, two] = [keyOf(column, a), keyOf(column, b)];
    if (one === two) return true;
    if (isDate(column)) {
      // "29 OCT" is a part of "29 OCT 15".
      if (Math.min(one.length, two.length) > 3 && (one.startsWith(`${two}-`) || two.startsWith(`${one}-`))) return true;
      const day = this.day(column, a);
      return day !== null && day === this.day(column, b);
    }
    return !isNumeric(column) && Math.min(one.length, two.length) > 3 && (one.includes(two) || two.includes(one));
  }
  /** True if one reading can be a misread form of the other one. */
  close(column: SchemaColumn, a: string, b: string): boolean {
    // "25.00" and "25.80" have one other digit, also if "25.00" and "25" are the same amount.
    const keyWithCents = (text: string): string => /[.,]\d\d?$/.test(amountsIn(text)[0]?.number ?? '') ? (amountsIn(text)[0]!.number.replace(/([.,]\d)$/, '$10')).replace(/\D/g, '').replace(/^0+(?=\d)/, '') : `${keyOf(column, text)}00`;
    const [one, two] = isNumeric(column) ? [keyWithCents(a), keyWithCents(b)] : [keyOf(column, a), keyOf(column, b)];
    // "13/1/2023" is "13/11/2023" with one digit less.
    return isExact(column) ? (isDate(column) || one.length === two.length) && distance(one, two) <= 1 : Math.min(one.length, two.length) > 5 && distance(one, two) <= 2;
  }
  /** A name with one or two other letters is the same name to a reader. A number or a date with another digit is not. */
  alike(column: SchemaColumn, a: string, b: string): boolean { return this.same(column, a, b) || (!isExact(column) && this.close(column, a, b)); }
  private isCopied(text: string): boolean { return this.copied.some(line => line.text.includes(text)); }
  /** True if a name stands on the paper like this, on one line, also in two cells of it, or on two lines below each other. */
  private isName(text: string): boolean {
    const key = lettersOf(text);
    return this.isCopied(text) || (key.length > 3 && this.copied.some((line, at) => { if (line.text.length < 200 && lettersOf(line.text) === key) return true; const both = `${line.text} ${this.copied[at + 1]?.text ?? ''}`; return both.length < 200 && lettersOf(both) === key; }));
  }
  /** How often the lines show a value, without regard to spaces, marks and capital letters. */
  private count(column: SchemaColumn, text: string, lines: Line[]): number {
    const key = keyOf(column, text);
    if (key.length < 3) return 0;
    const shows = (cell: string): boolean => isNumeric(column) ? amountsIn(cell).some(amount => keyOf(column, amount.text) === key) : isDate(column) ? datesIn(cell).some(date => this.same(column, date.text, text)) : lettersOf(cell).includes(key);
    return lines.filter(line => line.segments.some(item => shows(item.text))).length;
  }

  decide(column: SchemaColumn, readings: Answer[]): Decision {
    const given = readings.flatMap(({ value }) => value === null ? [] : [value]);
    if (!given.length) return { value: null, agreed: readings.length > 2, rivals: [], misread: false };
    const supports = (reading: Answer, value: string): boolean => [...(reading.value === null ? [] : [reading.value]), ...reading.names].some(name => this.alike(column, name, value));
    const rivalsOf = (value: string): string[] => readings.flatMap(reading => reading.value !== null && !supports(reading, value) ? [reading.value] : []);
    // The text of OCR is one more reading, if it shows only one of the answers.
    const seen = given.map(value => this.count(column, value, this.printed) > 0);
    const votes = given.map((value, at) => readings.filter(reading => supports(reading, value)).length + (seen[at] && !given.some((other, index) => seen[index] && !this.same(column, value, other)) ? 1 : 0));
    const most = Math.max(...votes);
    // A receipt can show two names of its shop, so more than one name can be right. It has one total.
    const best = isExact(column) ? given.filter((_, index) => votes[index] === most) : given.filter((value, index) => votes[index]! > 1 && !rivalsOf(value).length);
    if (!best.length) best.push(...given.filter((_, index) => votes[index] === most));
    // Of "Alder" and "Alder Cafe", the form that more readings gave, and then the one that stands on the paper like this.
    const weight = (value: string): number => given.filter(other => keyOf(column, other) === keyOf(column, value)).length + ((isExact(column) ? this.isCopied(plain(column, value)) : this.isName(value)) ? 0.5 : 0);
    let chosen = best.reduce((top, item) => weight(item) > weight(top) ? item : top);
    // "Alder #082" for "Alder MD27": the part that all readings show is the name. "Alder George Street" can stand on two lines.
    if (!isExact(column) && !this.isName(chosen)) chosen = [...readings.flatMap(({ names }) => names).filter(name => this.isCopied(name)), ...this.copied.flatMap(line => line.segments.map(cell => cell.text))]
      .filter(name => lettersOf(name).length > 3 && lettersOf(chosen).includes(lettersOf(name))).sort((one, two) => lettersOf(two).length - lettersOf(one).length)[0] ?? chosen;
    const value = isExact(column) ? chosen : this.spelled(column, chosen, readings);
    if (value === null) return { value: undefined, agreed: false, rivals: [], misread: true };
    const rivals = rivalsOf(value), misread = rivals.length > 0 && rivals.every(rival => this.close(column, rival, value));
    const tie = best.some(other => !this.alike(column, other, value)) && (isExact(column) || rivals.length > 0);
    if (most < 2 || most < readings.length - given.length || tie) return { value: undefined, agreed: false, rivals, misread };
    const spelling = !isExact(column) && given.some(other => !this.same(column, other, value));
    return { value, agreed: readings.length > 2 && given.length > 1 && (!rivals.length || misread), rivals, misread, spelling };
  }

  /** The form of a name that most readings show, if they differ in one or two letters. Null if nothing else shows this form: two readings can
   * misread the same worn letter, and a model corrects a name that the shop spells in its own way. */
  private spelled(column: SchemaColumn, name: string, readings: Answer[]): string | null {
    const all = readings.map(({ value, names }) => [value, ...names].filter((item): item is string => item !== null));
    const forms = new Map([name, ...all.flat().filter(item => this.close(column, item, name))].map(item => [lettersOf(item), item]));
    if (forms.size < 2) return name;
    const votes = [...forms].map(([key, item]) => ({ key, item, votes: all.filter(own => own.some(other => lettersOf(other).includes(key))).length + (this.count(column, item, this.printed) > 0 ? 1 : 0) })).sort((one, two) => two.votes - one.votes);
    // "Alder" and "The Alder" are not two spellings.
    const [top] = votes, rivals = votes.filter(({ key }) => !key.includes(top!.key) && !top!.key.includes(key));
    if (!rivals.length) return top!.item;
    // The second reading copied the address too, so its own spelling of the address proves nothing for its own spelling of the name.
    const second = (all[1] ?? []).map(lettersOf);
    const addressed = [top!, ...rivals].filter(({ key, item }) => hasAddress(item, this.printed) || (!second.some(own => own.includes(key)) && hasAddress(item, this.copied)));
    if (addressed.length === 1) return addressed[0]!.item;
    return top!.votes > rivals[0]!.votes && this.shows(top!.key, rivals.map(({ key }) => key)) ? top!.item : null;
  }
  /** True if the text of OCR is more like this spelling than like the others. OCR can misread other letters of the name, and the name can go on in the next line. */
  private shows(key: string, rivals: string[]): boolean {
    // The input is not trusted: a page has no limit for its lines, and a model can return anything.
    if (key.length > 100 || rivals.length > 6) return false;
    const text = this.printed.slice(0, 400).map(line => lettersOf(line.text.slice(0, 100))), places = text.map((line, at) => line + (text[at + 1] ?? ''));
    const errors = (name: string): number => Math.min(...places.map(place => misreadIn(name, place)));
    const own = errors(key);
    return own <= Math.max(1, key.length / 8) && rivals.every(rival => own < errors(rival));
  }

  /** True if something other than a reading of the model proves a value: the text of OCR or the sums. */
  backed(column: SchemaColumn, value: string, lines: Line[]): boolean {
    return this.count(column, value, this.printed) > 0 || this.proof(column, value, lines) === 'proven';
  }
  /** True if OCR read the digit on which two dates differ, although it misread one other character of the date: "05/20/201¢" shows the day 20 and not 29. */
  showsDigit(column: SchemaColumn, value: string, rivals: string[]): boolean {
    if (!isDate(column)) return false;
    const [own, ...others] = [value, ...rivals].map(text => plain(column, text));
    if (own!.replace(/\D/g, '').length < 6 || others.some(other => other.length !== own!.length)) return false;
    const like = (text: string, other: string): boolean => {
      const places = [...text].flatMap((mark, at) => mark === other[at] ? [] : [at]);
      return this.printed.some(line => line.segments.some(cell => {
        for (let from = 0; from + text.length <= cell.text.length; from++) {
          if (places.some(at => cell.text[from + at] !== text[at])) continue;
          let wrong = 0;
          for (let at = 0; at < text.length && wrong < 2; at++) if (cell.text[from + at] !== text[at]) wrong += 1;
          if (wrong < 2) return true;
        }
        return false;
      }));
    };
    return others.length > 0 && others.every(other => own !== other && like(own!, other) && !like(other, own!));
  }
  /** What the sums say about a total. */
  proof(column: SchemaColumn, value: string, lines: Line[]): 'proven' | 'likely' | 'other' | undefined {
    const number = this.number(value, lines);
    return !isTotal(column) || number === null ? undefined : checkTotal(rankTotals(lines, decimalMark(lines)), number);
  }
  private number(value: string, lines: Line[]): number | null {
    const number = plainNumber(amountsIn(value)[0]?.number ?? '', decimalMark(lines));
    return number ? Number(number) : null;
  }
  /** The sums are a better proof than the number of readings. If they prove a total that differs in one digit, and not the chosen one, the proven total counts. */
  bySums(column: SchemaColumn, decision: Decision, lines: Line[]): Decision {
    const { value, rivals, misread } = decision;
    if (!value || !misread || !isTotal(column) || this.proof(column, value, lines) === 'proven') return decision;
    const proven = rivals.find(rival => this.proof(column, rival, lines) === 'proven');
    if (proven === undefined) return decision;
    return { ...decision, agreed: false, value: this.settles(proven, [value], column, lines) ? proven : undefined, rivals: [value, ...rivals.filter(rival => !this.same(column, rival, proven))] };
  }
  /** True if the sums prove this total and not the total of the other reading. A larger amount is a tip, a fee or cash, and only cash gives change. */
  settles(value: string, rivals: string[], column: SchemaColumn, lines: Line[]): boolean {
    if (this.proof(column, value, lines) !== 'proven') return false;
    const own = this.number(value, lines)!, change = rankTotals(lines, decimalMark(lines)).find(item => Math.abs(item.value - own) < 0.0051)?.change;
    return rivals.every(rival => !['proven', 'likely'].includes(this.proof(column, rival, lines) ?? '') && ((this.number(rival, lines) ?? Infinity) < own || Boolean(change)));
  }
}

/** An invoice for a company has the address of a customer, and a due date or an order number. Such a page has its own second look. */
function isInvoice(lines: Line[]): boolean {
  const has = (test: (text: string) => boolean): boolean => lines.some(line => line.segments.some(({ text }) => test(text)) || test(line.text));
  return has(text => labelIn(text, 'party')?.concept === 'customer') && has(text => (labelIn(text, 'date')?.concept === 'due' && datesIn(text).length > 0) || /\bp\.?\s?o\.?\s*(?:#|no\b|number)|\bpurchase\s+order\b/i.test(text));
}
/** The records of each page that is a picture of one or more receipts. */
function picturesOf(found: (Reading | null)[], pages: Map<number, Page>): { page: Page; items: Reading[] }[] {
  return [...pages.values()].flatMap(page => {
    const items = found.filter((item): item is Reading => Boolean(item?.numbers.includes(page.page)));
    // Two receipts side by side can have the same lines.
    const lines = new Set(items.flatMap(({ record }) => record.segments.flatMap(segment => segment.lines.map(line => line.id))));
    const whole = items.length > 0 && items.every(item => item.numbers.length === 1) && lines.size === page.lines.length;
    return whole && page.images?.length && !isInvoice(page.lines) ? [{ page, items }] : [];
  });
}
/** OCR can make two records from one receipt, if a slip of a card or a fold is in the middle. This puts them together. */
function joined([item, ...others]: Reading[]): Reading {
  if (!others.length) return item!;
  const all = [item!, ...others];
  const fields = Object.fromEntries(Object.entries(item!.raw.fields).map(([name]) => [name, all.flatMap(({ raw }) => raw.fields[name]?.filter(entry => entry.value) ?? []).slice(0, 1)]));
  const children = Object.fromEntries(Object.entries(item!.raw.children).map(([name, rows]) => [name, all.map(({ raw }) => raw.children[name] ?? []).reduce((most, own) => own.length > most.length ? own : most, rows)]));
  return Object.assign(item!, { raw: { fields, children }, lines: [...new Map(all.flatMap(({ lines }) => lines).map(line => [line.id, line])).values()].sort((one, two) => one.id - two.id) });
}

/** The number of wrong, missing and extra letters in the part of a text that is most like a name. */
function misreadIn(name: string, text: string): number {
  let row = new Array<number>(text.length + 1).fill(0);
  for (let at = 1; at <= name.length; at++) {
    const next = [at];
    for (let to = 1; to <= text.length; to++) next.push(Math.min(row[to]! + 1, next[to - 1]! + 1, row[to - 1]! + (name[at - 1] === text[to - 1] ? 0 : 1)));
    row = next;
  }
  return Math.min(...row);
}
/** True if the web or mail address on the receipt has this name in it, such as "service@alder.example". */
function hasAddress(name: string, lines: Line[]): boolean {
  const key = lettersOf(name);
  return key.length > 3 && lines.some(({ text }) => text.length < 300 && /@|www\b|https?:|\.\p{L}{2,4}(?!\p{L})/iu.test(text) && text.toLowerCase().replace(/[^\p{L}\p{N}@./]/gu, '').split(/[@/]/).some(part => part.includes(key)));
}

const entriesOf = (checked: CheckedRecord, path: string): RecordReview[] => checked.review.filter(entry => entry.path === path);
const passes = (checked: CheckedRecord, path: string): boolean => (checked.data[path] ?? null) !== null && !entriesOf(checked, path).length;

function withText(lines: Line[], wrong: string, right: string): Line[] {
  return lines.map(line => {
    if (!line.text.includes(wrong)) return line;
    const segments = line.segments.map(item => ({ ...item, text: item.text.replace(wrong, right) }));
    return { ...line, segments, text: segments.map(item => item.text).join('  ') };
  });
}

interface State { raw: RawRecord; lines: Line[]; decisions: Map<string, Decision> }
/** The values on which the readings agree, and the lines of the second reading with these values. */
function compare(columns: SchemaColumn[], readings: Map<string, Answer[]>, item: Reading, page: Page, copied: Line[], assume: Assume): State {
  return readAmounts(copied, () => {
    // The lines of the record can hold words that the first answer corrected, so the text of the page counts.
    const votes = new Votes(assume, page.lines, copied);
    const decisions = new Map<string, Decision>();
    let lines = copied;
    const fields: RawRecord['fields'] = {};
    for (const column of columns) {
      const own = readings.get(column.name)!;
      let decision = votes.bySums(column, votes.decide(column, own), lines);
      const { value, rivals, misread } = decision;
      let text = value ? plain(column, value) : null;
      if (value && text) {
        let next = lines;
        const second = [own[1]!.value, ...own[1]!.names].find(item => item !== null && keyOf(column, item) !== keyOf(column, value) && votes.close(column, value, item));
        if (second && !lines.some(line => line.text.includes(text!))) next = withText(lines, plain(column, second), text);
        else if (isDate(column) && !lines.some(line => line.text.includes(text!))) {
          // "Nov 05" and "2024" stand on two lines, and "11/05/24" stands in another place.
          text = lines.flatMap(line => line.segments.flatMap(cell => datesIn(cell.text))).find(date => votes.same(column, date.text, value))?.text ?? text;
        }
        const backed = votes.backed(column, value, next);
        decision = { ...decision, backed };
        // Two readings can show the same wrong digit or letter of a small or worn print. If nothing else shows the date, the total or the name, all readings must give it.
        const unseen = !backed && own.length > 2 && own.some(reading => reading.value === null);
        const refused = !rivals.length ? unseen && (isDate(column) || isTotal(column) || !isExact(column))
          : misread ? isExact(column) && !backed && !votes.showsDigit(column, value, rivals)
          : isTotal(column) ? !votes.settles(value, rivals, column, next)
          : isExact(column) ? isDate(column) && !backed
          // The readings chose two names. Both are names of the business, or OCR shows the one that more readings give.
          : (!backed && rivals.some(rival => !own.some(({ names }) => names.some(name => votes.alike(column, name, rival)))))
            // The address on the receipt shows the other one.
            || (!hasAddress(value, lines) && rivals.some(rival => hasAddress(rival, lines)));
        if (refused) decision = { ...decision, value: undefined, agreed: false };
        else lines = next;
      }
      decisions.set(column.name, decision);
      fields[column.name] = [{ value: decision.value === undefined ? null : text, line: null, page: page.page }];
    }
    return { raw: { ...item.raw, fields: { ...item.raw.fields, ...fields }, agreed: new Set([...decisions].filter(([, { agreed }]) => agreed).map(([name]) => name)) }, lines, decisions };
  });
}

/** One record from the checks on the text of OCR and the checks on the second reading. */
function merged(schema: TableSchema, first: CheckedRecord, second: CheckedRecord, decisions: Map<string, Decision>, readings: Map<string, Answer[]>): CheckedRecord {
  const out: CheckedRecord = { data: { ...second.data }, children: {}, sources: {}, review: second.review.filter(entry => entry.path === null), checks: second.checks };
  for (const { name } of schema.columns) {
    const decision = decisions.get(name);
    if (decision && decision.value === undefined) {
      const given = [...new Set(readings.get(name)!.flatMap(({ value }) => value ?? []))];
      out.data[name] = null;
      out.review.push({ path: name, reason: 'conflict', message: given.length > 1 ? `The readings of the picture differ: ${given.map(text => `"${text.slice(0, 60)}"`).join(', ')}.` : `Not every reading of the picture shows "${given[0]!.slice(0, 60)}".`, candidate: given[0]!.slice(0, 300) });
      continue;
    }
    const from = !passes(second, name) && passes(first, name) && !decision?.rivals.length && !entriesOf(second, name).some(entry => entry.reason === 'total-mismatch') ? first : second;
    out.data[name] = from.data[name] ?? null;
    if (from.sources[name]) out.sources[name] = from.sources[name];
    out.review.push(...entriesOf(from, name));
  }
  for (const { name } of schema.children ?? []) {
    const own = (path: string | null): boolean => path !== null && (path === name || path.startsWith(`${name}[`));
    // The first check has its entry for a wrong sum at the subtotal or the total, and these come from the second one. An item that is left out must not be lost with it.
    const entries = (checked: CheckedRecord): RecordReview[] => {
      const list = checked.review.filter(entry => own(entry.path));
      const wrong = checked.checks.find(({ ok, sum, equals, expected }) => ok === false && sum.some(part => part.replace(/^-/, '').startsWith(`${name}.`)) && !(typeof expected === 'number' && typeof out.data[equals] === 'number' && Math.abs(expected - (out.data[equals] as number)) < 0.055));
      const isMarked = [...list, ...out.review].some(entry => entry.reason === 'total-mismatch');
      return !wrong || isMarked ? list : [...list, { path: name, reason: 'total-mismatch', message: `${wrong.equals} is ${wrong.actual}, but ${wrong.sum.join(' + ')} is ${wrong.expected}.`, candidate: String(wrong.actual) }];
    };
    const [one, two] = [entries(first), entries(second)], from = two.length <= one.length ? second : first;
    out.children[name] = from.children[name]!;
    out.review.push(...(from === second ? two : one));
    for (const [path, source] of Object.entries(from.sources)) if (own(path)) out.sources[path] = source;
  }
  return out;
}

export interface AgreementOptions { provider: ModelProvider; concurrency: number; signal?: AbortSignal; onUsage: (usage: ModelResponse['usage']) => void }

/** `settled` are the records that have more than one reading. `absorbed` are the positions of records that are a part of another one. */
export interface Agreement { settled: Set<Reading>; absorbed: Set<number> }

/** Reads the picture of each receipt again and compares the readings. */
export async function compareReadings(schema: TableSchema, found: (Reading | null)[], pages: Map<number, Page>, assume: Assume, { provider, concurrency, signal, onUsage }: AgreementOptions): Promise<Agreement> {
  const settled = new Set<Reading>(), absorbed = new Set<number>();
  const columns = schema.columns.filter(column => !isCurrency(column));
  const vendor = columns.find(column => !isExact(column) && isNamed(column, 'vendor', 'party'))?.name;
  // More readings cost several times as much as the first one. They are not necessary if the text of OCR and the sums prove every value of it.
  const isProven = ({ checked, record }: Reading): boolean => !checked.review.length && !record.flags.length
    && columns.every(column => (checked.data[column.name] ?? null) !== null || !(isDate(column) || isTotal(column) || column.name === vendor));
  await pool(picturesOf(found, pages), concurrency, async ({ page, items }) => {
    if (items.length === 1 && isProven(items[0]!)) return;
    try {
      const second = await readTranscript(provider, page, schema.columns, { signal, onUsage });
      if (!second.lines.length || (items.length > 1 && second.receipts !== 1)) return;
      const item = joined(items);
      const own = item.check;
      const readings = new Map(columns.map(({ name }): [string, Answer[]] => [name, [
        { value: item.raw.fields[name]?.find(entry => entry.value?.trim())?.value?.trim() ?? null, names: [] },
        { value: second.answers.get(name) ?? null, names: name === vendor ? second.names : [] }
      ]]));
      let state = compare(columns, readings, item, page, second.lines, assume);
      const checked = own(assume, state.lines, state.raw, item.number), again = own(assume, item.lines, { ...state.raw, agreed: undefined }, item.number);
      const partsWhere = (ok: boolean): Set<string> => new Set(checked.checks.filter(check => check.ok === ok).flatMap(check => [check.equals, ...check.sum.map(name => name.replace(/^-/, ''))]));
      const wrong = partsWhere(false), proven = partsWhere(true);
      const isOpen = (column: SchemaColumn): boolean => {
        const { name } = column, { value, rivals, backed, spelling } = state.decisions.get(name)!;
        const alone = Boolean(value) && !backed && !proven.has(name) && (isDate(column) || isTotal(column) || name === vendor);
        return value === undefined || rivals.length > 0 || spelling || alone || wrong.has(name) || (!passes(again, name) && entriesOf(checked, name).some(entry => DOUBT.has(entry.reason)));
      };
      // The amounts prove each other, so they are read together.
      const money = columns.some(column => isNumeric(column) && isOpen(column));
      const open = columns.filter(column => isOpen(column) || (money && isNumeric(column)));
      if (open.length) {
        const { answers, names } = await readFields(provider, page, open, { signal, onUsage });
        for (const { name } of open) readings.get(name)!.push({ value: answers.get(name) ?? null, names: name === vendor ? names : [] });
        state = compare(columns, readings, item, page, second.lines, assume);
      }
      const { raw, lines, decisions } = state;
      // One receipt prints many numbers: of the shop, the till, the table and the sale.
      if (second.receipts === 1 && !lines.some(line => PAGE_NUMBER.test(line.text))) item.record.flags = item.record.flags.filter(({ reason }) => !SEVERAL.has(reason));
      item.raw = raw;
      item.check = (options, within, values, number) => merged(schema, own(options, within, { ...values, agreed: undefined }, number), own(options, lines, raw, number), decisions, readings);
      item.checked = item.check(assume, item.lines, raw, item.number);
      settled.add(item);
      for (const other of items.slice(1)) { const at = found.indexOf(other); absorbed.add(at); found[at] = null; }
    } catch (error) {
      // The first answer stays, and its values stay in the review.
      if (!(error instanceof AdapterError) || error.code === 'ABORTED' || signal?.aborted) throw error;
    }
  });
  return { settled, absorbed };
}
