import DxfParser from 'dxf-parser';
import type { Pt } from '../core/types.ts';
import {
  decodeAcadText,
  EntitySink,
  ellipsePoints,
  IDENT,
  insertMatrix,
  mul,
  ocsFlip,
  splinePoints,
  stripMText,
  type M2,
} from './importer.ts';

/** Определение кодировки DXF: до 2007 — по $DWGCODEPAGE, начиная с AC1021 — UTF-8. */
export function decodeDxfBytes(buf: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(buf.subarray(0, Math.min(buf.length, 64000)));
  if (head.startsWith('AutoCAD Binary DXF')) throw new Error('Двоичный DXF не поддерживается — сохраните как ASCII DXF');
  const ver = /\$ACADVER\s*\r?\n\s*1\s*\r?\n\s*(AC\d{4})/.exec(head)?.[1];
  const cp = /\$DWGCODEPAGE\s*\r?\n\s*3\s*\r?\n\s*(\S+)/.exec(head)?.[1]?.toUpperCase();
  let enc = 'utf-8';
  if (ver && ver < 'AC1021') {
    const map: Record<string, string> = {
      ANSI_1251: 'windows-1251',
      ANSI_1252: 'windows-1252',
      ANSI_1250: 'windows-1250',
      DOS866: 'ibm866',
      ANSI_866: 'ibm866',
    };
    enc = (cp && map[cp]) || 'windows-1251';
  } else if (!ver) {
    // нет заголовка: пробуем UTF-8, при ошибках — 1251
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch {
      enc = 'windows-1251';
    }
  }
  return new TextDecoder(enc).decode(buf);
}

const p3 = (v: any): Pt => ({ x: +v?.x || 0, y: +v?.y || 0, z: v?.z !== undefined ? +v.z : undefined });

