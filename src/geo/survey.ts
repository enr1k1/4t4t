/**
 * Геодезические вычисления на плоскости.
 * Все функции работают во внутренних координатах чертежа (x = восток, y = север).
 * Дирекционный угол α отсчитывается от севера по часовой стрелке.
 */
import type { Pt } from '../core/types.ts';

const RAD = Math.PI / 180;
export const TAU = Math.PI * 2;
export const deg2rad = (d: number) => d * RAD;
export const rad2deg = (r: number) => r / RAD;

export const norm = (a: number) => ((a % TAU) + TAU) % TAU;

/** Дирекционный угол направления a→b. */
export function azimuth(a: Pt, b: Pt): number {
  return norm(Math.atan2(b.x - a.x, b.y - a.y));
}

/** Угол дирекционный → математический угол в чертеже (от оси x против часовой). */
export const azToMath = (az: number) => norm(Math.PI / 2 - az);
export const mathToAz = (m: number) => norm(Math.PI / 2 - m);

/** Форматирование угла в ° ' ". */
export function fmtDMS(rad: number, secDigits = 0): string {
  let d = Math.abs(rad2deg(rad));
  const sign = rad < 0 ? '-' : '';
  let deg = Math.floor(d);
  d = (d - deg) * 60;
  let min = Math.floor(d);
  let sec = (d - min) * 60;
  const f = 10 ** secDigits;
  sec = Math.round(sec * f) / f;
  if (sec >= 60) {
    sec -= 60;
    min++;
  }
  if (min >= 60) {
    min -= 60;
    deg++;
  }
  const s = secDigits ? sec.toFixed(secDigits).padStart(3 + secDigits, '0') : String(sec).padStart(2, '0');
  return `${sign}${deg}°${String(min).padStart(2, '0')}′${s}″`;
}

/**
 * Разбор угла. Поддерживаются:
 *  - «123.5» — десятичные градусы;
 *  - «123 30 15», «123°30'15"», «123-30-15», «123:30:15» — градусы, минуты, секунды;
 *  - «123.3015d» — формат Г.ММСС (как на калькуляторах/тахеометрах);
 *  - «150g» — гоны.
 */
