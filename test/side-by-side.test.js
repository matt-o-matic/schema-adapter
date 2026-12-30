import test from 'node:test';
import assert from 'node:assert/strict';
import { readDocument } from '@matt-o-matic/schema-adapter';
import { buildTables } from '../dist/tables.js';
import { text } from './helpers.js';

const build = (rows, more = {}) => buildTables([{ kind: 'sheet', heading: 'Stock', sheet: 'Stock', rows, ...more }]).tables;
const cellsOf = found => found.rows.filter(row => !row.problem).map(row => [row.row, ...row.cells]);

test('lists with the same names side by side are tables of their own', () => {
  const rows = [
    ['Garden shop', null, null, null, null, null, null, null],
    ['Product', 'Size', 'Price', null, 'Product', 'Size', 'Price', null],
    ['Rake', 'large', 12.5, null, 'Hose', '10 m', 19, null],
    ['Spade', 'small', 9.5, null, 'Nozzle', 'brass', 4.25, null],
    ['Hoe', 'small', 8, null, null, null, null, null]
  ];
  const found = build(rows);
  assert.deepEqual(found.map(item => [item.label, item.headerRow, item.columns, item.columnIndexes]), [
    ['Stock', 2, ['Product', 'Size', 'Price'], [0, 1, 2]], ['Stock, columns E to G', 2, ['Product', 'Size', 'Price'], [4, 5, 6]]
  ]);
  // Each record keeps the number of its row in the file.
  assert.deepEqual(found.map(cellsOf), [
    [[3, 'Rake', 'large', 12.5], [4, 'Spade', 'small', 9.5], [5, 'Hoe', 'small', 8]], [[3, 'Hose', '10 m', 19], [4, 'Nozzle', 'brass', 4.25]]
  ]);
  assert.deepEqual(found.map(item => item.titles), [['Garden shop'], ['Garden shop']]);
  assert.match(found[1].notes.join(' '), /table 2 of 2 that stand side by side/);
  // No empty column is needed between them, and there can be more than two.
  const close = build([['Code', 'Name', 'Code', 'Name', 'Code', 'Name'], ['A1', 'Rake', 'B1', 'Hose', 'C1', 'Seed'], ['A2', 'Hoe', 'B2', 'Tap', 'C2', 'Bulb']]);
  assert.deepEqual(close.map(item => item.rows.map(row => row.cells[1])), [['Rake', 'Hoe'], ['Hose', 'Tap'], ['Seed', 'Bulb']]);
});

test('lists beside a gap can have their names in another order', () => {
  const found = build([
    ['Product', 'Price', 'Unit', null, 'Unit', 'Product', 'Price'],
    ['Apples', 2.5, 'kg', null, 'bunch', 'Carrots', 1.2], ['Pears', 3.1, 'kg', null, 'kg', 'Beans', 4.4], ['Plums', 3.9, 'kg', null, 'kg', 'Peas', 5.1]
  ]);
  assert.deepEqual(found.map(item => item.columns), [['Product', 'Price', 'Unit'], ['Unit', 'Product', 'Price']]);
  assert.deepEqual(found[1].rows.map(row => row.cells[1]), ['Carrots', 'Beans', 'Peas']);
});

test('the title over each list is the section of its records', () => {
  const found = build([
    ['Prices in May', null, null, null, null],
    ['Fruit', null, null, 'Vegetables', null],
    ['Product', 'Price', null, 'Product', 'Price'],
    ['Apples', 2.5, null, 'Carrots', 1.2], ['Pears', 3.1, null, 'Beans', 4.4], ['Plums', 3.9, null, 'Peas', 5.1]
  ]);
  assert.deepEqual(found.map(item => [...new Set(item.rows.map(row => row.cells[item.columns.indexOf(item.sectionColumn)]))]), [['Fruit'], ['Vegetables']]);
  assert.deepEqual(found.map(item => item.columnIndexes.at(-1)), [-1, -1]);
});

test('a CSV file with lists side by side loses no record, and a shifted row goes to a person', async () => {
  const { tables } = await readDocument(text('Item,Count,Item,Count\nRake,4,Hose,7\nHoe,2,Tap,9\nSpade,1,Nozzle,3,8\n', 'stock.csv'));
  assert.deepEqual(tables.map(item => item.rows.filter(row => !row.problem).map(row => row.cells[0])), [['Rake', 'Hoe'], ['Hose', 'Tap']]);
  assert.ok(tables.every(item => item.rows.some(row => row.row === 4 && /has 5 cells and the header has 4/.test(row.problem))));
});

