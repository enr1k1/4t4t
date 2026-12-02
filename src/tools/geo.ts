/** Геодезические инструменты: координаты, ОГЗ/ПГЗ, площади, засечки, пикетаж, подписи, ход, сетка. */
import { closestOnSegment, dist, entityArea, entityLength, entityPath, polygonArea } from '../core/geom.ts';
import type { Entity, NewEntity, Pt } from '../core/types.ts';
import { fmtLatLon } from '../geo/crs.ts';
import {
  angleAt,
  angularIntersection,
  azimuth,
  computeTraverse,
  direct,
  fmtPicket,
  inverse,
  linearIntersection,
  parseAngle,
  resection,
  rumb,
  stationOffset,
} from '../geo/survey.ts';
import { checkbox, dialog, field, h, input, num, numInput, resultTable, select, toast } from '../ui/dom.ts';
import { Tool, type ToolAction } from './tool.ts';
import type { App } from '../app.ts';
import { saveFile } from '../files.ts';

const LBL = 'Подписи';

/** Отметка точки: из точки, иначе с поверхности. */
export function heightAt(app: App, p: Pt): number | undefined {
  if (p.z !== undefined) return p.z;
  for (const s of app.doc.surfaces) {
    if (!s.visible) continue;
    const z = s.heightAt(p.x, p.y);
    if (z !== null) return z;
  }
  return undefined;
}

// ------------------------------------------------------------------ Координаты точки

export class IdPointTool extends Tool {
  title = 'Координаты точки';
  prompt() {
    return 'Укажите точку';
  }
  onPoint(p: Pt) {
    const app = this.app;
    const z = heightAt(app, p);
    const pz = z !== undefined ? { ...p, z } : p;
    const rows: [string, string][] = app.ptRows(pz);
    const ll = app.crs.active ? app.crs.unproject(p.x, p.y, app.gps.fix?.lon ?? 37) : null;
    if (ll) rows.push(['Широта (WGS-84)', fmtLatLon(ll.lat, 'N', 'S')], ['Долгота (WGS-84)', fmtLatLon(ll.lon, 'E', 'W')], ['Десятичные', `${ll.lat.toFixed(8)}, ${ll.lon.toFixed(8)}`]);
    if (app.gps.fix?.p) {
      const r = inverse(app.gps.fix.p, p);
      rows.push(['От GPS', `${r.horiz.toFixed(2)} м, α=${app.fmtAng(r.az)}`]);
    }
    const copyText = rows.map((r) => `${r[0]}: ${r[1]}`).join('\n');
    dialog('Координаты точки', resultTable(rows), [
      { label: 'Копировать', onClick: () => void navigator.clipboard?.writeText(copyText).then(() => toast('Скопировано')) },
      { label: 'Подписать', onClick: () => void labelCoords(app, pz, pz) },
      { label: 'Создать точку', primary: true, onClick: () => void app.doc.add('Точка', { type: 'point', layer: app.doc.currentLayer, p: pz, name: app.doc.nextPointName() }) },
    ]);
  }
}

/** Выноска с координатами (X/Y, опционально H). */
export function labelCoords(app: App, p: Pt, at: Pt, withH = true) {
  const s = app.settings;
  const hgt = s.textHeight;
  const d = s.decimals;
  const lines = s.geodeticXY ? [`X=${p.y.toFixed(d)}`, `Y=${p.x.toFixed(d)}`] : [`X=${p.x.toFixed(d)}`, `Y=${p.y.toFixed(d)}`];
  if (withH && p.z !== undefined) lines.push(`H=${p.z.toFixed(Math.min(d, 2))}`);
  const off = hgt * 2;
  const corner = { x: at.x + off, y: at.y + off };
  const w = Math.max(...lines.map((l) => l.length)) * hgt * 0.62;
  app.doc.ensureLayer(LBL, 7);
  app.doc.add(
    'Выноска координат',
    { type: 'polyline', layer: LBL, pts: [p, corner, { x: corner.x + w, y: corner.y }], closed: false },
    { type: 'text', layer: LBL, p: { x: corner.x + hgt * 0.2, y: corner.y + hgt * 0.4 }, text: lines.slice().reverse().join('\n'), h: hgt, rot: 0, valign: 'bottom' },
  );
}