export function parseAngle(str: string): number | null {
  let s = str.trim().replace(',', '.').toLowerCase();
  if (!s) return null;
  let neg = false;
  if (s.startsWith('-')) {
    neg = true;
    s = s.slice(1);
  }
  let deg: number;
  if (/^[\d.]+g$/.test(s)) deg = parseFloat(s) * 0.9;
  else if (/^\d+(\.\d*)?d$/.test(s)) {
    const v = s.slice(0, -1);
    const [i, f = ''] = v.split('.');
    const ff = (f + '0000').slice(0, 4);
    const rest = f.length > 4 ? parseFloat('0.' + f.slice(4)) : 0;
    deg = parseInt(i, 10) + parseInt(ff.slice(0, 2), 10) / 60 + (parseInt(ff.slice(2, 4), 10) + rest * 100) / 3600;
  } else {
    const parts = s.split(/[°'′"″\s:\-]+/).filter(Boolean).map(Number);
    if (!parts.length || parts.some((x) => !Number.isFinite(x))) return null;
    deg = (parts[0] ?? 0) + (parts[1] ?? 0) / 60 + (parts[2] ?? 0) / 3600;
  }
  if (!Number.isFinite(deg)) return null;
  return deg2rad(neg ? -deg : deg);
}

/** Румб: четверть + острый угол. */
export function rumb(az: number): string {
  const d = rad2deg(norm(az));
  if (d <= 90) return `СВ: ${fmtDMS(deg2rad(d))}`;
  if (d <= 180) return `ЮВ: ${fmtDMS(deg2rad(180 - d))}`;
  if (d <= 270) return `ЮЗ: ${fmtDMS(deg2rad(d - 180))}`;
  return `СЗ: ${fmtDMS(deg2rad(360 - d))}`;
}

export interface InverseResult {
  dX: number; // по северу
  dY: number; // по востоку
  dH: number | null;
  horiz: number;
  slope: number | null;
  az: number;
  backAz: number;
  /** Уклон, ‰ */
  grade: number | null;
  /** Угол наклона, рад */
  vAngle: number | null;
}

/** Обратная геодезическая задача. */
export function inverse(a: Pt, b: Pt): InverseResult {
  const dY = b.x - a.x;
  const dX = b.y - a.y;
  const horiz = Math.hypot(dX, dY);
  const hasZ = a.z !== undefined && b.z !== undefined;
  const dH = hasZ ? (b.z as number) - (a.z as number) : null;
  const az = azimuth(a, b);
  return {
    dX,
    dY,
    dH,
    horiz,
    slope: dH !== null ? Math.hypot(horiz, dH) : null,
    az,
    backAz: norm(az + Math.PI),
    grade: dH !== null && horiz > 0 ? (dH / horiz) * 1000 : null,
    vAngle: dH !== null ? Math.atan2(dH, horiz) : null,
  };
}

/** Прямая геодезическая задача. */
export function direct(a: Pt, az: number, d: number, dH?: number): Pt {
  const p: Pt = { x: a.x + d * Math.sin(az), y: a.y + d * Math.cos(az) };
  if (a.z !== undefined || dH !== undefined) p.z = (a.z ?? 0) + (dH ?? 0);
  return p;
}

/**
 * Прямая угловая засечка (формулы Юнга).
 * A, B — твёрдые пункты; βA — угол при A между AB и AP, βB — угол при B между BA и BP.
 * side: точка P слева (+1) или справа (-1) от направления A→B.
 */
export function angularIntersection(A: Pt, B: Pt, betaA: number, betaB: number, side: 1 | -1 = 1): Pt | null {
  const azAB = azimuth(A, B);
  const azBA = norm(azAB + Math.PI);
  const azAP = norm(azAB - side * betaA);
  const azBP = norm(azBA + side * betaB);
  // пересечение двух лучей
  const sA = Math.sin(azAP);
  const cA = Math.cos(azAP);
  const sB = Math.sin(azBP);
  const cB = Math.cos(azBP);
  const den = sA * cB - cA * sB;
  if (Math.abs(den) < 1e-12) return null;
  const dx = B.x - A.x;
  const dy = B.y - A.y;
  const t = (dx * cB - dy * sB) / den;
  return { x: A.x + t * sA, y: A.y + t * cA };
}

/** Линейная засечка: расстояния от A и B. Возвращает 0–2 решения. */
export function linearIntersection(A: Pt, B: Pt, dA: number, dB: number): Pt[] {
  const d = Math.hypot(B.x - A.x, B.y - A.y);
  if (d === 0 || d > dA + dB || d < Math.abs(dA - dB)) return [];
  const a = (dA * dA - dB * dB + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, dA * dA - a * a));
  const ux = (B.x - A.x) / d;
  const uy = (B.y - A.y) / d;
  const px = A.x + ux * a;
  const py = A.y + uy * a;
  // первое решение — слева от A→B
  return [
    { x: px - uy * h, y: py + ux * h },
    { x: px + uy * h, y: py - ux * h },
  ];
}

/**
 * Обратная угловая засечка (задача Потенота).
 * С определяемой точки P измерены углы α = ∠APB и β = ∠BPC (по часовой стрелке:
 * от направления на A до направления на B, от B до C).
 * Решение: P — вторая точка пересечения окружностей, проходящих через A,B и B,C.
 */
export function resection(A: Pt, B: Pt, C: Pt, alpha: number, beta: number): Pt | null {
  // Центр окружности через точки U,V, на которой направленный угол arg((V-P)/(U-P)) = θ:
  // O = (V - U·e^{2iθ}) / (1 - e^{2iθ})
  const center = (U: Pt, V: Pt, theta: number): Pt | null => {
    const c = Math.cos(2 * theta);
    const s = Math.sin(2 * theta);
    // U·e^{2iθ}
    const ux = U.x * c - U.y * s;
    const uy = U.x * s + U.y * c;
    const nx = V.x - ux;
    const ny = V.y - uy;
    const dx = 1 - c;
    const dy = -s;
    const den = dx * dx + dy * dy;
    if (den < 1e-18) return null;
    return { x: (nx * dx + ny * dy) / den, y: (ny * dx - nx * dy) / den };
  };
  // по часовой α → математический (против часовой) угол −α
  const O1 = center(A, B, -alpha);
  const O2 = center(B, C, -beta);
  if (!O1 || !O2) return null;
  const lx = O2.x - O1.x;
  const ly = O2.y - O1.y;
  const L = Math.hypot(lx, ly);
  if (L < 1e-9) return null; // опасная окружность
  const ux = lx / L;
  const uy = ly / L;
  // отражение B относительно линии центров: P = O1 + u² · conj(B − O1)
  const bx = B.x - O1.x;
  const by = -(B.y - O1.y);
  const u2x = ux * ux - uy * uy;
  const u2y = 2 * ux * uy;
  const P = { x: O1.x + u2x * bx - u2y * by, y: O1.y + u2x * by + u2y * bx };
  if (Math.hypot(P.x - B.x, P.y - B.y) < 1e-6) return null;
  return P;
}

/** Проверка решения обратной засечки — восстановленные углы. */
export function angleAt(P: Pt, from: Pt, to: Pt): number {
  return norm(azimuth(P, to) - azimuth(P, from));
}

/** Пикет и смещение точки относительно линии (створа). */
export function stationOffset(p: Pt, a: Pt, b: Pt) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L = Math.hypot(dx, dy);
  const ux = dx / L;
  const uy = dy / L;
  const st = (p.x - a.x) * ux + (p.y - a.y) * uy;
  const off = (p.x - a.x) * uy - (p.y - a.y) * ux; // > 0 — справа от направления
  return { station: st, offset: off, length: L };
}

