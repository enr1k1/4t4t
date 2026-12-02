/** Инструменты GPS: запись точки, трек, вынос в натуру, локализация (калибровка). */
import type { App } from '../app.ts';
import { closestOnSegment, dist, entityPath } from '../core/geom.ts';
import type { Entity, Pt } from '../core/types.ts';
import { helmertInfo, solveHelmert } from '../geo/crs.ts';
import { azimuth, fmtPicket, rad2deg } from '../geo/survey.ts';
import { dialog, field, h, input, numInput, num, resultTable, toast } from '../ui/dom.ts';
import { Tool, type ToolAction } from './tool.ts';

async function ensureGps(app: App): Promise<boolean> {
  if (!app.gps.watching) {
    try {
      await app.gps.start();
    } catch (e: any) {
      toast(e?.message ?? 'GPS недоступен');
      return false;
    }
  }
  return true;
}

/** Запись точки по GPS с усреднением. */
export async function recordGpsPoint(app: App) {
  if (!(await ensureGps(app))) return;
  const name = input(app.doc.nextPointName());
  const code = input('', { placeholder: 'код (необязательно)' });
  const secs = numInput(app.settings.gpsAverage);
  const hant = numInput(0, { placeholder: 'м' });
  const prog = h('div', { class: 'muted' });
  dialog('Записать точку GPS', [
    h('div', { class: 'row2' }, field('Имя', name), field('Код', code)),
    h('div', { class: 'row2' }, field('Усреднение, с', secs), field('Высота антенны/вехи, м', hant)),
    prog,
  ], [
    { label: 'Отмена' },
    {
      label: 'Записать',
      primary: true,
      onClick: async () => {
        app.settings.gpsAverage = num(secs) || 0;
        app.saveSettings();
        try {
          const r = await app.gps.average(app.settings.gpsAverage, app.settings.gpsMinAccuracy, (n, left) => (prog.textContent = `Измерений: ${n}, осталось ${left.toFixed(0)} с`));
          if (!r.fix.p) {
            toast('Задайте систему координат (Настройки → Система координат)');
            return false;
          }
          const p: Pt = { ...r.fix.p };
          if (p.z !== undefined) p.z -= num(hant) || 0;
          const L = app.settings.gpsLayer;
          app.doc.ensureLayer(L, 5);
          app.doc.add('Точка GPS', { type: 'point', layer: L, p, name: name.value || app.doc.nextPointName(), code: code.value || undefined });
          toast(`Записано (${r.n} изм., СКО ${Math.hypot(r.sdE, r.sdN).toFixed(2)} м): ${app.fmtPt(p)}`, 5000);
        } catch (e: any) {
          toast(e?.message ?? String(e));
          return false;
        }
      },
    },
  ]);
}

