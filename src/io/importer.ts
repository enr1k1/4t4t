/**
 * Общая часть импорта DXF/DWG: аффинные преобразования блоков, сборка объектов,
 * чистка форматирования MTEXT.
 */
import { arcPoints, bulgePoints, normAngle, TAU } from '../core/geom.ts';
import type { Layer, NewEntity, Pt } from '../core/types.ts';

/** Матрица 2D [a c e; b d f] + сдвиг по z. */
export interface M2 {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  z: number;
}

export const IDENT: M2 = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, z: 0 };

export function mul(m: M2, n: M2): M2 {
  return {
    a: m.a * n.a + m.c * n.b,
    b: m.b * n.a + m.d * n.b,
    c: m.a * n.c + m.c * n.d,
    d: m.b * n.c + m.d * n.d,
    e: m.a * n.e + m.c * n.f + m.e,
    f: m.b * n.e + m.d * n.f + m.f,
    z: m.z + n.z,
  };
}

/** Матрица вставки блока: T(ins) · R(rot) · S(sx,sy) · T(-base) */
export function insertMatrix(ins: Pt, sx: number, sy: number, rot: number, base: Pt): M2 {
  const cs = Math.cos(rot), sn = Math.sin(rot);
  const a = cs * sx, b = sn * sx, c = -sn * sy, d = cs * sy;
  return {
    a,
    b,
    c,
    d,
    e: ins.x - (a * base.x + c * base.y),
    f: ins.y - (b * base.x + d * base.y),
    z: (ins.z ?? 0) - (base.z ?? 0),
  };
}

export const apply = (m: M2, p: Pt): Pt => {
  const r: Pt = { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f };
  if (p.z !== undefined && Number.isFinite(p.z)) r.z = p.z + m.z;
  else if (m.z) r.z = m.z;
  return r;
};

const det = (m: M2) => m.a * m.d - m.b * m.c;
const isIdent = (m: M2) => m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1 && m.e === 0 && m.f === 0 && m.z === 0;
const uniformScale = (m: M2) => {
  const sx = Math.hypot(m.a, m.b);
  const sy = Math.hypot(m.c, m.d);
  return Math.abs(sx - sy) < 1e-9 * Math.max(sx, 1) ? sx : null;
};
const matRot = (m: M2) => Math.atan2(m.b, m.a);

/** Корректная обработка элементов с учётом OCS (экструзия 0,0,-1 — зеркальные объекты). */
export function ocsFlip(ext?: { x: number; y: number; z: number } | null): boolean {
  return !!ext && ext.z < -0.5;
}

export class EntitySink {
  out: NewEntity[] = [];
  faces: number[] = []; // x,y,z * 3 на треугольник
  layers = new Map<string, Layer>();
  skipped = new Map<string, number>();

  skip(type: string) {
    this.skipped.set(type, (this.skipped.get(type) ?? 0) + 1);
  }

  layer(name: string | undefined, color?: number): string {
    const n = name || '0';
    if (!this.layers.has(n)) this.layers.set(n, { name: n, color: color ?? 7, visible: true, locked: false });
    return n;
  }

  line(m: M2, layer: string, color: number | undefined, a: Pt, b: Pt) {
    this.out.push({ type: 'line', layer, color, a: apply(m, a), b: apply(m, b) });
  }

  polyline(m: M2, layer: string, color: number | undefined, pts: Pt[], bulges: number[] | undefined, closed: boolean) {
    if (pts.length < 2) return;
    const flip = det(m) < 0;
    const hasB = bulges?.some((b) => b);
    if (hasB && uniformScale(m) === null) {
      // неравномерный масштаб — дуги аппроксимируем
      const dense: Pt[] = [pts[0]];
      const n = closed ? pts.length : pts.length - 1;
      for (let i = 0; i < n; i++) dense.push(...bulgePoints(pts[i], pts[(i + 1) % pts.length], bulges![i] ?? 0));
      if (closed) dense.pop();
      this.out.push({ type: 'polyline', layer, color, pts: dense.map((p) => apply(m, p)), closed });
      return;
    }
    this.out.push({
      type: 'polyline',
      layer,
      color,
      pts: pts.map((p) => apply(m, p)),
      bulges: hasB ? bulges!.map((b) => (flip ? -b : b)) : undefined,
      closed,
    });
  }

  circle(m: M2, layer: string, color: number | undefined, c: Pt, r: number) {
    const s = uniformScale(m);
    if (s !== null) this.out.push({ type: 'circle', layer, color, c: apply(m, c), r: r * s });
    else this.polyline(m, layer, color, arcPoints(c, r, 0, TAU).slice(0, -1), undefined, true);
  }

  arc(m: M2, layer: string, color: number | undefined, c: Pt, r: number, a0: number, a1: number) {
    const s = uniformScale(m);
    if (s !== null) {
      const rot = matRot(m);
      if (det(m) < 0) {
        // зеркало: направление обхода меняется
        const map = (a: number) => {
          const p = { x: Math.cos(a), y: Math.sin(a) };
          const q = { x: m.a * p.x + m.c * p.y, y: m.b * p.x + m.d * p.y };
          return Math.atan2(q.y, q.x);
        };
        this.out.push({ type: 'arc', layer, color, c: apply(m, c), r: r * s, a0: normAngle(map(a1)), a1: normAngle(map(a0)) });
      } else this.out.push({ type: 'arc', layer, color, c: apply(m, c), r: r * s, a0: normAngle(a0 + rot), a1: normAngle(a1 + rot) });
    } else {
      let sw = normAngle(a1 - a0);
      if (sw === 0) sw = TAU;
      this.polyline(m, layer, color, arcPoints(c, r, a0, sw), undefined, false);
    }
  }

