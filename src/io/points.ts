/**
 * Импорт/экспорт координат точек (CSV, TXT, «каталоги координат» с тахеометров/GNSS).
 */
import type { PointEntity, Pt } from '../core/types.ts';

export type Col = 'name' | 'X' | 'Y' | 'Z' | 'code' | 'skip';

export interface PointsFormat {
  delimiter: string; // ',', ';', '\t', ' ' или 'auto'
  columns: Col[];
  /** Пропустить первую строку (заголовок). */
  header: boolean;
  /** Десятичная запятая. */
  decimalComma: boolean;
}

export interface ParsedPoint {
  name?: string;
  code?: string;
  p: Pt;
}

/**
 * В столбцах X — север, Y — восток (геодезическая система, как в каталогах координат).
 * Внутри чертежа: x = Y(восток), y = X(север).
 */
export function guessFormat(text: string): PointsFormat {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 20);
  const first = lines[0] ?? '';
  let delimiter = ',';
  const cand = ['\t', ';', ',', ' '];
  let best = -1;
  for (const d of cand) {
    const counts = lines.map((l) => splitLine(l, d).length);
    const c = Math.min(...counts);
    if (c >= 3 && c > best && counts.every((x) => x === counts[0])) {
      best = c;
      delimiter = d;
    }
  }
  if (best < 0) delimiter = /;/.test(first) ? ';' : /\t/.test(first) ? '\t' : /,/.test(first) ? ',' : ' ';
  const header = !!first && splitLine(first, delimiter).filter((v) => isNum(v, delimiter !== ',')).length < 2;
  const sample = splitLine(lines[header ? 1 : 0] ?? '', delimiter);
  const decimalComma = delimiter !== ',' && sample.some((v) => /^-?\d+,\d+$/.test(v));
  // типичные варианты: N X Y Z [code] / X Y Z / N X Y / N X Y Z
  const numericIdx = sample.map((v) => isNum(v, decimalComma));
  let columns: Col[];
  if (sample.length >= 4 && !numericIdx[0]) columns = ['name', 'X', 'Y', 'Z', ...Array(sample.length - 4).fill('code')];
  else if (sample.length >= 4) columns = ['name', 'X', 'Y', 'Z', ...Array(sample.length - 4).fill('code')];
  else if (sample.length === 3 && !numericIdx[0]) columns = ['name', 'X', 'Y'];
  else if (sample.length === 3) columns = ['X', 'Y', 'Z'];
  else columns = ['X', 'Y'];
  if (columns.filter((c) => c === 'code').length > 1) columns = columns.map((c, i) => (c === 'code' && i > 4 ? 'skip' : c));
  return { delimiter, columns, header, decimalComma };
}

function isNum(v: string, comma: boolean) {
  const s = comma ? v.replace(',', '.') : v;
  return s.trim() !== '' && Number.isFinite(Number(s));
}

export function splitLine(l: string, d: string): string[] {
  if (d === ' ') return l.trim().split(/\s+/);
  // простая поддержка кавычек
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (const ch of l) {
    if (ch === '"') q = !q;
    else if (ch === d && !q) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

export function parsePoints(text: string, f: PointsFormat): { points: ParsedPoint[]; errors: number } {
  const lines = text.split(/\r?\n/);
  const points: ParsedPoint[] = [];
  let errors = 0;
  const num = (s: string | undefined) => {
    if (s === undefined || s === '') return undefined;
    const v = Number(f.decimalComma ? s.replace(',', '.') : s);
    return Number.isFinite(v) ? v : NaN;
  };
  lines.forEach((l, i) => {
    if (!l.trim() || (f.header && i === 0) || l.trim().startsWith('#')) return;
    const v = splitLine(l, f.delimiter);
    const get = (c: Col) => {
      const k = f.columns.indexOf(c);
      return k >= 0 ? v[k] : undefined;
    };
    const X = num(get('X'));
    const Y = num(get('Y'));
    const Z = num(get('Z'));
    if (X === undefined || Y === undefined || Number.isNaN(X) || Number.isNaN(Y)) {
      errors++;
      return;
    }
    const p: Pt = { x: Y, y: X };
    if (Z !== undefined && !Number.isNaN(Z)) p.z = Z;
    points.push({ name: get('name') || undefined, code: get('code') || undefined, p });
  });
  return { points, errors };
}

export function pointsToCsv(points: PointEntity[], delimiter = ';', decimals = 3): string {
  const rows = ['Имя;X;Y;H;Код'.replace(/;/g, delimiter)];
  for (const e of points) {
    rows.push(
      [e.name ?? '', e.p.y.toFixed(decimals), e.p.x.toFixed(decimals), e.p.z !== undefined ? e.p.z.toFixed(decimals) : '', e.code ?? ''].join(delimiter),
    );
  }
  return rows.join('\r\n') + '\r\n';
}

/** Импорт OBJ (например, модель из Agisoft Metashape) как поверхности. */
export function parseObj(text: string, swapYZ = false): { xs: Float64Array; ys: Float64Array; zs: Float64Array; tris: Uint32Array } {
  const xs: number[] = [], ys: number[] = [], zs: number[] = [];
  const tris: number[] = [];
  let pos = 0;
  const n = text.length;
  while (pos < n) {
    let end = text.indexOf('\n', pos);
    if (end < 0) end = n;
    const c0 = text.charCodeAt(pos);
    const c1 = text.charCodeAt(pos + 1);
    if (c0 === 118 /* v */ && (c1 === 32 || c1 === 9)) {
      const parts = text.slice(pos + 2, end).trim().split(/\s+/);
      const x = +parts[0], y = +parts[1], z = +parts[2];
      xs.push(x);
      if (swapYZ) {
        ys.push(-z);
        zs.push(y);
      } else {
        ys.push(y);
        zs.push(z);
      }
    } else if (c0 === 102 /* f */ && (c1 === 32 || c1 === 9)) {
      const parts = text.slice(pos + 2, end).trim().split(/\s+/);
      const idx = parts.map((p) => {
        const k = parseInt(p, 10);
        return k < 0 ? xs.length + k : k - 1;
      });
      for (let i = 1; i + 1 < idx.length; i++) tris.push(idx[0], idx[i], idx[i + 1]);
    }
    pos = end + 1;
  }
  return { xs: Float64Array.from(xs), ys: Float64Array.from(ys), zs: Float64Array.from(zs), tris: Uint32Array.from(tris) };
}
