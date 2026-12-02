/**
 * Поверхности (TIN): построение по точкам (Делоне), импорт сеток (OBJ, 3DFACE),
 * отметка в точке, горизонтали, объёмы (до плоскости — точно, между поверхностями — методом сеток),
 * продольный профиль.
 */
import Delaunator from 'delaunator';
import type { BBox, Pt } from '../core/types.ts';

let surfSeq = 1;

export class Surface {
  id = surfSeq++;
  name: string;
  visible = true;
  /** Отображение: рельеф (цветной), каркас, либо только контур. */
  style: 'shaded' | 'wire' | 'outline' = 'shaded';
  xs: Float64Array;
  ys: Float64Array;
  zs: Float64Array;
  tris: Uint32Array;
  bbox: BBox;
  zmin: number;
  zmax: number;
  private grid: { cell: number; nx: number; ny: number; cells: Uint32Array[] } | null = null;

  constructor(name: string, xs: Float64Array, ys: Float64Array, zs: Float64Array, tris: Uint32Array) {
    this.name = name;
    this.xs = xs;
    this.ys = ys;
    this.zs = zs;
    this.tris = tris;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, zmin = Infinity, zmax = -Infinity;
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i], y = ys[i], z = zs[i];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < zmin) zmin = z;
      if (z > zmax) zmax = z;
    }
    this.bbox = { minX, minY, maxX, maxY };
    this.zmin = zmin;
    this.zmax = zmax;
  }

  get triCount() {
    return this.tris.length / 3;
  }
  get vertCount() {
    return this.xs.length;
  }

  /** Площадь в плане и площадь поверхности. */
  areas() {
    let plan = 0, surf = 0;
    const { xs, ys, zs, tris } = this;
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t], b = tris[t + 1], c = tris[t + 2];
      const ux = xs[b] - xs[a], uy = ys[b] - ys[a], uz = zs[b] - zs[a];
      const vx = xs[c] - xs[a], vy = ys[c] - ys[a], vz = zs[c] - zs[a];
      const cz = ux * vy - uy * vx;
      plan += Math.abs(cz) / 2;
      const cx = uy * vz - uz * vy;
      const cy = uz * vx - ux * vz;
      surf += Math.hypot(cx, cy, cz) / 2;
    }
    return { plan, surf };
  }

  private buildGrid() {
    const n = this.triCount;
    const b = this.bbox;
    const w = Math.max(b.maxX - b.minX, 1e-6);
    const h = Math.max(b.maxY - b.minY, 1e-6);
    const target = Math.max(1, Math.sqrt(n / 2));
    const cell = Math.max(w, h) / target;
    const nx = Math.max(1, Math.ceil(w / cell));
    const ny = Math.max(1, Math.ceil(h / cell));
    const lists: number[][] = Array.from({ length: nx * ny }, () => []);
    const { xs, ys, tris } = this;
    for (let t = 0; t < n; t++) {
      const a = tris[t * 3], bb = tris[t * 3 + 1], c = tris[t * 3 + 2];
      const x0 = Math.min(xs[a], xs[bb], xs[c]), x1 = Math.max(xs[a], xs[bb], xs[c]);
      const y0 = Math.min(ys[a], ys[bb], ys[c]), y1 = Math.max(ys[a], ys[bb], ys[c]);
      const i0 = Math.max(0, Math.floor((x0 - b.minX) / cell)), i1 = Math.min(nx - 1, Math.floor((x1 - b.minX) / cell));
      const j0 = Math.max(0, Math.floor((y0 - b.minY) / cell)), j1 = Math.min(ny - 1, Math.floor((y1 - b.minY) / cell));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) lists[j * nx + i].push(t);
    }
    this.grid = { cell, nx, ny, cells: lists.map((l) => Uint32Array.from(l)) };
  }

  /** Отметка поверхности в точке (или null, если вне поверхности). */
  heightAt(x: number, y: number): number | null {
    if (x < this.bbox.minX || x > this.bbox.maxX || y < this.bbox.minY || y > this.bbox.maxY) return null;
    if (!this.grid) this.buildGrid();
    const g = this.grid!;
    const i = Math.min(g.nx - 1, Math.floor((x - this.bbox.minX) / g.cell));
    const j = Math.min(g.ny - 1, Math.floor((y - this.bbox.minY) / g.cell));
    const { xs, ys, zs, tris } = this;
    let best: number | null = null;
    for (const t of g.cells[j * g.nx + i]) {
      const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
      const d = (ys[b] - ys[c]) * (xs[a] - xs[c]) + (xs[c] - xs[b]) * (ys[a] - ys[c]);
      if (Math.abs(d) < 1e-14) continue;
      const l1 = ((ys[b] - ys[c]) * (x - xs[c]) + (xs[c] - xs[b]) * (y - ys[c])) / d;
      const l2 = ((ys[c] - ys[a]) * (x - xs[c]) + (xs[a] - xs[c]) * (y - ys[c])) / d;
      const l3 = 1 - l1 - l2;
      const e = -1e-9;
      if (l1 >= e && l2 >= e && l3 >= e) {
        const z = l1 * zs[a] + l2 * zs[b] + l3 * zs[c];
        // для сеток с «нависаниями» берём верхнюю отметку
        if (best === null || z > best) best = z;
      }
    }
    return best;
  }

  /** Горизонтали с шагом step. Возвращает полилинии с отметкой. */
  contours(step: number, base = 0): { z: number; pts: Pt[]; closed: boolean }[] {
    const { xs, ys, zs, tris } = this;
    const z0 = Math.ceil((this.zmin - base) / step) * step + base;
    const out: { z: number; pts: Pt[]; closed: boolean }[] = [];
    // ключ ребра → точки для склейки
    for (let lev = z0; lev <= this.zmax; lev += step) {
      const segs: [string, string, Pt, Pt][] = [];
      for (let t = 0; t < tris.length; t += 3) {
        const v = [tris[t], tris[t + 1], tris[t + 2]];
        const zz = v.map((k) => (zs[k] === lev ? zs[k] + 1e-9 : zs[k]));
        const above = zz.map((z) => z > lev);
        if (above[0] === above[1] && above[1] === above[2]) continue;
        const pts: [string, Pt][] = [];
        for (let e = 0; e < 3; e++) {
          const i = e, j = (e + 1) % 3;
          if (above[i] !== above[j]) {
            const a = v[i], b = v[j];
            const k = (lev - zz[i]) / (zz[j] - zz[i]);
            const key = a < b ? `${a}_${b}` : `${b}_${a}`;
            pts.push([key, { x: xs[a] + (xs[b] - xs[a]) * k, y: ys[a] + (ys[b] - ys[a]) * k, z: lev }]);
          }
        }
        if (pts.length === 2) segs.push([pts[0][0], pts[1][0], pts[0][1], pts[1][1]]);
      }
      out.push(...chainSegments(segs).map((c) => ({ z: lev, ...c })));
    }
    return out;
  }

  /**
   * Объём относительно горизонтальной плоскости (точный расчёт по призмам с разрезкой треугольников).
   * cut — объём выше плоскости (выемка), fill — ниже (насыпь/недостача).
   */
  volumeToPlane(h: number) {
    const { xs, ys, zs, tris } = this;
    let cut = 0, fill = 0, areaCut = 0, areaFill = 0;
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t], b = tris[t + 1], c = tris[t + 2];
      const P = [
        [xs[a], ys[a], zs[a] - h],
        [xs[b], ys[b], zs[b] - h],
        [xs[c], ys[c], zs[c] - h],
      ];
      const r = prismSplit(P);
      cut += r.pos;
      fill += r.neg;
      areaCut += r.apos;
      areaFill += r.aneg;
    }
    return { cut, fill, net: cut - fill, areaCut, areaFill };
  }

  /**
   * Объём между этой поверхностью (верх, «текущая») и базовой (низ) методом сеток.
   * Положительная разница — выемка/навал (верх выше базы).
   */
  volumeBetween(base: Surface, step: number) {
    const b = this.bbox;
    let cut = 0, fill = 0, cells = 0;
    const a = step * step;
    for (let y = b.minY + step / 2; y < b.maxY; y += step) {
      for (let x = b.minX + step / 2; x < b.maxX; x += step) {
        const z1 = this.heightAt(x, y);
        if (z1 === null) continue;
        const z0 = base.heightAt(x, y);
        if (z0 === null) continue;
        const d = z1 - z0;
        if (d > 0) cut += d * a;
        else fill -= d * a;
        cells++;
      }
    }
    return { cut, fill, net: cut - fill, area: cells * a, cells };
  }

  /** Профиль вдоль ломаной с шагом step (плюс все вершины). */
  profile(path: Pt[], step: number): { s: number; z: number | null; x: number; y: number }[] {
    const out: { s: number; z: number | null; x: number; y: number }[] = [];
    let s0 = 0;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const n = Math.max(1, Math.ceil(L / step));
      for (let k = i === 1 ? 0 : 1; k <= n; k++) {
        const t = k / n;
        const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
        out.push({ s: s0 + L * t, x, y, z: this.heightAt(x, y) });
      }
      s0 += L;
    }
    return out;
  }

  /** Внешние рёбра (контур) поверхности. */
  private _boundary: [number, number][] | null = null;
  boundaryEdges(): [number, number][] {
    if (this._boundary) return this._boundary;
    const cnt = new Map<string, [number, number, number]>();
    const { tris } = this;
    for (let t = 0; t < tris.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = tris[t + e], b = tris[t + ((e + 1) % 3)];
        const key = a < b ? `${a}_${b}` : `${b}_${a}`;
        const v = cnt.get(key);
        if (v) v[2]++;
        else cnt.set(key, [a, b, 1]);
      }
    }
    const out: [number, number][] = [];
    for (const v of cnt.values()) if (v[2] === 1) out.push([v[0], v[1]]);
    this._boundary = out;
    return out;
  }

  /** typed=true — для IndexedDB (типизированные массивы клонируются быстро), иначе — для JSON-файла. */
  toJSON(typed = false) {
    const conv = <T extends ArrayLike<number>>(a: T) => (typed ? a : Array.from(a));
    return {
      name: this.name,
      visible: this.visible,
      style: this.style,
      xs: conv(this.xs),
      ys: conv(this.ys),
      zs: conv(this.zs),
      tris: conv(this.tris),
    };
  }

  static fromJSON(o: any): Surface {
    const s = new Surface(o.name, Float64Array.from(o.xs), Float64Array.from(o.ys), Float64Array.from(o.zs), Uint32Array.from(o.tris));
    s.visible = o.visible ?? true;
    s.style = o.style ?? 'shaded';
    return s;
  }
}

