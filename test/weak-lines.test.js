// OCR reads the lines again of which it was not sure, each part of the page alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isWeak, visualLines, withClearLines } from '../dist/documents/reading.js';
import { tableHeader } from '../dist/documents/table-header.js';
import { tidyLines } from '../dist/documents/tidy.js';

const word = (text, x0, y0, confidence, width = text.length * 10) => ({ text, x0, x1: x0 + width, y0, y1: y0 + 20, confidence });
const texts = lines => visualLines(lines).map(cells => cells.map(({ text }) => text).join(' | '));

test('a line that OCR confused with a line beside it is read again alone', () => {
  // The number at the left stands between two lines of the address at the right.
  const first = [{ words: [word('Ne,', 100, 164, 65), word('eit', 250, 170, 15), word('918-555-0182', 900, 178, 95)] }, { words: [word('Date:', 100, 200, 96), word('2026-02-03', 250, 200, 95)] }];
  const part = (left, right, top, bottom, words = []) => ({ left, right, top, bottom, words });
  const number = part(240, 340, 156, 192, [word('9917-T', 250, 160, 90)]), label = part(90, 160, 156, 192, [word('No.', 100, 160, 96)]), phone = part(890, 1030, 170, 200);
  assert.deepEqual([number, label, phone, part(600, 700, 10, 40)].map(isWeak(first)), [true, true, false, true]);
  assert.ok(texts(withClearLines(first, [number, label])).includes('No. | 9917-T'));
  // A reading that is less sure, or that lost a clear word, does not count.
  assert.deepEqual(texts(withClearLines(first, [part(240, 340, 156, 192, [word('99I7-T', 250, 160, 18)])])), texts(first));
  const clear = [{ words: [word('Total', 100, 100, 95), word('fe', 250, 100, 10)] }];
  assert.deepEqual(texts(withClearLines(clear, [part(90, 400, 90, 130, [word('Tax', 250, 100, 96)])])), texts(clear));
});

test('text that the first reading left out is added only if OCR is sure of all of it', () => {
  const first = [{ words: [word('Date:', 100, 200, 96), word('2026-02-03', 250, 200, 95)] }];
  const found = (...words) => texts(withClearLines(first, [{ left: 90, right: 600, top: 90, bottom: 130, words }]));
  assert.deepEqual(found(word('Invoice', 100, 100, 95), word('A-1', 200, 100, 91)), ['Invoice | A-1', 'Date: | 2026-02-03']);
  for (const words of [[word('Invoice', 100, 100, 95), word('A-1', 200, 100, 60)], [word('i', 100, 100, 95)]]) assert.deepEqual(found(...words), ['Date: | 2026-02-03']);
});

test('OCR joined the names of two narrow columns, and the unit with the number in front of it', () => {
  const line = (id, ...cells) => ({ id, page: 1, fromImage: true, segments: cells.map(([text, x0, x1]) => ({ text, x0, x1 })), text: cells.map(([text]) => text).join('  ') });
  const header = line(1, ['Pos. Bezeichnung', 144, 352], ['Menge Einheit', 720, 888], ['Einzelpreis', 951, 1068], ['Gesamtpreis', 1135, 1271]);
  assert.deepEqual(tableHeader(header).map(({ concept }) => concept), ['unknown', 'description', 'quantity', 'unit', 'price', 'amount']);
  const [, row] = tidyLines([header, line(2, ['2', 143, 154], ['Kabelkanal', 215, 535], ['25,00 psch', 735, 860], ['203,48 €', 982, 1068], ['5.087,00 €', 1166, 1271])]);
  assert.deepEqual(row.segments.map(({ text }) => text), ['2', 'Kabelkanal', '25,00', 'psch', '203,48 €', '5.087,00 €']);
  // "Qty Unit Price" is a quantity and a price, and "Item Description" is one name.
  assert.deepEqual(tableHeader(line(3, ['Item Description', 0, 100], ['Qty Unit Price', 200, 340], ['Amount', 400, 460])).map(({ concept }) => concept), ['description', 'quantity', 'price', 'amount']);
});