export class LabelCoordsTool extends Tool {
  title = 'Подписать координаты';
  prompt() {
    return 'Укажите точку (подпись ставится автоматически)';
  }
  onPoint(p: Pt) {
    const z = heightAt(this.app, p);
    labelCoords(this.app, z !== undefined ? { ...p, z } : p, p);
  }
}

export class LabelHeightTool extends Tool {
  title = 'Подписать отметку';
  prompt() {
    return 'Укажите точку с высотой (или на поверхности)';
  }
  onPoint(p: Pt) {
    const z = heightAt(this.app, p);
    if (z === undefined) {
      toast('Нет высоты в этой точке');
      return;
    }
    const hgt = this.app.settings.textHeight;
    this.app.doc.ensureLayer(LBL, 7);
    this.app.doc.add(
      'Отметка',
      { type: 'point', layer: LBL, p: { ...p, z } },
      { type: 'text', layer: LBL, p: { x: p.x + hgt * 0.4, y: p.y + hgt * 0.3 }, text: z.toFixed(2), h: hgt, rot: 0 },
    );
  }
}

// ------------------------------------------------------------------ ОГЗ

export class InverseTool extends Tool {
  title = 'Обратная задача (ОГЗ)';
  a: Pt | null = null;
  prompt() {
    if (!this.a) return 'Начальная точка';
    const c = this.app.cursor;
    if (!c) return 'Конечная точка';
    const r = inverse(this.a, c);
    return `S=${r.horiz.toFixed(this.app.settings.decimals)} м, α=${this.app.fmtAng(r.az)}`;
  }
  onPoint(p: Pt) {
    if (!this.a) {
      this.a = { ...p, z: heightAt(this.app, p) };
      return;
    }
    const b = { ...p, z: heightAt(this.app, p) };
    const a = this.a;
    const r = inverse(a, b);
    const app = this.app;
    const d = app.settings.decimals;
    const rows: [string, string][] = [
      ...app.ptRows(a, 'Нач. '),
      ...app.ptRows(b, 'Кон. '),
      ['ΔX', r.dX.toFixed(d)],
      ['ΔY', r.dY.toFixed(d)],
      ['Горизонтальное проложение', `${r.horiz.toFixed(d)} м`],
      ['Дирекционный угол', app.fmtAng(r.az)],
      ['Обратный дирекц. угол', app.fmtAng(r.backAz)],
      ['Румб', rumb(r.az)],
    ];
    if (r.dH !== null) {
      rows.push(['Превышение Δh', `${r.dH.toFixed(d)} м`], ['Наклонная длина', `${r.slope!.toFixed(d)} м`], ['Уклон', `${r.grade!.toFixed(1)} ‰ (${(r.grade! / 10).toFixed(2)} %)`], ['Угол наклона', app.fmtAng(r.vAngle!)]);
    }
    dialog('Обратная геодезическая задача', resultTable(rows), [
      {
        label: 'Начертить с подписью',
        onClick: () => {
          const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          let rot = Math.atan2(b.y - a.y, b.x - a.x);
          if (rot > Math.PI / 2 || rot < -Math.PI / 2) rot += Math.PI;
          app.doc.ensureLayer(LBL, 7);
          app.doc.add(
            'ОГЗ',
            { type: 'line', layer: app.doc.currentLayer, a, b },
            { type: 'text', layer: LBL, p: m, text: `${r.horiz.toFixed(2)}  ${app.fmtAng(r.az)}`, h: app.settings.textHeight * 0.8, rot, align: 'center', valign: 'bottom' },
          );
        },
      },
      { label: 'OK', primary: true },
    ]);
    this.a = null;
  }
  preview(ctx: CanvasRenderingContext2D, c: Pt | null) {
    if (this.a && c) this.line(ctx, this.a, c, '#0ff');
  }
}

// ------------------------------------------------------------------ ПГЗ

