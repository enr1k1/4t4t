import { dist, polygonArea, pathLength } from '../core/geom.ts';
import type { SnapResult } from '../core/snap.ts';
import type { Pt } from '../core/types.ts';
import { azimuth } from '../geo/survey.ts';
import { dialog, field, input, numInput, num, toast } from '../ui/dom.ts';
import { Tool, type ToolAction } from './tool.ts';

const layerOf = (t: Tool) => t.app.doc.currentLayer;

/** Подпись длины и дирекционного угла сегмента при рисовании. */
function segInfo(t: Tool, a: Pt, b: Pt) {
  return `${dist(a, b).toFixed(t.app.settings.decimals)} м, α=${t.app.fmtAng(azimuth(a, b))}`;
}

export class LineTool extends Tool {
  title = 'Отрезок';
  pts: Pt[] = [];
  prompt() {
    if (!this.pts.length) return 'Первая точка';
    const c = this.app.cursor;
    return c ? `Следующая точка (${segInfo(this, this.pts[this.pts.length - 1], c)})` : 'Следующая точка';
  }
  onPoint(p: Pt) {
    if (this.pts.length) this.app.doc.add('Отрезок', { type: 'line', layer: layerOf(this), a: this.pts[this.pts.length - 1], b: p });
    this.pts.push(p);
  }
  onText(text: string) {
    // число — длина в направлении курсора
    const d = Number(text.replace(',', '.'));
    if (Number.isFinite(d) && this.pts.length && this.app.cursor && /^[\d.,]+$/.test(text.trim())) {
      const a = this.pts[this.pts.length - 1];
      const az = azimuth(a, this.app.cursor);
      this.app.feedPoint({ x: a.x + d * Math.sin(az), y: a.y + d * Math.cos(az) }, null);
      return true;
    }
    return false;
  }
  preview(ctx: CanvasRenderingContext2D, c: Pt | null) {
    if (this.pts.length && c) this.line(ctx, this.pts[this.pts.length - 1], c);
  }
  actions(): ToolAction[] {
    return this.pts.length > 2 ? [{ label: 'Замкнуть', fn: () => this.close() }] : [];
  }
  close() {
    this.app.doc.add('Отрезок', { type: 'line', layer: layerOf(this), a: this.pts[this.pts.length - 1], b: this.pts[0] });
    this.pts = [];
    this.refresh();
  }
  finish() {
    if (this.pts.length) {
      this.pts = [];
      this.last = null;
      this.refresh();
    } else super.finish();
  }
}

export class PolylineTool extends Tool {
  title = 'Полилиния';
  pts: Pt[] = [];
  layer?: string;
  /** Вызывается вместо создания объекта (для инструментов, использующих ввод контура). */
  onDone: ((pts: Pt[], closed: boolean) => void) | null = null;
  prompt() {
    const n = this.pts.length;
    if (!n) return 'Первая точка';
    const c = this.app.cursor;
    const all = c ? [...this.pts, c] : this.pts;
    let s = `Точек: ${n}, длина ${pathLength(all).toFixed(2)} м`;
    if (all.length > 2) s += `, S=${Math.abs(polygonArea(all)).toFixed(2)} м²`;
    if (c) s += ` · ${segInfo(this, this.pts[n - 1], c)}`;
    return s;
  }
  onPoint(p: Pt) {
    this.pts.push(p);
  }
  onText(text: string) {
    const d = Number(text.replace(',', '.'));
    if (Number.isFinite(d) && this.pts.length && this.app.cursor && /^[\d.,]+$/.test(text.trim())) {
      const a = this.pts[this.pts.length - 1];
      const az = azimuth(a, this.app.cursor);
      this.app.feedPoint({ x: a.x + d * Math.sin(az), y: a.y + d * Math.cos(az) }, null);
      return true;
    }
    return false;
  }
  preview(ctx: CanvasRenderingContext2D, c: Pt | null) {
    this.poly(ctx, c ? [...this.pts, c] : this.pts, false, '#fc3');
  }
  actions(): ToolAction[] {
    const a: ToolAction[] = [];
    if (this.pts.length) a.push({ label: '↶ Точку', fn: () => (this.pts.pop(), (this.last = this.pts[this.pts.length - 1] ?? null), this.refresh()) });
    if (this.pts.length > 2) a.push({ label: 'Замкнуть', fn: () => this.done(true), primary: true });
    return a;
  }
  done(closed: boolean) {
    if (this.pts.length >= 2) {
      if (this.onDone) this.onDone(this.pts, closed);
      else this.app.doc.add('Полилиния', { type: 'polyline', layer: this.layer ?? layerOf(this), pts: this.pts, closed });
    }
    this.pts = [];
    this.last = null;
    if (this.onDone) this.app.setTool(null);
    else this.refresh();
  }
  finish() {
    if (this.pts.length >= 2) this.done(false);
    else super.finish();
  }
}

