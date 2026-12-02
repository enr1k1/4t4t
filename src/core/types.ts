/**
 * Базовые типы модели чертежа.
 *
 * Внутренние координаты чертежа — как в AutoCAD: x = восток (геодезический Y),
 * y = север (геодезический X), z = высота. Перевод в геодезическое
 * представление (X — север, Y — восток) делается только при отображении/вводе.
 */

export interface Pt {
  x: number;
  y: number;
  z?: number;
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface EntityBase {
  id: number;
  layer: string;
  /** Цвет ACI (1..255). undefined — «по слою». */
  color?: number;
}

export interface LineEntity extends EntityBase {
  type: 'line';
  a: Pt;
  b: Pt;
}

export interface PolylineEntity extends EntityBase {
  type: 'polyline';
  pts: Pt[];
  /** bulge для каждого сегмента (tan(угол/4)), как в DXF. */
  bulges?: number[];
  closed: boolean;
}

export interface CircleEntity extends EntityBase {
  type: 'circle';
  c: Pt;
  r: number;
}

export interface ArcEntity extends EntityBase {
  type: 'arc';
  c: Pt;
  r: number;
  /** Углы в радианах, против часовой от оси x (как в DXF). */
  a0: number;
  a1: number;
}

export interface PointEntity extends EntityBase {
  type: 'point';
  p: Pt;
  name?: string;
  code?: string;
}

export interface TextEntity extends EntityBase {
  type: 'text';
  p: Pt;
  text: string;
  h: number;
  /** Поворот в радианах. */
  rot: number;
  align?: 'left' | 'center' | 'right';
  valign?: 'baseline' | 'bottom' | 'middle' | 'top';
}

export type Entity =
  | LineEntity
  | PolylineEntity
  | CircleEntity
  | ArcEntity
  | PointEntity
  | TextEntity;

export type EntityType = Entity['type'];

/** Распределённое по типам «без id» — для создания новых объектов. */
export type NewEntity = Entity extends infer E ? (E extends Entity ? Omit<E, 'id'> & { id?: number } : never) : never;

export interface Layer {
  name: string;
  color: number;
  visible: boolean;
  locked: boolean;
}

export const TYPE_NAMES: Record<EntityType, string> = {
  line: 'Отрезок',
  polyline: 'Полилиния',
  circle: 'Окружность',
  arc: 'Дуга',
  point: 'Точка',
  text: 'Текст',
};