export class DirectTool extends Tool {
  title = 'Прямая задача (ПГЗ)';
  a: Pt | null = null;
  prompt() {
    return this.a ? `От ${this.app.fmtPt(this.a, false)} — введите в окне` : 'Исходная точка';
  }
  onPoint(p: Pt) {
    this.a = { ...p, z: heightAt(this.app, p) };
    this.ask();
  }
  private ask() {
    const app = this.app;
    const a = this.a!;
    const az = input('', { placeholder: 'напр. 45 30 15' });
    const d = numInput('', { placeholder: 'м' });
    const dh = numInput('', { placeholder: 'необязательно' });
    const mkLine = checkbox('Начертить линию', true);
    dialog('Прямая геодезическая задача', [
      h('p', { class: 'muted' }, `Исходная: ${app.fmtPt(a)}`),
      field('Дирекционный угол', az, 'Форматы: 45 30 15, 45°30′15″, 45.5 (градусы), 45.3015d'),
      field('Горизонтальное проложение, м', d),
      field('Превышение, м', dh),
      mkLine,
    ], [
      { label: 'Отмена' },
      {
        label: 'Вычислить',
        primary: true,
        onClick: () => {
          const ang = parseAngle(az.value);
          const s = num(d);
          if (ang === null || !Number.isFinite(s)) {
            toast('Проверьте угол и расстояние');
            return false;
          }
          const dH = dh.value.trim() ? num(dh) : undefined;
          const b = direct(a, ang, s, a.z !== undefined ? dH ?? 0 : dH);
          const ents: NewEntity[] = [{ type: 'point', layer: app.doc.currentLayer, p: b, name: app.doc.nextPointName() }];
          if ((mkLine.querySelector('input') as HTMLInputElement).checked) ents.push({ type: 'line', layer: app.doc.currentLayer, a, b });
          app.doc.add('ПГЗ', ...ents);
          toast(`Точка: ${app.fmtPt(b)}`);
          this.a = b; // можно продолжать ход
          this.last = b;
          this.refresh();
        },
      },
    ]);
  }
  actions(): ToolAction[] {
    return this.a ? [{ label: 'Следующая сторона', primary: true, fn: () => this.ask() }] : [];
  }
}

// ------------------------------------------------------------------ Площадь

export class AreaTool extends Tool {
  title = 'Площадь объекта';
  picksEntities = true;
  wantsPoints = false;
  prompt() {
    return 'Выберите замкнутую полилинию или окружность';
  }
  onEntity(e: Entity | null) {
    if (!e) return;
    const A = entityArea(e);
    if (A === null) {
      toast('Объект не имеет площади');
      return;
    }
    const app = this.app;
    const P = entityLength(e);
    const rows: [string, string][] = [
      ['Площадь', `${A.toFixed(2)} м²`],
      ['', `${(A / 10000).toFixed(4)} га`],
      ['Периметр', `${P.toFixed(app.settings.decimals)} м`],
    ];
    if (e.type === 'polyline' && !e.closed) rows.push(['Внимание', 'полилиния не замкнута — площадь по замыкающей']);
    dialog('Площадь', resultTable(rows), [
      {
        label: 'Подписать',
        onClick: () => {
          const pts = entityPath(e);
          const c = centroid(pts);
          app.doc.ensureLayer(LBL, 7);
          app.doc.add('Подпись площади', { type: 'text', layer: LBL, p: c, text: `S=${A >= 10000 ? (A / 10000).toFixed(4) + ' га' : A.toFixed(1) + ' м²'}`, h: app.settings.textHeight * 1.2, rot: 0, align: 'center', valign: 'middle' });
        },
      },
      { label: 'Ведомость', onClick: () => void coordCatalog(app, e) },
      { label: 'OK', primary: true },
    ]);
  }
}

export function centroid(pts: Pt[]): Pt {
  let a = 0, cx = 0, cy = 0;
  const ox = pts[0].x, oy = pts[0].y;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    const x0 = p.x - ox, y0 = p.y - oy, x1 = q.x - ox, y1 = q.y - oy;
    const f = x0 * y1 - x1 * y0;
    a += f;
    cx += (x0 + x1) * f;
    cy += (y0 + y1) * f;
  }
  if (Math.abs(a) < 1e-12) return pts[0];
  return { x: cx / (3 * a) + ox, y: cy / (3 * a) + oy };
}

