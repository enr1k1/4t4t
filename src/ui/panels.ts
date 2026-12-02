/** Панели: слои, свойства выделенного, настройки, система координат. */
import type { App } from '../app.ts';
import { aciToCss } from '../core/doc.ts';
import { entityArea, entityLength } from '../core/geom.ts';
import { DEFAULT_SETTINGS } from '../core/settings.ts';
import { TYPE_NAMES, type Entity, type Pt } from '../core/types.ts';
import { CRS_NAMES, gkZoneFromLon, helmertInfo, projString, type CrsKind } from '../geo/crs.ts';
import { checkbox, dialog, field, h, input, num, numInput, resultTable, select, toast } from './dom.ts';

const ACI_QUICK = [1, 2, 3, 4, 5, 6, 7, 8, 9, 30, 34, 40, 84, 130, 150, 200, 210, 250, 252, 254];

function colorPicker(value: number, onPick: (c: number) => void): HTMLElement {
  const box = h('div', { class: 'aci-pick' });
  for (const c of ACI_QUICK)
    box.append(
      h('button', {
        class: 'aci' + (c === value ? ' sel' : ''),
        style: { background: aciToCss(c) },
        title: String(c),
        onclick: () => {
          box.querySelectorAll('.aci').forEach((b) => b.classList.remove('sel'));
          (box.querySelector(`[title="${c}"]`) as HTMLElement).classList.add('sel');
          onPick(c);
        },
      }),
    );
  return box;
}

// ------------------------------------------------------------------ Слои

export function layersDialog(app: App) {
  const list = h('div', { class: 'layer-list' });
  const doc = app.doc;
  const render = () => {
    list.innerHTML = '';
    const counts = new Map<string, number>();
    for (const e of doc.entities.values()) counts.set(e.layer, (counts.get(e.layer) ?? 0) + 1);
    const names = [...doc.layers.keys()].sort((a, b) => (a === '0' ? -1 : b === '0' ? 1 : a.localeCompare(b, 'ru')));
    for (const name of names) {
      const l = doc.layers.get(name)!;
      const row = h(
        'div',
        { class: 'layer-row' + (doc.currentLayer === name ? ' current' : '') },
        h('button', {
          class: 'icon-btn eye' + (l.visible ? '' : ' off'),
          title: 'Видимость',
          onclick: () => {
            l.visible = !l.visible;
            doc.markDirty();
            render();
          },
        }, l.visible ? '👁' : '◌'),
        h('button', {
          class: 'swatch',
          style: { background: aciToCss(l.color) },
          title: 'Цвет',
          onclick: () => {
            const d = dialog(`Цвет слоя «${name}»`, colorPicker(l.color, (c) => {
              l.color = c;
              doc.markDirty();
              render();
              d.close();
            }), []);
          },
        }),
        h('span', {
          class: 'layer-name',
          onclick: () => {
            doc.currentLayer = name;
            render();
            toast(`Текущий слой: ${name}`);
          },
        }, name, h('small', {}, ` ${counts.get(name) ?? 0}`)),
        h('button', {
          class: 'icon-btn' + (l.locked ? ' on' : ''),
          title: 'Блокировка',
          onclick: () => {
            l.locked = !l.locked;
            render();
          },
        }, l.locked ? '🔒' : '🔓'),
        name !== '0'
          ? h('button', {
              class: 'icon-btn',
              title: 'Удалить слой с объектами',
              onclick: () => {
                const n = counts.get(name) ?? 0;
                if (!n || confirm(`Удалить слой «${name}» и ${n} объект(ов)?`)) {
                  doc.deleteLayer(name);
                  render();
                }
              },
            }, '🗑')
          : h('span', { class: 'icon-btn' }),
      );
      list.append(row);
    }
  };
  render();
  const newName = input('', { placeholder: 'Новый слой' });
  dialog('Слои', [
    list,
    h('div', { class: 'row2' }, newName, h('button', {
      class: 'btn',
      onclick: () => {
        const n = newName.value.trim();
        if (!n) return;
        doc.ensureLayer(n, 7);
        doc.currentLayer = n;
        newName.value = '';
        render();
      },
    }, '+ Добавить')),
    h('div', { class: 'row2' },
      h('button', { class: 'btn small', onclick: () => { for (const l of doc.layers.values()) l.visible = true; doc.markDirty(); render(); } }, 'Показать все'),
      h('button', { class: 'btn small', onclick: () => { for (const l of doc.layers.values()) l.visible = l.name === doc.currentLayer; doc.markDirty(); render(); } }, 'Только текущий'),
    ),
  ], [{ label: 'Закрыть', primary: true }]);
}