  point(m: M2, layer: string, color: number | undefined, p: Pt) {
    this.out.push({ type: 'point', layer, color, p: apply(m, p) });
  }

  text(m: M2, layer: string, color: number | undefined, p: Pt, text: string, h: number, rot: number, align?: 'left' | 'center' | 'right', valign?: 'baseline' | 'bottom' | 'middle' | 'top') {
    if (!text) return;
    const s = isIdent(m) ? 1 : Math.sqrt(Math.abs(det(m)));
    this.out.push({ type: 'text', layer, color, p: apply(m, p), text, h: h * s, rot: rot + (isIdent(m) ? 0 : matRot(m)), align, valign });
  }

  face(m: M2, a: Pt, b: Pt, c: Pt, d?: Pt) {
    const A = apply(m, a), B = apply(m, b), C = apply(m, c);
    this.faces.push(A.x, A.y, A.z ?? 0, B.x, B.y, B.z ?? 0, C.x, C.y, C.z ?? 0);
    if (d) {
      const D = apply(m, d);
      if (Math.hypot(D.x - C.x, D.y - C.y) > 1e-9) this.faces.push(A.x, A.y, A.z ?? 0, C.x, C.y, C.z ?? 0, D.x, D.y, D.z ?? 0);
    }
  }
}

/** Приближение B-сплайна (по управляющим точкам, de Boor). */
export function splinePoints(ctrl: Pt[], degree: number, knots: number[] | undefined, weights?: number[], seg = 64): Pt[] {
  const n = ctrl.length;
  if (n < 2) return ctrl;
  const p = Math.min(degree || 3, n - 1);
  let U = knots && knots.length === n + p + 1 ? knots : undefined;
  if (!U) {
    U = [];
    for (let i = 0; i <= n + p; i++) U.push(i <= p ? 0 : i >= n ? n - p : i - p);
  }
  const w = weights && weights.length === n ? weights : ctrl.map(() => 1);
  const t0 = U[p], t1 = U[n];
  const out: Pt[] = [];
  const total = Math.max(seg, n * 8);
  for (let k = 0; k <= total; k++) {
    const t = k === total ? t1 - 1e-10 : t0 + ((t1 - t0) * k) / total;
    let s = p;
    while (s < n - 1 && t >= U[s + 1]) s++;
    const d: [number, number, number, number][] = [];
    for (let j = 0; j <= p; j++) {
      const P = ctrl[s - p + j];
      const ww = w[s - p + j];
      d.push([P.x * ww, P.y * ww, (P.z ?? 0) * ww, ww]);
    }
    for (let r = 1; r <= p; r++) {
      for (let j = p; j >= r; j--) {
        const i = s - p + j;
        const den = U[i + p - r + 1] - U[i];
        const al = den === 0 ? 0 : (t - U[i]) / den;
        for (let q = 0; q < 4; q++) d[j][q] = (1 - al) * d[j - 1][q] + al * d[j][q];
      }
    }
    const [x, y, z, ww] = d[p];
    out.push({ x: x / ww, y: y / ww, z: z / ww });
  }
  return out;
}

/** Эллипс → точки. */
export function ellipsePoints(c: Pt, major: Pt, ratio: number, a0: number, a1: number): Pt[] {
  const R = Math.hypot(major.x, major.y);
  const rot = Math.atan2(major.y, major.x);
  let sw = normAngle(a1 - a0);
  if (sw < 1e-9) sw = TAU;
  const n = Math.max(16, Math.ceil(sw / (Math.PI / 48)));
  const cs = Math.cos(rot), sn = Math.sin(rot);
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const t = a0 + (sw * i) / n;
    const x = R * Math.cos(t), y = R * ratio * Math.sin(t);
    out.push({ x: c.x + x * cs - y * sn, y: c.y + x * sn + y * cs, z: c.z });
  }
  return out;
}

/** Расшифровка \U+XXXX и %%-кодов AutoCAD. */
export function decodeAcadText(s: string): string {
  return s
    .replace(/\\U\+([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\M\+[0-9a-fA-F]([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/%%[dD]/g, '°')
    .replace(/%%[pP]/g, '±')
    .replace(/%%[cC]/g, 'Ø')
    .replace(/%%%/g, '%')
    .replace(/%%[uUoO]/g, '');
}

/** Удаление форматирования MTEXT. */
export function stripMText(s: string): string {
  let t = decodeAcadText(s);
  t = t
    .replace(/\\P/g, '\n')
    .replace(/\\[ACcFfHhLlOoQqTtWwKk][^;\\{}]*;?/g, (m) => (/^\\[LlOoKk]$/.test(m) ? '' : m.endsWith(';') ? '' : ''))
    .replace(/\\S([^;]*)[\^#/]([^;]*);/g, '$1/$2')
    .replace(/\\~/g, ' ')
    .replace(/\\\\/g, '\\')
    .replace(/[{}]/g, '');
  return t;
}