/** Формат пикетажа: ПК3+45.20 */
export function fmtPicket(st: number, step = 100): string {
  const pk = Math.floor(st / step);
  const plus = st - pk * step;
  return `ПК${pk}+${plus.toFixed(2).padStart(5, '0')}`;
}

// ---------------------------------------------------------------- Теодолитный ход

export interface TraverseInput {
  /** Начальная твёрдая точка и направление: либо исходный дирекционный угол, либо задняя точка. */
  start: Pt;
  startAz: number;
  /** Измеренные углы в вершинах (включая примычный угол на start), рад. */
  angles: number[];
  /** Горизонтальные проложения сторон. */
  dists: number[];
  /** Превышения по сторонам (необязательно). */
  dHs?: (number | null)[];
  leftAngles: boolean;
  /** Конечная твёрдая точка (разомкнутый ход) — для невязки. */
  end?: Pt;
  /** Конечный твёрдый дирекционный угол. */
  endAz?: number;
  /** Замкнутый ход (последняя сторона возвращается в start). */
  closed?: boolean;
}

export interface TraverseResult {
  pts: Pt[];
  azimuths: number[];
  fBeta: number | null;
  fBetaAllowed: number;
  fx: number;
  fy: number;
  fs: number;
  perimeter: number;
  relative: number | null;
  fh: number | null;
  adjusted: boolean;
}

/**
 * Расчёт и уравнивание теодолитного хода (упрощённый способ: угловая невязка поровну,
 * линейная — пропорционально длинам сторон).
 *
 * Разомкнутый ход: angles.length === dists.length + 1 (последний — примычный угол на конечной точке),
 * если задан endAz; иначе angles.length === dists.length.
 * Замкнутый ход: angles — внутренние углы во всех n вершинах (n сторон), первая сторона из start по startAz
 * со смещением на первый угол не применяется: startAz — дирекционный угол первой стороны.
 */