// ------------------------------------------------------------------ Свойства

export function renderSelectionBar(app: App) {
  const bar = document.getElementById('selbar')!;
  const sel = app.selected();
  bar.innerHTML = '';
  bar.classList.toggle('show', sel.length > 0 && !app.tool);
  if (!sel.length || app.tool) return;
  let info = sel.length === 1 ? TYPE_NAMES[sel[0].type] : `Выбрано: ${sel.length}`;
  if (sel.length === 1) {
    const e = sel[0];
    const L = entityLength(e);
    if (L) info += ` · L=${L.toFixed(2)} м`;
    const A = entityArea(e);
    if (A !== null) info += ` · S=${A.toFixed(2)} м²`;
    if (e.type === 'point') info += ` ${e.name ?? ''}`;
  }
  bar.append(
    h('span', { class: 'sel-info' }, info),
    h('button', { class: 'btn small', onclick: () => propertiesDialog(app, sel) }, 'Свойства'),
    h('button', { class: 'btn small', onclick: () => app.runCommand?.('move') }, 'Перенести'),
    h('button', { class: 'btn small', onclick: () => app.runCommand?.('copy') }, 'Копия'),
    h('button', {
      class: 'btn small danger',
      onclick: () => {
        app.doc.remove('Удаление', sel);
        app.clearSelection();
      },
    }, 'Удалить'),
    h('button', { class: 'icon-btn', onclick: () => app.clearSelection() }, '✕'),
  );
}

