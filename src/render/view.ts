/**
 * Окно чертежа: преобразование координат, отрисовка с кэшированием в offscreen-холст
 * (во время жестов показывается растянутый кэш, полная перерисовка — после окончания).
 */
import { aciToCss, type Doc } from '../core/doc.ts';
import { bboxIntersects, bboxValid, bulgePoints, normAngle, TAU } from '../core/geom.ts';
import type { Settings } from '../core/settings.ts';
import type { BBox, Entity, Pt } from '../core/types.ts';
import { hypsoColor, type Surface } from '../geo/tin.ts';

export class View {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  dpr = 1;
  w = 1;
  h = 1;
  cx = 0;
  cy = 0;
  scale = 1; // пикселей (CSS) на метр
  fast = false;
  private cache: HTMLCanvasElement;
  private cacheState = { cx: 0, cy: 0, scale: 0, w: 0, h: 0, version: -1, key: '' };
  private idleTimer = 0;
  onRender: (() => void) | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.cache = document.createElement('canvas');
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.w = Math.max(1, r.width);
    this.h = Math.max(1, r.height);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.cacheState.version = -1;
  }

  toScreen(x: number, y: number): [number, number] {
    return [(x - this.cx) * this.scale + this.w / 2, this.h / 2 - (y - this.cy) * this.scale];
  }

  toWorld(sx: number, sy: number): Pt {
    return { x: this.cx + (sx - this.w / 2) / this.scale, y: this.cy - (sy - this.h / 2) / this.scale };
  }

  viewBox(margin = 0): BBox {
    const a = this.toWorld(-margin, this.h + margin);
    const b = this.toWorld(this.w + margin, -margin);
    return { minX: a.x, minY: a.y, maxX: b.x, maxY: b.y };
  }

  zoomAt(sx: number, sy: number, k: number) {
    const p = this.toWorld(sx, sy);
    this.scale = Math.min(1e7, Math.max(1e-6, this.scale * k));
    this.cx = p.x - (sx - this.w / 2) / this.scale;
    this.cy = p.y + (sy - this.h / 2) / this.scale;
  }

  panBy(dx: number, dy: number) {
    this.cx -= dx / this.scale;
    this.cy += dy / this.scale;
  }

  centerOn(p: Pt) {
    this.cx = p.x;
    this.cy = p.y;
  }

  fit(b: BBox) {
    if (!bboxValid(b)) return;
    const bw = Math.max(b.maxX - b.minX, 1e-3);
    const bh = Math.max(b.maxY - b.minY, 1e-3);
    this.scale = Math.min(this.w / bw, this.h / bh) * 0.9;
    this.cx = (b.minX + b.maxX) / 2;
    this.cy = (b.minY + b.maxY) / 2;
  }

  /** Сигнал о начале/продолжении жеста — перерисовка из кэша. */
  gesture() {
    this.fast = true;
    clearTimeout(this.idleTimer);
    this.idleTimer = window.setTimeout(() => {
      this.fast = false;
      this.onRender?.();
    }, 160);
  }

  invalidate() {
    this.cacheState.version = -1;
  }

  /** Полная отрисовка: кэш чертежа + оверлей. */
  render(doc: Doc, settings: Settings, selection: Set<number>, overlay: (ctx: CanvasRenderingContext2D) => void) {
    const ctx = this.ctx;
    const bg = settings.lightTheme ? '#f4f4f0' : '#15191e';
    const key = `${settings.lightTheme}|${settings.showPointNames}|${settings.showPointHeights}|${settings.decimals}|${[...selection].join(',')}`;
    const st = this.cacheState;
    const valid = st.version === doc.version && st.key === key && st.w === this.w && st.h === this.h;
    const same = valid && st.cx === this.cx && st.cy === this.cy && st.scale === this.scale;
    if (!same && !(valid && this.fast)) this.redrawCache(doc, settings, selection, bg, key);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    // кэш с учётом сдвига/масштаба после его построения
    const k = this.scale / st.scale;
    const origin = { x: st.cx - st.w / 2 / st.scale, y: st.cy + st.h / 2 / st.scale };
    const [ox, oy] = this.toScreen(origin.x, origin.y);
    ctx.drawImage(this.cache, ox * this.dpr, oy * this.dpr, this.cache.width * k, this.cache.height * k);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    overlay(ctx);
  }

  private redrawCache(doc: Doc, s: Settings, selection: Set<number>, bg: string, key: string) {
    const c = this.cache;
    c.width = this.canvas.width;
    c.height = this.canvas.height;
    const ctx = c.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    Object.assign(this.cacheState, { cx: this.cx, cy: this.cy, scale: this.scale, w: this.w, h: this.h, version: doc.version, key });
    const vb = this.viewBox(this.w * 0.05);
    const surfs = doc.surfaces.filter((sf) => sf.visible && bboxIntersects(sf.bbox, vb));
    if (surfs.length) this.drawSurfaces(ctx, surfs, vb, s);
    this.drawEntities(ctx, doc, s, vb, selection, bg);
  }

  /**
   * Поверхности рисуются программным растеризатором в ImageData (быстро даже для
   * сотен тысяч треугольников), с гипсометрической окраской и отмывкой рельефа.
   */
  private drawSurfaces(ctx: CanvasRenderingContext2D, list: Surface[], vb: BBox, s: Settings) {
    const W = this.cache.width, H = this.cache.height;
    const shadedList = list.filter((x) => x.style === 'shaded');
    if (shadedList.length) {
      const img = ctx.createImageData(W, H);
      const buf = new Uint32Array(img.data.buffer);
      const k = this.scale * this.dpr;
      const ox = (this.w / 2) * this.dpr - this.cx * k;
      const oy = (this.h / 2) * this.dpr + this.cy * k;
      // свет с северо-запада, высота 45°
      const L = [-Math.SQRT1_2 * 0.7071, Math.SQRT1_2 * 0.7071, 0.7071];
      for (const sf of shadedList) {
        const { xs, ys, zs, tris } = sf;
        const dz = sf.zmax - sf.zmin || 1;
        const lut = new Uint32Array(256);
        for (let i = 0; i < 256; i++) {
          const [r, g, b] = hypsoColor(i / 255);
          lut[i] = (255 << 24) | ((b | 0) << 16) | ((g | 0) << 8) | (r | 0);
        }
        for (let t = 0; t < tris.length; t += 3) {
          const a = tris[t], b = tris[t + 1], c = tris[t + 2];
          const x0 = xs[a], x1 = xs[b], x2 = xs[c];
          if (Math.max(x0, x1, x2) < vb.minX || Math.min(x0, x1, x2) > vb.maxX) continue;
          const y0 = ys[a], y1 = ys[b], y2 = ys[c];
          if (Math.max(y0, y1, y2) < vb.minY || Math.min(y0, y1, y2) > vb.maxY) continue;
          // нормаль и освещённость
          const ux = x1 - x0, uy = y1 - y0, uz = zs[b] - zs[a];
          const wx = x2 - x0, wy = y2 - y0, wz = zs[c] - zs[a];
          let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
          if (nz < 0) {
            nx = -nx;
            ny = -ny;
            nz = -nz;
          }
          const nl = Math.hypot(nx, ny, nz) || 1;
          const sh = Math.max(0.35, (nx * L[0] + ny * L[1] + nz * L[2]) / nl) * 1.15;
          const ci = Math.max(0, Math.min(255, (((zs[a] + zs[b] + zs[c]) / 3 - sf.zmin) / dz) * 255)) | 0;
          const base = lut[ci];
          const r = Math.min(255, (base & 255) * sh) | 0;
          const g = Math.min(255, ((base >> 8) & 255) * sh) | 0;
          const bl = Math.min(255, ((base >> 16) & 255) * sh) | 0;
          const col = (255 << 24) | (bl << 16) | (g << 8) | r;
          rasterTri(buf, W, H, x0 * k + ox, oy - y0 * k, x1 * k + ox, oy - y1 * k, x2 * k + ox, oy - y2 * k, col);
        }
      }
      ctx.putImageData(img, 0, 0);
    }
    // каркас и контур — векторно
    const sx = (x: number) => (x - this.cx) * this.scale + this.w / 2;
    const sy = (y: number) => this.h / 2 - (y - this.cy) * this.scale;
    for (const sf of list) {
      const { xs, ys, tris } = sf;
      const wired = sf.style === 'wire' || (sf.style === 'shaded' && this.scale > 4);
      if (wired) {
        const wire = new Path2D();
        let n = 0;
        for (let t = 0; t < tris.length && n < 150000; t += 3) {
          const a = tris[t], b = tris[t + 1], c = tris[t + 2];
          const x0 = xs[a], x1 = xs[b], x2 = xs[c];
          if (Math.max(x0, x1, x2) < vb.minX || Math.min(x0, x1, x2) > vb.maxX) continue;
          const y0 = ys[a], y1 = ys[b], y2 = ys[c];
          if (Math.max(y0, y1, y2) < vb.minY || Math.min(y0, y1, y2) > vb.maxY) continue;
          wire.moveTo(sx(x0), sy(y0));
          wire.lineTo(sx(x1), sy(y1));
          wire.lineTo(sx(x2), sy(y2));
          wire.closePath();
          n++;
        }
        ctx.strokeStyle = sf.style === 'wire' ? (s.lightTheme ? 'rgba(0,120,60,0.6)' : 'rgba(80,220,140,0.55)') : s.lightTheme ? 'rgba(0,0,0,0.2)' : 'rgba(255,255,255,0.15)';
        ctx.lineWidth = 0.5;
        ctx.stroke(wire);
      }
      if (sf.style === 'outline' || sf.style === 'wire') {
        const p = new Path2D();
        for (const [a, b] of sf.boundaryEdges()) {
          p.moveTo(sx(xs[a]), sy(ys[a]));
          p.lineTo(sx(xs[b]), sy(ys[b]));
        }
        ctx.strokeStyle = '#3c9';
        ctx.lineWidth = 1.5;
        ctx.stroke(p);
      }
    }
  }

  private drawEntities(ctx: CanvasRenderingContext2D, doc: Doc, s: Settings, vb: BBox, selection: Set<number>, bg: string) {
    const byColor = new Map<string, Path2D>();
    const pointsPath = new Map<string, Path2D>();
    const texts: Entity[] = [];
    const labels: { x: number; y: number; t: string; color: string }[] = [];
    const white = s.lightTheme ? '#111' : '#eee';
    const colorCss = (aci: number) => {
      if (aci === 7) return white;
      const c = aciToCss(aci);
      return s.lightTheme && (aci === 2 || aci === 51 || aci === 50) ? '#a08800' : c;
    };
    const sx = (x: number) => (x - this.cx) * this.scale + this.w / 2;
    const sy = (y: number) => this.h / 2 - (y - this.cy) * this.scale;
    const minPx = 0.7;
    const sel: Entity[] = [];
    for (const e of doc.entities.values()) {
      if (!doc.isVisible(e)) continue;
      const b = doc.bbox(e);
      if (!bboxIntersects(b, vb)) continue;
      if (selection.has(e.id)) sel.push(e);
      const col = colorCss(doc.colorOf(e));
      if (e.type === 'text') {
        texts.push(e);
        continue;
      }
      if (e.type === 'point') {
        let p = pointsPath.get(col);
        if (!p) pointsPath.set(col, (p = new Path2D()));
        const X = sx(e.p.x), Y = sy(e.p.y);
        p.moveTo(X - 3, Y);
        p.lineTo(X + 3, Y);
        p.moveTo(X, Y - 3);
        p.lineTo(X, Y + 3);
        p.moveTo(X + 2, Y);
        p.arc(X, Y, 2, 0, TAU);
        if ((s.showPointNames && e.name) || (s.showPointHeights && e.p.z !== undefined)) {
          const parts = [];
          if (s.showPointNames && e.name) parts.push(e.name);
          if (s.showPointHeights && e.p.z !== undefined) parts.push(e.p.z.toFixed(Math.min(2, s.decimals)));
          labels.push({ x: X + 5, y: Y - 4, t: parts.join('  '), color: col });
        }
        continue;
      }
      // слишком мелкие объекты — точкой
      const wpx = (b.maxX - b.minX) * this.scale;
      const hpx = (b.maxY - b.minY) * this.scale;
      let path = byColor.get(col);
      if (!path) byColor.set(col, (path = new Path2D()));
      if (wpx < minPx && hpx < minPx) {
        path.rect(sx(b.minX), sy(b.maxY), 1, 1);
        continue;
      }
      this.tracePath(path, e, sx, sy);
    }
    ctx.lineWidth = 1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [col, p] of byColor) {
      ctx.strokeStyle = col;
      ctx.stroke(p);
    }
    for (const [col, p] of pointsPath) {
      ctx.strokeStyle = col;
      ctx.stroke(p);
    }
    // тексты
    for (const e of texts) {
      if (e.type !== 'text') continue;
      const hp = e.h * this.scale;
      if (hp < 2.5) continue;
      const col = colorCss(doc.colorOf(e));
      ctx.save();
      ctx.translate(sx(e.p.x), sy(e.p.y));
      ctx.rotate(-e.rot);
      ctx.fillStyle = col;
      ctx.font = `${Math.min(hp, 2000)}px "Roboto Condensed", "Arial Narrow", Arial, sans-serif`;
      ctx.textAlign = e.align ?? 'left';
      const lines = e.text.split('\n');
      const vb2 = e.valign ?? 'baseline';
      ctx.textBaseline = vb2 === 'baseline' ? 'alphabetic' : vb2 === 'bottom' ? 'bottom' : vb2 === 'middle' ? 'middle' : 'top';
      const step = hp * 1.5;
      let y0 = 0;
      if (lines.length > 1 && vb2 === 'bottom') y0 = -step * (lines.length - 1);
      if (lines.length > 1 && vb2 === 'middle') y0 = (-step * (lines.length - 1)) / 2;
      lines.forEach((l, i) => ctx.fillText(l, 0, y0 + i * step));
      ctx.restore();
    }
    // подписи точек
    if (labels.length && labels.length < 5000) {
      ctx.font = '11px Arial, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.lineWidth = 3;
      ctx.strokeStyle = bg;
      for (const l of labels) {
        ctx.strokeText(l.t, l.x, l.y);
        ctx.fillStyle = l.color;
        ctx.fillText(l.t, l.x, l.y);
      }
    }
    // выделение
    if (sel.length) {
      const p = new Path2D();
      for (const e of sel) {
        if (e.type === 'point' || e.type === 'text') {
          const q = e.p;
          p.rect(sx(q.x) - 6, sy(q.y) - 6, 12, 12);
        } else this.tracePath(p, e, sx, sy);
      }
      ctx.save();
      ctx.strokeStyle = '#3af';
      ctx.lineWidth = 3;
      ctx.globalAlpha = 0.55;
      ctx.stroke(p);
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1;
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = s.lightTheme ? '#000' : '#fff';
      ctx.stroke(p);
      ctx.restore();
    }
  }

  tracePath(path: Path2D, e: Entity, sx: (x: number) => number, sy: (y: number) => number) {
    switch (e.type) {
      case 'line':
        path.moveTo(sx(e.a.x), sy(e.a.y));
        path.lineTo(sx(e.b.x), sy(e.b.y));
        break;
      case 'polyline': {
        const pts = e.pts;
        if (!pts.length) break;
        let lx = sx(pts[0].x), ly = sy(pts[0].y);
        path.moveTo(lx, ly);
        const n = e.closed ? pts.length : pts.length - 1;
        for (let i = 0; i < n; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % pts.length];
          const bg = e.bulges?.[i];
          if (bg) {
            for (const q of bulgePoints(a, b, bg, Math.PI / 36)) path.lineTo(sx(q.x), sy(q.y));
            lx = sx(b.x);
            ly = sy(b.y);
          } else {
            const X = sx(b.x), Y = sy(b.y);
            // упрощение: пропуск вершин ближе 0.5 px
            if (Math.abs(X - lx) + Math.abs(Y - ly) < 0.5 && i < n - 1) continue;
            path.lineTo(X, Y);
            lx = X;
            ly = Y;
          }
        }
        if (e.closed) path.closePath();
        break;
      }
      case 'circle': {
        const X = sx(e.c.x), Y = sy(e.c.y);
        path.moveTo(X + e.r * this.scale, Y);
        path.arc(X, Y, e.r * this.scale, 0, TAU);
        break;
      }
      case 'arc': {
        const X = sx(e.c.x), Y = sy(e.c.y);
        const r = e.r * this.scale;
        let sw = normAngle(e.a1 - e.a0);
        if (sw === 0) sw = TAU;
        path.moveTo(X + r * Math.cos(e.a0), Y - r * Math.sin(e.a0));
        path.arc(X, Y, r, -e.a0, -e.a0 - sw, true);
        break;
      }
    }
  }
}