/** Ведомость координат полилинии: вершины, длины сторон, дирекционные углы. */
export function coordCatalog(app: App, e: Entity) {
  if (e.type !== 'polyline' && e.type !== 'line') {
    toast('Выберите полилинию или отрезок');
    return;
  }
  const pts = e.type === 'line' ? [e.a, e.b] : e.pts;
  const closed = e.type === 'polyline' && e.closed;
  const d = app.settings.decimals;
  const g = app.settings.geodeticXY;
  const rows: string[][] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const q = i < n - 1 ? pts[i + 1] : closed ? pts[0] : null;
    const r = q ? inverse(p, q) : null;
    rows.push([
      String(i + 1),
      (g ? p.y : p.x).toFixed(d),
      (g ? p.x : p.y).toFixed(d),
      p.z !== undefined ? p.z.toFixed(2) : '',
      r ? r.horiz.toFixed(2) : '',
      r ? app.fmtAng(r.az) : '',
    ]);
  }
  const head = ['№', 'X', 'Y', 'H', 'Длина, м', 'Дир. угол'];
  const area = closed ? Math.abs(polygonArea(pts, e.type === 'polyline' ? e.bulges : undefined)) : null;
  const table = h(
    'div',
    { class: 'table-wrap' },
    h('table', { class: 'grid' }, h('tr', {}, head.map((x) => h('th', {}, x))), rows.map((r) => h('tr', {}, r.map((x) => h('td', {}, x))))),
  );
  const csv = [head, ...rows].map((r) => r.join(';')).join('\r\n') + (area !== null ? `\r\nПлощадь, м²;${area.toFixed(2)}\r\n` : '\r\n');
  dialog('Ведомость координат', [table, area !== null ? h('p', {}, `Площадь: ${area.toFixed(2)} м² (${(area / 1e4).toFixed(4)} га), периметр ${entityLength(e).toFixed(2)} м`) : null], [
    { label: 'Сохранить CSV', onClick: () => void saveFile('vedomost.csv', '\ufeff' + csv, 'text/csv') },
    { label: 'Закрыть', primary: true },
  ], { wide: true });
}

// ------------------------------------------------------------------ Пикетаж

export class StationTool extends Tool {
  title = 'Пикет / смещение от створа';
  base: Entity | null = null;
  picksEntities = true;
  prompt() {
    return this.base ? 'Указывайте точки — покажу пикет и смещение' : 'Выберите линию/полилинию (ось)';
  }
  onEntity(e: Entity | null) {
    if (!e || (e.type !== 'line' && e.type !== 'polyline')) {
      toast('Нужен отрезок или полилиния');
      return;
    }
    this.base = e;
    this.picksEntities = false;
  }
  private calc(p: Pt) {
    const path = entityPath(this.base!, Math.PI / 180);
    let best = { st: 0, off: Infinity, sgn: 1 };
    let s0 = 0;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      const r = closestOnSegment(p, a, b);
      if (r.d < Math.abs(best.off)) {
        const so = stationOffset(p, a, b);
        best = { st: s0 + dist(a, r.pt), off: r.d, sgn: so.offset >= 0 ? 1 : -1 };
      }
      s0 += dist(a, b);
    }
    return { st: best.st, off: best.off * best.sgn };
  }
  onPoint(p: Pt) {
    if (!this.base) return;
    const r = this.calc(p);
    const app = this.app;
    dialog('Пикетаж', resultTable([
      ['Пикет', fmtPicket(r.st)],
      ['Расстояние по оси', `${r.st.toFixed(app.settings.decimals)} м`],
      ['Смещение', `${Math.abs(r.off).toFixed(app.settings.decimals)} м ${r.off >= 0 ? 'вправо' : 'влево'}`],
    ]), [
      {
        label: 'Подписать',
        onClick: () => {
          app.doc.ensureLayer(LBL, 7);
          app.doc.add('Пикет', { type: 'text', layer: LBL, p: { x: p.x + 0.5, y: p.y + 0.5 }, text: `${fmtPicket(r.st)} ${r.off >= 0 ? '→' : '←'}${Math.abs(r.off).toFixed(2)}`, h: app.settings.textHeight, rot: 0 });
        },
      },
      { label: 'OK', primary: true },
    ]);
  }
  preview(ctx: CanvasRenderingContext2D, c: Pt | null) {
    if (this.base && c) {
      const path = entityPath(this.base, Math.PI / 180);
      let best = { pt: path[0], d: Infinity };
      for (let i = 1; i < path.length; i++) {
        const r = closestOnSegment(c, path[i - 1], path[i]);
        if (r.d < best.d) best = r;
      }
      this.line(ctx, best.pt, c, '#0ff', [4, 3]);
      this.app.el.status.textContent = `${fmtPicket(this.calc(c).st)}  смещ. ${this.calc(c).off.toFixed(2)} м`;
    }
  }
}

