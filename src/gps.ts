/**
 * GPS/ГНСС телефона. В приложении Android используется плагин Capacitor Geolocation
 * (точный провайдер, работа с выключенным экраном не требуется), в браузере — navigator.geolocation.
 *
 * Совет для сантиметровой точности: внешние RTK-приёмники через приложение-«мост»
 * (например, NTRIP-клиент с функцией Mock Location) подменяют системное местоположение —
 * приложение получает RTK-координаты без доработок.
 */
import { Capacitor } from '@capacitor/core';
import type { Pt } from './core/types.ts';

export interface GpsFix {
  lat: number;
  lon: number;
  alt: number | null;
  acc: number;
  altAcc: number | null;
  heading: number | null;
  speed: number | null;
  time: number;
  /** Координаты в системе чертежа (если задана проекция). */
  p: Pt | null;
}

type Listener = (fix: GpsFix | null, err?: string) => void;

export class Gps {
  fix: GpsFix | null = null;
  watching = false;
  error = '';
  private id: string | number | null = null;
  private listeners = new Set<Listener>();
  project: ((lat: number, lon: number, h: number) => Pt | null) | null = null;

  on(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private emit(err?: string) {
    for (const l of this.listeners) l(this.fix, err);
  }

  private handle(c: { latitude: number; longitude: number; altitude: number | null; accuracy: number; altitudeAccuracy?: number | null; heading: number | null; speed: number | null }, t: number) {
    const fix: GpsFix = {
      lat: c.latitude,
      lon: c.longitude,
      alt: c.altitude ?? null,
      acc: c.accuracy,
      altAcc: c.altitudeAccuracy ?? null,
      heading: c.heading ?? null,
      speed: c.speed ?? null,
      time: t,
      p: null,
    };
    fix.p = this.proj(fix);
    this.fix = fix;
    this.error = '';
    this.emit();
  }

  /** Проекция фикса; без высоты от приёмника z не задаётся. */
  private proj(f: GpsFix): Pt | null {
    const p = this.project?.(f.lat, f.lon, f.alt ?? 0) ?? null;
    if (p && f.alt === null) delete p.z;
    return p;
  }

  /** Пересчитать проекцию текущей точки (после смены СК). */
  reproject() {
    if (this.fix) {
      this.fix.p = this.proj(this.fix);
      this.emit();
    }
  }

  async start() {
    if (this.watching) return;
    this.watching = true;
    this.error = '';
    try {
      if (Capacitor.isNativePlatform()) {
        const { Geolocation } = await import('@capacitor/geolocation');
        const perm = await Geolocation.checkPermissions().catch(() => null);
        if (!perm || perm.location !== 'granted') {
          const r = await Geolocation.requestPermissions({ permissions: ['location'] });
          if (r.location !== 'granted') throw new Error('Нет разрешения на доступ к геопозиции');
        }
        this.id = await Geolocation.watchPosition({ enableHighAccuracy: true, timeout: 20000, maximumAge: 0, minimumUpdateInterval: 500 }, (pos, err) => {
          if (err || !pos) {
            this.error = err?.message ?? 'Ошибка GPS';
            this.emit(this.error);
            return;
          }
          this.handle(pos.coords, pos.timestamp);
        });
      } else {
        if (!('geolocation' in navigator)) throw new Error('Геолокация недоступна в этом браузере');
        if (!window.isSecureContext) throw new Error('Геолокация в браузере работает только по HTTPS');
        this.id = navigator.geolocation.watchPosition(
          (pos) => this.handle(pos.coords, pos.timestamp),
          (err) => {
            this.error = err.code === 1 ? 'Доступ к геопозиции запрещён' : err.message || 'Ошибка GPS';
            this.emit(this.error);
          },
          { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 },
        );
      }
    } catch (e: any) {
      this.watching = false;
      this.error = e?.message ?? String(e);
      this.emit(this.error);
      throw e;
    }
    this.emit();
  }

  async stop() {
    if (!this.watching) return;
    this.watching = false;
    const id = this.id;
    this.id = null;
    if (id !== null) {
      if (Capacitor.isNativePlatform()) {
        const { Geolocation } = await import('@capacitor/geolocation');
        await Geolocation.clearWatch({ id: String(id) });
      } else navigator.geolocation.clearWatch(id as number);
    }
    this.emit();
  }

  /**
   * Усреднение координат за seconds секунд. Отбрасываются измерения хуже maxAcc.
   */
  average(seconds: number, maxAcc: number, onProgress?: (n: number, left: number) => void): Promise<{ fix: GpsFix; n: number; sdE: number; sdN: number }> {
    return new Promise((resolve, reject) => {
      if (!this.watching) return reject(new Error('GPS выключен'));
      const list: GpsFix[] = [];
      const t0 = Date.now();
      const add = (f: GpsFix | null) => {
        if (f && f.acc <= maxAcc && (!list.length || list[list.length - 1].time !== f.time)) list.push(f);
      };
      add(this.fix);
      const off = this.on((f) => add(f));
      const timer = setInterval(() => {
        const left = Math.max(0, seconds - (Date.now() - t0) / 1000);
        onProgress?.(list.length, left);
        if (left <= 0) {
          clearInterval(timer);
          off();
          if (!list.length) return reject(new Error(`Нет измерений с точностью лучше ${maxAcc} м`));
          const n = list.length;
          const m = (k: (f: GpsFix) => number) => list.reduce((s, f) => s + k(f), 0) / n;
          const alts = list.filter((f) => f.alt !== null);
          const fix: GpsFix = {
            lat: m((f) => f.lat),
            lon: m((f) => f.lon),
            alt: alts.length ? alts.reduce((s, f) => s + (f.alt as number), 0) / alts.length : null,
            acc: m((f) => f.acc) / Math.sqrt(n),
            altAcc: null,
            heading: null,
            speed: null,
            time: Date.now(),
            p: null,
          };
          fix.p = this.proj(fix);
          // СКО в метрах (по широте/долготе)
          const kN = 111320;
          const kE = 111320 * Math.cos((fix.lat * Math.PI) / 180);
          const sd = (k: (f: GpsFix) => number, mean: number) => Math.sqrt(list.reduce((s, f) => s + (k(f) - mean) ** 2, 0) / Math.max(1, n - 1));
          resolve({ fix, n, sdN: sd((f) => f.lat, fix.lat) * kN, sdE: sd((f) => f.lon, fix.lon) * kE });
        }
      }, 250);
    });
  }
}

/** Компас (азимут устройства), если доступен. */
export class Compass {
  heading: number | null = null;
  private handler = (e: DeviceOrientationEvent & { webkitCompassHeading?: number }) => {
    if (e.webkitCompassHeading !== undefined) this.heading = e.webkitCompassHeading;
    else if (e.absolute && e.alpha !== null) this.heading = (360 - e.alpha) % 360;
    this.onChange?.();
  };
  onChange: (() => void) | null = null;
  async start() {
    const DOE: any = (window as any).DeviceOrientationEvent;
    if (DOE?.requestPermission) {
      try {
        await DOE.requestPermission();
      } catch {
        /* ignore */
      }
    }
    window.addEventListener('deviceorientationabsolute' as any, this.handler as any);
    window.addEventListener('deviceorientation', this.handler as any);
  }
  stop() {
    window.removeEventListener('deviceorientationabsolute' as any, this.handler as any);
    window.removeEventListener('deviceorientation', this.handler as any);
    this.heading = null;
  }
}
