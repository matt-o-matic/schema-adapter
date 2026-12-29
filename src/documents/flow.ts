// How the amounts of a document lead to its total: "Total 45.00, Tip 9.00, Total 54.00".
import { amountsIn, labelAt, plainNumber } from './labels.js';
import type { Line } from './pages.js';

export interface At { index: number; segment: number; start: number }
export interface Step extends At {
  concept: string | null;
  value: number;
  /** The line of the label. */
  labelIndex: number;
}

/** Amounts that a document adds to a total or takes off it. */
const ADDED = new Set(['tax', 'tip', 'fee', 'shipping', 'rounding', 'discount']);
export const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.0051;
export const isBefore = (a: At, b: At): boolean => a.index !== b.index ? a.index < b.index : a.segment !== b.segment ? a.segment < b.segment : a.start < b.start;

/** What the labeled amounts in a part of the document add to a total: tax, a tip, fees, shipping and rounding, less a discount. */
function added(steps: Step[]): number[] {
  const used = steps.filter(item => ADDED.has(item.concept ?? '') && item.value !== 0).slice(0, 12);
  if (!used.length) return [];
  const taxes = used.filter(item => item.concept === 'tax');
  const different = used.filter((item, at) => used.findIndex(other => other.concept === item.concept && other.value === item.value) === at);
  // "State tax 1.00, City tax 2.00, Total tax 3.00" has the same tax twice.
  const lists = [used, different, ...(taxes.length > 1 ? [used.filter(item => item.concept !== 'tax' || item === taxes.at(-1))] : [])];
  const sums = lists.flatMap(list => {
    const sum = list.filter(item => item.concept !== 'rounding').reduce((all, item) => all + (item.concept === 'discount' ? -Math.abs(item.value) : item.value), 0);
    // A receipt often prints the rounding without its sign.
    const rounding = list.filter(item => item.concept === 'rounding' && Math.abs(item.value) < 1).at(-1)?.value ?? 0;
    return [sum + rounding, sum - rounding, sum];
  });
  return [...new Set(sums)].filter(sum => Math.abs(sum) > 0.0001);
}

export interface Flow {
  /** Every amount outside the line items in reading order, with its label. */
  steps: Step[];
  valueAt(place: At): number | null;
  between(from: At, to?: At): Step[];
  /** True if the amounts between two places explain the difference of their values. */
  leadsTo(from: At & { value: number }, to: At & { value: number }): boolean;
  /** The next amount on the line, if it has no label of its own. */
  nextOnLine(place: At): Step | undefined;
}

export function amountFlow(lines: Line[], mark: '.' | ',' | 'mixed' | null): Flow {
  const steps = lines.flatMap((line, index) => line.segments.flatMap(({ text }, segment) => amountsIn(text).filter(amount => amount.money).flatMap(amount => {
    const plain = plainNumber(amount.number, mark);
    if (plain === null) return [];
    const label = labelAt(lines, index, segment, amount.start, 'money');
    return [{ index, segment, start: amount.start, concept: label?.concept ?? null, labelIndex: label?.index ?? index, value: Number(plain) * (amount.negative ? -1 : 1) }];
  })));
  const placeOf = (place: At): number => steps.findIndex(item => item.index === place.index && item.segment === place.segment && item.start === place.start);
  const between = (from: At, to?: At): Step[] => steps.filter(item => isBefore(from, item) && (!to || isBefore(item, to)));
  return {
    steps, between,
    valueAt: place => steps[placeOf(place)]?.value ?? null,
    leadsTo: (from, to) => isBefore(from, to) && added(between(from, to)).some(sum => near(from.value + sum, to.value)),
    nextOnLine: place => { const at = placeOf(place); const next = at < 0 ? undefined : steps[at + 1]; return next?.index === place.index && next.concept === null ? next : undefined; }
  };
}