export function propertiesDialog(app: App, sel: Entity[]) {
  const doc = app.doc;
  const layerSel = select<string>([['', '— не менять —'], ...[...doc.layers.keys()].map((l) => [l, l] as [string, string])], '');
  let newColor: number | null | undefined;
  const body: HTMLElement[] = [];
  if (sel.length === 1) {
    const e = sel[0];
    const rows: [string, string][] = [['Тип', TYPE_NAMES[e.type]], ['Слой', e.layer], ['Цвет', e.color === undefined ? 'по слою' : String(e.color)]];
    const L = entityLength(e);
    if (L) rows.push(['Длина', `${L.toFixed(3)} м`]);
    const A = entityArea(e);
    if (A !== null) rows.push(['Площадь', `${A.toFixed(3)} м² (${(A / 1e4).toFixed(4)} га)`]);
    if (e.type === 'circle' || e.type === 'arc') rows.push(['Радиус', e.r.toFixed(3)], ...app.ptRows(e.c, 'Центр '));
    if (e.type === 'line') rows.push(...app.ptRows(e.a, 'Нач. '), ...app.ptRows(e.b, 'Кон. '));
    body.push(resultTable(rows));
    // редактирование
    if (e.type === 'point') {
      const nm = input(e.name ?? '');
      const cd = input(e.code ?? '');
      const [X, Y, Z] = xyzInputs(app, e.p);
      body.push(h('div', { class: 'row2' }, field('Имя', nm), field('Код', cd)), h('div', { class: 'row3' }, X.f, Y.f, Z.f));
      editors.push(() => ({ ...e, name: nm.value || undefined, code: cd.value || undefined, p: readXYZ(app, X.i, Y.i, Z.i, e.p) }));
    } else if (e.type === 'text') {
      const t = h('textarea', { rows: 2 }, e.text) as HTMLTextAreaElement;
      const hh = numInput(e.h);
      body.push(field('Текст', t), field('Высота', hh));
      editors.push(() => ({ ...e, text: t.value, h: num(hh) || e.h }));
    } else if (e.type === 'polyline' && e.pts.length <= 200) {
      const tbl = h('div', { class: 'table-wrap' });
      const inputs = e.pts.map((p) => xyzInputs(app, p));
      tbl.append(
        h('table', { class: 'grid' },
          h('tr', {}, h('th', {}, '№'), h('th', {}, 'X'), h('th', {}, 'Y'), h('th', {}, 'H')),
          inputs.map((r, i) => h('tr', {}, h('td', {}, String(i + 1)), h('td', {}, r[0].i), h('td', {}, r[1].i), h('td', {}, r[2].i))),
        ),
      );
      const closed = checkbox('Замкнута', e.closed);
      body.push(h('div', { class: 'field-label' }, 'Вершины'), tbl, closed);
      editors.push(() => ({ ...e, pts: inputs.map((r, i) => readXYZ(app, r[0].i, r[1].i, r[2].i, e.pts[i])), closed: (closed.querySelector('input') as HTMLInputElement).checked }));
    } else if (e.type === 'circle') {
      const r = numInput(e.r);
      body.push(field('Радиус', r));
      editors.push(() => ({ ...e, r: num(r) || e.r }));
    }
  } else {
    const counts = new Map<string, number>();
    for (const e of sel) counts.set(TYPE_NAMES[e.type], (counts.get(TYPE_NAMES[e.type]) ?? 0) + 1);
    body.push(resultTable([...counts].map(([k, v]) => [k, String(v)])));
  }
  body.push(field('Перенести в слой', layerSel));
  body.push(h('div', { class: 'field-label' }, 'Цвет'), colorPicker(-1, (c) => (newColor = c)), h('button', { class: 'btn small', onclick: () => ((newColor = null), toast('Цвет: по слою')) }, 'По слою'));
  dialog(sel.length === 1 ? 'Свойства' : `Свойства (${sel.length})`, body, [
    { label: 'Отмена' },
    {
      label: 'Применить',
      primary: true,
      onClick: () => {
        const pairs: [Entity, Entity][] = sel.map((e, i) => {
          let ne: Entity = sel.length === 1 && editors[i] ? (editors[i]() as Entity) : { ...e };
          if (layerSel.value) ne = { ...ne, layer: layerSel.value };
          if (newColor !== undefined) ne = { ...ne, color: newColor ?? undefined };
          return [e, ne];
        });
        doc.replace('Свойства', pairs);
        app.clearSelection();
      },
    },
  ], { wide: sel.length === 1 && sel[0].type === 'polyline', onClose: () => (editors.length = 0) });
}

const editors: (() => Entity)[] = [];

function xyzInputs(app: App, p: Pt) {
  const g = app.settings.geodeticXY;
  const d = app.settings.decimals;
  const mk = (label: string, v: number | undefined) => {
    const i = numInput(v !== undefined ? v.toFixed(d) : '');
    return { i, f: field(label, i) };
  };
  return [mk('X', g ? p.y : p.x), mk('Y', g ? p.x : p.y), mk('H', p.z)] as const;
}

/** Чтение координат из полей; неизменённые поля сохраняют исходные (неокруглённые) значения. */
function readXYZ(app: App, X: HTMLInputElement, Y: HTMLInputElement, Z: HTMLInputElement, orig?: Pt): Pt {
  const g = app.settings.geodeticXY;
  const keep = (inp: HTMLInputElement, v: number | undefined) => (v !== undefined && inp.value === inp.defaultValue ? v : inp.value.trim() ? num(inp) : undefined);
  const a = keep(X, orig ? (g ? orig.y : orig.x) : undefined) ?? 0;
  const b = keep(Y, orig ? (g ? orig.x : orig.y) : undefined) ?? 0;
  const p: Pt = g ? { x: b, y: a } : { x: a, y: b };
  const z = keep(Z, orig?.z);
  if (z !== undefined) p.z = z;
  return p;
}