/** Разбивка пикетов вдоль оси. */
export function picketLine(app: App, e: Entity, step: number) {
  const path = entityPath(e, Math.PI / 180);
  const ents: NewEntity[] = [];
  const hgt = app.settings.textHeight;
  let s0 = 0;
  let next = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const L = dist(a, b);
    while (next <= s0 + L + 1e-9) {
      const t = (next - s0) / L;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      const nx = -Math.sin(ang), ny = Math.cos(ang);
      ents.push({ type: 'line', layer: 'Пикеты', a: { x: p.x - nx * hgt, y: p.y - ny * hgt }, b: { x: p.x + nx * hgt, y: p.y + ny * hgt } });
      ents.push({ type: 'text', layer: 'Пикеты', p: { x: p.x + nx * hgt * 1.3, y: p.y + ny * hgt * 1.3 }, text: next % 100 === 0 ? `ПК${next / 100}` : `+${(next % 100).toFixed(0)}`, h: hgt * 0.8, rot: ang + Math.PI / 2, valign: 'middle' });
      next += step;
    }
    s0 += L;
  }
  app.doc.ensureLayer('Пикеты', 1);
  app.doc.apply('Разбивка пикетажа', ents);
}

// ------------------------------------------------------------------ Засечки

type IsKind = 'linear' | 'angular' | 'resection';

