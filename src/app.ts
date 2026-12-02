import { Doc } from './core/doc.ts';
import { loadSettings, saveSettings, type Settings } from './core/settings.ts';
import { findSnap, pickEntity, SNAP_NAMES, type SnapResult } from './core/snap.ts';
import type { Entity, Pt } from './core/types.ts';
import { CrsService } from './geo/crs.ts';
import { direct, fmtDMS, parseAngle } from './geo/survey.ts';
import { Compass, Gps } from './gps.ts';
import { View } from './render/view.ts';
import type { Tool } from './tools/tool.ts';
import { h, toast } from './ui/dom.ts';

export class App {
  doc = new Doc();
  settings: Settings = loadSettings();
  crs = new CrsService(this.settings.crs);
  gps = new Gps();
  compass = new Compass();
  view: View;
  selection = new Set<number>();
  /** Выделение на момент запуска инструмента (для команд «сначала выбор»). */
  pendingSelection: Entity[] = [];
  tool: Tool | null = null;
  cursor: Pt | null = null; // текущая позиция курсора (мир, с привязкой)
  snap: SnapResult | null = null;
  followGps = false;
  /** Доп. отрисовка поверх (GPS-трек, вынос и т.п.). */
  overlays = new Set<(ctx: CanvasRenderingContext2D) => void>();
  private raf = 0;
  private hoverScreen: [number, number] | null = null;
  lastPointerType = 'mouse';
  /** Запуск команды по id (задаётся в main.ts). */
  runCommand: ((id: string) => void) | null = null;

  el = {
    stage: document.getElementById('stage')!,
    canvas: document.getElementById('cv') as HTMLCanvasElement,
    toolPanel: document.getElementById('toolpanel')!,
    status: document.getElementById('status-coords')!,
    snapBtn: document.getElementById('btn-snap')!,
    crsLabel: document.getElementById('status-crs')!,
    gpsInfo: document.getElementById('gpsinfo')!,
    pickBtn: document.getElementById('pick-center')!,
    title: document.getElementById('doc-title')!,
    undo: document.getElementById('btn-undo') as HTMLButtonElement,
    redo: document.getElementById('btn-redo') as HTMLButtonElement,
    gpsBtn: document.getElementById('btn-gps')!,
  };

  constructor() {
    this.view = new View(this.el.canvas);
    this.view.onRender = () => this.redraw();
    this.view.resize();
    this.view.scale = 1;
    this.doc.onChange = () => {
      this.updateUndo();
      this.redraw();
    };
    this.gps.project = (lat, lon, alt) => {
      const r = this.crs.project(lat, lon, alt);
      return r ? { x: r.e, y: r.n, z: r.h } : null;
    };
    this.gps.on(() => this.onGps());
    this.compass.onChange = () => this.redraw();
    new ResizeObserver(() => {
      this.view.resize();
      this.redraw();
    }).observe(this.el.stage);
    this.bindPointer();
    this.bindKeys();
    this.el.pickBtn.addEventListener('click', () => this.pickCenter());
    this.el.snapBtn.addEventListener('click', () => {
      this.settings.snapOn = !this.settings.snapOn;
      this.saveSettings();
      this.updateStatus();
      toast(this.settings.snapOn ? 'Привязки включены' : 'Привязки выключены');
    });
    this.applyTheme();
    this.updateStatus();
    this.updateToolPanel();
  }

  // ------------------------------------------------------------------ форматирование

  fmtN(v: number, d = this.settings.decimals) {
    return v.toFixed(d);
  }

  /** «X=… Y=… H=…» в геодезическом (X — север) или CAD-порядке. */
  fmtPt(p: Pt, withZ = true): string {
    const d = this.settings.decimals;
    const z = withZ && p.z !== undefined ? `  H=${p.z.toFixed(d)}` : '';
    return this.settings.geodeticXY ? `X=${p.y.toFixed(d)}  Y=${p.x.toFixed(d)}${z}` : `X=${p.x.toFixed(d)}  Y=${p.y.toFixed(d)}${z}`;
  }

