/**
 * Открытие и сохранение файлов: DXF, DWG, CSV/TXT, OBJ, проект (.geocad.json).
 * В Android-приложении файлы сохраняются в «Документы/GeoCAD» и предлагается «Поделиться».
 */
import { Capacitor } from '@capacitor/core';
import type { App } from './app.ts';
import type { Doc } from './core/doc.ts';
import type { Entity, Layer } from './core/types.ts';
import { Surface } from './geo/tin.ts';
import type { EntitySink } from './io/importer.ts';
import { checkbox, dialog, field, h, input, num, numInput, select, toast } from './ui/dom.ts';
import { guessFormat, parseObj, parsePoints, pointsToCsv, splitLine, type Col } from './io/points.ts';

function toBase64(bytes: Uint8Array): string {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode(...bytes.subarray(i, i + CH));
  return btoa(s);
}

export async function saveFile(name: string, data: string | Uint8Array, mime = 'application/octet-stream') {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  if (Capacitor.isNativePlatform()) {
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    const b64 = toBase64(bytes);
    let uri: string | null = null;
    try {
      const r = await Filesystem.writeFile({ path: `GeoCAD/${name}`, data: b64, directory: Directory.Documents, recursive: true });
      uri = r.uri;
      toast(`Сохранено: Документы/GeoCAD/${name}`, 4000);
    } catch {
      const r = await Filesystem.writeFile({ path: name, data: b64, directory: Directory.Cache, recursive: true });
      uri = r.uri;
    }
    try {
      const { Share } = await import('@capacitor/share');
      await Share.share({ title: name, files: [uri!], dialogTitle: 'Отправить файл' });
    } catch {
      /* пользователь закрыл окно «Поделиться» */
    }
    return;
  }
  const blob = new Blob([bytes as BlobPart], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

export function pickFile(accept: string): Promise<File | null> {
  return new Promise((res) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    // iOS не знает типов .dxf/.dwg/.obj и делает такие файлы неактивными — фильтр не задаём
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (!ios) inp.accept = accept;
    inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.addEventListener('change', () => {
      res(inp.files?.[0] ?? null);
      inp.remove();
    });
    inp.addEventListener('cancel', () => {
      res(null);
      inp.remove();
    });
    inp.click();
  });
}

const ext = (n: string) => n.toLowerCase().split('.').pop() ?? '';

/** Универсальное «Открыть». */
export async function openAny(app: App) {
  const f = await pickFile('.dxf,.dwg,.csv,.txt,.xyz,.obj,.json,.geocad,text/plain,application/octet-stream,*/*');
  if (f) await openFile(app, f);
}

export async function openFile(app: App, f: File) {
  const e = ext(f.name);
  try {
    if (e === 'dxf' || e === 'dwg') await openCad(app, f);
    else if (e === 'csv' || e === 'txt' || e === 'xyz') await importPointsDialog(app, await readText(f), f.name);
    else if (e === 'obj') await importObjDialog(app, f);
    else if (e === 'json' || e === 'geocad') {
      loadProject(app, JSON.parse(await f.text()));
      app.zoomExtents();
    } else toast('Неизвестный формат: ' + f.name);
  } catch (err: any) {
    console.error(err);
    dialog('Ошибка открытия', h('p', {}, err?.message ?? String(err)));
  }
}

async function readText(f: File): Promise<string> {
  const buf = new Uint8Array(await f.arrayBuffer());
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1251').decode(buf);
  }
}

function askMode(app: App, name: string): Promise<'new' | 'merge' | null> {
  if (!app.doc.entities.size && !app.doc.surfaces.length) return Promise.resolve('new');
  return new Promise((res) => {
    let v: 'new' | 'merge' | null = null;
    dialog(`Открыть ${name}`, h('p', {}, 'В текущем чертеже есть объекты.'), [
      { label: 'Отмена' },
      { label: 'Добавить в текущий', onClick: () => void (v = 'merge') },
      { label: 'Новый чертёж', primary: true, onClick: () => void (v = 'new') },
    ], { onClose: () => res(v) });
  });
}