/** Объём призмы над треугольником (z относительно 0) с разделением на + и −. */
function prismSplit(P: number[][]): { pos: number; neg: number; apos: number; aneg: number } {
  const area2 = (p: number[][]) => Math.abs((p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[2][0] - p[0][0]) * (p[1][1] - p[0][1])) / 2;
  const vol = (p: number[][]) => (area2(p) * (p[0][2] + p[1][2] + p[2][2])) / 3;
  const s = P.map((p) => p[2] >= 0);
  if (s[0] && s[1] && s[2]) return { pos: vol(P), neg: 0, apos: area2(P), aneg: 0 };
  if (!s[0] && !s[1] && !s[2]) return { pos: 0, neg: -vol(P), apos: 0, aneg: area2(P) };
  // одна вершина отличается знаком
  const odd = s.filter(Boolean).length === 1 ? s.indexOf(true) : s.indexOf(false);
  const A = P[odd], B = P[(odd + 1) % 3], C = P[(odd + 2) % 3];
  const cut = (p: number[], q: number[]) => {
    const k = p[2] / (p[2] - q[2]);
    return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, 0];
  };
  const AB = cut(A, B), AC = cut(A, C);
  const t1 = [A, AB, AC];
  const vt = vol(t1);
  const at = area2(t1);
  const q1 = [AB, B, C], q2 = [AB, C, AC];
  const vq = vol(q1) + vol(q2);
  const aq = area2(q1) + area2(q2);
  if (A[2] >= 0) return { pos: vt, neg: -vq, apos: at, aneg: aq };
  return { pos: vq, neg: -vt, apos: aq, aneg: at };
}

