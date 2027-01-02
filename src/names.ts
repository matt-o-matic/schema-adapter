// Compares column names. Numbers and months are never close matches: "dependent 2" and
// "dependent", or "Jan" and "Feb", are different columns.

const SYNONYMS: Record<string, string> = {
  __proto__: null as never, // no inherited names, such as "constructor"
  no: 'number', num: 'number', nbr: 'number', nr: 'number', qty: 'quantity', amt: 'amount', addr: 'address', tel: 'phone',
  telephone: 'phone', mobile: 'phone', zip: 'postal', zipcode: 'postal', postcode: 'postal', dob: 'birthdate', birthday: 'birthdate',
  cust: 'customer', desc: 'description', mail: 'email', emp: 'employee', ee: 'employee', dept: 'department', org: 'organization',
  yr: 'year', mth: 'month', mo: 'month', mos: 'month', months: 'month', acct: 'account', bal: 'balance', mgr: 'manager',
  fname: 'first', lname: 'last', surname: 'last', forename: 'first', given: 'first', family: 'last', ref: 'reference', pct: 'percent',
  dt: 'date', cd: 'code', st: 'state', rgn: 'region', nm: 'name', mbr: 'member', stat: 'status', inv: 'invoice', po: 'purchaseorder',
  empl: 'employee', hrs: 'hours', tot: 'total', orig: 'original', beg: 'start', begin: 'start', beginning: 'start', reg: 'regular', ot: 'overtime', fed: 'federal', wk: 'week'
};
const MONTHS: Record<string, string> = Object.create(null);
['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'].forEach((name, index) => {
  MONTHS[name] = MONTHS[name.slice(0, 3)] = `m${index + 1}`;
});
MONTHS.sept = 'm9';

