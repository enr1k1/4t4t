/** Поверхности: построение TIN, горизонтали, объёмы, профиль, менеджер поверхностей. */
import type { App } from '../app.ts';
import { entityPath, pathLength } from '../core/geom.ts';
import type { Entity, NewEntity, Pt } from '../core/types.ts';
import { Surface, tinFromPoints } from '../geo/tin.ts';
import { saveFile } from '../files.ts';
import { checkbox, dialog, field, h, input, num, numInput, resultTable, select, toast } from '../ui/dom.ts';
import { Tool } from './tool.ts';

const surfSelect = (app: App, extra: [string, string][] = []) =>
  select<string>([...extra, ...app.doc.surfaces.map((s, i) => [String(i), s.name] as [string, string])], extra[0]?.[0] ?? '0');

function needSurface(app: App): boolean {
  if (!app.doc.surfaces.length) {
    toast('Нет поверхностей: постройте TIN по точкам или импортируйте OBJ/3DFACE');
    return false;
  }
  return true;
}

// ------------------------------------------------------------------ TIN

export function buildTinDialog(app: App) {
  const layers = [...app.doc.layers.keys()];
  const src = select<string>([['*', 'Все слои'], ...layers.map((l) => [l, l] as [string, string])], '*');
  const usePts = checkbox('Точки (POINT)', true);
  const useLines = checkbox('Вершины 3D-линий/полилиний (структурные линии)', true);
  const useTxt = checkbox('Отметки из текстов-чисел (оцифровка старых планов)', false);
  const maxEdge = numInput(0);
  const name = input(`Поверхность ${app.doc.surfaces.length + 1}`);
  dialog('Построить поверхность (TIN)', [
    field('Имя', name),
    field('Источник', src),
    usePts,
    useLines,
    useTxt,
    field('Макс. длина ребра, м', maxEdge, '0 — без ограничения (выпуклая оболочка). Убирает «перемычки» по краям.'),
  ], [
    { label: 'Отмена' },
    {
      label: 'Построить',
      primary: true,
      onClick: () => {
        const chk = (c: HTMLElement) => (c.querySelector('input') as HTMLInputElement).checked;
        const pts: Pt[] = [];
        for (const e of app.doc.entities.values()) {
          if (src.value !== '*' && e.layer !== src.value) continue;
          if (!app.doc.isVisible(e)) continue;
          if (e.type === 'point' && chk(usePts) && e.p.z !== undefined) pts.push(e.p);
          if (chk(useLines)) {
            if (e.type === 'line' && e.a.z !== undefined && e.b.z !== undefined) pts.push(e.a, e.b);
            if (e.type === 'polyline') for (const p of e.pts) if (p.z !== undefined && p.z !== 0) pts.push(p);
          }
          if (e.type === 'text' && chk(useTxt)) {
            const v = Number(e.text.trim().replace(',', '.'));
            if (Number.isFinite(v) && /^-?\d+[.,]\d+$/.test(e.text.trim())) pts.push({ x: e.p.x, y: e.p.y, z: v });
          }
        }
        const s = tinFromPoints(name.value || 'TIN', pts, num(maxEdge) || 0);
        if (!s) {
          toast(`Недостаточно точек с высотой (найдено ${pts.length})`);
          return false;
        }
        app.doc.addSurface(s);
        toast(`Поверхность: ${s.vertCount} точек, ${s.triCount} треугольников`);
      },
    },
  ]);
}

// ------------------------------------------------------------------ Горизонтали

