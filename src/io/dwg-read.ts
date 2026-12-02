/**
 * Чтение DWG через LibreDWG (WebAssembly). Модуль загружается лениво —
 * только при открытии первого DWG-файла.
 */
import type { Pt } from '../core/types.ts';
import { rgbToAci } from '../core/doc.ts';
import { EntitySink, ellipsePoints, IDENT, insertMatrix, mul, ocsFlip, splinePoints, stripMText, decodeAcadText, type M2 } from './importer.ts';

let libPromise: Promise<any> | null = null;

async function getLib() {
  if (!libPromise) {
    libPromise = (async () => {
      const mod: any = await import('@mlightcad/libredwg-web');
      // путь к .wasm определяется через import.meta.url — Vite копирует файл в сборку сам
      return { lib: await mod.LibreDwg.create(), FileType: mod.Dwg_File_Type };
    })();
    libPromise.catch(() => (libPromise = null));
  }
  return libPromise;
}

const p3 = (v: any, z?: number): Pt => ({ x: +v?.x || 0, y: +v?.y || 0, z: v?.z !== undefined ? +v.z : z });

export async function readDwg(buf: ArrayBuffer): Promise<EntitySink> {
  const { lib, FileType } = await getLib();
  const raw = lib.dwg_read_data(buf, FileType.DWG);
  if (!raw) throw new Error('LibreDWG не смог прочитать файл (версия DWG не поддерживается или файл повреждён)');
  let db: any;
  try {
    db = lib.convert(raw);
  } finally {
    try {
      lib.dwg_free(raw);
    } catch {
      /* ignore */
    }
  }
  return convertDb(db);
}

function entColor(e: any, blockColor?: number): number | undefined {
  const ci = e.colorIndex;
  if (ci === 256 || ci === undefined || ci === null) {
    if (e.color !== undefined && e.color !== null && e.color >= 0 && ci !== 256 && e.colorName === undefined) return undefined;
    return undefined;
  }
  if (ci === 0) return blockColor;
  if (ci > 0 && ci < 256) return ci;
  if (typeof e.color === 'number' && e.color >= 0) return rgbToAci(e.color);
  return undefined;
}