export class PointTool extends Tool {
  title = 'Точка';
  prompt() {
    return `Укажите точку (имя: ${this.app.doc.nextPointName()})`;
  }
  onPoint(p: Pt, snap: SnapResult | null) {
    const name = this.app.doc.nextPointName();
    if (p.z === undefined && this.app.cursor?.z !== undefined && !snap) p = { ...p, z: this.app.cursor.z };
    this.app.doc.add('Точка', { type: 'point', layer: layerOf(this), p, name });
    toast(`Точка ${name}: ${this.app.fmtPt(p)}`);
  }
}

export class CircleTool extends Tool {
  title = 'Окружность';
  c: Pt | null = null;
  prompt() {
    return this.c ? 'Точка на окружности или радиус' : 'Центр';
  }
  onPoint(p: Pt) {
    if (!this.c) this.c = p;
    else {
      this.app.doc.add('Окружность', { type: 'circle', layer: layerOf(this), c: this.c, r: dist(this.c, p) });
      this.c = null;
    }
  }
  onText(t: string) {
    const r = Number(t.replace(',', '.'));
    if (this.c && Number.isFinite(r) && r > 0) {
      this.app.doc.add('Окружность', { type: 'circle', layer: layerOf(this), c: this.c, r });
      this.c = null;
      this.refresh();
      return true;
    }
    return false;
  }
  preview(ctx: CanvasRenderingContext2D, cur: Pt | null) {
    if (this.c && cur) {
      this.circle(ctx, this.c, dist(this.c, cur));
      this.line(ctx, this.c, cur, '#fc3', [4, 4]);
    }
  }
}

/** Дуга по трём точкам. */
export class Arc3Tool extends Tool {
  title = 'Дуга (3 точки)';
  pts: Pt[] = [];
  prompt() {
    return ['Начало дуги', 'Промежуточная точка', 'Конец дуги'][this.pts.length];
  }
  static arcFrom3(a: Pt, b: Pt, c: Pt) {
    const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
    if (Math.abs(d) < 1e-12) return null;
    const a2 = a.x * a.x + a.y * a.y, b2 = b.x * b.x + b.y * b.y, c2 = c.x * c.x + c.y * c.y;
    const cx = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
    const cy = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
    const cen = { x: cx, y: cy };
    const r = dist(cen, a);
    let a0 = Math.atan2(a.y - cy, a.x - cx);
    let a1 = Math.atan2(c.y - cy, c.x - cx);
    const ccw = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 0;
    if (!ccw) [a0, a1] = [a1, a0];
    return { c: cen, r, a0, a1 };
  }
  onPoint(p: Pt) {
    this.pts.push(p);
    if (this.pts.length === 3) {
      const r = Arc3Tool.arcFrom3(this.pts[0], this.pts[1], this.pts[2]);
      if (r) this.app.doc.add('Дуга', { type: 'arc', layer: layerOf(this), ...r });
      this.pts = [];
    }
  }
  preview(ctx: CanvasRenderingContext2D, cur: Pt | null) {
    if (this.pts.length === 1 && cur) this.line(ctx, this.pts[0], cur);
    if (this.pts.length === 2 && cur) {
      const r = Arc3Tool.arcFrom3(this.pts[0], this.pts[1], cur);
      if (r) {
        const v = this.app.view;
        const [x, y] = v.toScreen(r.c.x, r.c.y);
        ctx.save();
        ctx.strokeStyle = '#fc3';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        let sw = r.a1 - r.a0;
        if (sw <= 0) sw += Math.PI * 2;
        ctx.arc(x, y, r.r * v.scale, -r.a0, -r.a0 - sw, true);
        ctx.stroke();
        ctx.restore();
      }
    }
  }
}

