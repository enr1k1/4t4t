import type { BBox, Entity, Pt } from './types.ts';

export const TAU = Math.PI * 2;

export const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y);
export const dist3 = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y, (b.z ?? 0) - (a.z ?? 0));
export const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: ((a.z ?? 0) + (b.z ?? 0)) / 2 });

export function normAngle(a: number): number {
  a %= TAU;
  return a < 0 ? a + TAU : a;
}

export function emptyBBox(): BBox {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

export function bboxAdd(b: BBox, x: number, y: number) {
  if (x < b.minX) b.minX = x;
  if (y < b.minY) b.minY = y;
  if (x > b.maxX) b.maxX = x;
  if (y > b.maxY) b.maxY = y;
}

export function bboxUnion(a: BBox, b: BBox) {
  a.minX = Math.min(a.minX, b.minX);
  a.minY = Math.min(a.minY, b.minY);
  a.maxX = Math.max(a.maxX, b.maxX);
  a.maxY = Math.max(a.maxY, b.maxY);
}

export const bboxValid = (b: BBox) => Number.isFinite(b.minX) && b.maxX >= b.minX;

export const bboxIntersects = (a: BBox, b: BBox) =>
  a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;

/** Точка на дуге окружности. */
const onCircle = (c: Pt, r: number, a: number): Pt => ({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });

/** Параметры дуги сегмента полилинии с bulge. */
export function bulgeArc(p1: Pt, p2: Pt, bulge: number) {
  const chord = dist(p1, p2);
  const theta = 4 * Math.atan(bulge); // центральный угол, знак — направление
  const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
  const m = mid(p1, p2);
  const h = r * Math.cos(Math.abs(theta) / 2); // расстояние от центра до хорды
  const ux = (p2.x - p1.x) / chord;
  const uy = (p2.y - p1.y) / chord;
  // центр слева от хорды при bulge>0 (обход против часовой); при |theta|>π h<0 и центр переходит направо
  const sgn = bulge > 0 ? 1 : -1;
  const c = { x: m.x - uy * h * sgn, y: m.y + ux * h * sgn };
  const a0 = Math.atan2(p1.y - c.y, p1.x - c.x);
  return { c, r, a0, theta };
}

/** Разбиение сегмента с bulge на точки (без первой точки, с последней). */
export function bulgePoints(p1: Pt, p2: Pt, bulge: number, maxSegAngle = Math.PI / 24): Pt[] {
  if (!bulge || Math.abs(bulge) < 1e-9 || dist(p1, p2) < 1e-12) return [p2];
  const { c, r, a0, theta } = bulgeArc(p1, p2, bulge);
  const n = Math.max(2, Math.ceil(Math.abs(theta) / maxSegAngle));
  const out: Pt[] = [];
  const z1 = p1.z ?? 0;
  const z2 = p2.z ?? 0;
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const p = i === n ? { ...p2 } : onCircle(c, r, a0 + theta * t);
    if (i < n) p.z = z1 + (z2 - z1) * t;
    out.push(p);
  }
  return out;
}

/** Ломаная, аппроксимирующая объект (для отрисовки, привязок, длины). */
export function entityPath(e: Entity, maxSegAngle = Math.PI / 36): Pt[] {
  switch (e.type) {
    case 'line':
      return [e.a, e.b];
    case 'polyline': {
      const pts = e.pts;
      if (!e.bulges || !e.bulges.some((b) => b)) return e.closed && pts.length > 2 ? [...pts, pts[0]] : pts;
      const out: Pt[] = [pts[0]];
      const n = e.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < n; i++) {
        out.push(...bulgePoints(pts[i], pts[(i + 1) % pts.length], e.bulges[i] ?? 0, maxSegAngle));
      }
      return out;
    }
    case 'circle':
      return arcPoints(e.c, e.r, 0, TAU, maxSegAngle);
    case 'arc': {
      let sweep = normAngle(e.a1 - e.a0);
      if (sweep === 0) sweep = TAU;
      return arcPoints(e.c, e.r, e.a0, sweep, maxSegAngle);
    }
    case 'point':
      return [e.p];
    case 'text':
      return [e.p];
  }
}

export function arcPoints(c: Pt, r: number, a0: number, sweep: number, maxSegAngle = Math.PI / 36): Pt[] {
  const n = Math.max(4, Math.ceil(Math.abs(sweep) / maxSegAngle));
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) out.push(onCircle(c, r, a0 + (sweep * i) / n));
  return out;
}

