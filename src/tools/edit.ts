import { dist, xformEntity } from '../core/geom.ts';
import type { Entity, NewEntity, PolylineEntity, Pt } from '../core/types.ts';
import { deg2rad } from '../geo/survey.ts';
import { toast } from '../ui/dom.ts';
import { Tool, type ToolAction } from './tool.ts';

/** Базовый класс: сначала выбор объектов, затем точки. */
abstract class SelectThenPoints extends Tool {
  stage: 'select' | 'points' = 'select';
  ents: Entity[] = [];
  start() {
    // берём текущее выделение, если оно было до запуска
    const pre = this.app.pendingSelection;
    if (pre.length) {
      this.ents = pre;
      this.stage = 'points';
    }
    this.picksEntities = this.stage === 'select';
  }
  onEntity(e: Entity | null) {
    if (!e) return;
    const i = this.ents.indexOf(e);
    if (i >= 0) this.ents.splice(i, 1);
    else this.ents.push(e);
    this.app.selection = new Set(this.ents.map((x) => x.id));
    this.app.view.invalidate();
  }
  finish() {
    if (this.stage === 'select' && this.ents.length) {
      this.stage = 'points';
      this.picksEntities = false;
      this.refresh();
    } else super.finish();
  }
  cancel() {
    this.app.selection.clear();
    super.cancel();
  }
  protected selPrompt() {
    return `Выберите объекты (${this.ents.length}) и нажмите «Готово»`;
  }
  protected ghost(ctx: CanvasRenderingContext2D, f: (e: Entity) => Entity) {
    const v = this.app.view;
    const p = new Path2D();
    const sx = (x: number) => (x - v.cx) * v.scale + v.w / 2;
    const sy = (y: number) => v.h / 2 - (y - v.cy) * v.scale;
    for (const e of this.ents.slice(0, 2000)) {
      const g = f(e);
      if (g.type === 'point' || g.type === 'text') p.rect(sx(g.p.x) - 4, sy(g.p.y) - 4, 8, 8);
      else v.tracePath(p, g, sx, sy);
    }
    ctx.save();
    ctx.strokeStyle = '#fc3';
    ctx.setLineDash([5, 4]);
    ctx.stroke(p);
    ctx.restore();
  }
}

export class MoveTool extends SelectThenPoints {
  title = 'Перенести';
  copy = false;
  base: Pt | null = null;
  constructor(app: any, copy = false) {
    super(app);
    this.copy = copy;
    this.title = copy ? 'Копировать' : 'Перенести';
  }
  prompt() {
    if (this.stage === 'select') return this.selPrompt();
    return this.base ? 'Вторая точка (или @dX dY)' : 'Базовая точка';
  }
  onPoint(p: Pt) {
    if (this.stage !== 'points') return;
    if (!this.base) {
      this.base = p;
      return;
    }
    const t = { dx: p.x - this.base.x, dy: p.y - this.base.y, dz: p.z !== undefined && this.base.z !== undefined ? p.z - this.base.z : 0 };
    const moved = this.ents.map((e) => xformEntity(e, t));
    if (this.copy) {
      this.app.doc.apply('Копирование', moved.map(({ id, ...r }) => r as NewEntity));
      toast(`Скопировано: ${moved.length}`);
    } else {
      this.app.doc.replace('Перенос', this.ents.map((e, i) => [e, moved[i]] as [Entity, Entity]));
      this.ents = moved;
      this.app.selection.clear();
      this.app.setTool(null);
    }
  }
  preview(ctx: CanvasRenderingContext2D, c: Pt | null) {
    if (this.base && c) {
      this.line(ctx, this.base, c, '#fc3', [3, 3]);
      this.ghost(ctx, (e) => xformEntity(e, { dx: c.x - this.base!.x, dy: c.y - this.base!.y }));
    }
  }
}

