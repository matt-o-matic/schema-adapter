// Prints one fact in every combination of label, sign, currency and column breaks. A value may go
// to review, but it must never be wrong without a review entry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { facts, layouts, only } from './record-helpers.js';

test('a document number is never cut', async () => {
  const cases = [];
  for (const label of ['Invoice', 'Invoice #', 'Invoice No', 'Invoice No.', 'Invoice No:', 'Invoice No.:', 'Invoice Number', 'Tax Invoice No:', 'Bill No.']) for (const [number, cuts] of [['INV 1001', ['1001']], ['SI 1001', ['1001']], ['2026 0781', ['2026', '0781']], ['INV 1001 002', ['1001', 'INV 1001', '1001 002']], ['A-1001/7', ['1001', 'A-1001', '1001/7']], ['1001 A', ['1001']], ['1001-B', ['1001']]]) for (const cut of cuts) for (const layout of [`${label} ${number}`, `${label} | ${number}`, `${label}\n${number}`]) {
    const line = layout;
    const record = await only(`Alder Electric\n${line}\nDate: 2026-02-03\nTotal 45.00`, { ...facts, invoice_number: cut, total: '45.00' });
    if (record.data.invoice_number !== null && !record.review.length) cases.push(`${line} -> ${cut}`);
  }
  assert.deepEqual(cases.slice(0, 20), []);
});

test('a word after a time never moves the time', async () => {
  const schema = { name: 'visits', columns: [{ name: 'issue_date', type: 'datetime' }] };
  const wrong = [];
  for (const time of ['05:30', '12:15', '14:30:10']) for (const word of ['Paid', 'P.O. 12', 'P/N 9', 'P#4', 'P-1', 'A-1', 'A/C 4', 'A. Smith', 'P. Jones', 'Auth 4', 'AM-12', 'PM-12', 'PMT 4.00', 'AMT 5.00', 'AMEX', 'Pm.4', 'P', 'PST', 'EST']) for (const gap of [' ', ' | ', '  ', ', ']) {
    const record = await only(`Date: 2026-02-03 ${time}${gap}${word}`, { issue_date: `2026-02-03 ${time}` }, { schema });
    const value = record.data.issue_date;
    if (value !== null && value !== `2026-02-03T${time}${time.length === 5 ? ':00' : ''}` && !(word === 'P' && value === '2026-02-03T17:30:00')) wrong.push(`${time}${gap}${word} -> ${value}`);
    if (/ST$/.test(word) && value !== null) wrong.push(`${time}${gap}${word} -> ${value}`);
  }
  assert.deepEqual(wrong.slice(0, 20), []);
});

test('a foreign currency is found wherever the document declares it', async () => {
  const schema = { name: 'bills', columns: [{ name: 'vendor', type: 'string' }, { name: 'total', type: 'number' }] };
  const wrong = [];
  for (const [code, name] of [['EUR', 'Euro'], ['CHF', 'Swiss francs'], ['PEN', 'Peruvian Sol'], ['CAD', 'Canadian dollars'], ['TRY', 'Turkish Lira']]) for (const form of [code, code.toLowerCase(), name, `${code} (${name})`, `${code.toLowerCase()} (${name})`, `${code} ${name}`]) {
    for (const line of [`Currency: ${form}`, `Currency | ${form}`, `Invoice Currency: ${form}`, `Tax Currency: USD | Invoice Currency: ${form}`, `Page 1 | Currency: ${form} | Net 30`]) for (const body of [`${line}\nTotal 45.00`, `Total 45.00\n${line}`]) {
      const record = await only(`Alder Electric\n${body}`, { vendor: 'Alder Electric', total: '45.00' }, { schema });
      if (record.ready) wrong.push(body);
    }
  }
  assert.deepEqual(wrong.slice(0, 20), []);
});

test('letters in their own column are never cut from a document number', async () => {
  const wrong = [];
  for (const label of ['Invoice #', 'Invoice No:', 'Invoice Number', 'Bill No.']) for (const [parts, cut] of [[['SI', '1001'], '1001'], [['INV', '1001'], '1001'], [['A-', '1001'], '1001'], [['1001', 'B'], '1001'], [['1001', '-2'], '1001'], [['2026', '0781'], '0781']]) for (const line of layouts([label, ...parts])) {
    const record = await only(`Alder Electric\n${line}\nDate: 2026-02-03\nTotal 45.00`, { ...facts, invoice_number: cut, total: '45.00' });
    if (record.ready) wrong.push(line);
  }
  assert.deepEqual(wrong, []);
});

test('a time never loses its PM or its time zone', async () => {
  const schema = { name: 'visits', columns: [{ name: 'issue_date', type: 'datetime' }] };
  const wrong = [];
  for (const zone of ['ACST', 'AEDT', 'AKST', 'ART', 'AST', 'BRT', 'BST', 'CAT', 'CEST', 'CST', 'EAT', 'EET', 'EST', 'GMT', 'HKT', 'HST', 'ICT', 'IST', 'JST', 'KST', 'MSK', 'MST', 'MYT', 'NPT', 'NZDT', 'PHT', 'PKT', 'PST', 'SAST', 'SGT', 'UTC', 'WAT', 'WIB', 'Pacific Time', 'Europe/Paris']) for (const line of layouts(['Date: 2026-02-03', '05:30', zone])) if ((await only(line, { issue_date: '2026-02-03 05:30' }, { schema })).data.issue_date !== null) wrong.push(line);
  for (const mark of ['PM', 'pm', 'P.M.', 'p.m.', 'P']) for (const line of layouts(['Date: 2026-02-03', '05:30', mark])) if ((await only(line, { issue_date: '2026-02-03 05:30' }, { schema })).data.issue_date === '2026-02-03T05:30:00') wrong.push(line);
  assert.deepEqual(wrong.slice(0, 20), []);
});

test('only a labeled date decides the order of the other dates', async () => {
  const wrong = [];
  for (const name of ['SKU', 'Part', 'Item', 'Serial', 'Lot', 'Model', 'Batch', 'Code', 'Style', 'Drawing', 'Plate', 'Our ref', 'Phone', 'Panel']) for (const line of [`${name}: 21-06-2024`, `${name} 21-06-2024`, `${name} | 21-06-2024`, `${name}\n21-06-2024`, `${name} | Qty | Amount\n21-06-2024 | 1 | 45.00`, `Description | ${name} | Amount\nPanel | 21-06-2024 | 45.00`]) {
    const record = await only(`Alder Electric\nInvoice No: A-1\nDate: 02/03/2026\n${line}\nTotal 45.00`, { ...facts, issue_date: '02/03/2026', total: '45.00' });
    if (record.data.issue_date !== null) wrong.push(line);
  }
  assert.deepEqual(wrong.slice(0, 20), []);
});