export function contoursDialog(app: App) {
  if (!needSurface(app)) return;
  const sf = surfSelect(app);
  const step = numInput(0.5);
  const major = numInput(5);
  const labels = checkbox('Подписывать утолщённые', true);
  dialog('Горизонтали', [field('Поверхность', sf), field('Шаг сечения, м', step), field('Утолщённые через, м', major), labels], [
    { label: 'Отмена' },
    {
      label: 'Построить',
      primary: true,
      onClick: () => {
        const s = app.doc.surfaces[+sf.value];
        const st = num(step), mj = num(major);
        if (!(st > 0)) return false;
        if ((s.zmax - s.zmin) / st > 2000) {
          toast('Слишком мелкий шаг');
          return false;
        }
        const lines = s.contours(st);
        const ents: NewEntity[] = [];
        const isMajor = (z: number) => mj > 0 && Math.abs(z / mj - Math.round(z / mj)) < 1e-6;
        app.doc.ensureLayer('Горизонтали', 34);
        app.doc.ensureLayer('Горизонтали утолщ', 30);
        const hgt = app.settings.textHeight * 0.8;
        const withLbl = (labels.querySelector('input') as HTMLInputElement).checked;
        for (const c of lines) {
          const maj = isMajor(c.z);
          const L = maj ? 'Горизонтали утолщ' : 'Горизонтали';
          ents.push({ type: 'polyline', layer: L, pts: c.pts, closed: c.closed });
          if (maj && withLbl && pathLength(c.pts) > hgt * 10) {
            // подпись в середине линии вдоль направления
            const k = Math.floor(c.pts.length / 2);
            const a = c.pts[Math.max(0, k - 1)], b = c.pts[Math.min(c.pts.length - 1, k + 1)];
            let rot = Math.atan2(b.y - a.y, b.x - a.x);
            if (rot > Math.PI / 2) rot -= Math.PI;
            if (rot < -Math.PI / 2) rot += Math.PI;
            ents.push({ type: 'text', layer: L, p: c.pts[k], text: c.z.toFixed(st < 1 ? 1 : 0), h: hgt, rot, align: 'center', valign: 'middle' });
          }
        }
        app.doc.apply('Горизонтали', ents);
        toast(`Построено линий: ${lines.length}`);
      },
    },
  ]);
}

// ------------------------------------------------------------------ Объёмы

export class VolumeTool extends Tool {
  title = 'Объём';
  wantsPoints = false;
  picksEntities = true;
  boundary: Entity | null = null;
  prompt() {
    return 'Выберите замкнутый контур (полилинию) или «Готово» — по всей поверхности';
  }
  onEntity(e: Entity | null) {
    if (!e) return;
    if (e.type !== 'polyline' || e.pts.length < 3) {
      toast('Нужна полилиния-контур');
      return;
    }
    this.boundary = e;
    this.app.selection = new Set([e.id]);
    this.app.view.invalidate();
    this.finish();
  }
  finish() {
    const b = this.boundary;
    this.app.setTool(null);
    volumeDialog(this.app, b);
  }
}

function insidePoly(pts: Pt[], x: number, y: number) {
  let ins = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) ins = !ins;
  }
  return ins;
}