test('another list behind an empty column is a table of its own', () => {
  const stock = Array.from({ length: 9 }, (_, index) => [`KT-${index}`, `Lamp ${'abcdefghi'[index]}`, index + 3]);
  const shops = [['North', '1 Hill Road'], ['South', '2 Lake Road'], ['West', '3 Mill Road'], ['East', '4 Park Road']];
  const rows = [['Code', 'Name', 'Stock', null, 'Shop', 'Address'], ...stock.map((row, index) => [...row, null, ...(shops[index] ?? [null, null])])];
  const found = build(rows);
  assert.deepEqual(found.map(item => [item.columns, item.rows.length]), [[['Code', 'Name', 'Stock'], 9], [['Shop', 'Address'], 4]]);
  // Without a name for each row it can also belong to the list on the left, so a person gets a note.
  const [whole, ...more] = build([['Code', 'Name', 'Stock', null, 'Width', 'Height'], ...stock.map((row, index) => [...row, null, ...(index < 4 ? [20, 30] : [null, null])])]);
  assert.deepEqual([more.length, whole.columns.length], [0, 5]);
  assert.match(whole.notes.join(' '), /columns E to F stand apart and end at another row/);
});

test('one list with repeated names or an empty column stays whole', () => {
  // The names on the left belong to each month.
  const months = build([['Name', 'Quantity', 'Price', 'Quantity', 'Price'], ['Rake', 4, 12.5, 3, 12], ['Hoe', 2, 8, 6, 8.5], ['Spade', 1, 9, 2, 9]]);
  assert.equal(months.length, 1);
  assert.equal(months[0].columns.length, 5);
  // Two persons in one record. The names of the second one stand beside the other facts of the record.
  const persons = build([['Last', 'First', 'Last', 'First', 'Origin', 'Year', 'Amount'], ['Hill', 'Avery', 'Lake', 'Quinn', 'North', 2024, 30], ['Mill', 'Robin', 'Park', 'Sam', 'South', 2025, 40]]);
  assert.deepEqual(persons.map(item => item.columns.length), [7]);
  const spaced = build([['Name', 'Stock', null, 'Price', 'Maker'], ['Rake', 4, null, 12.5, 'Kettle'], ['Hoe', 2, null, 8, 'Lantern'], ['Spade', 1, null, 9, 'Kettle']]);
  assert.deepEqual(spaced.map(item => [item.columns, item.notes]), [[['Name', 'Stock', 'Price', 'Maker'], []]]);
  // Notes for some rows are no list.
  const notes = build([['Name', 'Stock', null, 'Comment', 'By'], ...Array.from({ length: 8 }, (_, index) => [`Lamp ${index}`, index, null, ...(index === 3 ? ['Broken', 'Avery'] : [null, null])])]);
  assert.equal(notes.length, 1);
});

test('each list can start with a column of marks that has no name', () => {
  const found = build([
    [null, 'Brand', 'Kind', 'Price', 'oz', '$/oz', null, null, 'Brand', 'Kind', 'Price', 'oz', '$/oz'],
    ['***', 'Alder', 'salmon', 2.6, 13, 0.2, null, '*', 'Dune', 'beef', 1.3, 13, 0.1],
    ['**', 'Birch', 'duck', 3.9, 13, 0.3, null, '**', 'Birch', 'duck', 3.9, 13, 0.3],
    ['*', 'Dune', 'beef', 1.3, 13, 0.1, null, '***', 'Alder', 'salmon', 2.6, 13, 0.2]
  ]);
  assert.deepEqual(found.map(item => item.columns.slice(1)), [['Brand', 'Kind', 'Price', 'oz', '$/oz'], ['Brand', 'Kind', 'Price', 'oz', '$/oz']]);
  assert.deepEqual(found.map(item => item.rows.map(row => row.cells.slice(0, 2).join(' '))), [['*** Alder', '** Birch', '* Dune'], ['* Dune', '** Birch', '*** Alder']]);
  // One such column before the first list only belongs to the whole row.
  const whole = build([[null, 'Name', 'Phone', 'Name', 'Phone'], ['Gate', 'Ann', 'x101', 'Bo', 'x201'], ['Yard', 'Cy', 'x102', 'Di', 'x202'], ['Shop', 'Ed', 'x103', 'Flo', 'x203']]);
  assert.equal(whole.length, 1);
});
