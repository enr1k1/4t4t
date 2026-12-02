/**
 * Системы координат: WGS-84 → проекция (UTM, Гаусс–Крюгер СК-42/СК-95/ГСК-2011, МСК)
 * + локализация (калибровка по опорным точкам, 2D Гельмерт + сдвиг по высоте).
 */
import proj4 from 'proj4';

export type CrsKind = 'utm' | 'sk42' | 'sk95' | 'gsk2011' | 'msk' | 'custom' | 'none';

export interface MskParams {
  /** Исходный датум МСК (обычно СК-63 / СК-42). */
  datum: 'sk42' | 'wgs84' | 'gsk2011';
  lon0: number; // центральный меридиан, градусы
  lat0: number;
  k: number;
  x0: number; // false easting
  y0: number; // false northing
}

export interface Helmert2D {
  a: number; // s·cos(r)
  b: number; // s·sin(r)
  c: number; // сдвиг по востоку
  d: number; // сдвиг по северу
  dz: number;
  /** Остатки по опорным точкам, м. */
  residuals: number[];
}

export interface CrsSettings {
  kind: CrsKind;
  /** Номер зоны (UTM: 1..60, ГК: 1..60). 0 — автоматически по долготе. */
  zone: number;
  /** Для ГК: добавлять номер зоны к Y (7 500 000). */
  zonePrefix: boolean;
  /** UTM — северное полушарие. */
  north: boolean;
  msk: MskParams;
  custom: string;
  /** Высота: эллипсоидальная или приближённо нормальная (минус поправка геоида). */
  geoidOffset: number;
  calibration: Helmert2D | null;
}

export const DEFAULT_CRS: CrsSettings = {
  kind: 'sk42',
  zone: 0,
  zonePrefix: true,
  north: true,
  msk: { datum: 'sk42', lon0: 37.5, lat0: 0, k: 1, x0: 1300000, y0: -6000000 },
  custom: '',
  geoidOffset: 0,
  calibration: null,
};

const TOWGS = {
  sk42: '+ellps=krass +towgs84=23.57,-140.95,-79.8,0,0.35,0.79,-0.22',
  sk95: '+ellps=krass +towgs84=24.47,-130.89,-81.56,0,0,-0.13,-0.22',
  // ГСК-2011 совпадает с WGS-84 (ITRF) на уровне сантиметров
  gsk2011: '+a=6378136.5 +rf=298.2564151 +towgs84=0,0,0,0,0,0,0',
  wgs84: '+datum=WGS84',
};

export const CRS_NAMES: Record<CrsKind, string> = {
  sk42: 'СК-42 (Гаусс–Крюгер)',
  sk95: 'СК-95 (Гаусс–Крюгер)',
  gsk2011: 'ГСК-2011 (Гаусс–Крюгер)',
  utm: 'WGS-84 / UTM',
  msk: 'МСК (местная, по параметрам)',
  custom: 'Произвольная (строка proj4)',
  none: 'Без проекции (только WGS-84)',
};

export function gkZoneFromLon(lon: number) {
  return Math.min(60, Math.max(1, Math.floor(lon / 6) + 1));
}

export function utmZoneFromLon(lon: number) {
  return Math.min(60, Math.max(1, Math.floor((lon + 180) / 6) + 1));
}

/** proj4-строка для настроек и (при авто-зоне) долготы. */
export function projString(s: CrsSettings, lon = 37): string | null {
  switch (s.kind) {
    case 'utm': {
      const z = s.zone || utmZoneFromLon(lon);
      return `+proj=utm +zone=${z}${s.north ? '' : ' +south'} +datum=WGS84 +units=m +no_defs`;
    }
    case 'sk42':
    case 'sk95':
    case 'gsk2011': {
      const z = s.zone || gkZoneFromLon(lon);
      const x0 = (s.zonePrefix ? z * 1e6 : 0) + 500000;
      return `+proj=tmerc +lat_0=0 +lon_0=${z * 6 - 3} +k=1 +x_0=${x0} +y_0=0 ${TOWGS[s.kind]} +units=m +no_defs`;
    }
    case 'msk': {
      const m = s.msk;
      return `+proj=tmerc +lat_0=${m.lat0} +lon_0=${m.lon0} +k=${m.k} +x_0=${m.x0} +y_0=${m.y0} ${TOWGS[m.datum]} +units=m +no_defs`;
    }
    case 'custom':
      return s.custom.trim() || null;
    case 'none':
      return null;
  }
}

const WGS84 = 'EPSG:4326';

interface Converter {
  forward(p: number[]): number[];
  inverse(p: number[]): number[];
}

export interface ProjResult {
  /** Восток (x чертежа). */
  e: number;
  /** Север (y чертежа). */
  n: number;
  h: number;
}

export class CrsService {
  settings: CrsSettings;
  private cacheKey = '';
  private conv: Converter | null = null;

  constructor(s: CrsSettings) {
    this.settings = s;
  }

  private converter(lon: number): Converter | null {
    const ps = projString(this.settings, lon);
    if (!ps) return null;
    if (ps !== this.cacheKey) {
      try {
        this.conv = proj4(WGS84, ps);
        this.cacheKey = ps;
      } catch {
        this.conv = null;
        this.cacheKey = '';
      }
    }
    return this.conv;
  }