async function openCad(app: App, f: File) {
  const mode = await askMode(app, f.name);
  if (!mode) return;
  const busy = showBusy(`Чтение ${f.name}…`);
  let sink: EntitySink;
  try {
    const buf = await f.arrayBuffer();
    if (ext(f.name) === 'dwg') {
      const { readDwg } = await import('./io/dwg-read.ts');
      sink = await readDwg(buf);
    } else {
      const { readDxf, decodeDxfBytes } = await import('./io/dxf-read.ts');
      sink = readDxf(decodeDxfBytes(new Uint8Array(buf)));
    }
  } finally {
    busy();
  }
  if (mode === 'new') {
    app.doc.clear();
    app.setTitle(f.name.replace(/\.(dxf|dwg)$/i, ''));
  }
  applySink(app.doc, sink, f.name);
  const skipped = [...sink.skipped].map(([k, v]) => `${k}: ${v}`).join(', ');
  toast(`Загружено объектов: ${sink.out.length}${sink.faces.length ? `, граней: ${sink.faces.length / 9}` : ''}${skipped ? `. Пропущено: ${skipped}` : ''}`, 5000);
  app.zoomExtents();
}

export function applySink(doc: Doc, sink: EntitySink, name: string) {
  for (const l of sink.layers.values()) {
    const ex = doc.layers.get(l.name);
    if (!ex) doc.layers.set(l.name, { ...l });
  }
  doc.addRaw(sink.out);
  if (sink.faces.length) {
    const map = new Map<string, number>();
    const xs: number[] = [], ys: number[] = [], zs: number[] = [];
    const tris: number[] = [];
    const F = sink.faces;
    for (let i = 0; i < F.length; i += 3) {
      const key = `${F[i].toFixed(4)}_${F[i + 1].toFixed(4)}_${F[i + 2].toFixed(4)}`;
      let k = map.get(key);
      if (k === undefined) {
        k = xs.length;
        map.set(key, k);
        xs.push(F[i]);
        ys.push(F[i + 1]);
        zs.push(F[i + 2]);
      }
      tris.push(k);
    }
    doc.addSurface(new Surface(`${name} (3DFACE)`, Float64Array.from(xs), Float64Array.from(ys), Float64Array.from(zs), Uint32Array.from(tris)));
  }
}

function showBusy(text: string) {
  const el = h('div', { class: 'busy' }, h('div', { class: 'spinner' }), h('span', {}, text));
  document.body.appendChild(el);
  return () => el.remove();
}

// ------------------------------------------------------------------ точки