/** Растеризация треугольника (экранные координаты в пикселях устройства). */
function rasterTri(buf: Uint32Array, W: number, H: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number, col: number) {
  let minX = Math.floor(Math.min(ax, bx, cx)), maxX = Math.ceil(Math.max(ax, bx, cx));
  let minY = Math.floor(Math.min(ay, by, cy)), maxY = Math.ceil(Math.max(ay, by, cy));
  if (maxX < 0 || maxY < 0 || minX >= W || minY >= H) return;
  if (maxX - minX <= 1 && maxY - minY <= 1) {
    const px = Math.floor((ax + bx + cx) / 3), py = Math.floor((ay + by + cy) / 3);
    if (px >= 0 && py >= 0 && px < W && py < H) buf[py * W + px] = col;
    return;
  }
  minX = Math.max(0, minX);
  minY = Math.max(0, minY);
  maxX = Math.min(W - 1, maxX);
  maxY = Math.min(H - 1, maxY);
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (Math.abs(area) < 1e-9) return;
  const sgn = area > 0 ? 1 : -1;
  // небольшой допуск, чтобы не было щелей между соседними треугольниками
  const eps = -0.5 * Math.max(Math.abs(bx - ax) + Math.abs(by - ay), Math.abs(cx - bx) + Math.abs(cy - by), Math.abs(ax - cx) + Math.abs(ay - cy));
  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5;
    const row = y * W;
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5;
      const w0 = ((cx - bx) * (py - by) - (cy - by) * (px - bx)) * sgn;
      const w1 = ((ax - cx) * (py - cy) - (ay - cy) * (px - cx)) * sgn;
      const w2 = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) * sgn;
      if (w0 >= eps && w1 >= eps && w2 >= eps) buf[row + x] = col;
    }
  }
}