export class RotateTool extends SelectThenPoints {
  title = 'Повернуть';
  base: Pt | null = null;
  prompt() {
    if (this.stage === 'select') return this.selPrompt();
    return this.base ? 'Направление (точка) или угол в градусах против часовой' : 'Центр поворота';
  }
  private rotate(a: number) {
    const rotated = this.ents.map((e) => xformEntity(e, { dx: 0, dy: 0, rot: a, base: this.base! }));
    this.app.doc.replace('Поворот', this.ents.map((e, i) => [e, rotated[i]] as [Entity, Entity]));
    this.app.selection.clear();
    this.app.setTool(null);
  }
  onPoint(p: Pt) {
    if (this.stage !== 'points') return;
    if (!this.base) this.base = p;
    else this.rotate(Math.atan2(p.y - this.base.y, p.x - this.base.x));
  }
  onText(t: string) {
    const a = Number(t.replace(',', '.'));
    if (this.base && Number.isFinite(a)) {
      this.rotate(deg2rad(a));
      return true;
    }
    return false;
  }
  preview(ctx: CanvasRenderingContext2D, c: Pt | null) {
    if (this.base && c) {
      this.line(ctx, this.base, c, '#fc3', [3, 3]);
      const a = Math.atan2(c.y - this.base.y, c.x - this.base.x);
      this.ghost(ctx, (e) => xformEntity(e, { dx: 0, dy: 0, rot: a, base: this.base! }));
    }
  }
}

/** Подобие: перенос по паре точек «откуда → куда» (с поворотом и масштабом по 2 парам). */
export class AlignTool extends SelectThenPoints {
  title = 'Выровнять по 2 точкам';
  pts: Pt[] = [];
  prompt() {
    if (this.stage === 'select') return this.selPrompt();
    return ['Исходная точка 1', 'Целевая точка 1', 'Исходная точка 2 (или «Готово» — только перенос)', 'Целевая точка 2'][this.pts.length];
  }
  onPoint(p: Pt) {
    if (this.stage !== 'points') return;
    this.pts.push(p);
    if (this.pts.length === 4) this.apply(true);
  }
  finish() {
    if (this.stage === 'points' && this.pts.length === 2) this.apply(false);
    else super.finish();
  }
  private apply(full: boolean) {
    const [s1, t1, s2, t2] = this.pts;
    let rot = 0, scale = 1;
    if (full) {
      rot = Math.atan2(t2.y - t1.y, t2.x - t1.x) - Math.atan2(s2.y - s1.y, s2.x - s1.x);
      scale = dist(t1, t2) / dist(s1, s2);
      if (Math.abs(scale - 1) > 1e-3) toast(`Масштаб ${scale.toFixed(6)}`);
    }
    const out = this.ents.map((e) => xformEntity(e, { dx: t1.x - s1.x, dy: t1.y - s1.y, rot, scale, base: s1 }));
    this.app.doc.replace('Выравнивание', this.ents.map((e, i) => [e, out[i]] as [Entity, Entity]));
    this.app.selection.clear();
    this.app.setTool(null);
  }
  preview(ctx: CanvasRenderingContext2D, c: Pt | null) {
    const p = [...this.pts, ...(c ? [c] : [])];
    for (let i = 0; i + 1 < p.length; i += 2) this.line(ctx, p[i], p[i + 1], '#0ff', [4, 3]);
  }
}

/** Параллельная линия (для отрезков и полилиний без дуг). */
export class OffsetTool extends Tool {
  title = 'Подобие (смещение)';
  picksEntities = true;
  distVal: number | null = null;
  ent: Entity | null = null;
  wantsPoints = true;
  prompt() {
    if (this.distVal === null) return 'Введите расстояние смещения (м)';
    if (!this.ent) return `Смещение ${this.distVal} м: выберите отрезок или полилинию`;
    return 'Укажите сторону';
  }
  onText(t: string) {
    const d = Number(t.replace(',', '.'));
    if (Number.isFinite(d) && d > 0) {
      this.distVal = d;
      this.refresh();
      return true;
    }
    return false;
  }
  onEntity(e: Entity | null, p: Pt) {
    if (this.distVal === null) return;
    if (!this.ent) {
      if (e && (e.type === 'line' || (e.type === 'polyline' && !e.bulges?.some((b) => b)))) {
        this.ent = e;
        this.picksEntities = false;
      } else if (e?.type === 'circle') {
        this.ent = e;
        this.picksEntities = false;
      } else toast('Поддерживаются отрезки, полилинии без дуг и окружности');
      return;
    }
    void p;
  }
  onPoint(p: Pt) {
    const e = this.ent;
    const d = this.distVal;
    if (!e || d === null) return;
    let ne: NewEntity | null = null;
    if (e.type === 'circle') {
      const out = dist(p, e.c) > e.r;
      const r = e.r + (out ? d : -d);
      if (r > 0) ne = { type: 'circle', layer: e.layer, color: e.color, c: e.c, r };
    } else {
      const pts = e.type === 'line' ? [e.a, e.b] : (e as PolylineEntity).pts;
      const closed = e.type === 'polyline' && e.closed;
      // сторона по ближайшему сегменту
      let side = 1;
      let bd = Infinity;
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], b = pts[i + 1];
        const cr = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
        const dd = Math.abs(cr) / dist(a, b);
        if (dd < bd) {
          bd = dd;
          side = cr > 0 ? 1 : -1;
        }
      }
      const res = offsetPolyline(pts, d * side, closed);
      ne = e.type === 'line' ? { type: 'line', layer: e.layer, color: e.color, a: res[0], b: res[1] } : { type: 'polyline', layer: e.layer, color: e.color, pts: res, closed };
    }
    if (ne) this.app.doc.add('Подобие', ne);
    this.ent = null;
    this.picksEntities = true;
  }
  actions(): ToolAction[] {
    return [1, 2, 5, 10].map((v) => ({ label: `${v} м`, fn: () => ((this.distVal = v), this.refresh()) }));
  }
}

