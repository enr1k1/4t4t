import type { Doc } from './doc.ts';
import { bboxIntersects, closestOnEntity, dist, entitySegments, keyPoints, segIntersect } from './geom.ts';
import type { SnapModes } from './settings.ts';
import type { Entity, Pt } from './types.ts';

export type SnapKind = 'end' | 'mid' | 'center' | 'node' | 'intersection' | 'nearest' | 'gps';

export interface SnapResult {
  pt: Pt;
  kind: SnapKind;
  entity?: Entity;
}

export const SNAP_NAMES: Record<SnapKind, string> = {
  end: 'Конточка',
  mid: 'Середина',
  center: 'Центр',
  node: 'Узел',
  intersection: 'Пересечение',
  nearest: 'Ближайшая',
  gps: 'GPS',
};

const PRIORITY: Record<SnapKind, number> = { node: 0, end: 0, gps: 0, center: 1, mid: 1, intersection: 1, nearest: 3 };

/**
 * Поиск привязки около точки p (мировые координаты) в радиусе tol (мировые единицы).
 * Высоту для «ближайшей» интерполируем по сегменту.
 */
export function findSnap(doc: Doc, p: Pt, tol: number, modes: SnapModes): SnapResult | null {
  const box = { minX: p.x - tol, minY: p.y - tol, maxX: p.x + tol, maxY: p.y + tol };
  const near: Entity[] = [];
  for (const e of doc.entities.values()) {
    if (!doc.isVisible(e)) continue;
    if (bboxIntersects(doc.bbox(e), box)) near.push(e);
    if (near.length > 400) break;
  }
  let best: SnapResult | null = null;
  let bestScore = Infinity;
  const consider = (pt: Pt, kind: SnapKind, e?: Entity) => {
    const d = dist(p, pt);
    if (d > tol) return;
    const score = PRIORITY[kind] * tol * 0.5 + d;
    if (score < bestScore) {
      bestScore = score;
      best = { pt, kind, entity: e };
    }
  };
  for (const e of near) {
    if (e.type === 'text') continue;
    const k = keyPoints(e);
    if (modes.end) k.end.forEach((q) => consider(q, 'end', e));
    if (modes.node) k.node.forEach((q) => consider(q, 'node', e));
    if (modes.mid) k.mid.forEach((q) => consider(q, 'mid', e));
    if (modes.center) k.center.forEach((q) => consider(q, 'center', e));
  }
  if (modes.intersection && near.length > 1 && near.length < 150) {
    const segs = near.map((e) => entitySegments(e).filter(([a, b]) => bboxIntersects(segBox(a, b), box)));
    for (let i = 0; i < near.length; i++)
      for (let j = i + 1; j < near.length; j++)
        for (const [a, b] of segs[i])
          for (const [c, d] of segs[j]) {
            const x = segIntersect(a, b, c, d);
            if (x) consider(x, 'intersection');
          }
  }
  if (!best && modes.nearest) {
    for (const e of near) {
      if (e.type === 'text' || e.type === 'point') continue;
      const r = closestOnEntity(p, e);
      consider(r.pt, 'nearest', e);
    }
  }
  return best;
}

const segBox = (a: Pt, b: Pt) => ({ minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) });

/** Выбор объекта под точкой. */
export function pickEntity(doc: Doc, p: Pt, tol: number, filter?: (e: Entity) => boolean): Entity | null {
  const box = { minX: p.x - tol, minY: p.y - tol, maxX: p.x + tol, maxY: p.y + tol };
  let best: Entity | null = null;
  let bd = Infinity;
  for (const e of doc.entities.values()) {
    if (!doc.isVisible(e) || doc.layerOf(e).locked) continue;
    if (filter && !filter(e)) continue;
    if (!bboxIntersects(doc.bbox(e), box)) continue;
    const r = closestOnEntity(p, e);
    // точки и тексты выбираются с приоритетом
    const d = r.d - (e.type === 'point' ? tol * 0.3 : 0);
    if (r.d <= tol && d < bd) {
      bd = d;
      best = e;
    }
  }
  return best;
}
