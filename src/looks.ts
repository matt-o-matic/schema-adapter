// Says what the values of a column look like, in words from one fixed list. All values are read on
// this computer. The words can go to a provider in a masked request, because they name a kind of
// value and never a value. Parts lists need them most: "Customer Reference" can hold R1, R2.
import { isBlank, toText } from './ops.js';
import { normalizeName } from './names.js';
import type { Cell, SchemaColumn, Table } from './types.js';

export const LOOKS = [
  'reference designators', 'package codes', 'component values', 'web addresses', 'makers of parts',
  'shops and distributors', 'order codes of a distributor', 'row numbers', 'units of measure', 'names of files'
] as const;
export type Look = typeof LOOKS[number];

const LONGEST = 1000;
const SAMPLE = 1000;

const DESIGNATOR = /^[-+=]?([A-Z]{1,5})(?:[-_]\d{1,4}[A-Z]?|\d{1,4}[A-Z]?(?:(?:-|–|\.{2,3})[A-Z]{0,5}\d{1,4})?)$/i;
/** A list for several boards can mark each one, as in main_C18. */
const BOARD_MARK = /^[A-Z0-9]{1,8}_(?=[A-Z]{1,5}\d)/i;
/** Resistors, capacitors, inductors, diodes, transistors, chips and connectors: a board has several of them. */
const BOARD_PARTS = new Set(['R', 'C', 'L', 'D', 'Q', 'U', 'IC', 'J', 'JP', 'CN', 'LED', 'SW', 'X', 'Y', 'P', 'F', 'FB', 'K', 'T', 'TP', 'RN', 'CON', 'M', 'S', 'W', 'H', 'BT', 'TR', 'V', 'ZD', 'TVS', 'XTAL']);