export class RectTool extends Tool {
  title = 'Прямоугольник';
  a: Pt | null = null;
  prompt() {
    return this.a ? 'Противоположный угол' : 'Первый угол';
  }
  onPoint(p: Pt) {
    if (!this.a) this.a = p;
    else {
      const a = this.a;
      this.app.doc.add('Прямоугольник', {
        type: 'polyline',
        layer: layerOf(this),
        pts: [a, { x: p.x, y: a.y }, p, { x: a.x, y: p.y }],
        closed: true,
      });
      this.a = null;
    }
  }
  preview(ctx: CanvasRenderingContext2D, p: Pt | null) {
    if (this.a && p) this.poly(ctx, [this.a, { x: p.x, y: this.a.y }, p, { x: this.a.x, y: p.y }], true);
  }
}

export class TextTool extends Tool {
  title = 'Текст';
  prompt() {
    return 'Точка вставки текста';
  }
  onPoint(p: Pt) {
    const t = input('', { placeholder: 'Текст' });
    const hh = numInput(this.app.settings.textHeight);
    const rot = numInput(0);
    dialog('Текст', [field('Текст', t), field('Высота, м', hh), field('Поворот, ° (от оси X чертежа)', rot)], [
      { label: 'Отмена' },
      {
        label: 'Вставить',
        primary: true,
        onClick: () => {
          if (!t.value.trim()) return false;
          this.app.settings.textHeight = num(hh) || 1;
          this.app.saveSettings();
          this.app.doc.add('Текст', { type: 'text', layer: layerOf(this), p, text: t.value, h: num(hh) || 1, rot: ((num(rot) || 0) * Math.PI) / 180 });
        },
      },
    ]);
  }
}

/** Измерение расстояния/площади без создания объектов. */
export class MeasureTool extends Tool {
  title = 'Измерить';
  pts: Pt[] = [];
  prompt() {
    const c = this.app.cursor;
    const all = c ? [...this.pts, c] : this.pts;
    if (all.length < 2) return 'Укажите точки';
    const d = this.app.settings.decimals;
    let s = `L=${pathLength(all).toFixed(d)} м`;
    const z = all.filter((p) => p.z !== undefined);
    if (z.length === all.length) s += ` (накл. ${pathLength(all, true).toFixed(d)})`;
    if (all.length > 2) s += `, S=${Math.abs(polygonArea(all)).toFixed(2)} м², P=${(pathLength(all) + dist(all[0], all[all.length - 1])).toFixed(2)} м`;
    if (this.pts.length && c) s += ` · посл.: ${segInfo(this, this.pts[this.pts.length - 1], c)}`;
    return s;
  }
  onPoint(p: Pt) {
    this.pts.push(p);
  }
  preview(ctx: CanvasRenderingContext2D, c: Pt | null) {
    const all = c ? [...this.pts, c] : this.pts;
    this.poly(ctx, all, all.length > 2, '#0ff', all.length > 2 ? 'rgba(0,255,255,0.08)' : undefined);
  }
  actions(): ToolAction[] {
    return this.pts.length ? [{ label: 'Сброс', fn: () => ((this.pts = []), (this.last = null), this.refresh()) }] : [];
  }
}