export class IntersectionTool extends Tool {
  title: string;
  kind: IsKind;
  pts: Pt[] = [];
  constructor(app: App, kind: IsKind) {
    super(app);
    this.kind = kind;
    this.title = { linear: 'Линейная засечка', angular: 'Прямая угловая засечка', resection: 'Обратная засечка' }[kind];
  }
  need() {
    return this.kind === 'resection' ? 3 : 2;
  }
  prompt() {
    return `Укажите твёрдый пункт ${'ABC'[this.pts.length]} (#имя или касанием)`;
  }
  onPoint(p: Pt) {
    this.pts.push(p);
    if (this.pts.length === this.need()) this.ask();
  }
  preview(ctx: CanvasRenderingContext2D) {
    this.pts.forEach((p, i) => this.mark(ctx, p, '#0ff', 'ABC'[i]));
  }
  private ask() {
    const app = this.app;
    const [A, B, C] = this.pts;
    const v1 = input(), v2 = input();
    const side = select<'L' | 'R'>([['L', 'слева от A→B'], ['R', 'справа от A→B']], 'L');
    const fields =
      this.kind === 'linear'
        ? [field('Расстояние A→P, м', v1), field('Расстояние B→P, м', v2), field('Определяемая точка', side)]
        : this.kind === 'angular'
          ? [field('Угол при A (между AB и AP)', v1, 'Формат: 45 30 15 или 45.5'), field('Угол при B (между BA и BP)', v2), field('Определяемая точка', side)]
          : [field('Угол α = ∠APB (по часовой от A к B)', v1), field('Угол β = ∠BPC (по часовой от B к C)', v2)];
    dialog(this.title, [h('p', { class: 'muted' }, `AB = ${dist(A, B).toFixed(3)} м`), ...fields], [
      { label: 'Отмена', onClick: () => void (this.pts = []) },
      {
        label: 'Вычислить',
        primary: true,
        onClick: () => {
          let P: Pt | null = null;
          if (this.kind === 'linear') {
            const r = linearIntersection(A, B, num(v1), num(v2));
            if (!r.length) {
              toast('Нет решения: расстояния не согласуются');
              return false;
            }
            P = side.value === 'L' ? r[0] : r[1];
          } else if (this.kind === 'angular') {
            const a = parseAngle(v1.value), b = parseAngle(v2.value);
            if (a === null || b === null) return false;
            P = angularIntersection(A, B, a, b, side.value === 'L' ? 1 : -1);
          } else {
            const a = parseAngle(v1.value), b = parseAngle(v2.value);
            if (a === null || b === null) return false;
            P = resection(A, B, C, a, b);
          }
          if (!P) {
            toast('Нет решения (точки на одной прямой/опасной окружности)');
            return false;
          }
          const res = P;
          const rows = app.ptRows(res);
          if (this.kind === 'resection') rows.push(['Контроль α', app.fmtAng(angleAt(res, A, B))], ['Контроль β', app.fmtAng(angleAt(res, B, C))]);
          else rows.push(['A→P', `${dist(A, res).toFixed(3)} м, α=${app.fmtAng(azimuth(A, res))}`], ['B→P', `${dist(B, res).toFixed(3)} м, α=${app.fmtAng(azimuth(B, res))}`]);
          this.pts = [];
          setTimeout(() =>
            dialog('Результат засечки', resultTable(rows), [
              { label: 'Закрыть' },
              { label: 'Создать точку', primary: true, onClick: () => void app.doc.add('Засечка', { type: 'point', layer: app.doc.currentLayer, p: res, name: app.doc.nextPointName() }) },
            ]),
          );
        },
      },
    ]);
  }
}

// ------------------------------------------------------------------ Теодолитный ход

