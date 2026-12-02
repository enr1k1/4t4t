import './style.css';
import { App } from './app.ts';
import { exportDxf, exportKml, exportPoints, loadProject, openAny, openFile, pickFile, projectJSON, saveFile, importPointsDialog } from './files.ts';
import { idbGet, idbPut } from './storage.ts';
import { Arc3Tool, CircleTool, LineTool, MeasureTool, PointTool, PolylineTool, RectTool, TextTool } from './tools/draw.ts';
import { AlignTool, explode, MoveTool, OffsetTool, reverse, RotateTool } from './tools/edit.ts';
import {
  AreaTool,
  convertDialog,
  coordCatalog,
  coordGridDialog,
  DirectTool,
  IdPointTool,
  IntersectionTool,
  InverseTool,
  LabelCoordsTool,
  LabelHeightTool,
  picketLine,
  StationTool,
  traverseDialog,
} from './tools/geo.ts';
import { calibrationDialog, recordGpsPoint, StakeoutTool, TrackRecorder } from './tools/gpstools.ts';
import { buildTinDialog, contoursDialog, ProfileTool, surfacesDialog, VolumeTool } from './tools/surface.ts';
import { Tool } from './tools/tool.ts';
import type { Entity } from './core/types.ts';
import { confirmDialog, dialog, field, h, numInput, num, sheet, toast } from './ui/dom.ts';
import { crsDialog, layersDialog, renderSelectionBar, settingsDialog } from './ui/panels.ts';

const app = new App();
const track = new TrackRecorder(app);
(window as any).geocad = app; // для отладки

/** Инструмент «выбрать объект → действие». */
class PickEntityTool extends Tool {
  title: string;
  picksEntities = true;
  wantsPoints = false;
  private hint: string;
  private fn: (e: Entity) => void;
  constructor(title: string, hint: string, fn: (e: Entity) => void) {
    super(app);
    this.title = title;
    this.hint = hint;
    this.fn = fn;
  }
  prompt() {
    return this.hint;
  }
  onEntity(e: Entity | null) {
    if (!e) return;
    this.app.setTool(null);
    this.fn(e);
  }
}

// ------------------------------------------------------------------ команды

type Cmd = { label: string; icon: string; run: () => void; hint?: string };