export function entityBBox(e: Entity): BBox {
  const b = emptyBBox();
  switch (e.type) {
    case 'circle':
    case 'arc':
      bboxAdd(b, e.c.x - e.r, e.c.y - e.r);
      bboxAdd(b, e.c.x + e.r, e.c.y + e.r);
      return b;
    case 'text': {
      const w = e.text.length * e.h * 0.7;
      const lines = e.text.split('\n').length;
      bboxAdd(b, e.p.x - w, e.p.y - e.h * lines * 1.6);
      bboxAdd(b, e.p.x + w, e.p.y + e.h * 1.2);
      return b;
    }
    default:
      for (const p of entityPath(e)) bboxAdd(b, p.x, p.y);
      return b;
  }
}

export function pathLength(pts: Pt[], use3d = false): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += use3d ? dist3(pts[i - 1], pts[i]) : dist(pts[i - 1], pts[i]);
  return s;
}

export function entityLength(e: Entity): number {
  switch (e.type) {
    case 'circle':
      return TAU * e.r;
    case 'arc': {
      const s = normAngle(e.a1 - e.a0);
      return e.r * (s === 0 ? TAU : s);
    }
    case 'point':
    case 'text':
      return 0;
    default:
      return pathLength(entityPath(e, Math.PI / 720));
  }
}

/** Площадь со знаком (против часовой > 0), с учётом дуговых сегментов. */
export function polygonArea(pts: Pt[], bulges?: number[]): number {
  let s = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    s += a.x * b.y - b.x * a.y;
  }
  let area = s / 2;
  if (bulges) {
    for (let i = 0; i < n; i++) {
      const bg = bulges[i];
      if (!bg) continue;
      const c = dist(pts[i], pts[(i + 1) % n]);
      const theta = 4 * Math.atan(Math.abs(bg));
      const r = c / (2 * Math.sin(theta / 2));
      const seg = ((r * r) / 2) * (theta - Math.sin(theta));
      area += bg > 0 ? seg : -seg;
    }
  }
  return area;
}

export function entityArea(e: Entity): number | null {
  if (e.type === 'circle') return Math.PI * e.r * e.r;
  if (e.type === 'polyline' && e.pts.length > 2) return Math.abs(polygonArea(e.pts, e.closed ? e.bulges : undefined));
  return null;
}

/** Ближайшая точка на отрезке и параметр t. */
export function closestOnSegment(p: Pt, a: Pt, b: Pt): { pt: Pt; t: number; d: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const za = a.z ?? 0;
  const zb = b.z ?? 0;
  const pt = { x: a.x + dx * t, y: a.y + dy * t, z: za + (zb - za) * t };
  return { pt, t, d: dist(p, pt) };
}

/** Пересечение отрезков (или прямых при infinite). */
export function segIntersect(a: Pt, b: Pt, c: Pt, d: Pt, infinite = false): Pt | null {
  const r1x = b.x - a.x;
  const r1y = b.y - a.y;
  const r2x = d.x - c.x;
  const r2y = d.y - c.y;
  const den = r1x * r2y - r1y * r2x;
  if (Math.abs(den) < 1e-15) return null;
  const t = ((c.x - a.x) * r2y - (c.y - a.y) * r2x) / den;
  const u = ((c.x - a.x) * r1y - (c.y - a.y) * r1x) / den;
  const eps = 1e-9;
  if (!infinite && (t < -eps || t > 1 + eps || u < -eps || u > 1 + eps)) return null;
  return { x: a.x + r1x * t, y: a.y + r1y * t };
}

/** Пересечение двух окружностей. */
export function circleCircle(c1: Pt, r1: number, c2: Pt, r2: number): Pt[] {
  const d = dist(c1, c2);
  if (d < 1e-12 || d > r1 + r2 + 1e-9 || d < Math.abs(r1 - r2) - 1e-9) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
  const ux = (c2.x - c1.x) / d;
  const uy = (c2.y - c1.y) / d;
  const px = c1.x + ux * a;
  const py = c1.y + uy * a;
  if (h < 1e-12) return [{ x: px, y: py }];
  return [
    { x: px - uy * h, y: py + ux * h },
    { x: px + uy * h, y: py - ux * h },
  ];
}