// ------------------------------------------------------------------ Настройки

export function settingsDialog(app: App) {
  const s = app.settings;
  const dec = numInput(s.decimals);
  const sec = select<string>([['0', 'целые секунды'], ['1', '0.1″']], String(s.angleSecDigits));
  const th = numInput(s.textHeight);
  const avg = numInput(s.gpsAverage);
  const minAcc = numInput(s.gpsMinAccuracy);
  const gl = input(s.gpsLayer);
  const chk = (label: string, key: keyof typeof s) => checkbox(label, !!s[key], (v) => ((s as any)[key] = v));
  const snaps = Object.entries({ end: 'Конточка', mid: 'Середина', center: 'Центр', node: 'Узел/точка', intersection: 'Пересечение', nearest: 'Ближайшая' }).map(([k, l]) =>
    checkbox(l, (s.snaps as any)[k], (v) => ((s.snaps as any)[k] = v)),
  );
  dialog('Настройки', [
    h('h4', {}, 'Отображение'),
    chk('Геодезические оси: X — север, Y — восток', 'geodeticXY'),
    chk('Светлая тема (для работы на солнце)', 'lightTheme'),
    chk('Прицел в центре экрана (точный ввод пальцем)', 'crosshair'),
    chk('Имена точек', 'showPointNames'),
    chk('Отметки точек', 'showPointHeights'),
    h('div', { class: 'row2' }, field('Знаков после запятой', dec), field('Точность углов', sec)),
    field('Высота текста подписей, м', th),
    h('h4', {}, 'Объектные привязки'),
    h('div', { class: 'checks' }, snaps),
    h('h4', {}, 'GPS'),
    h('div', { class: 'row2' }, field('Усреднение, с', avg), field('Отбраковка хуже, м', minAcc)),
    field('Слой для GPS-точек', gl),
    h('button', { class: 'btn', onclick: () => crsDialog(app) }, '🌐 Система координат…'),
  ], [
    { label: 'Сброс', onClick: () => { Object.assign(s, structuredClone({ ...DEFAULT_SETTINGS, crs: s.crs })); app.saveSettings(); app.applyTheme(); } },
    {
      label: 'Сохранить',
      primary: true,
      onClick: () => {
        s.decimals = Math.max(0, Math.min(6, Math.round(num(dec)) || 0));
        s.angleSecDigits = +sec.value;
        s.textHeight = num(th) || 1;
        s.gpsAverage = num(avg) || 0;
        s.gpsMinAccuracy = num(minAcc) || 30;
        s.gpsLayer = gl.value || 'GPS';
        app.saveSettings();
        app.applyTheme();
        app.updateToolPanel();
        app.updateStatus();
      },
    },
  ]);
}