export function traverseDialog(app: App) {
  const ptIn = (ph: string) => input('', { placeholder: ph });
  const start = ptIn('#имя или X Y [H]');
  const back = ptIn('#имя или X Y — задняя точка');
  const startAz = ptIn('или дирекц. угол на заднюю…');
  const end = ptIn('#имя или X Y [H] (необязательно)');
  const fwd = ptIn('#имя или X Y — передняя точка');
  const kind = select<'open' | 'closed'>([['open', 'Разомкнутый (между твёрдыми)'], ['closed', 'Замкнутый']], 'open');
  const angKind = select<'L' | 'R'>([['R', 'Правые по ходу'], ['L', 'Левые по ходу']], 'R');
  const rowsBox = h('div', { class: 'trav-rows' });
  const addRow = (a = '', d = '', dh = '') => {
    const r = h('div', { class: 'trav-row' }, input(a, { placeholder: 'угол' }), numInput(d, { placeholder: 'S, м' }), numInput(dh, { placeholder: 'Δh' }), h('button', { class: 'icon-btn', onclick: () => r.remove() }, '✕'));
    rowsBox.appendChild(r);
  };
  addRow();
  addRow();
  const out = h('div');
  const getPt = (s: HTMLInputElement) => app.parsePointInput(s.value, null);
  let lastResult: ReturnType<typeof computeTraverse> | null = null;
  const calc = () => {
    const S = getPt(start);
    if (!S) return toast('Задайте начальную точку');
    const closed = kind.value === 'closed';
    let az0: number | null = null;
    if (back.value.trim()) {
      const Bk = getPt(back);
      if (!Bk) return toast('Задняя точка не найдена');
      az0 = azimuth(Bk, S); // дирекционный угол «назад → старт»
    } else if (startAz.value.trim()) {
      const a = parseAngle(startAz.value);
      if (a === null) return toast('Неверный угол');
      az0 = closed ? a : (a + Math.PI) % (Math.PI * 2);
    }
    if (az0 === null) return toast('Нужна задняя точка или дирекционный угол');
    const rows = [...rowsBox.querySelectorAll('.trav-row')].map((r) => [...r.querySelectorAll('input')].map((i) => (i as HTMLInputElement).value));
    const angles: number[] = [];
    const dists: number[] = [];
    const dHs: (number | null)[] = [];
    for (const [a, d, dh] of rows) {
      if (a.trim()) {
        const v = parseAngle(a);
        if (v === null) return toast(`Неверный угол «${a}»`);
        angles.push(v);
      }
      if (d.trim()) {
        dists.push(num(d));
        dHs.push(dh.trim() ? num(dh) : null);
      }
    }
    const E = end.value.trim() ? getPt(end) : undefined;
    let endAz: number | undefined;
    if (E && fwd.value.trim()) {
      const F = getPt(fwd);
      if (F) endAz = azimuth(E, F);
    }
    if (!dists.length) return toast('Введите стороны хода');
    const res = computeTraverse({
      start: S,
      startAz: az0,
      angles,
      dists,
      dHs,
      leftAngles: angKind.value === 'L',
      end: closed ? undefined : (E ?? undefined),
      endAz,
      closed,
    });
    lastResult = res;
    const d = app.settings.decimals;
    out.innerHTML = '';
    const info: [string, string][] = [['Периметр', `${res.perimeter.toFixed(3)} м`]];
    if (res.fBeta !== null) info.push(['Угловая невязка fβ', `${app.fmtAng(res.fBeta)} (доп. ${app.fmtAng(res.fBetaAllowed)})${Math.abs(res.fBeta) > res.fBetaAllowed ? ' ⚠ превышена' : ''}`]);
    if (res.adjusted) info.push(['fx / fy', `${res.fy.toFixed(3)} / ${res.fx.toFixed(3)} м`], ['Абс. невязка fs', `${res.fs.toFixed(3)} м`], ['Отн. невязка', res.relative ? `1/${Math.round(res.relative)}` : '—']);
    if (res.fh !== null) info.push(['Невязка по высоте', `${res.fh.toFixed(3)} м`]);
    out.append(
      resultTable(info),
      h('div', { class: 'table-wrap' }, h('table', { class: 'grid' }, h('tr', {}, ['№', 'X', 'Y', 'H', 'α стороны'].map((x) => h('th', {}, x))), res.pts.map((p, i) => h('tr', {}, h('td', {}, String(i)), h('td', {}, p.y.toFixed(d)), h('td', {}, p.x.toFixed(d)), h('td', {}, p.z?.toFixed(3) ?? ''), h('td', {}, res.azimuths[i] !== undefined ? app.fmtAng(res.azimuths[i]) : ''))))),
    );
  };
  dialog(
    'Теодолитный ход',
    [
      field('Тип хода', kind),
      field('Начальная твёрдая точка', start),
      field('Задняя (ориентирная) точка', back),
      field('…или дирекционный угол', startAz, 'Разомкнутый: угол со старта на заднюю точку. Замкнутый: угол первой стороны.'),
      field('Углы', angKind),
      h('div', { class: 'field-label' }, 'Измерения: угол в вершине (первый — примычный на старте), сторона до следующей точки'),
      rowsBox,
      h('button', { class: 'btn small', onclick: () => addRow() }, '+ Строка'),
      field('Конечная твёрдая точка', end),
      field('Передняя (ориентирная) точка', fwd, 'Для разомкнутого хода с конечным примычным углом — последний угол в таблице без стороны'),
      h('button', { class: 'btn', onclick: calc }, 'Вычислить'),
      out,
    ],
    [
      { label: 'Закрыть' },
      {
        label: 'В чертёж',
        primary: true,
        onClick: () => {
          if (!lastResult) calc();
          if (!lastResult) return false;
          const pts = lastResult.pts;
          const L = 'Ход';
          app.doc.ensureLayer(L, 6);
          const first = parseInt(app.doc.nextPointName(), 10);
          const ents: NewEntity[] = [{ type: 'polyline', layer: L, pts, closed: false }];
          pts.slice(1, kind.value === 'closed' ? -1 : end.value.trim() ? -1 : undefined).forEach((p, i) => ents.push({ type: 'point', layer: L, p, name: String(first + i) }));
          app.doc.apply('Теодолитный ход', ents);
          app.zoomExtents();
        },
      },
    ],
    { wide: true },
  );
}