/** Расстояние от точки до объекта (2D) и ближайшая точка. */
export function closestOnEntity(p: Pt, e: Entity): { pt: Pt; d: number } {
  if (e.type === 'circle') {
    const a = Math.atan2(p.y - e.c.y, p.x - e.c.x);
    const pt = onCircle(e.c, e.r, a);
    return { pt, d: dist(p, pt) };
  }
  if (e.type === 'point') return { pt: e.p, d: dist(p, e.p) };
  if (e.type === 'text') {
    const b = entityBBox(e);
    const inside = p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;
    return { pt: e.p, d: inside ? 0 : dist(p, e.p) };
  }
  const path = entityPath(e, Math.PI / 180);
  let best = { pt: path[0], d: Infinity };
  for (let i = 1; i < path.length; i++) {
    const r = closestOnSegment(p, path[i - 1], path[i]);
    if (r.d < best.d) best = { pt: r.pt, d: r.d };
  }
  return best;
}

/** Аффинное преобразование: поворот на rot вокруг base, масштаб, сдвиг. */
export interface Xform {
  dx: number;
  dy: number;
  dz?: number;
  rot?: number;
  scale?: number;
  base?: Pt;
}

export function xformPt(p: Pt, t: Xform): Pt {
  const s = t.scale ?? 1;
  const r = t.rot ?? 0;
  const bx = t.base?.x ?? 0;
  const by = t.base?.y ?? 0;
  let x = (p.x - bx) * s;
  let y = (p.y - by) * s;
  if (r) {
    const c = Math.cos(r);
    const sn = Math.sin(r);
    [x, y] = [x * c - y * sn, x * sn + y * c];
  }
  const out: Pt = { x: x + bx + t.dx, y: y + by + t.dy };
  if (p.z !== undefined) out.z = p.z + (t.dz ?? 0);
  return out;
}

export function xformEntity<E extends Entity>(e: E, t: Xform): E {
  const s = t.scale ?? 1;
  const r = t.rot ?? 0;
  const c: any = structuredClone(e);
  switch (c.type) {
    case 'line':
      c.a = xformPt(c.a, t);
      c.b = xformPt(c.b, t);
      break;
    case 'polyline':
      c.pts = c.pts.map((p: Pt) => xformPt(p, t));
      break;
    case 'circle':
      c.c = xformPt(c.c, t);
      c.r *= s;
      break;
    case 'arc':
      c.c = xformPt(c.c, t);
      c.r *= s;
      c.a0 += r;
      c.a1 += r;
      break;
    case 'point':
      c.p = xformPt(c.p, t);
      break;
    case 'text':
      c.p = xformPt(c.p, t);
      c.h *= s;
      c.rot += r;
      break;
  }
  return c;
}

/** Характерные точки объекта для привязок. */
export function keyPoints(e: Entity): { end: Pt[]; mid: Pt[]; center: Pt[]; node: Pt[] } {
  const r = { end: [] as Pt[], mid: [] as Pt[], center: [] as Pt[], node: [] as Pt[] };
  switch (e.type) {
    case 'line':
      r.end.push(e.a, e.b);
      r.mid.push(mid(e.a, e.b));
      break;
    case 'polyline': {
      r.end.push(...e.pts);
      const n = e.closed ? e.pts.length : e.pts.length - 1;
      for (let i = 0; i < n; i++) {
        const a = e.pts[i];
        const b = e.pts[(i + 1) % e.pts.length];
        const bg = e.bulges?.[i];
        if (bg) {
          const arc = bulgeArc(a, b, bg);
          r.mid.push(onCircle(arc.c, arc.r, arc.a0 + arc.theta / 2));
        } else r.mid.push(mid(a, b));
      }
      break;
    }
    case 'circle':
      r.center.push(e.c);
      for (let k = 0; k < 4; k++) r.end.push(onCircle(e.c, e.r, (k * Math.PI) / 2));
      break;
    case 'arc': {
      r.center.push(e.c);
      r.end.push(onCircle(e.c, e.r, e.a0), onCircle(e.c, e.r, e.a1));
      let sw = normAngle(e.a1 - e.a0);
      if (sw === 0) sw = TAU;
      r.mid.push(onCircle(e.c, e.r, e.a0 + sw / 2));
      break;
    }
    case 'point':
      r.node.push(e.p);
      break;
    case 'text':
      r.node.push(e.p);
      break;
  }
  return r;
}

/** Сегменты объекта (для пересечений). */
export function entitySegments(e: Entity): [Pt, Pt][] {
  if (e.type === 'point' || e.type === 'text') return [];
  const p = entityPath(e, Math.PI / 90);
  const out: [Pt, Pt][] = [];
  for (let i = 1; i < p.length; i++) out.push([p[i - 1], p[i]]);
  return out;
}