export function readDxf(text: string): EntitySink {
  const parser = new DxfParser();
  const dxf: any = parser.parseSync(text);
  if (!dxf) throw new Error('Не удалось разобрать DXF');
  const sink = new EntitySink();
  const layers = dxf.tables?.layer?.layers ?? {};
  for (const name of Object.keys(layers)) {
    const l = layers[name];
    sink.layers.set(name, {
      name,
      color: Math.abs(l.colorIndex ?? 7) || 7,
      visible: l.visible !== false && !l.frozen,
      locked: false,
    });
  }
  const blocks = dxf.blocks ?? {};

  const walk = (ents: any[], m: M2, depth: number, blockLayer?: string, blockColor?: number) => {
    for (const e of ents ?? []) {
      if (e.inPaperSpace) continue;
      let layer = e.layer ?? '0';
      if (layer === '0' && blockLayer) layer = blockLayer;
      let color: number | undefined = e.colorIndex;
      if (color === 256 || color === undefined) color = undefined;
      else if (color === 0) color = blockColor;
      else color = Math.abs(color);
      layer = sink.layer(layer);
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
        sink.line(m, layer, color, p3(e.vertices[0]), p3(e.vertices[1]));
        break;
      case 'LWPOLYLINE': {
        const z = e.elevation ?? undefined;
        const pts = (e.vertices ?? []).map((v: any) => ({ x: v.x, y: v.y, z }));
        sink.polyline(m, layer, color, pts, (e.vertices ?? []).map((v: any) => v.bulge ?? 0), !!e.shape);
        break;
      }
      case 'POLYLINE': {
        if (e.isPolyfaceMesh || e.isPolygonMesh) {
          sink.skip('POLYFACE');
          break;
        }
        const vs = (e.vertices ?? []).filter((v: any) => !v.splineControlPoint);
        sink.polyline(m, layer, color, vs.map(p3), vs.map((v: any) => v.bulge ?? 0), !!e.shape);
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
      case 'TEXT': {
        const hmap: Record<number, 'left' | 'center' | 'right'> = { 0: 'left', 1: 'center', 2: 'right', 4: 'center' };
        const vmap: Record<number, 'baseline' | 'bottom' | 'middle' | 'top'> = { 0: 'baseline', 1: 'bottom', 2: 'middle', 3: 'top' };
        const aligned = (e.halign ?? 0) !== 0 || (e.valign ?? 0) !== 0;
        const pos = aligned && e.endPoint ? p3(e.endPoint) : p3(e.startPoint);
        sink.text(m, layer, color, pos, decodeAcadText(String(e.text ?? '')), e.textHeight || 1, ((e.rotation ?? 0) * Math.PI) / 180, hmap[e.halign ?? 0] ?? 'left', e.halign === 4 ? 'middle' : vmap[e.valign ?? 0]);
        break;
      }
      case 'MTEXT': {
        const ap = e.attachmentPoint ?? 1;
        const align = (['left', 'center', 'right'] as const)[(ap - 1) % 3];
        const valign = (['top', 'middle', 'bottom'] as const)[Math.floor((ap - 1) / 3)];
        let rot = ((e.rotation ?? 0) * Math.PI) / 180;
        if (e.directionVector) rot = Math.atan2(e.directionVector.y, e.directionVector.x);
        sink.text(m, layer, color, p3(e.position), stripMText(String(e.text ?? '')), e.height || 1, rot, align, valign);
        break;
      }
      case 'INSERT':
      case 'DIMENSION': {
        const name = e.type === 'INSERT' ? e.name : e.block;
        const blk = name ? blocks[name] : null;
        if (!blk || depth > 8) {
          if (e.type === 'DIMENSION') sink.skip('DIMENSION');
          break;
        }
        if (e.type === 'DIMENSION') {
          walk(blk.entities, m, depth + 1, layer, color);
          break;
        }
        const nc = Math.max(1, e.columnCount ?? 1);
        const nr = Math.max(1, e.rowCount ?? 1);
        for (let r = 0; r < nr; r++)
          for (let c = 0; c < nc; c++) {
            const rot = ((e.rotation ?? 0) * Math.PI) / 180;
            const off = { x: c * (e.columnSpacing ?? 0), y: r * (e.rowSpacing ?? 0) };
            const ins = p3(e.position);
            ins.x += off.x * Math.cos(rot) - off.y * Math.sin(rot);
            ins.y += off.x * Math.sin(rot) + off.y * Math.cos(rot);
            let im = insertMatrix(ins, e.xScale ?? 1, e.yScale ?? 1, rot, p3(blk.position));
            if (ocsFlip(e.extrusionDirection)) im = mul({ a: -1, b: 0, c: 0, d: 1, e: 0, f: 0, z: 0 }, im);
            walk(blk.entities, mul(m, im), depth + 1, layer, color);
          }
        break;
      }
      case '3DFACE': {
        const v = (e.vertices ?? []).map(p3);
        if (v.length >= 3) sink.face(m, v[0], v[1], v[2], v[3]);
        break;
      }
      case 'SOLID': {
        const v = (e.points ?? []).map(p3);
        if (v.length >= 3) {
          // порядок вершин SOLID: 1,2,4,3
          const pts = v.length === 4 ? [v[0], v[1], v[3], v[2]] : v;
          sink.polyline(m, layer, color, pts, undefined, true);
        }
        break;
      }
      case 'SPLINE': {
        const pts =
          e.controlPoints?.length >= 2
            ? splinePoints(e.controlPoints.map(p3), e.degreeOfSplineCurve ?? 3, e.knotValues, e.weights)
            : (e.fitPoints ?? []).map(p3);
        sink.polyline(m, layer, color, pts, undefined, !!e.closed);
        break;
      }
      case 'ELLIPSE':
        sink.polyline(m, layer, color, ellipsePoints(p3(e.center), p3(e.majorAxisEndPoint), e.axisRatio ?? 1, e.startAngle ?? 0, e.endAngle ?? Math.PI * 2), undefined, false);
        break;
      case 'ATTDEF':
        break;
      default:
        sink.skip(e.type);
    }
  };

  walk(dxf.entities ?? [], IDENT, 0);
  return sink;
}
