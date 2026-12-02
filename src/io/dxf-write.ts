/**
 * Запись DXF R12 (AC1009) — открывается любыми версиями AutoCAD, BricsCAD, nanoCAD, QGIS.
 * Кириллица пишется в кодировке windows-1251 ($DWGCODEPAGE = ANSI_1251).
 */
import type { Doc } from '../core/doc.ts';
import type { Entity, Pt } from '../core/types.ts';

const RAD = 180 / Math.PI;

/** UTF-16 → windows-1251; прочие символы — \U+XXXX. */
export function encodeCp1251(s: string): number[] {
  const out: number[] = [];
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c < 0x80) out.push(c);
    else if (c >= 0x410 && c <= 0x44f) out.push(c - 0x410 + 0xc0);
    else if (c === 0x401) out.push(0xa8);
    else if (c === 0x451) out.push(0xb8);
    else if (c === 0x2116) out.push(0xb9);
    else if (c === 0xb0) out.push(0xb0);
    else if (c === 0xb1) out.push(0xb1);
    else if (c === 0xab) out.push(0xab);
    else if (c === 0xbb) out.push(0xbb);
    else for (const b of `\\U+${c.toString(16).toUpperCase().padStart(4, '0')}`) out.push(b.charCodeAt(0));
  }
  return out;
}

const num = (v: number) => {
  if (!Number.isFinite(v)) return '0.0';
  const s = v.toFixed(6).replace(/0+$/, '').replace(/\.$/, '.0');
  return s === '-0.0' ? '0.0' : s;
};