  /** Пары [подпись, значение] для таблиц. */
  ptRows(p: Pt, prefix = ''): [string, string][] {
    const d = this.settings.decimals;
    const g = this.settings.geodeticXY;
    const rows: [string, string][] = [
      [`${prefix}X${g ? ' (север)' : ''}`, (g ? p.y : p.x).toFixed(d)],
      [`${prefix}Y${g ? ' (восток)' : ''}`, (g ? p.x : p.y).toFixed(d)],
    ];
    if (p.z !== undefined) rows.push([`${prefix}H`, p.z.toFixed(d)]);
    return rows;
  }

  fmtAng(a: number) {
    return fmtDMS(a, this.settings.angleSecDigits);
  }

  /**
   * Разбор ввода координат:
   *  «X Y [H]» или «X,Y[,H]» — абсолютные (в принятом порядке осей),
   *  «@dX,dY» — приращения, «@d<α» — полярные (α — дирекционный угол),
   *  «#имя» — точка чертежа по имени.
   */
  parsePointInput(text: string, last: Pt | null): Pt | null {
    const s = text.trim();
    if (!s) return null;
    if (s.startsWith('#')) {
      const e = this.doc.findPointByName(s.slice(1).trim());
      return e ? { ...e.p } : null;
    }
    const rel = s.startsWith('@');
    const body = rel ? s.slice(1) : s;
    if (body.includes('<')) {
      if (!last) return null;
      const [ds, as] = body.split('<');
      const d = Number(ds.replace(',', '.'));
      const a = parseAngle(as);
      if (!Number.isFinite(d) || a === null) return null;
      return direct(last, a, d);
    }
    // разделители: «;», пробел, или «,» если нет десятичных запятых
    let parts: string[];
    if (body.includes(';')) parts = body.split(';');
    else if (/\s/.test(body.trim())) parts = body.trim().split(/\s+/);
    else parts = body.split(',');
    const nums = parts.map((v) => Number(v.trim().replace(',', '.')));
    if (nums.length < 2 || nums.slice(0, 3).some((v) => !Number.isFinite(v))) return null;
    let [a, b] = nums;
    const z = nums[2];
    if (this.settings.geodeticXY) [a, b] = [b, a]; // ввод X(север) Y(восток)
    if (rel) {
      if (!last) return null;
      const p: Pt = { x: last.x + a, y: last.y + b };
      if (last.z !== undefined || z !== undefined) p.z = (last.z ?? 0) + (z ?? 0);
      return p;
    }
    const p: Pt = { x: a, y: b };
    if (z !== undefined && Number.isFinite(z)) p.z = z;
    return p;
  }

  // ------------------------------------------------------------------ состояние

  saveSettings() {
    this.settings.crs = this.crs.settings;
    saveSettings(this.settings);
  }

  applyTheme() {
    document.body.classList.toggle('light', this.settings.lightTheme);
    this.view.invalidate();
    this.redraw();
  }

  setTitle(name: string) {
    this.doc.name = name;
    this.el.title.textContent = name;
    document.title = `${name} — GeoCAD`;
  }

  updateUndo() {
    this.el.undo.disabled = !this.doc.canUndo;
    this.el.redo.disabled = !this.doc.canRedo;
  }

  updateStatus() {
    const c = this.cursor;
    this.el.status.textContent = c ? this.fmtPt(c) : '—';
    this.el.snapBtn.classList.toggle('on', this.settings.snapOn);
    this.el.snapBtn.textContent = this.snap ? `⌖ ${SNAP_NAMES[this.snap.kind]}` : '⌖ Привязка';
    this.el.crsLabel.textContent = this.crs.describe(this.gps.fix?.lon ?? 37);
  }