// ------------------------------------------------------------------ Координатная сетка

export function coordGridDialog(app: App) {
  const step = numInput(100);
  const cross = numInput(5);
  const labels = checkbox('Подписи координат', true);
  dialog('Координатная сетка (кресты)', [field('Шаг сетки, м', step), field('Размер креста, м', cross), labels], [
    { label: 'Отмена' },
    {
      label: 'Построить',
      primary: true,
      onClick: () => {
        const s = num(step), c = num(cross) / 2;
        const b = app.view.viewBox();
        const nx = Math.ceil((b.maxX - b.minX) / s), ny = Math.ceil((b.maxY - b.minY) / s);
        if (!(s > 0) || nx * ny > 10000) {
          toast('Слишком много крестов — увеличьте шаг');
          return false;
        }
        const ents: NewEntity[] = [];
        const hgt = c * 0.4;
        const L = 'Сетка';
        app.doc.ensureLayer(L, 8);
        const withLbl = (labels.querySelector('input') as HTMLInputElement).checked;
        for (let x = Math.ceil(b.minX / s) * s; x <= b.maxX; x += s)
          for (let y = Math.ceil(b.minY / s) * s; y <= b.maxY; y += s) {
            ents.push({ type: 'line', layer: L, a: { x: x - c, y }, b: { x: x + c, y } }, { type: 'line', layer: L, a: { x, y: y - c }, b: { x, y: y + c } });
            if (withLbl) {
              ents.push({ type: 'text', layer: L, p: { x: x + hgt * 0.3, y: y + hgt * 0.3 }, text: String(Math.round(app.settings.geodeticXY ? y : x)), h: hgt, rot: 0 });
              ents.push({ type: 'text', layer: L, p: { x: x - hgt * 0.3, y: y + hgt * 0.3 }, text: String(Math.round(app.settings.geodeticXY ? x : y)), h: hgt, rot: Math.PI / 2 });
            }
          }
        app.doc.apply('Координатная сетка', ents);
      },
    },
  ]);
}

// ------------------------------------------------------------------ Пересчёт координат

export function convertDialog(app: App) {
  const lat = numInput('', { placeholder: '55.751244' });
  const lon = numInput('', { placeholder: '37.618423' });
  const X = numInput('', { placeholder: 'север' });
  const Y = numInput('', { placeholder: 'восток' });
  const out = h('div');
  const toProj = () => {
    const r = app.crs.project(num(lat), num(lon), 0);
    if (!r) return toast('Задайте систему координат в настройках');
    X.value = r.n.toFixed(3);
    Y.value = r.e.toFixed(3);
    out.textContent = app.crs.describe(num(lon));
  };
  const toGeo = () => {
    const r = app.crs.unproject(num(Y), num(X), app.gps.fix?.lon ?? 37);
    if (!r) return toast('Задайте систему координат в настройках');
    lat.value = r.lat.toFixed(8);
    lon.value = r.lon.toFixed(8);
    out.textContent = `${fmtLatLon(r.lat, 'N', 'S')}  ${fmtLatLon(r.lon, 'E', 'W')}`;
  };
  dialog('Пересчёт координат', [
    h('p', { class: 'muted' }, `Система: ${app.crs.describe()}`),
    h('div', { class: 'row2' }, field('Широта, °', lat), field('Долгота, °', lon)),
    h('div', { class: 'row2' }, h('button', { class: 'btn', onclick: toProj }, '↓ В проекцию'), h('button', { class: 'btn', onclick: toGeo }, '↑ В WGS-84')),
    h('div', { class: 'row2' }, field('X (север)', X), field('Y (восток)', Y)),
    out,
  ], [
    {
      label: 'Поставить точку',
      onClick: () => {
        const p = { x: num(Y), y: num(X) };
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
        app.doc.add('Точка', { type: 'point', layer: app.doc.currentLayer, p, name: app.doc.nextPointName() });
        app.view.centerOn(p);
      },
    },
    { label: 'Закрыть', primary: true },
  ]);
}