/** Склейка сегментов в полилинии по общим рёбрам. */
function chainSegments(segs: [string, string, Pt, Pt][]): { pts: Pt[]; closed: boolean }[] {
  const byKey = new Map<string, number[]>();
  segs.forEach((s, i) => {
    for (const k of [s[0], s[1]]) {
      const l = byKey.get(k);
      if (l) l.push(i);
      else byKey.set(k, [i]);
    }
  });
  const used = new Uint8Array(segs.length);
  const out: { pts: Pt[]; closed: boolean }[] = [];
  const next = (key: string, from: number) => (byKey.get(key) ?? []).find((i) => i !== from && !used[i]);
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const s = segs[i];
    const keys = [s[0], s[1]];
    const pts = [s[2], s[3]];
    // вперёд
    let key = s[1], cur = i;
    for (;;) {
      const j = next(key, cur);
      if (j === undefined) break;
      used[j] = 1;
      const sj = segs[j];
      if (sj[0] === key) {
        pts.push(sj[3]);
        key = sj[1];
      } else {
        pts.push(sj[2]);
        key = sj[0];
      }
      keys.push(key);
      cur = j;
    }
    // назад
    key = s[0];
    cur = i;
    for (;;) {
      const j = next(key, cur);
      if (j === undefined) break;
      used[j] = 1;
      const sj = segs[j];
      if (sj[0] === key) {
        pts.unshift(sj[3]);
        key = sj[1];
      } else {
        pts.unshift(sj[2]);
        key = sj[0];
      }
      cur = j;
    }
    // точки, совпадающие при прохождении горизонтали через вершины, объединяем
    const clean: Pt[] = [];
    for (const p of pts) {
      const q = clean[clean.length - 1];
      if (!q || Math.hypot(p.x - q.x, p.y - q.y) > 1e-6) clean.push(p);
    }
    const closed = clean.length > 3 && Math.hypot(clean[0].x - clean[clean.length - 1].x, clean[0].y - clean[clean.length - 1].y) < 1e-6;
    if (closed) clean.pop();
    if (clean.length >= 2) out.push({ pts: clean, closed });
  }
  return out;
}