const CHIP_SIZE = /(?:^[A-Z]{0,6}|[^A-Z0-9][A-Z]{0,4})(?:01005|0201|0402|0603|0805|1206|1210|1806|1808|1812|2010|2220|2512|3216|3528|6032|7343)[A-Z]?(?:$|[^A-Z0-9])/i;
const CHIP_NUMBER = /^0?(?:1005|201|402|603|805|1206|1210|1806|1808|1812|2010|2220|2512)$/;
const CASE_NAME = /(?:^|[^A-Z])(?:[A-Z]{0,2}(?:SOT|SOIC|SSOP|SOP|SON|QFN|DFN|QFP|BGA|DIP|SIP|LGA|DPAK|D2PAK)|WLCSP|SOD|SOJ|PLCC|SM[ABC]|CASE)[-_ ]?\d|(?:^|[^A-Z])(?:SM[ABC]|DPAK|D2PAK|THT|SMD|SMT|PINHEADER|PINHD)(?:$|[^A-Z])/i;
/** The names of IPC-7351 for a land pattern, such as RESC1608X55 and SOIC127P600X175-8. */
const LAND_PATTERN = /(?:^|[^A-Z])(?:(?:RES|CAP|IND|LED|DIO|FUS|OSC|XTAL|BEAD)[A-Z]{0,4}\d{4,8}X\d|[A-Z]{2,5}\d{2,3}P\d{3,5}X\d)/i;
/** Two letters can be a word, so these must be capitals next to the number. */
const SHORT_CASE_NAME = /(?:^|[^A-Za-z])(?:DO|TO|SC|HC|SO)[-_]?\d/;
const COMPONENT_VALUE = /^[<±~]?\d+(?:[.,]\d+)?\s?(?:(?:[pnuµμm]|Meg|[kKMG])\s?(?:F|H|Hz|Ω|Ω|ohms?|R|V|A|W)?|(?:Hz|Ω|Ω|ohms?|R|V|A|W)|[pnuµμkKMRrV]\d{1,2})(?![A-Za-z0-9])/;
/** 27 and 3G fit the form of a value too, so a column needs some with a unit of electronics. */
const SURE_VALUE = /^[<±~]?\d+(?:[.,]\d+)?\s?(?:[pnuµμ]|[pnuµμmkKM]?(?:F|H|Hz|Ω|Ω|ohms?)|[kK]|R)(?![A-Za-z0-9])|^\d+[pnuµμkKRr]\d{1,2}$/;
/** 1A, 2F and 1H are codes of a form or a class. They would also be one ampere, two farads and one henry, but a list of parts has longer values too. */
const SHORT_CODE = /^\d[A-Z](?![A-Za-z0-9])/;
const DATE_OR_YEAR = /^\d{1,4}[-/.](?:\d{1,2}|[A-Za-z]{3,9})(?:[-/.]\d{2,4})?(?:$|[T ])/;
const WEB_ADDRESS = /^(?:https?:\/\/|www\.)\S|^[a-z0-9-]+(?:\.[a-z0-9-]+){1,3}\/\S/i;
const FILE_NAME = /[^\s.]\.(?:stl|step|stp|igs|iges|3mf|obj|amf|dxf|dwg|dwf|pdf|svg|png|jpe?g|gif|webp|tiff?|bmp|eps|psd|sldprt|sldasm|slddrw|ipt|iam|idw|prt|asm|drw|catpart|catproduct|f3d|fcstd|scad|skp|3dm|x_t|gcode|gbr|brd|sch|lbr|kicad_\w{3}|docx?|xlsx?|pptx?|csv|txt|zip|rar|7z|html?|json|xml|mp[34]|mov)$/i;
/** Digi-Key, LCSC, Mouser, Amazon and McMaster-Carr number their articles in their own way. */
const ORDER_CODE = /-(?:ND|TR-ND|CT-ND|DKR-ND)$|^C[1-9]\d{3,8}$|^\d{2,3}-[A-Z0-9][A-Z0-9./+#-]{3,}$|^B0[A-Z0-9]{8}$|^\d{4,5}[A-Z]\d{1,4}$/i;
const UNIT = /^(?:pcs?|pieces?|ea|each|nos|units?|sets?|pairs?|rolls?|reels?|box(?:es)?|packs?|bags?|sheets?|m|mm|cm|ft|feet|in|inch(?:es)?|yd|kg|g|lbs?|oz|l|ml|gal|m2|m3|sqm|stk|stück|st|szt|ks|pz|un|uds?|个|只|件|套|条|張|张|個|台|卷)\.?$/iu;

const names = (list: string): Set<string> => new Set(list.split(',').map(name => name.trim()).filter(Boolean));
const SHOPS = names(`digikey, digi key, mouser, mouser electronics, lcsc, lcsc electronics, szlcsc, jlcpcb, jlc, farnell, fec, newark, element 14, arrow, arrow electronics, avnet, tme, rs, rs components, rs online,
  reichelt, conrad, distrelec, jameco, verical, future electronics, rutronik, tti, sager, allied, allied electronics, sparkfun, adafruit, seeed, seeed studio, pololu, robotshop, dfrobot, pimoroni, tayda, tayda electronics, banggood,
  amazon, amazon com, ebay, aliexpress, ali express, alibaba, taobao, tmall, 1688, walmart, etsy, mcmaster, mcmaster carr, grainger, fastenal, misumi, zoro, home depot, the home depot, lowes, ace hardware, menards,
  ikea, bunnings, hornbach, leroy merlin, screwfix, toolstation, wickes, harbor freight, hobbyking, openbuilds, filastruder, printed solid, matterhackers, micro center, micro swiss, servocity, gobilda, andymark, vexrobotics,
  bolt depot, boltdepot, metals depot, online metals, onlinemetals, speedy metals, chip one stop, win source, digikey com, mouser com, makerbeam, smw 3 d, trianglelab, west 3 d, kb 3 d, fabreeko`);
const MAKERS = names(`texas instruments, ti, murata, yageo, samsung, tdk, epcos, vishay, dale, panasonic, kemet, avx, kyocera, taiyo yuden, nichicon, rubycon, nippon chemi con, chemi con, wima, on semi, onsemi, on semiconductor, on, fairchild, infineon,
  international rectifier, ir, stmicroelectronics, stmicro, st, nxp, freescale, philips, nexperia, microchip, atmel, analog devices, adi, maxim, maxim integrated, linear technology, linear tech, lt, diodes, diodes incorporated, diodes inc, zetex, rohm, toshiba, renesas,
  intersil, idt, bourns, molex, te connectivity, te, tyco, amp, amphenol, fci, jst, hirose, wurth, würth, wurth elektronik, würth elektronik, omron, alps, alps alpine, c k, ck, itt, littelfuse, broadcom, avago, espressif, nordic, nordic semiconductor, silicon labs, silabs, cypress, spansion,
  winbond, macronix, issi, micron, lattice, xilinx, amd, intel, altera, raspberry pi, abracon, epson, ndk, txc, ecs, yxc, uni royal, uniroyal, walsin, fenghua, fh, stackpole, susumu, koa, koa speer, ohmite, coilcraft, sunlord, pulse, bel, lite on, liteon, everlight, kingbright, osram, cree,
  lumileds, wago, phoenix contact, harwin, samtec, keystone, 3 m, sullins, cui, cui devices, schurter, mean well, meanwell, recom, traco, murata power solutions, vicor, monolithic power systems, mps, richtek, torex, holtek, wch, mcc, micro commercial, taiwan semiconductor, good ark, jiangsu changjing, cj, jscj,
  bosch, bosch sensortec, tdk invensense, invensense, melexis, allegro, honeywell, sensirion, ams, trinamic, u blox, ublox, quectel, semtech, skyworks, qorvo, mini circuits, johanson, laird, rf solutions, skf, nsk, ntn, fag, ina, timken, koyo, igus, thk, hiwin, gates, siemens, schneider, schneider electric,
  abb, eaton, rittal, weidmuller, weidmüller, festo, smc, parker, swagelok, norgren, maxon, faulhaber, nema, pemnet, southco, loctite, 3 m company, korean hroparts, xkb, hroparts, boom precision, ckswitches`);
/** Words after the name of a company that do not tell it from another. */
const COMPANY_TAIL = / (?:inc|incorporated|ltd|limited|llc|corp|corporation|co|company|gmbh|ag|sa|bv|plc|electronics?|electronic components|semiconductors?|components|technologies|technology|america|usa|uk|elec|semicon|electro mechanics|group|international|intl)$/;

function isCompany(text: string, list: Set<string>): boolean {
  let name = normalizeName(text.replace(/\(.*$|（.*$/s, ' '));
  for (let cut = 0; cut < 4; cut++) {
    if (list.has(name)) return true;
    const shorter = name.replace(COMPANY_TAIL, '');
    if (shorter === name) break;
    name = shorter;
  }
  return false;
}

/** "R1, R2" or "C1-C5": each name belongs to one row, and the letters name kinds of parts. */
function holdsDesignators(values: string[], rows: number): boolean {
  const split = values.map(value => value.split(/[\s,;/|]+/).filter(Boolean));
  // A list can have the name of the project before the designators of each row.
  const inRows = new Map<string, number>();
  for (const parts of split) for (const part of new Set(parts)) inRows.set(part, (inRows.get(part) ?? 0) + 1);
  const common = (part: string): boolean => values.length >= 4 && inRows.get(part)! >= values.length * 0.5;
  const seen = new Set<string>();
  const kinds = new Set<string>();
  const widths = new Set<number>();
  let tokens = 0, valid = 0, digits = 0, lists = 0, known = 0, sizes = 0, apart = 0, padded = 0;
  for (const parts of split) {
    let own = 0;
    for (const part of parts) {
      if (common(part)) continue;
      tokens += 1;
      const match = DESIGNATOR.exec(part.replace(BOARD_MARK, ''));
      if (!match) continue;
      // The minus sign of "-K1" marks a device in the plan of an electrical installation.
      own += /^[-+=]/.test(part) ? 2 : 1;
      valid += 1;
      if (CHIP_SIZE.test(part)) sizes += 1;
      if (/[A-Z][-_]\d/i.test(part)) apart += 1;
      const number = /\d+/.exec(part)![0];
      digits += number.length;
      widths.add(number.length);
      if (number.startsWith('0')) padded += 1;
      seen.add(part.toUpperCase());
      const kind = match[1]!.toUpperCase();
      kinds.add(kind);
      if (BOARD_PARTS.has(kind)) known += 1;
    }
    if (own > 1) lists += 1;
  }
  // R0603 is the size of a resistor.
  if (valid < 2 || valid < tokens * 0.7 || seen.size < valid * 0.85 || sizes >= valid * 0.5) return false;
  // A-11 and G-3 are the numbers of shelves or of articles. Only a list, such as "R-1, R-2", names parts in this way.
  if (!lists && apart >= valid * 0.8) return false;
  // C001, M002 and S014 are codes of articles too: a board has C1 and C14, and their numbers have no zeros in front.
  if (!lists && padded && widths.size === 1 && !widths.has(1) && !widths.has(2)) return false;
  // C14663 is an article number. A list of only such codes has no other letter. F7711 and C1147 are two groups of articles.
  if (digits >= valid * 4 ? kinds.size === 1 : !lists && digits >= valid * 3.8) return false;
  // A designator belongs to one row. The size of a package or the number of a room comes again.
  if (lists >= values.length * 0.2 && (known > 0 || lists > 1)) return rows <= values.length * 1.7;
  return rows <= values.length * 1.15 && known >= valid * 0.6 && [...kinds].filter(kind => BOARD_PARTS.has(kind)).length >= 2;
}

const share = (values: string[], fits: (value: string) => boolean): number => values.length ? values.filter(fits).length / values.length : 0;
const wordsIn = (value: string): number => value.trim().split(/\s+/).length;

/** The kinds that the values of one column fit. Most columns fit none. */
export function looksOf(distinct: Map<Cell, number>, inOrder: Cell[]): Look[] {
  const values: string[] = [];
  let rows = 0;
  for (const [value, count] of distinct) {
    if (values.length >= SAMPLE) break;
    // A placeholder says nothing about the others.
    const text = toText(value).replace(/[\u200e\u200f\ufeff]/g, '').trim().slice(0, LONGEST);
    if (/[\p{L}\p{N}]/u.test(text) && !/^(?:n\/?a|none|any|dnp|dni|tbd|-)$/i.test(text)) { values.push(text); rows += count; }
  }
  if (!values.length) return [];
  if (countsUpFromOne(inOrder)) return ['row numbers'];
  // A spreadsheet program turns 0402 into the number 402.
  if (values.length >= 2 && share(values, value => CHIP_NUMBER.test(value)) >= 0.8) return ['package codes'];
  if (!values.some(value => /\p{L}/u.test(value))) return [];
  if (holdsDesignators(values, rows)) return ['reference designators'];
  if (share(values, value => WEB_ADDRESS.test(value)) >= 0.5) return ['web addresses'];
  if (share(values, value => FILE_NAME.test(value)) >= 0.5) return ['names of files'];
  const found: Look[] = [];
  const short = values.filter(value => wordsIn(value) <= 3);
  if (short.length < values.length * 0.5 || share(values, value => DATE_OR_YEAR.test(value)) >= 0.3) return found;
  if (share(values, value => UNIT.test(value)) >= 0.7) found.push('units of measure');
  else if ((rows < 10 || rows >= values.length * 1.2 || share(values, value => CASE_NAME.test(value) || LAND_PATTERN.test(value)) >= 0.5) && share(values, value => value.length <= 120 && wordsIn(value) <= 3 && (CHIP_SIZE.test(value) || CASE_NAME.test(value) || SHORT_CASE_NAME.test(value) || LAND_PATTERN.test(value))) >= 0.4) found.push('package codes');
  else if (share(values, value => ORDER_CODE.test(value)) >= 0.5 && share(values, value => /[A-Za-z]/.test(value)) >= 0.3) found.push('order codes of a distributor');
  else if (!values.every(value => SHORT_CODE.test(value)) && share(values, value => COMPONENT_VALUE.test(value)) >= 0.3 && share(values, value => SURE_VALUE.test(value)) >= 0.1) found.push('component values');
  else {
    const [shops, makers] = [SHOPS, MAKERS].map(list => share(values, value => isCompany(value, list))) as [number, number];
    // IR and TI are also other things, so one name must be longer.
    if (Math.max(shops, makers) >= 0.3 && values.some(value => value.length > 3 && (isCompany(value, SHOPS) || isCompany(value, MAKERS)))) found.push(shops >= makers ? 'shops and distributors' : 'makers of parts');
  }
  return found;
}

function countsUpFromOne(cells: Cell[]): boolean {
  let last: number | null = null, steps = 0, seen = 0;
  for (const cell of cells) {
    if (isBlank(cell)) continue;
    const text = toText(cell).trim();
    if (!/^\d{1,6}\.?$/.test(text)) return false;
    const value = Number.parseInt(text, 10);
    if (last === null && value > 1) return false;
    if (last !== null && value === last + 1) steps += 1;
    last = value;
    seen += 1;
  }
  return seen >= 4 && steps >= (seen - 1) * 0.9;
}

const PRODUCT_ROWS = 300;
const PRODUCT_COLUMNS = 12;

/** For each column that is the product of two others in every row, such as a line total: the two columns. */
export function productsOf(table: Table, numbers: { index: number; read: (cell: Cell) => number | null }[]): Map<number, [number, number]> {
  const found = new Map<number, [number, number]>();
  const columns = numbers.slice(0, PRODUCT_COLUMNS);
  const rows = table.rows.filter(row => !row.problem).slice(0, PRODUCT_ROWS).map(row => columns.map(({ index, read }) => read(row.cells[index] ?? null)));
  for (let total = 0; total < columns.length; total++) {
    for (let left = 0; left < columns.length && !found.has(columns[total]!.index); left++) {
      for (let right = left + 1; right < columns.length; right++) {
        if (left === total || right === total) continue;
        let fits = 0, tells = 0, misses = 0;
        for (const row of rows) {
          const [a, b, c] = [row[left]!, row[right]!, row[total]!];
          if (a === null || b === null || c === null || !a || !b) continue;
          if (Math.abs(a * b - c) > Math.max(0.011, Math.abs(c) * 0.006)) { misses += 1; continue; }
          fits += 1;
          if (a !== 1 && b !== 1) tells += 1;
        }
        if (tells >= 2 && misses <= fits * 0.1) { found.set(columns[total]!.index, [columns[left]!.index, columns[right]!.index]); break; }
      }
    }
  }
  return found;
}

/** True for the value of a component, such as 10 kΩ. Its column can have any name, so this only helps to fill an empty target. */
export const asksForValue = (column: SchemaColumn): boolean => /^(?:(?:component|part) )?value$/.test(normalizeName(column.name)) && /\b(?:components?|electrical|resistance|capacitance)\b/.test(normalizeName(column.description ?? ''));

/** The look that a target column asks for by its names or its description, or null. */
export function lookFor(column: SchemaColumn): Look | null {
  const named = [column.name, ...(column.aliases ?? [])].map(normalizeName);
  const told = [...named, normalizeName(column.description ?? '')];
  if (told.some(name => /\b(?:designators?|ref ?des)\b/.test(name))) return 'reference designators';
  if (named.some(name => /\b(?:url|link|hyperlink|website|web (?:address|page|site))\b/.test(name)) || /\bweb (?:address|page|site)\b/.test(told.at(-1)!)) return 'web addresses';
  if (named.some(name => /\b(?:footprint|package|case)\b/.test(name)) && told.some(name => /\b(?:footprint|package)\b/.test(name))) return 'package codes';
  const code = (name: string): boolean => /\b(?:number|no|nr|code|sku|id|pn|part|article)\b/.test(name);
  if (named.some(name => /\b(?:supplier|vendor|distributor|seller)\b/.test(name) && code(name))) return 'order codes of a distributor';
  if (named.some(name => /^(?:supplier|vendor|distributor|seller|shop|store)(?: name)?$/.test(name))) return 'shops and distributors';
  if (named.some(name => /^(?:manufacturer|maker|mfr|mfg|brand)(?: name)?$/.test(name))) return 'makers of parts';
  return null;
}