export function convertDb(db: any): EntitySink {
  const sink = new EntitySink();
  for (const l of db.tables?.LAYER?.entries ?? []) {
    let color = Math.abs(l.colorIndex ?? 7);
    if (!(color > 0 && color < 256)) color = typeof l.color === 'number' ? rgbToAci(l.color) : 7;
    sink.layers.set(l.name, { name: l.name, color, visible: !l.off && !l.frozen && (l.colorIndex ?? 1) >= 0, locked: !!l.locked });
  }
  const blocks = new Map<string, any>();
  let modelHandle: string | null = null;
  for (const b of db.tables?.BLOCK_RECORD?.entries ?? []) {
    blocks.set(b.name, b);
    if (/^\*model_space$/i.test(b.name)) modelHandle = b.handle;
  }

  const walk = (ents: any[], m: M2, depth: number, blockLayer?: string, blockColor?: number) => {
    for (const e of ents ?? []) {
      let layer = e.layer || '0';
      if (layer === '0' && blockLayer) layer = blockLayer;
      layer = sink.layer(layer);
      const color = entColor(e, blockColor);
      let mm = m;
      if (ocsFlip(e.extrusionDirection) && e.type !== 'INSERT') mm = mul(m, { a: -1, b: 0, c: 0, d: 1, e: 0, f: 0, z: 0 });
      try {
        conv(e, mm, depth, layer, color);
      } catch {
        sink.skip(e.type + ' (ошибка)');
      }
    }
  };

  const conv = (e: any, m: M2, depth: number, layer: string, color: number | undefined) => {
    switch (e.type) {
      case 'LINE':
        sink.line(m, layer, color, p3(e.startPoint), p3(e.endPoint));
        break;
      case 'LWPOLYLINE':
        sink.polyline(
          m,
          layer,
          color,
          (e.vertices ?? []).map((v: any) => ({ x: v.x, y: v.y, z: e.elevation || undefined })),
          (e.vertices ?? []).map((v: any) => v.bulge ?? 0),
          !!(e.flag & 512) || !!(e.flag & 1 && e.closed),
        );
        break;
      case 'POLYLINE2D':
      case 'POLYLINE3D': {
        const vs = (e.vertices ?? []).filter((v: any) => !(v.flag & 16));
        sink.polyline(
          m,
          layer,
          color,
          vs.map((v: any) => p3(v.point ?? v, e.elevation)),
          vs.map((v: any) => v.bulge ?? 0),
          !!(e.flag & 1),
        );
        break;
      }
      case 'CIRCLE':
        sink.circle(m, layer, color, p3(e.center), e.radius);
        break;
      case 'ARC':
        sink.arc(m, layer, color, p3(e.center), e.radius, e.startAngle, e.endAngle);
        break;
      case 'POINT':
        sink.point(m, layer, color, p3(e.position));
        break;
      case 'TEXT':
      case 'ATTRIB': {
        if (e.type === 'ATTRIB') {
          if (e.flags & 1) break; // невидимый атрибут
          if (e.text && typeof e.text === 'object') e = { ...e.text, extrusionDirection: e.extrusionDirection };
        }
        const hmap: Record<number, 'left' | 'center' | 'right'> = { 0: 'left', 1: 'center', 2: 'right', 4: 'center' };
        const vmap: Record<number, 'baseline' | 'bottom' | 'middle' | 'top'> = { 0: 'baseline', 1: 'bottom', 2: 'middle', 3: 'top' };
        const h = e.halign ?? 0, v = e.valign ?? 0;
        const pos = (h || v) && e.endPoint ? p3(e.endPoint, e.elevation) : p3(e.startPoint, e.elevation);
        sink.text(m, layer, color, pos, decodeAcadText(String(e.text ?? '')), e.textHeight || 1, e.rotation ?? 0, hmap[h] ?? 'left', h === 4 ? 'middle' : vmap[v]);
        break;
      }
      case 'MTEXT': {
        const ap = e.attachmentPoint ?? 1;
        const align = (['left', 'center', 'right'] as const)[(ap - 1) % 3];
        const valign = (['top', 'middle', 'bottom'] as const)[Math.floor((ap - 1) / 3)];
        const rot = e.direction ? Math.atan2(e.direction.y, e.direction.x) : (e.rotation ?? 0);
        sink.text(m, layer, color, p3(e.insertionPoint), stripMText(String(e.text ?? '')), e.textHeight || 1, rot, align, valign);
        break;
      }
      case 'INSERT': {
        const blk = blocks.get(e.name);
        if (!blk || depth > 8) break;
        const nc = Math.max(1, e.columnCount || 1);
        const nr = Math.max(1, e.rowCount || 1);
        const rot = e.rotation ?? 0;
        for (let r = 0; r < nr; r++)
          for (let c = 0; c < nc; c++) {
            const ins = p3(e.insertionPoint);
            const ox = c * (e.columnSpacing || 0), oy = r * (e.rowSpacing || 0);
            ins.x += ox * Math.cos(rot) - oy * Math.sin(rot);
            ins.y += ox * Math.sin(rot) + oy * Math.cos(rot);
            let im = insertMatrix(ins, e.xScale ?? 1, e.yScale ?? 1, rot, p3(blk.basePoint));
            if (ocsFlip(e.extrusionDirection)) im = mul({ a: -1, b: 0, c: 0, d: 1, e: 0, f: 0, z: 0 }, im);
            walk(blk.entities, mul(m, im), depth + 1, layer, color);
          }
        for (const a of e.attribs ?? []) conv(a, m, depth, sink.layer(a.layer || layer), entColor(a, color));
        break;
      }
      case 'DIMENSION': {
        const blk = e.name ? blocks.get(e.name) : null;
        if (blk && depth < 8) walk(blk.entities, m, depth + 1, layer, color);
        else sink.skip('DIMENSION');
        break;
      }
      case '3DFACE':
        sink.face(m, p3(e.corner1), p3(e.corner2), p3(e.corner3), e.corner4 ? p3(e.corner4) : undefined);
        break;
      case 'SOLID':
      case 'TRACE': {
        const v = [e.corner1, e.corner2, e.corner4 ?? e.corner3, e.corner3].map((p: any) => p3(p, e.elevation));
        sink.polyline(m, layer, color, v, undefined, true);
        break;
      }
      case 'SPLINE': {
        const pts =
          e.controlPoints?.length >= 2
            ? splinePoints(e.controlPoints.map((p: any) => p3(p)), e.degree ?? 3, e.knots, e.weights)
            : (e.fitPoints ?? []).map((p: any) => p3(p));
        sink.polyline(m, layer, color, pts, undefined, !!(e.flag & 1));
        break;
      }
      case 'ELLIPSE':
        sink.polyline(m, layer, color, ellipsePoints(p3(e.center), p3(e.majorAxisEndPoint), e.axisRatio ?? 1, e.startAngle ?? 0, e.endAngle ?? Math.PI * 2), undefined, false);
        break;
      case 'VIEWPORT':
      case 'ATTDEF':
        break;
      default:
        sink.skip(e.type);
    }
  };

  const model = (db.entities ?? []).filter((e: any) => !e.isInPaperSpace && (!modelHandle || !e.ownerBlockRecordSoftId || e.ownerBlockRecordSoftId === modelHandle));
  // атрибуты вставок уже обрабатываются внутри INSERT
  walk(model.filter((e: any) => e.type !== 'ATTRIB'), IDENT, 0);
  return sink;
}