export async function importPointsDialog(app: App, text: string, fname: string) {
  const f = guessFormat(text);
  const delim = select<string>([[',', 'Запятая'], [';', 'Точка с запятой'], ['\t', 'Табуляция'], [' ', 'Пробелы']], f.delimiter);
  const header = checkbox('Первая строка — заголовок', f.header);
  const comma = checkbox('Десятичная запятая', f.decimalComma);
  const layer = input(fname.replace(/\.\w+$/, '').slice(0, 40) || 'Точки');
  const colsBox = h('div', { class: 'cols' });
  const preview = h('div', { class: 'table-wrap' });
  let cols: Col[] = [...f.columns];
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const colNames: [Col, string][] = [['name', 'Имя'], ['X', 'X (север)'], ['Y', 'Y (восток)'], ['Z', 'H'], ['code', 'Код'], ['skip', '—']];
  const render = () => {
    const d = delim.value;
    const n = Math.max(...lines.slice(0, 10).map((l) => splitLine(l, d).length));
    while (cols.length < n) cols.push('skip');
    cols = cols.slice(0, n);
    colsBox.innerHTML = '';
    cols.forEach((c, i) => colsBox.append(select<Col>(colNames, c, (v) => ((cols[i] = v), render()))));
    preview.innerHTML = '';
    preview.append(h('table', { class: 'grid' }, lines.slice(0, 6).map((l) => h('tr', {}, splitLine(l, d).map((v) => h('td', {}, v))))));
  };
  delim.addEventListener('change', render);
  render();
  dialog(`Импорт координат: ${fname}`, [
    h('p', { class: 'muted' }, 'X — север, Y — восток (как в каталогах координат). Строк: ' + lines.length),
    field('Разделитель', delim),
    header,
    comma,
    h('div', { class: 'field-label' }, 'Столбцы'),
    colsBox,
    preview,
    field('Слой', layer),
  ], [
    { label: 'Отмена' },
    {
      label: 'Импорт',
      primary: true,
      onClick: () => {
        const r = parsePoints(text, {
          delimiter: delim.value,
          columns: cols,
          header: (header.querySelector('input') as HTMLInputElement).checked,
          decimalComma: (comma.querySelector('input') as HTMLInputElement).checked,
        });
        if (!r.points.length) {
          toast('Не найдено ни одной точки — проверьте столбцы');
          return false;
        }
        const L = layer.value || 'Точки';
        app.doc.ensureLayer(L, 2);
        app.doc.apply(`Импорт точек (${r.points.length})`, r.points.map((p) => ({ type: 'point' as const, layer: L, p: p.p, name: p.name, code: p.code })));
        toast(`Импортировано точек: ${r.points.length}${r.errors ? `, пропущено строк: ${r.errors}` : ''}`);
        app.zoomExtents();
      },
    },
  ], { wide: true });
}

// ------------------------------------------------------------------ OBJ

async function importObjDialog(app: App, f: File) {
  const swap = checkbox('Ось Y вверх (поменять Y и Z)', false);
  const dx = numInput(0), dy = numInput(0), dz = numInput(0);
  const name = input(f.name.replace(/\.obj$/i, ''));
  dialog(`Импорт модели ${f.name}`, [
    h('p', { class: 'muted' }, `Размер ${(f.size / 1048576).toFixed(1)} МБ. Сетка будет добавлена как поверхность (для объёмов, горизонталей, профилей).`),
    field('Имя поверхности', name),
    swap,
    h('div', { class: 'field-label' }, 'Сдвиг координат (если модель экспортирована со смещением)'),
    h('div', { class: 'row3' }, field('X (восток)', dx), field('Y (север)', dy), field('Z', dz)),
  ], [
    { label: 'Отмена' },
    {
      label: 'Импорт',
      primary: true,
      onClick: async () => {
        const busy = showBusy('Чтение модели…');
        try {
          const o = parseObj(await f.text(), (swap.querySelector('input') as HTMLInputElement).checked);
          const ox = num(dx) || 0, oy = num(dy) || 0, oz = num(dz) || 0;
          if (ox || oy || oz)
            for (let i = 0; i < o.xs.length; i++) {
              o.xs[i] += ox;
              o.ys[i] += oy;
              o.zs[i] += oz;
            }
          if (!o.tris.length) throw new Error('В файле нет граней');
          const s = new Surface(name.value || f.name, o.xs, o.ys, o.zs, o.tris);
          app.doc.addSurface(s);
          toast(`Модель: ${s.vertCount} вершин, ${s.triCount} треугольников, H ${s.zmin.toFixed(2)}…${s.zmax.toFixed(2)}`, 5000);
          app.zoomExtents();
        } catch (e: any) {
          toast('Ошибка: ' + (e?.message ?? e));
        } finally {
          busy();
        }
      },
    },
  ]);
}

// ------------------------------------------------------------------ проект

export function projectJSON(app: App, typed = false) {
  const d = app.doc;
  return {
    format: 'geocad-project',
    version: 1,
    name: d.name,
    currentLayer: d.currentLayer,
    layers: [...d.layers.values()],
    entities: [...d.entities.values()].map(({ id, ...e }) => e),
    surfaces: d.surfaces.map((s) => s.toJSON(typed)),
    view: { cx: app.view.cx, cy: app.view.cy, scale: app.view.scale },
  };
}