/** Смещение ломаной: d > 0 — влево от направления. */
export function offsetPolyline(pts: Pt[], d: number, closed: boolean): Pt[] {
  const n = pts.length;
  const normal = (a: Pt, b: Pt) => {
    const L = dist(a, b) || 1;
    return { x: -(b.y - a.y) / L, y: (b.x - a.x) / L };
  };
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const prev = i > 0 ? pts[i - 1] : closed ? pts[n - 1] : null;
    const next = i < n - 1 ? pts[i + 1] : closed ? pts[0] : null;
    const p = pts[i];
    if (prev && next) {
      const n1 = normal(prev, p), n2 = normal(p, next);
      const bx = n1.x + n2.x, by = n1.y + n2.y;
      const cos = (n1.x * bx + n1.y * by) / (Math.hypot(bx, by) || 1);
      const k = d / Math.max(cos, 0.1);
      const L = Math.hypot(bx, by) || 1;
      out.push({ x: p.x + (bx / L) * k, y: p.y + (by / L) * k, z: p.z });
    } else {
      const nn = next ? normal(p, next) : normal(prev!, p);
      out.push({ x: p.x + nn.x * d, y: p.y + nn.y * d, z: p.z });
    }
  }
  return out;
}

/** Разбить полилинию на отрезки. */
export function explode(app: any, ents: Entity[]) {
  const add: NewEntity[] = [];
  const rem: Entity[] = [];
  for (const e of ents) {
    if (e.type !== 'polyline') continue;
    rem.push(e);
    const n = e.closed ? e.pts.length : e.pts.length - 1;
    for (let i = 0; i < n; i++) {
      const a = e.pts[i], b = e.pts[(i + 1) % e.pts.length];
      const bg = e.bulges?.[i];
      if (bg) {
        add.push({ type: 'polyline', layer: e.layer, color: e.color, pts: [a, b], bulges: [bg, 0], closed: false });
      } else add.push({ type: 'line', layer: e.layer, color: e.color, a, b });
    }
  }
  if (rem.length) app.doc.apply('Расчленение', add, rem);
  return rem.length;
}

/** Обратить направление. */
export function reverse(app: any, ents: Entity[]) {
  const pairs: [Entity, Entity][] = [];
  for (const e of ents) {
    if (e.type === 'line') pairs.push([e, { ...e, a: e.b, b: e.a }]);
    if (e.type === 'polyline') {
      const pts = [...e.pts].reverse();
      let bulges = e.bulges;
      if (bulges) {
        const n = e.pts.length;
        const nb: number[] = [];
        if (e.closed) for (let i = 0; i < n; i++) nb.push(-(bulges[(n - 2 - i + n) % n] ?? 0));
        else for (let i = 0; i < n - 1; i++) nb.push(-(bulges[n - 2 - i] ?? 0));
        bulges = nb;
      }
      pairs.push([e, { ...e, pts, bulges }]);
    }
  }
  if (pairs.length) app.doc.replace('Обращение направления', pairs);
}
