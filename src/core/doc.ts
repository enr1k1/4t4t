import ACI from 'dxf-parser/dist/AutoCadColorIndex.js';
import { bboxUnion, bboxValid, emptyBBox, entityBBox } from './geom.ts';
import type { BBox, Entity, Layer, NewEntity } from './types.ts';
import type { Surface } from '../geo/tin.ts';

/** Цвет ACI → CSS. Белый (7) рисуем «контрастным» — подставляется при отрисовке. */
export function aciToCss(i: number): string {
  if (!i || i < 1 || i > 255) i = 7;
  const v = (ACI as number[])[i] ?? 0xffffff;
  return '#' + v.toString(16).padStart(6, '0');
}

/** Ближайший ACI для RGB (для импорта DWG с truecolor). */
export function rgbToAci(rgb: number): number {
  const r = (rgb >> 16) & 255;
  const g = (rgb >> 8) & 255;
  const b = rgb & 255;
  let best = 7;
  let bd = Infinity;
  for (let i = 1; i < 256; i++) {
    const v = (ACI as number[])[i];
    const d = (((v >> 16) & 255) - r) ** 2 + (((v >> 8) & 255) - g) ** 2 + ((v & 255) - b) ** 2;
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return best;
}

interface Change {
  added: Entity[];
  removed: Entity[];
  label: string;
}

export class Doc {
  name = 'Без имени';
  layers = new Map<string, Layer>();
  entities = new Map<number, Entity>();
  surfaces: Surface[] = [];
  currentLayer = '0';
  private nextId = 1;
  private undoStack: Change[] = [];
  private redoStack: Change[] = [];
  private bboxCache = new Map<number, BBox>();
  /** Счётчик изменений — для перерисовки/автосохранения. */
  version = 0;
  onChange: (() => void) | null = null;

  constructor() {
    this.ensureLayer('0', 7);
  }

  ensureLayer(name: string, color = 7): Layer {
    let l = this.layers.get(name);
    if (!l) {
      l = { name, color, visible: true, locked: false };
      this.layers.set(name, l);
    }
    return l;
  }

  layerOf(e: Entity): Layer {
    return this.layers.get(e.layer) ?? this.ensureLayer(e.layer);
  }

  colorOf(e: Entity): number {
    return e.color ?? this.layerOf(e).color;
  }

  isVisible(e: Entity): boolean {
    return this.layerOf(e).visible;
  }

  bbox(e: Entity): BBox {
    let b = this.bboxCache.get(e.id);
    if (!b) {
      b = entityBBox(e);
      this.bboxCache.set(e.id, b);
    }
    return b;
  }

  extents(onlyVisible = true): BBox {
    const b = emptyBBox();
    for (const e of this.entities.values()) {
      if (onlyVisible && !this.isVisible(e)) continue;
      const eb = this.bbox(e);
      if (bboxValid(eb)) bboxUnion(b, eb);
    }
    for (const s of this.surfaces) if (s.visible) bboxUnion(b, s.bbox);
    return b;
  }

  private stamp(e: NewEntity): Entity {
    const ent = { ...e, id: this.nextId++ } as Entity;
    this.ensureLayer(ent.layer);
    return ent;
  }

  private touch() {
    this.version++;
    this.onChange?.();
  }

  /** Прямое добавление без истории (импорт). */
  addRaw(list: NewEntity[]): Entity[] {
    const out = list.map((e) => this.stamp(e));
    for (const e of out) this.entities.set(e.id, e);
    this.touch();
    return out;
  }

  /** Изменение с записью в историю отмены. */
  apply(label: string, add: NewEntity[], remove: Entity[] = []): Entity[] {
    const added = add.map((e) => this.stamp(e));
    const change: Change = { added, removed: remove, label };
    this.doChange(change, false);
    this.undoStack.push(change);
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    return added;
  }

  add(label: string, ...ents: NewEntity[]): Entity[] {
    return this.apply(label, ents);
  }

  remove(label: string, ents: Entity[]) {
    this.apply(label, [], ents);
  }

  /** Замена объектов изменёнными копиями (id сохраняется). */
  replace(label: string, pairs: [Entity, Entity][]) {
    const change: Change = { added: pairs.map((p) => p[1]), removed: pairs.map((p) => p[0]), label };
    this.doChange(change, false);
    this.undoStack.push(change);
    this.redoStack = [];
  }

  private doChange(c: Change, reverse: boolean) {
    const add = reverse ? c.removed : c.added;
    const rem = reverse ? c.added : c.removed;
    for (const e of rem) {
      this.entities.delete(e.id);
      this.bboxCache.delete(e.id);
    }
    for (const e of add) {
      this.entities.set(e.id, e);
      this.bboxCache.delete(e.id);
      this.ensureLayer(e.layer);
    }
    this.touch();
  }

  undo(): string | null {
    const c = this.undoStack.pop();
    if (!c) return null;
    this.doChange(c, true);
    this.redoStack.push(c);
    return c.label;
  }

  redo(): string | null {
    const c = this.redoStack.pop();
    if (!c) return null;
    this.doChange(c, false);
    this.undoStack.push(c);
    return c.label;
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }

  clear() {
    this.layers.clear();
    this.entities.clear();
    this.surfaces = [];
    this.bboxCache.clear();
    this.undoStack = [];
    this.redoStack = [];
    this.nextId = 1;
    this.currentLayer = '0';
    this.ensureLayer('0', 7);
    this.touch();
  }

  addSurface(s: Surface) {
    this.surfaces.push(s);
    this.touch();
  }

  removeSurface(s: Surface) {
    this.surfaces = this.surfaces.filter((x) => x !== s);
    this.touch();
  }

  markDirty() {
    this.touch();
  }

  /** Удаляет слой вместе с объектами (без истории — только для пустых/служебных). */
  deleteLayer(name: string) {
    if (name === '0') return;
    const ents = [...this.entities.values()].filter((e) => e.layer === name);
    if (ents.length) this.remove(`Удаление слоя ${name}`, ents);
    this.layers.delete(name);
    if (this.currentLayer === name) this.currentLayer = '0';
    this.touch();
  }

  /** Поиск точки по имени (для ввода «#имя»). */
  findPointByName(name: string) {
    for (const e of this.entities.values()) if (e.type === 'point' && e.name === name) return e;
    return null;
  }

  nextPointName(): string {
    let max = 0;
    for (const e of this.entities.values()) {
      if (e.type === 'point' && e.name && /^\d+$/.test(e.name)) max = Math.max(max, parseInt(e.name, 10));
    }
    return String(max + 1);
  }
}