const C: Record<string, Cmd> = {
  // черчение
  line: { label: 'Отрезок', icon: '╱', run: () => app.setTool(new LineTool(app)) },
  pline: { label: 'Полилиния', icon: '⌇', run: () => app.setTool(new PolylineTool(app)) },
  point: { label: 'Точка', icon: '✛', run: () => app.setTool(new PointTool(app)) },
  circle: { label: 'Окружность', icon: '◯', run: () => app.setTool(new CircleTool(app)) },
  arc: { label: 'Дуга', icon: '◜', run: () => app.setTool(new Arc3Tool(app)) },
  rect: { label: 'Прямоуг.', icon: '▭', run: () => app.setTool(new RectTool(app)) },
  text: { label: 'Текст', icon: 'T', run: () => app.setTool(new TextTool(app)) },
  measure: { label: 'Измерить', icon: '📏', run: () => app.setTool(new MeasureTool(app)) },
  // правка
  move: { label: 'Перенести', icon: '✥', run: () => app.setTool(new MoveTool(app)) },
  copy: { label: 'Копия', icon: '⧉', run: () => app.setTool(new MoveTool(app, true)) },
  rotate: { label: 'Повернуть', icon: '⟳', run: () => app.setTool(new RotateTool(app)) },
  align: { label: 'Выровнять', icon: '⇄', run: () => app.setTool(new AlignTool(app)), hint: 'по 2 парам точек' },
  offset: { label: 'Подобие', icon: '∥', run: () => app.setTool(new OffsetTool(app)) },
  explode: {
    label: 'Расчленить',
    icon: '✂',
    run: () => {
      const sel = app.selected();
      if (sel.length) {
        toast(`Расчленено: ${explode(app, sel)}`);
        app.clearSelection();
      } else app.setTool(new PickEntityTool('Расчленить', 'Выберите полилинию', (e) => explode(app, [e])));
    },
  },
  reverse: {
    label: 'Развернуть',
    icon: '⇆',
    run: () => app.setTool(new PickEntityTool('Обратить направление', 'Выберите линию', (e) => (reverse(app, [e]), toast('Направление изменено')))),
  },
  del: {
    label: 'Удалить',
    icon: '🗑',
    run: () => {
      const sel = app.selected();
      if (sel.length) {
        app.doc.remove('Удаление', sel);
        app.clearSelection();
      } else app.setTool(new PickEntityTool('Удалить', 'Выберите объект', (e) => app.doc.remove('Удаление', [e])));
    },
  },
  selLayer: {
    label: 'Выбр. слой',
    icon: '▦',
    run: () =>
      app.setTool(
        new PickEntityTool('Выбрать всё на слое', 'Выберите объект-образец', (e) => {
          for (const x of app.doc.entities.values()) if (x.layer === e.layer) app.selection.add(x.id);
          app.onSelectionChange?.();
          app.view.invalidate();
          app.redraw();
        }),
      ),
  },
  // гео
  id: { label: 'Координаты', icon: '⌖', run: () => app.setTool(new IdPointTool(app)) },
  inverse: { label: 'ОГЗ', icon: '↗', run: () => app.setTool(new InverseTool(app)), hint: 'обратная задача' },
  direct: { label: 'ПГЗ', icon: '➚', run: () => app.setTool(new DirectTool(app)), hint: 'прямая задача' },
  area: { label: 'Площадь', icon: '▱', run: () => app.setTool(new AreaTool(app)) },
  catalog: {
    label: 'Ведомость',
    icon: '☰',
    run: () => app.setTool(new PickEntityTool('Ведомость координат', 'Выберите полилинию/контур', (e) => coordCatalog(app, e))),
  },
  labelXY: { label: 'Подпись X,Y', icon: '⌗', run: () => app.setTool(new LabelCoordsTool(app)) },
  labelH: { label: 'Отметка', icon: '▾', run: () => app.setTool(new LabelHeightTool(app)) },
  station: { label: 'Пикетаж', icon: '⊢', run: () => app.setTool(new StationTool(app)), hint: 'пикет и смещение' },
  pickets: {
    label: 'Разбить ПК',
    icon: '┼',
    run: () => {
      const step = numInput(20);
      dialog('Разбивка пикетажа', field('Шаг, м', step), [
        { label: 'Отмена' },
        {
          label: 'Выбрать ось',
          primary: true,
          onClick: () => {
            const s = num(step);
            app.setTool(new PickEntityTool('Разбивка пикетажа', 'Выберите ось', (e) => picketLine(app, e, s > 0 ? s : 20)));
          },
        },
      ]);
    },
  },
  isLin: { label: 'Лин. засечка', icon: '⋀', run: () => app.setTool(new IntersectionTool(app, 'linear')) },
  isAng: { label: 'Угл. засечка', icon: '∠', run: () => app.setTool(new IntersectionTool(app, 'angular')) },
  isRes: { label: 'Обр. засечка', icon: '⟁', run: () => app.setTool(new IntersectionTool(app, 'resection')) },
  traverse: { label: 'Теод. ход', icon: '⟿', run: () => traverseDialog(app) },
  grid: { label: 'Сетка', icon: '#', run: () => coordGridDialog(app), hint: 'координатные кресты' },
  convert: { label: 'Пересчёт', icon: '🌐', run: () => convertDialog(app), hint: 'WGS-84 ↔ проекция' },
  // поверхности
  tin: { label: 'Построить TIN', icon: '◭', run: () => buildTinDialog(app) },
  surfaces: { label: 'Поверхности', icon: '⛰', run: () => surfacesDialog(app) },
  contours: { label: 'Горизонтали', icon: '〰', run: () => contoursDialog(app) },
  volume: { label: 'Объём', icon: '⬙', run: () => app.setTool(new VolumeTool(app)), hint: 'выемка/насыпь, склады' },
  profile: { label: 'Профиль', icon: '⩘', run: () => app.setTool(new ProfileTool(app)) },
  // GPS
  gps: { label: 'GPS вкл/выкл', icon: '📡', run: () => toggleGps() },
  gpsPoint: { label: 'Записать точку', icon: '📍', run: () => recordGpsPoint(app) },
  track: {
    label: 'Трек',
    icon: '〽',
    run: () => {
      if (track.active) {
        track.stop(true);
        updateTrackBtn();
        return;
      }
      const st = numInput(2);
      dialog('Запись трека', field('Минимальный шаг, м', st), [
        { label: 'Отмена' },
        { label: 'Начать', primary: true, onClick: () => void track.start(num(st) || 1).then(updateTrackBtn) },
      ]);
    },
  },
  stakeout: { label: 'Вынос', icon: '🎯', run: () => app.setTool(new StakeoutTool(app)), hint: 'вынос в натуру' },
  follow: {
    label: 'Ко мне',
    icon: '◎',
    run: () => {
      const p = app.gps.fix?.p;
      if (!p) return toast('Нет координат GPS');
      app.followGps = true;
      app.view.centerOn(p);
      if (app.view.scale < 1) app.view.scale = 5;
      app.redraw();
    },
  },
  calib: { label: 'Калибровка', icon: '⚖', run: () => calibrationDialog(app), hint: 'локализация по пунктам' },
  crs: { label: 'Система коорд.', icon: '🌐', run: () => crsDialog(app) },
};