/** Templates say which columns a person can leave empty, as in "Part number (optional)". */
const OPTIONAL = /[([（](?:optional|required|mandatory|opt|req|可选|必填|选填)\.?[)\]）]/gi;
export const normalizeName = (text: string): string => text.replace(OPTIONAL, ' ')
  .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Za-z])(\d)/g, '$1 $2').replace(/(\d)([A-Za-z])/g, '$1 $2')
  .toLowerCase().replace(/#/g, ' number ').replace(/%/g, ' percent ').replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Words that are common in column names. They tell a row of names from a row of values, and they
// say nothing about the owner of a file.
const COLUMN_WORDS = new Set(`account address amount assembly balance barcode batch bill bin birthdate brand budget building category city class client code color colour
  comment comments company condition contact cost count country county currency customer date delivery department description designator dimensions discount district division due
  duration ean email employee end family finish first footprint grade gross group gtin height hours id image inventory invoice item items job kind last length level line link list
  location lot make manufacturer material materials maximum members minimum model month moq mpn msrp name net note notes number order origin owner pack package page part parts percent percentage phase
  phone pieces position postal price priority product project purchaseorder quantity rate reason reference region remark remarks required retail revision role room row sale sales school section sector
  serial series service sex shelf shop site size sku source specification staff start state status stock store street style sub subtotal supplier surface task tax team thickness time title total
  type unit units uom upc url value vendor version vessel volume warehouse website weight wholesale width year zone
  anzahl artikel artikelnummer bezeichnung beschreibung betrag datum einheit einzelpreis farbe gesamtpreis gewicht gruppe hersteller kategorie kunde lieferant menge nummer preis stadt strasse summe
  cantidad categoría categoria cliente código codigo descripción descripcion fecha importe marca nombre precio proveedor referencia teléfono telefono unidad
  adresse article client désignation designation fournisseur marque montant nom poids prix quantité quantite référence unité unite ville
  articolo codice descrizione fornitore prezzo quantità quantita data descrição descricao fornecedor nome preço preco quantidade valor
  aantal bedrag leverancier naam omschrijving prijs
  piece each reqd needed sr sl mfr mfg manuf pn component components device symbol datasheet tolerance voltage rating extended desc distributor manufacture gender
  refs designators footprints val ext avail available purch cat catalog catalogue doc docs partnumber partno manf alternative alternate substitute substitution
  file drawing drawings pdf dxf stl cad coating covering cny eur gbp inr jpy rmb usd
  author artist writer illustrator translator editor publisher imprint album genre platform edition isbn issn issue format binding pages language label tracks director publication published released
  handle tags variant seller bid bids aisle rack onhand reorder threshold sold ordered received opening closing ingredients allergens calories flavor flavour producer grower abv species genus cultivar variety cas formula purity hazard concentration
  titel autor verlag titre auteur éditeur editeur título titulo editorial titolo autore editore schrijver uitgever
  序号 编号 编码 位号 项目 类别 分类 类型 名称 品名 商品名称 产品名称 物料 物料名称 物料编码 材料 材质 规格 型号 规格型号 参数 描述 说明 封装 品牌 厂家 厂商 制造商 供应商 店铺 店铺名称 数量 用量 单位 单价 价格 总价 金额 合计 小计 重量 尺寸 颜色 图片 链接 网址 购买链接 备注 日期
  番号 部品番号 品番 部品名 名前 個数 数 単位 単価 金額 備考 材質 仕様 メーカー 품번 품명 규격 수량 단위 단가 금액 비고
  номер позиция обозначение наименование количество единица цена сумма материал производитель поставщик примечание описание артикул ссылка`.split(/\s+/));
const LINK_WORDS = new Set(['of', 'the', 'a', 'and', 'or', 'per', 'in', 'by', 'to', 'for', 'de', 'du', 'des', 'der', 'von', 'pro']);

const columnWords = (label: string): string[] => normalizeName(label).split(' ').map(word => SYNONYMS[word] ?? word).filter(word => word && !LINK_WORDS.has(word));

/** True if the text reads like the name of a column, such as "Unit price" or "Part no.". */
export function readsLikeColumnName(label: string): boolean {
  if (label.length > 40 && label.trim().replace(/\s+/g, ' ').length > 40) return false;
  const words = columnWords(label);
  return words.length > 0 && words.length <= 4 && words.filter(word => COLUMN_WORDS.has(word)).length * 2 >= words.length;
}

/** True if every word is a common column word or one of the words in `known`. */
export const hasOnlyKnownWords = (label: string, known: Set<string>): boolean => columnWords(label).every(word => COLUMN_WORDS.has(word) || known.has(word));

/** Hides every word that is not a common column word or one of the words in `known`. */
export const hideOtherWords = (label: string, known: Set<string>, hide: (word: string) => string): string =>
  label.replace(/[\p{L}\p{M}\p{N}]+/gu, word => /\p{L}/u.test(word) && hasOnlyKnownWords(word, known) ? word : hide(word));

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
  main: 'employee ee emp empl member mbr subscriber insured self worker staff associate policyholder',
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

/** "Part", "Item" or "Component name", but not "Part number". */
export const PART_NAME = /^(?:(?:part|item|component|product|article|material) ?)?(?:name|part|item|component|product|article|title|designation|description)s?$/;

const anyOf = (...names: string[]): RegExp => new RegExp(`^(?:${names.join('|')})$`);
const PART_WORD = '(?:(?:part|item|component|product|article|material) ?)?';
const PART_WORD_ZH = '(?:商品|产品|產品|物料|存货|货品|零件|材料|器件|元件|元器件|部件|配件)?';
/** These words can be the name of a part and its description. */
const EITHER = ['(?:artikel|teile|material|produkt)?(?:bezeichnung|benennung)', 'denominaci[oó]n|d[eé]signation|libell[eé]|denominazione|designa[cç][aã]o|benaming|ben[aä]mning|betegnelse'];
/** The name of a part, also in other languages. "Supplier name" and "Project name" are not among them. */
export const IS_NAME = anyOf(`${PART_WORD}(?:name|title|designation)`, `${PART_WORD_ZH}(?:名称|名稱|品名)`, '(?:部品|製品|商品)(?:名|名称)|品名|名前|(?:부품|제품|품목)?명칭|(?:부품|제품|품목|품)명',
  '(?:наименование|название)(?: (?:товара|изделия|детали|компонента|материала))?', '(?:artikel|teile|material|produkt)?name', 'nombre|nom|nome|naam|nazwa|n[aá]zev|namn|navn', ...EITHER);
export const IS_DESCRIPTION = anyOf(`${PART_WORD}(?:description|desc)`, `${PART_WORD_ZH}描述`, 'описание(?: (?:товара|изделия|детали|компонента|материала))?', '(?:artikel|teile|material|produkt)?beschreibung',
  'descripci[oó]n|descrizione|descri[cç][aã]o|omschrijving|opis|popis|beskrivning|beskrivelse', ...EITHER);
export const describes = (label: string): boolean => [IS_NAME, IS_DESCRIPTION].some(names => names.test(normalizeName(label)));