  redraw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.view.render(this.doc, this.settings, this.selection, (ctx) => this.drawOverlay(ctx));
    });
  }

  zoomExtents() {
    const b = this.doc.extents();
    if (Number.isFinite(b.minX)) this.view.fit(b);
    else if (this.gps.fix?.p) {
      this.view.centerOn(this.gps.fix.p);
      this.view.scale = 2;
    }
    this.redraw();
  }

  // ------------------------------------------------------------------ инструменты

  setTool(t: Tool | null) {
    this.pendingSelection = this.selected();
    this.tool = t;
    this.snap = null;
    if (t) {
      this.clearSelection();
      t.start();
    }
    this.updateToolPanel();
    this.updateCursor();
    this.redraw();
  }

  updateToolPanel() {
    const p = this.el.toolPanel;
    const t = this.tool;
    p.innerHTML = '';
    document.body.classList.toggle('tool-active', !!t);
    this.el.pickBtn.style.display = t && t.wantsPoints && this.settings.crosshair ? '' : 'none';
    if (!t) {
      p.classList.remove('show');
      return;
    }
    p.classList.add('show');
    const inp = h('input', {
      id: 'tool-input',
      placeholder: t.wantsPoints ? (this.settings.geodeticXY ? 'X Y [H]  |  @dX dY  |  @d<α  |  #имя' : 'X Y [Z]  |  @dx dy  |  @d<α') : 'значение',
      autocomplete: 'off',
      enterkeyhint: 'done',
      onkeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.submitText(inp.value);
          inp.value = '';
        } else if (e.key === 'Escape') {
          t.cancel();
        }
      },
    }) as HTMLInputElement;
    const extra = t.actions().map((a) => h('button', { class: 'btn small' + (a.primary ? ' primary' : ''), onclick: () => a.fn() }, a.label));
    p.append(
      h('div', { class: 'tp-head' }, h('b', {}, t.title), h('span', { class: 'tp-prompt' }, t.prompt())),
      h(
        'div',
        { class: 'tp-row' },
        inp,
        h('button', { class: 'btn small', onclick: () => (inp.value ? (this.submitText(inp.value), (inp.value = '')) : t.finish()) }, inp.value ? 'Ввод' : 'Готово'),
        h('button', { class: 'btn small', onclick: () => t.cancel() }, 'Отмена'),
      ),
      ...(extra.length ? [h('div', { class: 'tp-row actions' }, extra)] : []),
    );
  }

  submitText(text: string) {
    const t = this.tool;
    if (!t) return;
    if (!text.trim()) {
      t.finish();
      return;
    }
    if (t.onText(text)) return;
    if (t.wantsPoints) {
      const p = this.parsePointInput(text, t.last);
      if (!p) {
        toast('Не удалось разобрать координаты');
        return;
      }
      this.feedPoint(p, null);
      this.view.centerOn(p);
      this.redraw();
    }
  }

  feedPoint(p: Pt, snap: SnapResult | null) {
    const t = this.tool;
    if (!t) return;
    t.onPoint(p, snap);
    t.last = p;
    this.updateToolPanel();
    this.redraw();
  }

  /** Точка из прицела в центре экрана. */
  pickCenter() {
    const p = this.snapAt(this.view.w / 2, this.view.h / 2, true);
    this.handlePick(p.pt, p.snap, this.view.w / 2, this.view.h / 2);
  }

  /** Перевести экранную точку в мировую с привязкой. */
  snapAt(sx: number, sy: number, touch: boolean): { pt: Pt; snap: SnapResult | null } {
    const w = this.view.toWorld(sx, sy);
    if (!this.settings.snapOn || !this.tool?.wantsPoints) return { pt: w, snap: null };
    const tolPx = touch ? 26 : 12;
    const s = findSnap(this.doc, w, tolPx / this.view.scale, this.settings.snaps);
    // привязка к GPS-позиции
    const g = this.gps.fix?.p;
    if (g) {
      const [gx, gy] = this.view.toScreen(g.x, g.y);
      if (Math.hypot(gx - sx, gy - sy) < tolPx && (!s || Math.hypot(gx - sx, gy - sy) < 6)) return { pt: { ...g }, snap: { pt: g, kind: 'gps' } };
    }
    return s ? { pt: { ...s.pt }, snap: s } : { pt: w, snap: null };
  }

  handlePick(p: Pt, snap: SnapResult | null, sx: number, sy: number) {
    const t = this.tool;
    if (t?.picksEntities) {
      const tol = (this.lastPointerType === 'mouse' ? 8 : 22) / this.view.scale;
      t.onEntity(pickEntity(this.doc, this.view.toWorld(sx, sy), tol), p);
      this.updateToolPanel();
      this.redraw();
      return;
    }
    if (t) {
      this.feedPoint(p, snap);
      return;
    }
    // без инструмента — выбор объекта
    const tol = (this.lastPointerType === 'mouse' ? 8 : 22) / this.view.scale;
    const e = pickEntity(this.doc, this.view.toWorld(sx, sy), tol);
    if (e) this.toggleSelect(e);
    else this.clearSelection();
  }

  onSelectionChange: (() => void) | null = null;

  toggleSelect(e: Entity) {
    if (this.selection.has(e.id)) this.selection.delete(e.id);
    else this.selection.add(e.id);
    this.onSelectionChange?.();
    this.redraw();
  }

  clearSelection() {
    if (!this.selection.size) return;
    this.selection.clear();
    this.onSelectionChange?.();
    this.redraw();
  }

  selected(): Entity[] {
    return [...this.selection].map((id) => this.doc.entities.get(id)).filter((e): e is Entity => !!e);
  }

  /** Обновление курсора (прицел или наведение мыши). */
  updateCursor() {
    let sx: number, sy: number;
    const touch = this.lastPointerType !== 'mouse';
    if (touch && this.settings.crosshair && this.tool?.wantsPoints) {
      sx = this.view.w / 2;
      sy = this.view.h / 2;
    } else if (this.hoverScreen && !touch) [sx, sy] = this.hoverScreen;
    else {
      sx = this.view.w / 2;
      sy = this.view.h / 2;
    }
    const r = this.snapAt(sx, sy, touch);
    this.cursor = r.pt;
    this.snap = r.snap;
    // высота по поверхности
    if (this.cursor.z === undefined && this.doc.surfaces.length) {
      for (const s of this.doc.surfaces) {
        if (!s.visible) continue;
        const z = s.heightAt(this.cursor.x, this.cursor.y);
        if (z !== null) {
          this.cursor = { ...this.cursor, z };
          break;
        }
      }
    }
    this.updateStatus();
    this.updateToolPanelPrompt();
  }

  updateToolPanelPrompt() {
    const el = this.el.toolPanel.querySelector('.tp-prompt');
    if (el && this.tool) el.textContent = this.tool.prompt();
  }

  // ------------------------------------------------------------------ GPS

  onGps() {
    const f = this.gps.fix;
    this.el.gpsBtn.classList.toggle('on', this.gps.watching);
    this.el.gpsBtn.classList.toggle('fix', !!f && this.gps.watching);
    const info = this.el.gpsInfo;
    if (!this.gps.watching) {
      info.style.display = 'none';
    } else {
      info.style.display = '';
      if (this.gps.error) info.textContent = '⚠ ' + this.gps.error;
      else if (!f) info.textContent = 'Поиск спутников…';
      else {
        const acc = f.acc < 10 ? f.acc.toFixed(1) : f.acc.toFixed(0);
        const cls = f.acc <= 1 ? 'good' : f.acc <= 5 ? 'ok' : 'bad';
        info.innerHTML = '';
        info.append(
          h('div', { class: 'gps-acc ' + cls }, `±${acc} м`),
          h('div', {}, f.p ? this.fmtPt(f.p, false) : `${f.lat.toFixed(7)}, ${f.lon.toFixed(7)}`),
          ...(f.alt !== null ? [h('div', {}, `H(эллипс.)=${f.alt.toFixed(1)}${f.altAcc ? ` ±${f.altAcc.toFixed(1)}` : ''}`)] : []),
        );
      }
    }
    if (f?.p && this.followGps) this.view.centerOn(f.p);
    this.updateStatus();
    this.redraw();
  }

  // ------------------------------------------------------------------ отрисовка поверх чертежа

  private drawOverlay(ctx: CanvasRenderingContext2D) {
    const v = this.view;
    const light = this.settings.lightTheme;
    // GPS
    const f = this.gps.fix;
    if (this.gps.watching && f?.p) {
      const [x, y] = v.toScreen(f.p.x, f.p.y);
      const r = f.acc * v.scale;
      ctx.save();
      if (r > 6) {
        ctx.fillStyle = 'rgba(40,140,255,0.15)';
        ctx.strokeStyle = 'rgba(40,140,255,0.6)';
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      const hd = this.compass.heading ?? f.heading;
      if (hd !== null && hd !== undefined && Number.isFinite(hd)) {
        const a = (hd * Math.PI) / 180;
        ctx.fillStyle = 'rgba(40,140,255,0.8)';
        ctx.beginPath();
        ctx.moveTo(x + Math.sin(a) * 22, y - Math.cos(a) * 22);
        ctx.lineTo(x + Math.sin(a + 2.6) * 10, y - Math.cos(a + 2.6) * 10);
        ctx.lineTo(x + Math.sin(a - 2.6) * 10, y - Math.cos(a - 2.6) * 10);
        ctx.fill();
      }
      ctx.fillStyle = '#28f';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    for (const o of this.overlays) o(ctx);
    // предпросмотр инструмента
    if (this.tool) this.tool.preview(ctx, this.cursor);
    // маркер привязки
    if (this.tool?.wantsPoints && this.snap) {
      const [x, y] = v.toScreen(this.snap.pt.x, this.snap.pt.y);
      ctx.save();
      ctx.strokeStyle = '#0f8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      const k = this.snap.kind;
      if (k === 'end' || k === 'node') ctx.rect(x - 7, y - 7, 14, 14);
      else if (k === 'mid') {
        ctx.moveTo(x, y - 8);
        ctx.lineTo(x + 8, y + 6);
        ctx.lineTo(x - 8, y + 6);
        ctx.closePath();
      } else if (k === 'center' || k === 'gps') ctx.arc(x, y, 8, 0, Math.PI * 2);
      else if (k === 'intersection') {
        ctx.moveTo(x - 7, y - 7);
        ctx.lineTo(x + 7, y + 7);
        ctx.moveTo(x + 7, y - 7);
        ctx.lineTo(x - 7, y + 7);
      } else {
        ctx.moveTo(x - 7, y - 7);
        ctx.lineTo(x + 7, y - 7);
        ctx.lineTo(x - 7, y + 7);
        ctx.lineTo(x + 7, y + 7);
        ctx.closePath();
      }
      ctx.stroke();
      ctx.restore();
    }
    // прицел
    if (this.tool?.wantsPoints && this.settings.crosshair && this.lastPointerType !== 'mouse') {
      const x = v.w / 2, y = v.h / 2;
      ctx.save();
      ctx.strokeStyle = light ? '#c00' : '#f44';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x - 30, y);
      ctx.lineTo(x - 6, y);
      ctx.moveTo(x + 6, y);
      ctx.lineTo(x + 30, y);
      ctx.moveTo(x, y - 30);
      ctx.lineTo(x, y - 6);
      ctx.moveTo(x, y + 6);
      ctx.lineTo(x, y + 30);
      ctx.stroke();
      ctx.restore();
    } else if (this.tool?.wantsPoints && this.cursor && this.lastPointerType === 'mouse' && this.hoverScreen) {
      const [x, y] = this.hoverScreen;
      ctx.save();
      ctx.strokeStyle = light ? '#333' : '#ccc';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x - 20, y);
      ctx.lineTo(x + 20, y);
      ctx.moveTo(x, y - 20);
      ctx.lineTo(x, y + 20);
      ctx.stroke();
      ctx.restore();
    }
    this.drawScaleBar(ctx);
  }

  private drawScaleBar(ctx: CanvasRenderingContext2D) {
    const v = this.view;
    const target = 100 / v.scale;
    const p10 = 10 ** Math.floor(Math.log10(target));
    const nice = [1, 2, 5, 10].map((k) => k * p10).find((x) => x >= target * 0.6) ?? p10;
    const px = nice * v.scale;
    const x = 12, y = v.h - 14;
    const col = this.settings.lightTheme ? '#222' : '#ddd';
    ctx.save();
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y - 5);
    ctx.lineTo(x, y);
    ctx.lineTo(x + px, y);
    ctx.lineTo(x + px, y - 5);
    ctx.stroke();
    ctx.font = '11px Arial';
    ctx.fillText(nice >= 1000 ? `${nice / 1000} км` : nice >= 1 ? `${nice} м` : `${(nice * 100).toFixed(0)} см`, x + 4, y - 6);
    // стрелка севера
    const nx = v.w - 22, ny = 34;
    ctx.beginPath();
    ctx.moveTo(nx, ny - 14);
    ctx.lineTo(nx + 6, ny + 4);
    ctx.lineTo(nx, ny);
    ctx.lineTo(nx - 6, ny + 4);
    ctx.closePath();
    ctx.fill();
    ctx.font = 'bold 11px Arial';
    ctx.textAlign = 'center';
    ctx.fillText('С', nx, ny + 17);
    ctx.restore();
  }

  // ------------------------------------------------------------------ ввод

  private bindPointer() {
    const cv = this.el.canvas;
    const pts = new Map<number, { x: number; y: number; x0: number; y0: number; t0: number }>();
    let moved = false;
    let pinch: { d: number; mx: number; my: number } | null = null;
    let longTimer = 0;
    const rel = (e: PointerEvent | WheelEvent) => {
      const r = cv.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top] as [number, number];
    };
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('pointerdown', (e) => {
      cv.setPointerCapture(e.pointerId);
      this.lastPointerType = e.pointerType;
      const [x, y] = rel(e);
      pts.set(e.pointerId, { x, y, x0: x, y0: y, t0: performance.now() });
      if (pts.size === 1) {
        moved = false;
        clearTimeout(longTimer);
        if (e.pointerType !== 'mouse')
          longTimer = window.setTimeout(() => {
            if (!moved && pts.size === 1 && this.tool) {
              navigator.vibrate?.(30);
              this.tool.finish();
              moved = true; // не считать касанием
            }
          }, 650);
      }
      if (pts.size === 2) {
        clearTimeout(longTimer);
        const [a, b] = [...pts.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
        moved = true;
      }
    });
    cv.addEventListener('pointermove', (e) => {
      const [x, y] = rel(e);
      if (e.pointerType === 'mouse') {
        this.lastPointerType = 'mouse';
        this.hoverScreen = [x, y];
      }
      const p = pts.get(e.pointerId);
      if (!p) {
        if (e.pointerType === 'mouse' && this.tool) {
          this.updateCursor();
          this.redraw();
        }
        return;
      }
      if (pts.size === 2 && pinch) {
        p.x = x;
        p.y = y;
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        this.view.panBy(mx - pinch.mx, my - pinch.my);
        if (pinch.d > 0) this.view.zoomAt(mx, my, d / pinch.d);
        pinch = { d, mx, my };
        this.followGps = false;
        this.view.gesture();
        this.updateCursor();
        this.redraw();
        return;
      }
      const dx = x - p.x, dy = y - p.y;
      if (!moved && Math.hypot(x - p.x0, y - p.y0) > (e.pointerType === 'mouse' ? 3 : 8)) {
        moved = true;
        clearTimeout(longTimer);
      }
      if (moved) {
        this.view.panBy(dx, dy);
        this.followGps = false;
        this.view.gesture();
        this.updateCursor();
        this.redraw();
      }
      p.x = x;
      p.y = y;
    });
    const end = (e: PointerEvent) => {
      const p = pts.get(e.pointerId);
      pts.delete(e.pointerId);
      clearTimeout(longTimer);
      if (pts.size < 2) pinch = null;
      if (!p) return;
      if (!moved && pts.size === 0 && e.type === 'pointerup') {
        if (e.button === 2) {
          this.tool?.finish();
          return;
        }
        const [x, y] = rel(e);
        const r = this.snapAt(x, y, e.pointerType !== 'mouse');
        this.handlePick(r.pt, r.snap, x, y);
      }
      if (pts.size === 0) {
        // после жеста — сброс счётчика для pinch→pan
        for (const q of pts.values()) {
          q.x0 = q.x;
          q.y0 = q.y;
        }
      }
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse') {
        this.hoverScreen = null;
        this.redraw();
      }
    });
    cv.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const [x, y] = rel(e);
        this.view.zoomAt(x, y, Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)));
        this.view.gesture();
        this.updateCursor();
        this.redraw();
      },
      { passive: false },
    );
  }

  private bindKeys() {
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (document.querySelector('.modal-back')) return;
      if (e.key === 'Escape') {
        if (this.tool) this.tool.cancel();
        else this.clearSelection();
      } else if (e.key === 'Enter' && this.tool) this.tool.finish();
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        this.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        this.redo();
      } else if (e.key === 'Delete' && this.selection.size) {
        this.doc.remove('Удаление', this.selected());
        this.clearSelection();
      } else if (this.tool && /^[\d@#\-.]$/.test(e.key)) {
        const inp = document.getElementById('tool-input') as HTMLInputElement | null;
        inp?.focus();
      }
    });
  }

  undo() {
    const l = this.doc.undo();
    if (l) toast(`Отменено: ${l}`);
    this.selection.clear();
    this.onSelectionChange?.();
  }

  redo() {
    const l = this.doc.redo();
    if (l) toast(`Повторено: ${l}`);
  }
}
