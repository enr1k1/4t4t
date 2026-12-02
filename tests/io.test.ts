import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Doc } from '../src/core/doc.ts';
import { writeDxf } from '../src/io/dxf-write.ts';
import { decodeDxfBytes, readDxf } from '../src/io/dxf-read.ts';
import { guessFormat, parsePoints, parseObj, pointsToCsv } from '../src/io/points.ts';
import { stripMText } from '../src/io/importer.ts';

test('DXF: запись и чтение обратно (кириллица, дуги, точки)', () => {
  const doc = new Doc();
  doc.ensureLayer('Съёмка', 3);
  doc.addRaw([
    { type: 'line', layer: 'Съёмка', a: { x: 7413000.123, y: 6181000.456, z: 150 }, b: { x: 7413100, y: 6181050, z: 151 } },
    { type: 'polyline', layer: '0', pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], bulges: [0, 0.5, 0], closed: true },
    { type: 'circle', layer: '0', c: { x: 5, y: 5 }, r: 2 },
    { type: 'arc', layer: '0', c: { x: 5, y: 5 }, r: 3, a0: 0, a1: Math.PI / 2 },
    { type: 'point', layer: 'Съёмка', p: { x: 1, y: 2, z: 3 }, name: 'Пикет 1' },
    { type: 'text', layer: 'Съёмка', p: { x: 1, y: 2 }, text: 'Отметка 152.30 м', h: 2.5, rot: 0.3 },
  ]);
  const bytes = writeDxf(doc, { pointLabels: true });
  const text = decodeDxfBytes(bytes);
  assert.ok(text.includes('Съёмка'));
  const sink = readDxf(text);
  const types = sink.out.map((e) => e.type).sort();
  assert.deepEqual(types, ['arc', 'circle', 'line', 'point', 'polyline', 'text', 'text']);
  const line = sink.out.find((e) => e.type === 'line') as any;
  assert.equal(line.layer, 'Съёмка');
  assert.ok(Math.abs(line.a.x - 7413000.123) < 1e-6);
  const pl = sink.out.find((e) => e.type === 'polyline') as any;
  assert.equal(pl.closed, true);
  assert.equal(pl.bulges[1], 0.5);
  const txt = sink.out.filter((e) => e.type === 'text') as any[];
  assert.ok(txt.some((t) => t.text === 'Отметка 152.30 м'));
  assert.equal(sink.layers.get('Съёмка')?.color, 3);
});

test('CSV: определение формата и разбор (X — север)', () => {
  const csv = 'Имя;X;Y;H;Код\n1;6181000,10;7413000,20;150,5;угол\n2;6181010,10;7413005,20;151,0;столб\n';
  const f = guessFormat(csv);
  assert.equal(f.delimiter, ';');
  assert.equal(f.header, true);
  assert.equal(f.decimalComma, true);
  const r = parsePoints(csv, f);
  assert.equal(r.points.length, 2);
  assert.equal(r.points[0].p.x, 7413000.2);
  assert.equal(r.points[0].p.y, 6181000.1);
  assert.equal(r.points[0].p.z, 150.5);
  assert.equal(r.points[0].code, 'угол');
  const txt = '1 100.0 200.0 10.0\n2 110.0 210.0 11.0\n';
  const f2 = guessFormat(txt);
  assert.equal(f2.delimiter, ' ');
  assert.deepEqual(f2.columns, ['name', 'X', 'Y', 'Z']);
  const out = pointsToCsv([{ id: 1, type: 'point', layer: '0', p: { x: 200, y: 100, z: 10 }, name: '1' }]);
  assert.ok(out.includes('1;100.000;200.000;10.000'));
});

test('OBJ', () => {
  const o = parseObj('v 0 0 1\nv 1 0 2\nv 1 1 3\nv 0 1 4\nf 1/1 2/2 3/3 4/4\n');
  assert.equal(o.tris.length, 6);
  assert.equal(o.zs[3], 4);
});

test('MTEXT форматирование', () => {
  assert.equal(stripMText('{\\fArial|b0|i0;\\H2.5;Пикет}\\PОтм. 10%%d'), 'Пикет\nОтм. 10°');
});