app.runCommand = (id: string) => C[id]?.run();

const GROUPS: { id: string; label: string; cmds: string[] }[] = [
  { id: 'draw', label: 'Черчение', cmds: ['line', 'pline', 'point', 'circle', 'arc', 'rect', 'text', 'measure'] },
  { id: 'edit', label: 'Правка', cmds: ['move', 'copy', 'rotate', 'offset', 'align', 'explode', 'reverse', 'selLayer', 'del'] },
  { id: 'geo', label: 'Гео', cmds: ['id', 'inverse', 'direct', 'area', 'catalog', 'labelXY', 'labelH', 'station', 'pickets', 'isLin', 'isAng', 'isRes', 'traverse', 'grid', 'convert'] },
  { id: 'surf', label: 'Рельеф', cmds: ['tin', 'surfaces', 'contours', 'volume', 'profile'] },
  { id: 'gps', label: 'GPS', cmds: ['gps', 'gpsPoint', 'stakeout', 'track', 'follow', 'calib', 'crs'] },
];

// ------------------------------------------------------------------ панель инструментов

const tabs = document.getElementById('tabs')!;
const ribbon = document.getElementById('ribbon')!;
let activeGroup = localStorage.getItem('geocad.group') ?? 'draw';

function renderToolbar() {
  tabs.innerHTML = '';
  ribbon.innerHTML = '';
  for (const g of GROUPS)
    tabs.append(
      h('button', {
        class: 'tab' + (g.id === activeGroup ? ' active' : ''),
        onclick: () => {
          activeGroup = g.id;
          localStorage.setItem('geocad.group', g.id);
          renderToolbar();
        },
      }, g.label),
    );
  const g = GROUPS.find((x) => x.id === activeGroup)!;
  for (const id of g.cmds) {
    const c = C[id];
    ribbon.append(h('button', { class: 'rb', id: `cmd-${id}`, title: c.hint ?? c.label, onclick: () => c.run() }, h('span', { class: 'rb-i' }, c.icon), h('span', { class: 'rb-l' }, c.label)));
  }
  updateTrackBtn();
}

function updateTrackBtn() {
  const b = document.getElementById('cmd-track');
  if (b) b.classList.toggle('on', track.active);
  const g = document.getElementById('cmd-gps');
  if (g) g.classList.toggle('on', app.gps.watching);
}

async function toggleGps() {
  if (app.gps.watching) {
    await app.gps.stop();
    app.followGps = false;
  } else {
    try {
      await app.gps.start();
      app.followGps = true;
      toast('GPS включён');
    } catch (e: any) {
      toast(e?.message ?? 'GPS недоступен', 4000);
    }
  }
  updateTrackBtn();
  app.onGps();
}

// ------------------------------------------------------------------ главное меню

function mainMenu() {
  sheet('GeoCAD Mobile', [
    { icon: '📄', label: 'Новый чертёж', onClick: newDrawing },
    { icon: '📂', label: 'Открыть…', hint: 'DXF, DWG, CSV/TXT, OBJ, проект', onClick: () => void openAny(app) },
    { icon: '📥', label: 'Импорт координат…', hint: 'CSV/TXT: имя, X, Y, H, код', onClick: () => void pickFile('.csv,.txt,.xyz,text/plain').then(async (f) => f && importPointsDialog(app, await f.text(), f.name)) },
    { icon: '💾', label: 'Сохранить DXF…', onClick: () => void exportDxf(app) },
    { icon: '📤', label: 'Экспорт точек CSV', onClick: () => void exportPoints(app) },
    { icon: '🗺', label: 'Экспорт KML (Google Earth)', onClick: () => void exportKml(app) },
    { icon: '🗂', label: 'Сохранить проект', hint: 'со всеми поверхностями (.geocad.json)', onClick: () => void saveFile(`${app.doc.name || 'project'}.geocad.json`, JSON.stringify(projectJSON(app)), 'application/json') },
    { icon: '▦', label: 'Слои', onClick: () => layersDialog(app) },
    { icon: '⚙', label: 'Настройки', onClick: () => settingsDialog(app) },
    { icon: 'ℹ', label: 'Справка', onClick: helpDialog },
  ]);
}