  get active(): boolean {
    return this.settings.kind !== 'none';
  }

  describe(lon = 37): string {
    const s = this.settings;
    let t = CRS_NAMES[s.kind];
    if (['utm', 'sk42', 'sk95', 'gsk2011'].includes(s.kind)) t += `, зона ${s.zone || (s.kind === 'utm' ? utmZoneFromLon(lon) : gkZoneFromLon(lon)) + ' (авто)'}`;
    if (s.calibration) t += ' + локализация';
    return t;
  }

  /** Проекция без калибровки. */
  projectRaw(lat: number, lon: number, h = 0): ProjResult | null {
    const c = this.converter(lon);
    if (!c) return null;
    const [e, n] = c.forward([lon, lat]);
    if (!Number.isFinite(e) || !Number.isFinite(n)) return null;
    return { e, n, h: h - this.settings.geoidOffset };
  }

  /** WGS-84 → координаты чертежа (с локализацией). */
  project(lat: number, lon: number, h = 0): ProjResult | null {
    const r = this.projectRaw(lat, lon, h);
    if (!r) return null;
    const cal = this.settings.calibration;
    if (cal) {
      return { e: cal.a * r.e - cal.b * r.n + cal.c, n: cal.b * r.e + cal.a * r.n + cal.d, h: r.h + cal.dz };
    }
    return r;
  }

  /** Координаты чертежа → WGS-84. lonHint нужен для авто-зоны. */
  unproject(e: number, n: number, lonHint = 37): { lat: number; lon: number } | null {
    const cal = this.settings.calibration;
    if (cal) {
      const det = cal.a * cal.a + cal.b * cal.b;
      const x = e - cal.c;
      const y = n - cal.d;
      e = (cal.a * x + cal.b * y) / det;
      n = (-cal.b * x + cal.a * y) / det;
    }
    let lon = lonHint;
    // для авто-зоны ГК номер зоны «зашит» в координату
    if (this.settings.zone === 0 && this.settings.zonePrefix && ['sk42', 'sk95', 'gsk2011'].includes(this.settings.kind)) {
      const z = Math.floor(e / 1e6);
      if (z >= 1 && z <= 60) lon = z * 6 - 3;
    }
    const c = this.converter(lon);
    if (!c) return null;
    const [lo, la] = c.inverse([e, n]);
    if (!Number.isFinite(lo) || !Number.isFinite(la)) return null;
    return { lat: la, lon: lo };
  }
}

/**
 * Расчёт параметров локализации (2D преобразование подобия) по парам:
 * src — координаты в проекции, dst — известные местные координаты.
 */
export function solveHelmert(src: { e: number; n: number; h?: number }[], dst: { e: number; n: number; h?: number }[], fixScale = false): Helmert2D | null {
  const k = src.length;
  if (k === 0 || dst.length !== k) return null;
  let sx = 0, sy = 0, tx = 0, ty = 0;
  for (let i = 0; i < k; i++) {
    sx += src[i].e;
    sy += src[i].n;
    tx += dst[i].e;
    ty += dst[i].n;
  }
  sx /= k; sy /= k; tx /= k; ty /= k;
  let a = 1, b = 0;
  if (k >= 2) {
    let num1 = 0, num2 = 0, den = 0;
    for (let i = 0; i < k; i++) {
      const x = src[i].e - sx;
      const y = src[i].n - sy;
      const X = dst[i].e - tx;
      const Y = dst[i].n - ty;
      num1 += x * X + y * Y;
      num2 += x * Y - y * X;
      den += x * x + y * y;
    }
    if (den === 0) return null;
    a = num1 / den;
    b = num2 / den;
    if (fixScale) {
      const s = Math.hypot(a, b);
      a /= s;
      b /= s;
    }
  }
  const c = tx - (a * sx - b * sy);
  const d = ty - (b * sx + a * sy);
  let dzs = 0, dzn = 0;
  for (let i = 0; i < k; i++) {
    if (src[i].h !== undefined && dst[i].h !== undefined) {
      dzs += (dst[i].h as number) - (src[i].h as number);
      dzn++;
    }
  }
  const residuals = src.map((p, i) => Math.hypot(a * p.e - b * p.n + c - dst[i].e, b * p.e + a * p.n + d - dst[i].n));
  return { a, b, c, d, dz: dzn ? dzs / dzn : 0, residuals };
}

export function helmertInfo(h: Helmert2D) {
  return {
    scale: Math.hypot(h.a, h.b),
    rot: Math.atan2(h.b, h.a),
  };
}

/** Градусы → «55°45′12.345″» */
export function fmtLatLon(v: number, pos: string, neg: string): string {
  const s = v < 0 ? neg : pos;
  v = Math.abs(v);
  const d = Math.floor(v);
  const m = Math.floor((v - d) * 60);
  const sec = ((v - d) * 60 - m) * 60;
  return `${d}°${String(m).padStart(2, '0')}′${sec.toFixed(3).padStart(6, '0')}″${s}`;
}