/** Имена слоёв в R12: без запрещённых символов. */
const layerName = (s: string) => s.replace(/[<>/\\":;?*|=,`]/g, '_') || '0';

class W {
  lines: string[] = [];
  g(code: number, v: string | number) {
    this.lines.push(String(code).padStart(3, ' '), typeof v === 'number' ? (Number.isInteger(v) && code >= 60 && code < 100 ? String(v) : num(v)) : v);
  }
  pt(p: Pt, base = 10) {
    this.g(base, p.x);
    this.g(base + 10, p.y);
    this.g(base + 20, p.z ?? 0);
  }
}

export interface DxfWriteOptions {
  /** Записывать поверхности как 3DFACE. */
  surfaces?: boolean;
  /** Подписывать точки (имя) отдельным текстом. */
  pointLabels?: boolean;
  textHeight?: number;
}

export function writeDxf(doc: Doc, opts: DxfWriteOptions = {}): Uint8Array {
  const w = new W();
  const ext = doc.extents(false);
  const ok = Number.isFinite(ext.minX);
  w.g(0, 'SECTION');
  w.g(2, 'HEADER');
  w.g(9, '$ACADVER');
  w.g(1, 'AC1009');
  w.g(9, '$DWGCODEPAGE');
  w.g(3, 'ANSI_1251');
  w.g(9, '$INSUNITS');
  w.g(70, 6);
  w.g(9, '$EXTMIN');
  w.pt({ x: ok ? ext.minX : 0, y: ok ? ext.minY : 0, z: 0 });
  w.g(9, '$EXTMAX');
  w.pt({ x: ok ? ext.maxX : 1, y: ok ? ext.maxY : 1, z: 0 });
  w.g(9, '$PDMODE');
  w.g(70, 3);
  w.g(9, '$PDSIZE');
  w.g(40, opts.textHeight ? opts.textHeight * 0.5 : 0.5);
  w.g(0, 'ENDSEC');

  // TABLES
  w.g(0, 'SECTION');
  w.g(2, 'TABLES');
  w.g(0, 'TABLE');
  w.g(2, 'LTYPE');
  w.g(70, 1);
  w.g(0, 'LTYPE');
  w.g(2, 'CONTINUOUS');
  w.g(70, 0);
  w.g(3, 'Solid line');
  w.g(72, 65);
  w.g(73, 0);
  w.g(40, 0);
  w.g(0, 'ENDTAB');
  const layers = [...doc.layers.values()];
  for (const s of doc.surfaces) if (opts.surfaces && !doc.layers.has(s.name)) layers.push({ name: s.name, color: 3, visible: true, locked: false });
  w.g(0, 'TABLE');
  w.g(2, 'LAYER');
  w.g(70, layers.length);
  for (const l of layers) {
    w.g(0, 'LAYER');
    w.g(2, layerName(l.name));
    w.g(70, 0);
    w.g(62, l.visible ? l.color : -l.color);
    w.g(6, 'CONTINUOUS');
  }
  w.g(0, 'ENDTAB');
  w.g(0, 'TABLE');
  w.g(2, 'STYLE');
  w.g(70, 1);
  w.g(0, 'STYLE');
  w.g(2, 'STANDARD');
  w.g(70, 0);
  w.g(40, 0);
  w.g(41, 1);
  w.g(50, 0);
  w.g(71, 0);
  w.g(42, 2.5);
  w.g(3, 'txt');
  w.g(4, '');
  w.g(0, 'ENDTAB');
  w.g(0, 'ENDSEC');

  w.g(0, 'SECTION');
  w.g(2, 'ENTITIES');
  for (const e of doc.entities.values()) writeEntity(w, e, opts);
  if (opts.surfaces) {
    for (const s of doc.surfaces) {
      for (let t = 0; t < s.tris.length; t += 3) {
        const v = [s.tris[t], s.tris[t + 1], s.tris[t + 2]];
        w.g(0, '3DFACE');
        w.g(8, layerName(s.name));
        const pts = [...v, v[2]].map((k) => ({ x: s.xs[k], y: s.ys[k], z: s.zs[k] }));
        pts.forEach((p, i) => w.pt(p, 10 + i));
      }
    }
  }
  w.g(0, 'ENDSEC');
  w.g(0, 'EOF');
  const text = w.lines.join('\r\n') + '\r\n';
  return Uint8Array.from(encodeCp1251(text));
}

function common(w: W, e: Entity, type: string) {
  w.g(0, type);
  w.g(8, layerName(e.layer));
  if (e.color !== undefined) w.g(62, e.color);
}

function writeEntity(w: W, e: Entity, opts: DxfWriteOptions) {
  switch (e.type) {
    case 'line':
      common(w, e, 'LINE');
      w.pt(e.a);
      w.pt(e.b, 11);
      break;
    case 'polyline': {
      const zs = e.pts.map((p) => p.z ?? 0);
      const is3d = zs.some((z) => Math.abs(z - zs[0]) > 1e-9) && !e.bulges?.some((b) => b);
      common(w, e, 'POLYLINE');
      w.g(66, 1);
      w.pt({ x: 0, y: 0, z: is3d ? 0 : zs[0] });
      w.g(70, (e.closed ? 1 : 0) | (is3d ? 8 : 0));
      e.pts.forEach((p, i) => {
        w.g(0, 'VERTEX');
        w.g(8, layerName(e.layer));
        w.pt(is3d ? p : { x: p.x, y: p.y, z: zs[0] });
        const b = e.bulges?.[i];
        if (b) w.g(42, b);
        if (is3d) w.g(70, 32);
      });
      w.g(0, 'SEQEND');
      w.g(8, layerName(e.layer));
      break;
    }
    case 'circle':
      common(w, e, 'CIRCLE');
      w.pt(e.c);
      w.g(40, e.r);
      break;
    case 'arc':
      common(w, e, 'ARC');
      w.pt(e.c);
      w.g(40, e.r);
      w.g(50, e.a0 * RAD);
      w.g(51, e.a1 * RAD);
      break;
    case 'point':
      common(w, e, 'POINT');
      w.pt(e.p);
      if (opts.pointLabels && e.name) {
        const h = opts.textHeight ?? 1;
        common(w, e, 'TEXT');
        w.pt({ x: e.p.x + h * 0.5, y: e.p.y + h * 0.3, z: e.p.z ?? 0 });
        w.g(40, h);
        w.g(1, e.name);
      }
      break;
    case 'text': {
      const lines = e.text.split('\n');
      const step = e.h * 1.6;
      lines.forEach((line, i) => {
        const dx = Math.sin(e.rot) * step * i;
        const dy = -Math.cos(e.rot) * step * i;
        const p = { x: e.p.x + dx, y: e.p.y + dy, z: e.p.z ?? 0 };
        common(w, e, 'TEXT');
        w.pt(p);
        w.g(40, e.h);
        w.g(1, line);
        if (e.rot) w.g(50, e.rot * RAD);
        const h = { left: 0, center: 1, right: 2 }[e.align ?? 'left'];
        const v = { baseline: 0, bottom: 1, middle: 2, top: 3 }[e.valign ?? 'baseline'];
        if (h || v) {
          w.g(72, h);
          w.pt(p, 11);
          w.g(73, v);
        }
      });
      break;
    }
  }
}