export function volumeDialog(app: App, boundary: Entity | null) {
  if (!needSurface(app)) return;
  const sf = surfSelect(app);
  const mode = select<'plane' | 'surface' | 'contour'>(
    [
      ['plane', 'До плоскости с отметкой H'],
      ['surface', 'Между двумя поверхностями'],
      ['contour', 'Основание по контуру (склад/навал)'],
    ],
    boundary ? 'contour' : 'plane',
  );
  const H = numInput(app.doc.surfaces[0]?.zmin.toFixed(2) ?? 0);
  const base = surfSelect(app);
  const stepIn = numInput(0.5);
  const out = h('div');
  const show = () => {
    for (const [el, m] of [[fH, 'plane'], [fBase, 'surface']] as const) el.style.display = mode.value === m ? '' : 'none';
  };
  const fH = field('Отметка плоскости H, м', H);
  const fBase = field('Базовая (нижняя/исходная) поверхность', base);
  mode.addEventListener('change', show);
  const calc = () => {
    const s = app.doc.surfaces[+sf.value];
    const step = num(stepIn) || 0.5;
    const bpts = boundary ? entityPath(boundary, Math.PI / 90) : null;
    let res: { cut: number; fill: number; area: number };
    const t0 = performance.now();
    if (mode.value === 'plane' && !bpts) {
      const r = s.volumeToPlane(num(H));
      res = { cut: r.cut, fill: r.fill, area: r.areaCut + r.areaFill };
    } else {
      // метод сеток по ячейкам step×step
      let baseFn: (x: number, y: number) => number | null;
      if (mode.value === 'plane') {
        const z = num(H);
        baseFn = () => z;
      } else if (mode.value === 'surface') {
        const bs = app.doc.surfaces[+base.value];
        if (bs === s) {
          toast('Выберите разные поверхности');
          return;
        }
        baseFn = (x, y) => bs.heightAt(x, y);
      } else {
        if (!bpts) {
          toast('Для режима «по контуру» выберите полилинию');
          return;
        }
        // основание — TIN по вершинам контура с отметками с поверхности
        const bp = bpts.map((p) => ({ x: p.x, y: p.y, z: s.heightAt(p.x, p.y) ?? p.z ?? undefined })).filter((p) => p.z !== undefined) as Pt[];
        const bs = tinFromPoints('основание', bp);
        if (!bs) {
          toast('Контур вне поверхности');
          return;
        }
        baseFn = (x, y) => bs.heightAt(x, y);
      }
      const bb = bpts ? bpts.reduce((b, p) => ({ minX: Math.min(b.minX, p.x), minY: Math.min(b.minY, p.y), maxX: Math.max(b.maxX, p.x), maxY: Math.max(b.maxY, p.y) }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }) : s.bbox;
      const cells = ((bb.maxX - bb.minX) / step) * ((bb.maxY - bb.minY) / step);
      if (cells > 4e6) {
        toast('Слишком мелкий шаг сетки для такой площади');
        return;
      }
      let cut = 0, fill = 0, n = 0;
      const a = step * step;
      for (let y = bb.minY + step / 2; y < bb.maxY; y += step)
        for (let x = bb.minX + step / 2; x < bb.maxX; x += step) {
          if (bpts && !insidePoly(bpts, x, y)) continue;
          const z1 = s.heightAt(x, y);
          if (z1 === null) continue;
          const z0 = baseFn(x, y);
          if (z0 === null) continue;
          const d = z1 - z0;
          if (d > 0) cut += d * a;
          else fill -= d * a;
          n++;
        }
      res = { cut, fill, area: n * a };
    }
    const dt = ((performance.now() - t0) / 1000).toFixed(1);
    out.innerHTML = '';
    out.append(
      resultTable([
        ['Выше базы (выемка/навал)', `${res.cut.toFixed(2)} м³`],
        ['Ниже базы (насыпь/недостача)', `${res.fill.toFixed(2)} м³`],
        ['Баланс', `${(res.cut - res.fill).toFixed(2)} м³`],
        ['Площадь расчёта', `${res.area.toFixed(1)} м²`],
        ['Время', `${dt} с`],
      ]),
    );
  };
  dialog(
    'Подсчёт объёмов',
    [
      boundary ? h('p', { class: 'muted' }, 'Расчёт внутри выбранного контура') : h('p', { class: 'muted' }, 'По всей поверхности. Для расчёта по контуру — «Объём по контуру».'),
      field('Поверхность (текущая/верхняя)', sf),
      field('Способ', mode),
      fH,
      fBase,
      field('Шаг сетки, м', stepIn, 'Для плоскости без контура считается точно по призмам'),
      h('button', { class: 'btn primary', onclick: calc }, 'Вычислить'),
      out,
    ],
    [{ label: 'Закрыть' }],
    { onClose: () => app.clearSelection() },
  );
  show();
}

// ------------------------------------------------------------------ Профиль

export class ProfileTool extends Tool {
  title = 'Профиль по линии';
  picksEntities = true;
  prompt() {
    return 'Выберите ось профиля (отрезок или полилинию)';
  }
  onEntity(e: Entity | null) {
    if (!e || (e.type !== 'line' && e.type !== 'polyline')) return;
    this.app.setTool(null);
    profileDialog(this.app, entityPath(e, Math.PI / 90));
  }
}