/** Запись трека (полилинии) по мере движения. */
export class TrackRecorder {
  app: App;
  pts: Pt[] = [];
  minStep = 1;
  private off: (() => void) | null = null;
  private overlay = (ctx: CanvasRenderingContext2D) => {
    const v = this.app.view;
    if (this.pts.length < 2) return;
    ctx.save();
    ctx.strokeStyle = '#f0f';
    ctx.lineWidth = 2;
    ctx.beginPath();
    this.pts.forEach((p, i) => {
      const [x, y] = v.toScreen(p.x, p.y);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  };
  constructor(app: App) {
    this.app = app;
  }
  get active() {
    return !!this.off;
  }
  async start(step: number) {
    if (!(await ensureGps(this.app))) return;
    this.minStep = step;
    this.pts = [];
    this.app.overlays.add(this.overlay);
    this.off = this.app.gps.on((f) => {
      if (!f?.p || f.acc > this.app.settings.gpsMinAccuracy) return;
      const last = this.pts[this.pts.length - 1];
      if (!last || dist(last, f.p) >= this.minStep) {
        this.pts.push({ ...f.p });
        this.app.redraw();
      }
    });
    toast('Запись трека начата');
  }
  stop(save = true) {
    this.off?.();
    this.off = null;
    this.app.overlays.delete(this.overlay);
    if (save && this.pts.length >= 2) {
      const L = this.app.settings.gpsLayer;
      this.app.doc.ensureLayer(L, 5);
      this.app.doc.add('Трек GPS', { type: 'polyline', layer: L, pts: this.pts, closed: false });
      toast(`Трек сохранён: ${this.pts.length} точек`);
    }
    this.pts = [];
    this.app.redraw();
  }
}

/** Вынос в натуру: точки или линия. */
export class StakeoutTool extends Tool {
  title = 'Вынос в натуру';
  target: Pt | null = null;
  targetName = '';
  axis: Entity | null = null;
  wantsPoints = true;
  private off: (() => void) | null = null;
  private panel: HTMLElement | null = null;
  private lastBeep = 0;

  prompt() {
    if (!this.target && !this.axis) return 'Выберите выносимую точку (касание, #имя, X Y) или «Линия»';
    return this.axis ? 'Вынос линии: пикет/смещение от текущей позиции' : `Цель: ${this.targetName || this.app.fmtPt(this.target!, false)}`;
  }

  start() {
    void ensureGps(this.app);
    void this.app.compass.start();
    this.off = this.app.gps.on(() => this.update());
    this.panel = h('div', { class: 'stakeout' });
    this.app.el.stage.appendChild(this.panel);
    this.update();
  }

  private cleanup() {
    this.off?.();
    this.off = null;
    this.panel?.remove();
    this.panel = null;
    this.app.compass.stop();
  }

  cancel() {
    this.cleanup();
    super.cancel();
  }
  finish() {
    this.cleanup();
    super.finish();
  }

  onPoint(p: Pt, snap: any) {
    if (this.picksEntities) return;
    this.target = p;
    this.axis = null;
    const e = snap?.entity;
    this.targetName = e?.type === 'point' && e.name ? e.name : '';
    this.update();
  }

  onEntity(e: Entity | null) {
    if (e && (e.type === 'line' || e.type === 'polyline')) {
      this.axis = e;
      this.target = null;
      this.picksEntities = false;
      this.app.selection = new Set([e.id]);
      this.app.view.invalidate();
      this.update();
    }
  }

  actions(): ToolAction[] {
    return [
      { label: 'Линия', fn: () => ((this.picksEntities = true), toast('Выберите линию на чертеже')) },
      { label: 'Следующая', fn: () => this.nextPoint() },
      { label: this.app.followGps ? 'Следить: вкл' : 'Следить: выкл', fn: () => ((this.app.followGps = !this.app.followGps), this.refresh()) },
    ];
  }

  /** Следующая по имени точка (1 → 2 → 3). */
  private nextPoint() {
    const n = parseInt(this.targetName, 10);
    if (!Number.isFinite(n)) return toast('Выберите точку с числовым именем');
    const e = this.app.doc.findPointByName(String(n + 1));
    if (!e) return toast(`Точка ${n + 1} не найдена`);
    this.target = e.p;
    this.targetName = e.name!;
    this.app.view.centerOn(e.p);
    this.refresh();
    this.update();
  }

  private update() {
    const panel = this.panel;
    if (!panel) return;
    const f = this.app.gps.fix;
    panel.innerHTML = '';
    if (!f?.p) {
      panel.append(h('div', { class: 'so-big' }, this.app.gps.error || 'Ожидание GPS…'));
      return;
    }
    const me = f.p;
    const d = this.app.settings.decimals > 2 ? 2 : this.app.settings.decimals;
    if (this.target) {
      const t = this.target;
      const dN = t.y - me.y;
      const dE = t.x - me.x;
      const D = Math.hypot(dN, dE);
      const az = azimuth(me, t);
      const heading = this.app.compass.heading ?? f.heading;
      let arrow = '';
      if (heading !== null && heading !== undefined && Number.isFinite(heading)) {
        const rel = ((rad2deg(az) - heading) % 360 + 360) % 360;
        arrow = `<div class="so-arrow" style="transform:rotate(${rel}deg)">⬆</div>`;
      }
      const dz = t.z !== undefined && me.z !== undefined ? t.z - me.z : null;
      panel.innerHTML = `${arrow}<div class="so-big ${D < 0.1 ? 'ok' : ''}">${D.toFixed(d)} м</div>
        <div>${dN >= 0 ? 'Север' : 'Юг'} ${Math.abs(dN).toFixed(d)} м · ${dE >= 0 ? 'Восток' : 'Запад'} ${Math.abs(dE).toFixed(d)} м</div>
        <div>α=${this.app.fmtAng(az)}${dz !== null ? ` · ${dz >= 0 ? 'Насыпь' : 'Срезка'} ${Math.abs(dz).toFixed(2)} м` : ''}</div>
        <div class="muted">точность ±${f.acc.toFixed(1)} м${this.targetName ? ' · т.' + this.targetName : ''}</div>`;
      if (D < Math.max(0.5, f.acc) && Date.now() - this.lastBeep > 3000) {
        this.lastBeep = Date.now();
        navigator.vibrate?.([80, 60, 80]);
      }
    } else if (this.axis) {
      const path = entityPath(this.axis, Math.PI / 180);
      let best = { st: 0, off: Infinity, pt: path[0], side: 1 };
      let s0 = 0;
      for (let i = 1; i < path.length; i++) {
        const r = closestOnSegment(me, path[i - 1], path[i]);
        if (r.d < Math.abs(best.off)) {
          const a = path[i - 1], b = path[i];
          const cr = (b.x - a.x) * (me.y - a.y) - (b.y - a.y) * (me.x - a.x);
          best = { st: s0 + dist(a, r.pt), off: r.d, pt: r.pt, side: cr > 0 ? -1 : 1 };
        }
        s0 += dist(path[i - 1], path[i]);
      }
      panel.innerHTML = `<div class="so-big">${fmtPicket(best.st)}</div>
        <div>Смещение ${best.off.toFixed(d)} м ${best.side > 0 ? 'вправо' : 'влево'} от оси</div>
        <div class="muted">точность ±${f.acc.toFixed(1)} м</div>`;
    } else panel.append(h('div', {}, 'Выберите цель'));
    this.app.redraw();
  }

  preview(ctx: CanvasRenderingContext2D) {
    const me = this.app.gps.fix?.p;
    if (this.target) {
      this.mark(ctx, this.target, '#f33', this.targetName);
      if (me) this.line_(ctx, me, this.target);
    }
  }
  private line_(ctx: CanvasRenderingContext2D, a: Pt, b: Pt) {
    super.line(ctx, a, b, '#f33', [6, 4]);
  }
}

/** Локализация: пары «GPS-измерение ↔ известные координаты». */
export function calibrationDialog(app: App) {
  const pairs: { src: { e: number; n: number; h?: number }; dst: { e: number; n: number; h?: number }; name: string }[] = [];
  const list = h('div');
  const out = h('div');
  const tgt = input('', { placeholder: '#имя точки или X Y [H]' });
  const render = () => {
    list.innerHTML = '';
    if (!pairs.length) list.append(h('p', { class: 'muted' }, 'Встаньте на пункт с известными координатами, укажите его и нажмите «Измерить пару». Нужно 2+ пункта (лучше 3–4 по краям участка).'));
    pairs.forEach((p, i) => list.append(h('div', { class: 'pair' }, `${i + 1}. ${p.name}`, h('button', { class: 'icon-btn', onclick: () => (pairs.splice(i, 1), render()) }, '✕'))));
    out.innerHTML = '';
    if (pairs.length) {
      const hm = solveHelmert(pairs.map((p) => p.src), pairs.map((p) => p.dst));
      if (hm) {
        const inf = helmertInfo(hm);
        out.append(
          resultTable([
            ['Масштаб', inf.scale.toFixed(7)],
            ['Поворот', app.fmtAng(inf.rot)],
            ['Сдвиг по высоте', `${hm.dz.toFixed(3)} м`],
            ...hm.residuals.map((r, i) => [`Остаток ${i + 1}`, `${r.toFixed(3)} м`] as [string, string]),
          ]),
        );
      }
    }
  };
  const measure = async () => {
    const dst = app.parsePointInput(tgt.value, null);
    if (!dst) return toast('Укажите известную точку');
    if (!(await ensureGps(app))) return;
    const saveCal = app.crs.settings.calibration;
    app.crs.settings.calibration = null; // измеряем в «сырой» проекции
    try {
      toast('Измерение 10 с…');
      const r = await app.gps.average(10, app.settings.gpsMinAccuracy);
      const raw = app.crs.projectRaw(r.fix.lat, r.fix.lon, r.fix.alt ?? 0);
      if (!raw) return toast('Сначала выберите систему координат');
      pairs.push({ src: { e: raw.e, n: raw.n, h: raw.h }, dst: { e: dst.x, n: dst.y, h: dst.z }, name: tgt.value });
      tgt.value = '';
      render();
    } catch (e: any) {
      toast(e?.message ?? String(e));
    } finally {
      app.crs.settings.calibration = saveCal;
    }
  };
  render();
  dialog('Локализация (калибровка)', [
    h('p', { class: 'muted' }, `Текущая система: ${app.crs.describe()}. Локализация пересчитывает GPS в местную систему участка (МСК/условную) по опорным пунктам.`),
    field('Известный пункт', tgt),
    h('button', { class: 'btn', onclick: measure }, '📡 Измерить пару'),
    list,
    out,
  ], [
    { label: 'Сбросить', onClick: () => ((app.crs.settings.calibration = null), app.saveSettings(), app.gps.reproject(), toast('Локализация сброшена')) },
    { label: 'Отмена' },
    {
      label: 'Применить',
      primary: true,
      onClick: () => {
        const hm = solveHelmert(pairs.map((p) => p.src), pairs.map((p) => p.dst));
        if (!hm) {
          toast('Нужна хотя бы одна пара');
          return false;
        }
        app.crs.settings.calibration = hm;
        app.saveSettings();
        app.gps.reproject();
        toast('Локализация применена');
      },
    },
  ]);
}
