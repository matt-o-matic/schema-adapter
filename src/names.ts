// Compares column names. Numbers and months are never close matches: "dependent 2" and
// "dependent", or "Jan" and "Feb", are different columns.

const SYNONYMS: Record<string, string> = {
  __proto__: null as never, // no inherited names, such as "constructor"
  no: 'number', num: 'number', nbr: 'number', nr: 'number', qty: 'quantity', amt: 'amount', addr: 'address', tel: 'phone',
  telephone: 'phone', mobile: 'phone', zip: 'postal', zipcode: 'postal', postcode: 'postal', dob: 'birthdate', birthday: 'birthdate',
  cust: 'customer', desc: 'description', mail: 'email', emp: 'employee', ee: 'employee', dept: 'department', org: 'organization',
  yr: 'year', mth: 'month', mo: 'month', mos: 'month', months: 'month', acct: 'account', bal: 'balance', mgr: 'manager',
  fname: 'first', lname: 'last', surname: 'last', forename: 'first', given: 'first', family: 'last', ref: 'reference', pct: 'percent',
  dt: 'date', cd: 'code', st: 'state', rgn: 'region', nm: 'name', mbr: 'member', stat: 'status', inv: 'invoice', po: 'purchaseorder'
};
const MONTHS: Record<string, string> = Object.create(null);
['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'].forEach((name, index) => {
  MONTHS[name] = MONTHS[name.slice(0, 3)] = `m${index + 1}`;
});
MONTHS.sept = 'm9';

export const normalizeName = (text: string): string => text
  .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Za-z])(\d)/g, '$1 $2').replace(/(\d)([A-Za-z])/g, '$1 $2')
  .toLowerCase().replace(/#/g, ' number ').replace(/%/g, ' percent ').replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export interface Name { plain: string; words: Set<string>; numbers: string; months: string; grams: Map<string, number> }

function bigrams(text: string): Map<string, number> {
  const grams = new Map<string, number>();
  for (let i = 0; i < text.length - 1; i++) {
    const gram = text.slice(i, i + 2);
    grams.set(gram, (grams.get(gram) ?? 0) + 1);
  }
  return grams;
}

export function parseName(label: string): Name {
  const plain = normalizeName(label);
  // "All 12 months" is one scope, not the number 12.
  const scoped = plain.replace(/\b(?:all 12|all twelve|12) (?:months?|mos?|mths?)\b|\ball (?:12|year|months)\b|\bfull year\b/g, ' allmonths ');
  // "Months covered 1" is January.
  const named = scoped.replace(/\b(months?(?: [a-z]+)?) (1[0-2]|[1-9])\b(?! \d)/, (_, words, number) => `${words} m${number}`);
  const parts = named.split(' ').filter(Boolean);
  const months = [...new Set(parts.map(part => part === 'allmonths' || /^m(?:1[0-2]|[1-9])$/.test(part) ? part : MONTHS[part]).filter(Boolean))].sort().join(',');
  const numbers = parts.filter(part => /^\d+$/.test(part)).map(Number).sort((a, b) => a - b).join(',');
  const words = new Set(parts.map(part => SYNONYMS[part] ?? MONTHS[part] ?? part));
  return { plain, words, numbers, months, grams: bigrams(plain) };
}

function dice(a: Name, b: Name): number {
  if (a.plain.length < 2 || b.plain.length < 2) return 0;
  let overlap = 0;
  for (const [gram, count] of a.grams) overlap += Math.min(count, b.grams.get(gram) ?? 0);
  return (2 * overlap) / (a.plain.length + b.plain.length - 2);
}

const overlapOf = (a: Set<string>, b: Set<string>): number => {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared;
};
const idWords = (words: Set<string>): Set<string> => new Set([...words].map(word => word === 'number' || word === 'code' ? 'id' : word));

/** How alike a target name and a source label are, from 0 to 1. */
export function nameSimilarity(target: Name, source: Name): number {
  if (!target.plain || !source.plain) return 0;
  if (target.plain === source.plain) return 1;
  if (target.months !== source.months) return 0;
  if (target.numbers !== source.numbers) {
    if (target.numbers && !(target.numbers === '1' && !source.numbers)) return 0;
    return Math.min(0.6, compareWords(target, source));
  }
  if (target.plain.replace(/ /g, '') === source.plain.replace(/ /g, '')) return 0.97;
  return compareWords(target, source);
}

function compareWords(a: Name, b: Name): number {
  const score = (left: Set<string>, right: Set<string>): number => {
    const shared = overlapOf(left, right);
    const all = left.size + right.size - shared || 1;
    if (shared === all) return 0.95;
    const subset = shared && shared === Math.min(left.size, right.size) ? 0.7 + 0.2 * (shared / all) : 0;
    return Math.max(shared / all, subset);
  };
  return Math.max(score(a.words, b.words), score(idWords(a.words), idWords(b.words)) * 0.93, dice(a, b) * 0.8);
}

// Words for who a column is about. "Employee covered" and "Spouse covered" are different columns.
const ROLES: Record<string, string> = Object.assign(Object.create(null), Object.fromEntries(Object.entries({
  main: 'employee ee emp member mbr subscriber insured self worker staff associate policyholder',
  spouse: 'spouse sp partner husband wife', dependent: 'dependent dependents dep child children ch kid son daughter',
  parent: 'parent mother father guardian', emergency: 'emergency', beneficiary: 'beneficiary',
  manager: 'manager mgr supervisor', customer: 'customer cust client buyer', vendor: 'vendor supplier seller', employer: 'employer', patient: 'patient', provider: 'provider'
}).flatMap(([role, words]) => words.split(' ').map(word => [word, role]))));
const rolesOf = (text: string): string => [...new Set(normalizeName(text).split(' ').map(word => ROLES[word]).filter(Boolean))].sort().join(',');

/** False if every name of a target is about a different person or party than the label. */
export function sameRole(names: string[], label: string): boolean {
  const wanted = rolesOf(label);
  return names.some(name => {
    const own = rolesOf(name);
    return own === wanted || (!own && wanted === 'main') || (!wanted && own === 'main');
  });
}

export const similarity = (a: string, b: string): number => nameSimilarity(parseName(a), parseName(b));
