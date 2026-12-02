import { DEFAULT_CRS, type CrsSettings } from '../geo/crs.ts';

export interface SnapModes {
  end: boolean;
  mid: boolean;
  center: boolean;
  node: boolean;
  intersection: boolean;
  nearest: boolean;
}

export interface Settings {
  /** Показывать координаты как X — север, Y — восток (геодезия). */
  geodeticXY: boolean;
  decimals: number;
  /** Секунды угла с десятыми. */
  angleSecDigits: number;
  textHeight: number;
  showPointNames: boolean;
  showPointHeights: boolean;
  lightTheme: boolean;
  crosshair: boolean;
  snapOn: boolean;
  snaps: SnapModes;
  crs: CrsSettings;
  gpsAverage: number; // секунд усреднения при записи точки
  gpsMinAccuracy: number; // м
  gpsLayer: string;
  autosave: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  geodeticXY: true,
  decimals: 3,
  angleSecDigits: 0,
  textHeight: 1,
  showPointNames: true,
  showPointHeights: false,
  lightTheme: false,
  crosshair: matchMediaSafe('(pointer: coarse)'),
  snapOn: true,
  snaps: { end: true, mid: true, center: true, node: true, intersection: true, nearest: false },
  crs: DEFAULT_CRS,
  gpsAverage: 5,
  gpsMinAccuracy: 30,
  gpsLayer: 'GPS',
  autosave: true,
};

function matchMediaSafe(q: string) {
  try {
    return matchMedia(q).matches;
  } catch {
    return false;
  }
}

const KEY = 'geocad.settings.v1';

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const s = JSON.parse(raw);
      return {
        ...DEFAULT_SETTINGS,
        ...s,
        snaps: { ...DEFAULT_SETTINGS.snaps, ...s.snaps },
        crs: { ...DEFAULT_SETTINGS.crs, ...s.crs, msk: { ...DEFAULT_SETTINGS.crs.msk, ...s.crs?.msk } },
      };
    }
  } catch {
    /* ignore */
  }
  return structuredClone(DEFAULT_SETTINGS);
}

export function saveSettings(s: Settings) {
  localStorage.setItem(KEY, JSON.stringify(s));
}