export function profileDialog(app: App, path: Pt[]) {
  if (!needSurface(app)) return;
  const L = pathLength(path);
  const step = Math.max(0.1, +(L / 400).toPrecision(2));
  const series = app.doc.surfaces.filter((s) => s.visible).map((s) => ({ s, data: s.profile(path, step) }));
  if (!series.length) return toast('Нет видимых поверхностей');
  const zs = series.flatMap((x) => x.data.map((d) => d.z).filter((z): z is number => z !== null));
  if (!zs.length) return toast('Линия не пересекает поверхности');
  const zmin = Math.min(...zs), zmax = Math.max(...zs);
  const W = 800, Ht = 300, pad = 40;
  const sx = (s: number) => pad + (s / L) * (W - pad * 1.5);
  const sy = (z: number) => Ht - pad - ((z - zmin) / (zmax - zmin || 1)) * (Ht - pad * 1.6);
  const colors = ['#e33', '#3a3', '#36f', '#c80', '#a3a'];
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${Ht}`);
  svg.setAttribute('class', 'profile-svg');
  const el = (tag: string, attrs: Record<string, string | number>, text?: string) => {
    const e = document.createElementNS(svgNS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    if (text) e.textContent = text;
    svg.appendChild(e);
    return e;
  };
  // сетка
  const zStep = niceStep((zmax - zmin) / 5);
  for (let z = Math.ceil(zmin / zStep) * zStep; z <= zmax; z += zStep) {
    el('line', { x1: pad, x2: W - pad / 2, y1: sy(z), y2: sy(z), stroke: '#8884' });
    el('text', { x: 2, y: sy(z) + 4, 'font-size': 11, fill: 'currentColor' }, z.toFixed(zStep < 1 ? 1 : 0));
  }
  const sStep = niceStep(L / 8);
  for (let s = 0; s <= L; s += sStep) {
    el('line', { y1: pad / 2, y2: Ht - pad, x1: sx(s), x2: sx(s), stroke: '#8884' });
    el('text', { x: sx(s), y: Ht - pad + 14, 'font-size': 11, 'text-anchor': 'middle', fill: 'currentColor' }, s.toFixed(0));
  }
  series.forEach(({ s, data }, i) => {
    let d = '';
    let pen = false;
    for (const p of data) {
      if (p.z === null) {
        pen = false;
        continue;
      }
      d += `${pen ? 'L' : 'M'}${sx(p.s).toFixed(1)},${sy(p.z).toFixed(1)}`;
      pen = true;
    }
    el('path', { d, fill: 'none', stroke: colors[i % colors.length], 'stroke-width': 2 });
    el('text', { x: W - pad, y: 14 + i * 14, 'font-size': 12, 'text-anchor': 'end', fill: colors[i % colors.length] }, s.name);
  });
  const csv = ['Расстояние;' + series.map((x) => x.s.name).join(';')]
    .concat(series[0].data.map((d, k) => [d.s.toFixed(2), ...series.map((x) => x.data[k]?.z?.toFixed(3) ?? '')].join(';')))
    .join('\r\n');
  dialog(
    'Продольный профиль',
    [h('div', { class: 'profile-box' }, svg), h('p', { class: 'muted' }, `Длина ${L.toFixed(2)} м, отметки ${zmin.toFixed(2)}…${zmax.toFixed(2)} м, шаг ${step} м`)],
    [
      { label: 'CSV', onClick: () => void saveFile('profile.csv', '﻿' + csv, 'text/csv') },
      { label: 'В чертёж', onClick: () => void profileToDrawing(app, series, L, zmin, zmax) },
      { label: 'Закрыть', primary: true },
    ],
    { wide: true },
  );
}

function niceStep(x: number) {
  const p = 10 ** Math.floor(Math.log10(Math.max(x, 1e-9)));
  return [1, 2, 5, 10].map((k) => k * p).find((v) => v >= x) ?? p * 10;
}

/** Вставка профиля в чертёж правее экстентов (масштаб вертикальный ×10). */
function profileToDrawing(app: App, series: { s: Surface; data: { s: number; z: number | null }[] }[], L: number, zmin: number, zmax: number) {
  const ext = app.doc.extents(false);
  const ox = (Number.isFinite(ext.maxX) ? ext.maxX : 0) + L * 0.1;
  const oy = Number.isFinite(ext.minY) ? ext.minY : 0;
  const k = 10;
  const zb = Math.floor(zmin);
  const ents: NewEntity[] = [];
  const Lr = 'Профиль';
  app.doc.ensureLayer(Lr, 4);
  const hgt = Math.max(L / 150, 0.2);
  ents.push({ type: 'polyline', layer: Lr, pts: [{ x: ox, y: oy + (zmax - zb) * k + hgt * 3 }, { x: ox, y: oy }, { x: ox + L, y: oy }], closed: false });
  ents.push({ type: 'text', layer: Lr, p: { x: ox, y: oy - hgt * 2 }, text: `УГ ${zb.toFixed(2)} м, верт. масштаб ×${k}`, h: hgt, rot: 0 });
  const aci = [1, 3, 5, 30, 6];
  series.forEach(({ data }, i) => {
    let cur: Pt[] = [];
    const flush = () => {
      if (cur.length > 1) ents.push({ type: 'polyline', layer: Lr, color: aci[i % aci.length], pts: cur, closed: false });
      cur = [];
    };
    for (const d of data) {
      if (d.z === null) flush();
      else cur.push({ x: ox + d.s, y: oy + (d.z - zb) * k });
    }
    flush();
  });
  const st = niceStep(L / 10);
  for (let s = 0; s <= L + 1e-9; s += st) {
    const z = series[0].data.reduce((b, d) => (Math.abs(d.s - s) < Math.abs(b.s - s) ? d : b)).z;
    ents.push({ type: 'line', layer: Lr, a: { x: ox + s, y: oy }, b: { x: ox + s, y: oy - hgt } });
    ents.push({ type: 'text', layer: Lr, p: { x: ox + s, y: oy + hgt * 0.4 }, text: `${s.toFixed(0)}${z !== null ? '  ' + z.toFixed(2) : ''}`, h: hgt * 0.8, rot: Math.PI / 2 });
  }
  app.doc.apply('Профиль в чертёж', ents);
  app.zoomExtents();
}

// ------------------------------------------------------------------ Менеджер поверхностей

export function surfacesDialog(app: App) {
  const list = h('div', { class: 'surf-list' });
  const render = () => {
    list.innerHTML = '';
    if (!app.doc.surfaces.length) list.append(h('p', { class: 'muted' }, 'Поверхностей нет. Постройте TIN по точкам или откройте OBJ / DXF с 3DFACE.'));
    for (const s of app.doc.surfaces) {
      const a = s.areas();
      const st = select<'shaded' | 'wire' | 'outline'>([['shaded', 'Рельеф'], ['wire', 'Каркас'], ['outline', 'Контур']], s.style, (v) => {
        s.style = v;
        app.doc.markDirty();
      });
      list.append(
        h(
          'div',
          { class: 'surf-item' },
          h('div', { class: 'surf-head' },
            checkbox('', s.visible, (v) => {
              s.visible = v;
              app.doc.markDirty();
            }),
            h('b', {}, s.name),
            st,
            h('button', {
              class: 'icon-btn',
              title: 'Переименовать',
              onclick: () => {
                const n = prompt('Имя поверхности', s.name);
                if (n) {
                  s.name = n;
                  render();
                }
              },
            }, '✎'),
            h('button', {
              class: 'icon-btn',
              title: 'Удалить',
              onclick: () => {
                if (confirm(`Удалить поверхность «${s.name}»?`)) {
                  app.doc.removeSurface(s);
                  render();
                }
              },
            }, '🗑'),
          ),
          h('small', { class: 'muted' }, `${s.vertCount} точек, ${s.triCount} треуг.; H ${s.zmin.toFixed(2)}…${s.zmax.toFixed(2)} м; S план ${a.plan.toFixed(1)} м², S пов. ${a.surf.toFixed(1)} м²`),
          h('div', { class: 'row2' },
            h('button', { class: 'btn small', onclick: () => (app.view.fit(s.bbox), app.redraw()) }, 'Показать'),
            h('button', {
              class: 'btn small',
              onclick: () => {
                const rows = ['X;Y;H'];
                for (let i = 0; i < s.vertCount; i++) rows.push(`${s.ys[i].toFixed(3)};${s.xs[i].toFixed(3)};${s.zs[i].toFixed(3)}`);
                saveFile(`${s.name}.csv`, rows.join('\r\n'), 'text/csv');
              },
            }, 'Точки CSV'),
            h('button', {
              class: 'btn small',
              onclick: () => {
                const L = s.name.slice(0, 30);
                app.doc.ensureLayer(L, 3);
                const ents: NewEntity[] = [];
                for (const [i, j] of s.boundaryEdges()) ents.push({ type: 'line', layer: L, a: { x: s.xs[i], y: s.ys[i], z: s.zs[i] }, b: { x: s.xs[j], y: s.ys[j], z: s.zs[j] } });
                app.doc.apply('Граница поверхности', ents);
                toast(`Граница: ${ents.length} сегментов`);
              },
            }, 'Граница → линии'),
          ),
        ),
      );
    }
  };
  render();
  dialog('Поверхности', list, [
    { label: 'Построить TIN', onClick: () => void buildTinDialog(app) },
    { label: 'Закрыть', primary: true },
  ]);
}