export function crsDialog(app: App) {
  const c = structuredClone(app.crs.settings);
  const kind = select<CrsKind>(Object.entries(CRS_NAMES) as [CrsKind, string][], c.kind);
  const zone = numInput(c.zone, { placeholder: '0 — авто' });
  const prefix = checkbox('Номер зоны в Y (7 413 000)', c.zonePrefix);
  const north = checkbox('Северное полушарие', c.north);
  const m = c.msk;
  const mDatum = select<'sk42' | 'wgs84' | 'gsk2011'>([['sk42', 'на основе СК-42/СК-63 (Красовский)'], ['gsk2011', 'на основе ГСК-2011'], ['wgs84', 'на основе WGS-84']], m.datum);
  const lon0 = numInput(m.lon0), lat0 = numInput(m.lat0), k = numInput(m.k), x0 = numInput(m.x0), y0 = numInput(m.y0);
  const custom = h('textarea', { rows: 3, placeholder: '+proj=tmerc +lat_0=0 +lon_0=38.48333 +k=1 +x_0=2250000 +y_0=-5714743.504 +ellps=krass +towgs84=… +units=m' }, c.custom) as HTMLTextAreaElement;
  const geoid = numInput(c.geoidOffset);
  const preview = h('pre', { class: 'proj' });
  const gk = h('div', {}, field('Зона (0 — авто по GPS)', zone), prefix);
  const utm = h('div', {}, north);
  const msk = h('div', {},
    h('p', { class: 'muted' }, 'Параметры МСК субъекта РФ (поперечная проекция Меркатора). Ключи МСК выдаёт Росреестр/заказчик; при их отсутствии используйте локализацию по пунктам.'),
    field('Основа', mDatum),
    h('div', { class: 'row2' }, field('Центр. меридиан lon₀, °', lon0), field('lat₀, °', lat0)),
    h('div', { class: 'row3' }, field('Масштаб k', k), field('Смещение по Y (x_0)', x0), field('Смещение по X (y_0)', y0)),
  );
  const cust = h('div', {}, field('Строка proj4', custom, 'Можно взять с epsg.io или spatialreference.org'));
  const read = () => {
    c.kind = kind.value as CrsKind;
    c.zone = Math.round(num(zone)) || 0;
    c.zonePrefix = (prefix.querySelector('input') as HTMLInputElement).checked;
    c.north = (north.querySelector('input') as HTMLInputElement).checked;
    c.msk = { datum: mDatum.value as 'sk42' | 'wgs84' | 'gsk2011', lon0: num(lon0), lat0: num(lat0) || 0, k: num(k) || 1, x0: num(x0) || 0, y0: num(y0) || 0 };
    c.custom = custom.value;
    c.geoidOffset = num(geoid) || 0;
  };
  const upd = () => {
    read();
    gk.style.display = ['sk42', 'sk95', 'gsk2011'].includes(c.kind) ? '' : 'none';
    utm.style.display = c.kind === 'utm' ? '' : 'none';
    msk.style.display = c.kind === 'msk' ? '' : 'none';
    cust.style.display = c.kind === 'custom' ? '' : 'none';
    const lon = app.gps.fix?.lon ?? 37;
    preview.textContent = projString(c, lon) ?? '—';
    if (['sk42', 'sk95', 'gsk2011'].includes(c.kind) && !c.zone) preview.textContent += `\n(авто: зона ${gkZoneFromLon(lon)} по ${app.gps.fix ? 'GPS' : 'умолчанию, долгота 37°'})`;
  };
  for (const el of [kind, zone, mDatum, lon0, lat0, k, x0, y0, custom, prefix, north]) el.addEventListener('change', upd);
  const cal = c.calibration;
  dialog('Система координат', [
    field('Система', kind),
    gk,
    utm,
    msk,
    cust,
    field('Поправка высоты (N геоида), м', geoid, 'GPS даёт эллипсоидальную высоту. Нормальная H = h − N (по России N ≈ 0…+30 м; уточните по пункту с известной отметкой или через локализацию).'),
    h('div', { class: 'field-label' }, 'proj4'),
    preview,
    cal ? h('p', {}, `Локализация активна: масштаб ${helmertInfo(cal).scale.toFixed(7)}, поворот ${app.fmtAng(helmertInfo(cal).rot)}`) : null,
  ], [
    { label: 'Отмена' },
    {
      label: 'Применить',
      primary: true,
      onClick: () => {
        read();
        const kindChanged = c.kind !== app.crs.settings.kind;
        if (kindChanged && c.calibration) {
          c.calibration = null;
          toast('Локализация сброшена (сменилась система)');
        }
        app.crs.settings = c;
        app.crs = new (app.crs.constructor as any)(c);
        app.saveSettings();
        app.gps.reproject();
        app.updateStatus();
      },
    },
  ]);
  upd();
}