/** TIN по точкам (Делоне) с отбраковкой длинных рёбер по контуру. */
export function tinFromPoints(name: string, pts: Pt[], maxEdge = 0): Surface | null {
  // убираем дубликаты в плане
  const seen = new Map<string, Pt>();
  for (const p of pts) {
    if (p.z === undefined || !Number.isFinite(p.z)) continue;
    seen.set(`${p.x.toFixed(4)}_${p.y.toFixed(4)}`, p);
  }
  const P = [...seen.values()];
  if (P.length < 3) return null;
  const ox = P[0].x, oy = P[0].y; // смещение для устойчивости при больших координатах
  const coords = new Float64Array(P.length * 2);
  P.forEach((p, i) => {
    coords[i * 2] = p.x - ox;
    coords[i * 2 + 1] = p.y - oy;
  });
  const d = new Delaunator(coords);
  let tris = Array.from(d.triangles);
  const xs = Float64Array.from(P.map((p) => p.x));
  const ys = Float64Array.from(P.map((p) => p.y));
  const zs = Float64Array.from(P.map((p) => p.z as number));
  if (maxEdge > 0) {
    const keep: number[] = [];
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t], b = tris[t + 1], c = tris[t + 2];
      const e = Math.max(
        Math.hypot(xs[a] - xs[b], ys[a] - ys[b]),
        Math.hypot(xs[b] - xs[c], ys[b] - ys[c]),
        Math.hypot(xs[c] - xs[a], ys[c] - ys[a]),
      );
      if (e <= maxEdge) keep.push(a, b, c);
    }
    tris = keep;
  }
  if (!tris.length) return null;
  return new Surface(name, xs, ys, zs, Uint32Array.from(tris));
}

/** Цвет гипсометрической шкалы для t∈[0,1]. */
export function hypsoColor(t: number): [number, number, number] {
  const stops: [number, number, number, number][] = [
    [0, 40, 90, 200],
    [0.25, 40, 170, 200],
    [0.5, 80, 190, 80],
    [0.75, 230, 200, 60],
    [1, 200, 70, 40],
  ];
  t = Math.max(0, Math.min(1, t));
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const a = stops[i - 1], b = stops[i];
      const k = (t - a[0]) / (b[0] - a[0]);
      return [a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, a[3] + (b[3] - a[3]) * k];
    }
  }
  return [200, 70, 40];
}