async function newDrawing() {
  if (app.doc.entities.size && !(await confirmDialog('Новый чертёж', 'Текущий чертёж будет закрыт. Продолжить?'))) return;
  app.doc.clear();
  app.setTitle('Без имени');
  app.view.scale = 1;
  app.zoomExtents();
}

function helpDialog() {
  dialog(
    'Справка',
    h('div', { class: 'help' }, [
      h('h4', {}, 'Управление'),
      h('p', {}, 'Один палец — сдвиг, два пальца — масштаб. Касание — указать точку (с привязкой) или выбрать объект. Долгое нажатие — «Готово». Кнопка ✚ берёт точку в прицеле по центру экрана — так удобнее точно попадать пальцем.'),
      h('h4', {}, 'Ввод координат'),
      h('p', {}, 'В поле ввода: «X Y [H]» — абсолютные (X — север, Y — восток), «@dX dY» — приращения, «@100<45 30 00» — расстояние и дирекционный угол от последней точки, «#12» — точка с именем 12. Число — длина в направлении курсора.'),
      h('h4', {}, 'Углы'),
      h('p', {}, '«45 30 15», «45°30′15″», «45.5» (десятичные градусы), «45.3015d» (Г.ММСС), «50g» (гоны).'),
      h('h4', {}, 'Системы координат'),
      h('p', {}, 'СК-42, СК-95, ГСК-2011 (зоны Гаусса–Крюгера), UTM, МСК по параметрам или строка proj4. Для работы в местной системе без ключей — «Калибровка» по 2+ пунктам. Точность GPS телефона — 2–10 м; для сантиметров подключите RTK-приёмник через приложение-мост с Mock Location — GeoCAD получит его координаты автоматически.'),
      h('h4', {}, 'Файлы'),
      h('p', {}, 'Открытие: DXF (все версии ASCII), DWG (R13–2018+, через LibreDWG), CSV/TXT, OBJ (Metashape, Pix4D). Сохранение: DXF R12 (кириллица ANSI_1251), CSV, KML, проект. Чертёж автоматически сохраняется в памяти устройства.'),
    ]),
  );
}

// ------------------------------------------------------------------ события UI

document.getElementById('btn-menu')!.addEventListener('click', mainMenu);
document.getElementById('btn-undo')!.addEventListener('click', () => app.undo());
document.getElementById('btn-redo')!.addEventListener('click', () => app.redo());
document.getElementById('btn-layers')!.addEventListener('click', () => layersDialog(app));
document.getElementById('btn-extents')!.addEventListener('click', () => app.zoomExtents());
document.getElementById('btn-gps')!.addEventListener('click', () => void toggleGps());
app.onSelectionChange = () => renderSelectionBar(app);
const origUpdate = app.updateToolPanel.bind(app);
app.updateToolPanel = () => {
  origUpdate();
  renderSelectionBar(app);
};

// перетаскивание файла (на компьютере)
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (f) void openFile(app, f);
});

// ------------------------------------------------------------------ автосохранение

let saveTimer = 0;
const prevOnChange = app.doc.onChange;
app.doc.onChange = () => {
  prevOnChange?.();
  if (!app.settings.autosave) return;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    idbPut('current', projectJSON(app, true)).catch((e) => console.warn('autosave', e));
  }, 1500);
};
window.addEventListener('pagehide', () => void idbPut('current', projectJSON(app, true)).catch(() => {}));

async function boot() {
  renderToolbar();
  try {
    const p = await idbGet<any>('current');
    if (p?.entities?.length || p?.surfaces?.length) {
      loadProject(app, p);
      toast('Восстановлен последний чертёж');
    } else app.setTitle('Без имени');
  } catch {
    app.setTitle('Без имени');
  }
  app.view.resize();
  if (!app.doc.entities.size && !app.doc.surfaces.length) {
    app.view.scale = 1;
    app.view.cx = 0;
    app.view.cy = 0;
  }
  app.updateUndo();
  app.redraw();
}

void boot();

// Service worker (PWA, офлайн) — только в браузере по HTTPS
if ('serviceWorker' in navigator && location.protocol === 'https:' && !(window as any).Capacitor?.isNativePlatform?.()) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