export function computeTraverse(inp: TraverseInput): TraverseResult {
  const n = inp.dists.length;
  const sgn = inp.leftAngles ? 1 : -1;
  const angles = [...inp.angles];
  let fBeta: number | null = null;
  let az: number[] = [];

  if (inp.closed) {
    // Сумма теоретическая внутренних углов: 180(n-2)
    const sum = angles.reduce((s, a) => s + a, 0);
    const theor = Math.PI * (n - 2);
    // для внешних углов 180(n+2)
    const theorExt = Math.PI * (n + 2);
    const useExt = Math.abs(sum - theorExt) < Math.abs(sum - theor);
    fBeta = sum - (useExt ? theorExt : theor);
    const corr = -fBeta / n;
    for (let i = 0; i < n; i++) angles[i] += corr;
    az = [inp.startAz];
    // angles[i] — угол в вершине i+1 (между стороной i и i+1); angles[0] — в начальной точке (замыкающий)
    for (let i = 1; i < n; i++) az.push(norm(az[i - 1] + Math.PI + sgn * angles[i]));
  } else {
    // Разомкнутый ход: angles[0] — примычный угол на start
    let a = inp.startAz;
    const raw: number[] = [];
    for (let i = 0; i < n; i++) {
      a = norm(a + Math.PI + sgn * angles[i]);
      raw.push(a);
    }
    if (inp.endAz !== undefined && angles.length > n) {
      const aEnd = norm(a + Math.PI + sgn * angles[n]);
      let f = aEnd - inp.endAz;
      f = ((f + Math.PI) % TAU + TAU) % TAU - Math.PI;
      fBeta = f;
      const corr = (-f * sgn) / (n + 1);
      a = inp.startAz;
      for (let i = 0; i < n; i++) {
        a = norm(a + Math.PI + sgn * (angles[i] + corr));
        az.push(a);
      }
    } else az = raw;
  }

  // Приращения
  const dx: number[] = []; // восток
  const dy: number[] = []; // север
  let per = 0;
  for (let i = 0; i < n; i++) {
    dx.push(inp.dists[i] * Math.sin(az[i]));
    dy.push(inp.dists[i] * Math.cos(az[i]));
    per += inp.dists[i];
  }
  const target = inp.closed ? inp.start : inp.end;
  let fx = 0;
  let fy = 0;
  if (target) {
    fx = inp.start.x + dx.reduce((s, v) => s + v, 0) - target.x;
    fy = inp.start.y + dy.reduce((s, v) => s + v, 0) - target.y;
  }
  const fs = Math.hypot(fx, fy);
  // высоты
  let fh: number | null = null;
  const dHs = inp.dHs;
  const hasH = !!dHs && dHs.every((v) => v !== null && v !== undefined) && inp.start.z !== undefined;
  if (hasH && target && target.z !== undefined) {
    fh = (inp.start.z as number) + (dHs as number[]).reduce((s, v) => s + v, 0) - target.z;
  }
  const pts: Pt[] = [{ ...inp.start }];
  for (let i = 0; i < n; i++) {
    const k = per > 0 ? inp.dists[i] / per : 0;
    const p = pts[i];
    const np: Pt = { x: p.x + dx[i] - fx * k, y: p.y + dy[i] - fy * k };
    if (hasH) np.z = (p.z as number) + (dHs as number[])[i] - (fh ?? 0) * k;
    pts.push(np);
  }
  const nAng = inp.closed ? n : angles.length;
  return {
    pts,
    azimuths: az,
    fBeta,
    fBetaAllowed: deg2rad(1 / 60) * Math.sqrt(nAng),
    fx,
    fy,
    fs,
    perimeter: per,
    relative: target && fs > 0 ? per / fs : null,
    fh,
    adjusted: !!target,
  };
}