export function loadProject(app: App, p: any) {
  if (p?.format !== 'geocad-project') throw new Error('Это не файл проекта GeoCAD');
  const d = app.doc;
  d.clear();
  d.layers.clear();
  for (const l of p.layers as Layer[]) d.layers.set(l.name, l);
  d.ensureLayer('0');
  d.addRaw(p.entities as Omit<Entity, 'id'>[] as any);
  for (const s of p.surfaces ?? []) d.surfaces.push(Surface.fromJSON(s));
  d.currentLayer = d.layers.has(p.currentLayer) ? p.currentLayer : '0';
  app.setTitle(p.name || 'Проект');
  if (p.view) {
    app.view.cx = p.view.cx;
    app.view.cy = p.view.cy;
    app.view.scale = p.view.scale;
  }
  d.markDirty();
}

export async function exportDxf(app: App) {
  const surf = checkbox('Поверхности как 3DFACE', false);
  const lbl = checkbox('Подписи имён точек', true);
  const name = input(app.doc.name || 'drawing');
  dialog('Сохранить DXF', [field('Имя файла', name), lbl, surf, h('p', { class: 'muted' }, 'Формат DXF R12 (ANSI_1251) — открывается в AutoCAD, nanoCAD, BricsCAD, Credo, QGIS.')], [
    { label: 'Отмена' },
    {
      label: 'Сохранить',
      primary: true,
      onClick: async () => {
        const { writeDxf } = await import('./io/dxf-write.ts');
        const bytes = writeDxf(app.doc, {
          surfaces: (surf.querySelector('input') as HTMLInputElement).checked,
          pointLabels: (lbl.querySelector('input') as HTMLInputElement).checked,
          textHeight: app.settings.textHeight,
        });
        await saveFile(`${name.value || 'drawing'}.dxf`, bytes, 'application/dxf');
      },
    },
  ]);
}

export async function exportPoints(app: App) {
  const sel = app.selected().filter((e) => e.type === 'point');
  const pts = (sel.length ? sel : [...app.doc.entities.values()].filter((e) => e.type === 'point' && app.doc.isVisible(e))) as any[];
  if (!pts.length) return toast('Нет точек');
  await saveFile(`${app.doc.name || 'points'}_points.csv`, '﻿' + pointsToCsv(pts, ';', app.settings.decimals), 'text/csv');
}

/** KML для Google Earth / карт (нужна система координат). */
export async function exportKml(app: App) {
  if (!app.crs.active) return toast('Задайте систему координат');
  const esc = (s: string) => s.replace(/[<&>]/g, (c) => ({ '<': '&lt;', '&': '&amp;', '>': '&gt;' })[c]!);
  const ll = (x: number, y: number) => {
    const r = app.crs.unproject(x, y, app.gps.fix?.lon ?? 37);
    return r ? `${r.lon.toFixed(8)},${r.lat.toFixed(8)},0` : null;
  };
  const parts: string[] = [];
  for (const e of app.doc.entities.values()) {
    if (!app.doc.isVisible(e)) continue;
    if (e.type === 'point') {
      const c = ll(e.p.x, e.p.y);
      if (c) parts.push(`<Placemark><name>${esc(e.name ?? '')}</name><Point><coordinates>${c}</coordinates></Point></Placemark>`);
    } else if (e.type === 'line' || e.type === 'polyline') {
      const pts = e.type === 'line' ? [e.a, e.b] : e.closed ? [...e.pts, e.pts[0]] : e.pts;
      const cs = pts.map((p) => ll(p.x, p.y)).filter(Boolean).join(' ');
      parts.push(`<Placemark><name>${esc(e.layer)}</name><LineString><coordinates>${cs}</coordinates></LineString></Placemark>`);
    }
  }
  const kml = `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${esc(app.doc.name)}</name>${parts.join('\n')}</Document></kml>`;
  await saveFile(`${app.doc.name || 'drawing'}.kml`, kml, 'application/vnd.google-earth.kml+xml');
}
