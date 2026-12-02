import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  angleAt,
  angularIntersection,
  azimuth,
  computeTraverse,
  deg2rad,
  direct,
  fmtDMS,
  inverse,
  linearIntersection,
  parseAngle,
  rad2deg,
  resection,
  stationOffset,
} from '../src/geo/survey.ts';
import { polygonArea, bulgeArc, entityLength } from '../src/core/geom.ts';
import { tinFromPoints, Surface } from '../src/geo/tin.ts';
import { CrsService, DEFAULT_CRS, solveHelmert } from '../src/geo/crs.ts';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('углы: разбор и формат', () => {
  near(rad2deg(parseAngle('123 30 15')!), 123.504166667);
  near(rad2deg(parseAngle("45°30'00\"")!), 45.5);
  near(rad2deg(parseAngle('45.5')!), 45.5);
  near(rad2deg(parseAngle('45.3015d')!), 45 + 30 / 60 + 15 / 3600);
  near(rad2deg(parseAngle('100g')!), 90);
  assert.equal(fmtDMS(deg2rad(123.5041667)), '123°30′15″');
});

test('обратная и прямая задачи (X — север)', () => {
  // точка B на 100 м к востоку от A → α = 90°
  const A = { x: 1000, y: 5000, z: 10 };
  const B = { x: 1100, y: 5000, z: 15 };
  const r = inverse(A, B);
  near(rad2deg(r.az), 90);
  near(r.horiz, 100);
  near(r.dY, 100);
  near(r.dX, 0);
  near(r.grade!, 50);
  const P = direct(A, deg2rad(30), 200);
  near(P.y - A.y, 200 * Math.cos(deg2rad(30)));
  near(P.x - A.x, 100);
});

test('засечки', () => {
  const A = { x: 0, y: 0 };
  const B = { x: 100, y: 0 };
  const P = { x: 40, y: 70 };
  const [p1, p2] = linearIntersection(A, B, Math.hypot(40, 70), Math.hypot(60, 70));
  assert.ok([p1, p2].some((p) => Math.hypot(p.x - P.x, p.y - P.y) < 1e-6));
  // угловая: углы при A и B
  const bA = Math.abs(azimuth(A, P) - azimuth(A, B));
  const bB = Math.abs(azimuth(B, A) - azimuth(B, P));
  const ai = angularIntersection(A, B, bA, bB, 1)!;
  near(ai.x, P.x);
  near(ai.y, P.y);
  // обратная засечка
  const C = { x: 200, y: 80 };
  const Pp = { x: 90, y: -60 };
  const alpha = angleAt(Pp, A, B);
  const beta = angleAt(Pp, B, C);
  const R = resection(A, B, C, alpha, beta)!;
  near(R.x, Pp.x, 1e-5);
  near(R.y, Pp.y, 1e-5);
});

test('пикет/смещение', () => {
  const r = stationOffset({ x: 30, y: -5 }, { x: 0, y: 0 }, { x: 100, y: 0 });
  near(r.station, 30);
  near(r.offset, 5); // справа
});

test('замкнутый теодолитный ход (квадрат)', () => {
  // квадрат 100×100 по часовой: внутренние углы правые 90°
  const ang = deg2rad(90) + deg2rad(5 / 3600);
  const res = computeTraverse({
    start: { x: 0, y: 0 },
    startAz: 0,
    angles: [ang, ang, ang, ang],
    dists: [100, 100.02, 100, 100],
    leftAngles: false,
    closed: true,
  });
  near(rad2deg(res.fBeta!) * 3600, 20, 1e-3);
  const last = res.pts[res.pts.length - 1];
  near(last.x, 0, 1e-9);
  near(last.y, 0, 1e-9);
  near(res.pts[1].y, 100, 0.02);
  near(res.pts[2].x, 100, 0.02);
  assert.ok(res.relative! > 1000);
});

test('разомкнутый ход между твёрдыми точками', () => {
  // A(back) → B(start) на север; ход идёт на восток двумя сторонами по 100 м, конец C, далее D на север
  const B = { x: 0, y: 0 };
  const C = { x: 200, y: 0 };
  const res = computeTraverse({
    start: B,
    startAz: 0, // A→B на север
    angles: [deg2rad(90), deg2rad(180), deg2rad(270)], // левые
    dists: [100, 100],
    leftAngles: true,
    end: C,
    endAz: 0,
  });
  // α(B→1) = 0 + 180 + 90 = 270?? для левых углов: α = α_пред + 180 + β → 270 (запад)
  // поэтому для хода на восток левый угол должен быть 270
  assert.ok(res.fBeta !== null);
  const r2 = computeTraverse({
    start: B,
    startAz: 0,
    angles: [deg2rad(270), deg2rad(180), deg2rad(90)],
    dists: [100, 100],
    leftAngles: true,
    end: C,
    endAz: 0,
  });
  near(rad2deg(r2.fBeta!), 0);
  near(r2.pts[1].x, 100);
  near(r2.fs, 0);
});

test('площадь с дугами', () => {
  // полукруг r=1 + прямоугольник
  const pts = [
    { x: 0, y: 0 },
    { x: 2, y: 0 },
  ];
  near(Math.abs(polygonArea(pts, [1, 1])), Math.PI, 1e-9);
  const a = bulgeArc({ x: 1, y: 0 }, { x: 0, y: 1 }, Math.tan(Math.PI / 8));
  near(a.c.x, 0, 1e-9);
  near(a.c.y, 0, 1e-9);
  near(a.r, 1, 1e-9);
  near(entityLength({ id: 1, layer: '0', type: 'polyline', pts: [{ x: 1, y: 0 }, { x: -1, y: 0 }], bulges: [1], closed: false }), Math.PI, 1e-4);
});

test('TIN: отметка, объём до плоскости, горизонтали', () => {
  // наклонная плоскость z = x на квадрате 10×10
  const pts = [];
  for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) pts.push({ x: i, y: j, z: i });
  const s = tinFromPoints('t', pts)!;
  near(s.heightAt(3.3, 4.1)!, 3.3, 1e-9);
  const v = s.volumeToPlane(5);
  near(v.cut, 125, 1e-6); // ∫(x-5) на [5,10]×[0,10] = 12.5*10
  near(v.fill, 125, 1e-6);
  const c = s.contours(1);
  assert.equal(c.filter((l) => l.z === 3).length, 1);
  assert.equal(c.find((l) => l.z === 3)!.pts.length, 11);
  // между поверхностями
  const flat = tinFromPoints('f', pts.map((p) => ({ ...p, z: 0 })))!;
  const vb = s.volumeBetween(flat, 0.5);
  near(vb.cut, 500, 1e-6);
  assert.ok(s instanceof Surface);
});

test('СК-42 / UTM и локализация', () => {
  const crs = new CrsService({ ...DEFAULT_CRS, kind: 'sk42', zone: 0 });
  const r = crs.projectRaw(55.75, 37.62)!;
  // Москва: 7-я зона, Y≈7 413 000, X≈6 181 000
  assert.ok(r.e > 7_400_000 && r.e < 7_420_000, String(r.e));
  assert.ok(r.n > 6_170_000 && r.n < 6_190_000, String(r.n));
  const back = crs.unproject(r.e, r.n)!;
  near(back.lat, 55.75, 1e-7);
  near(back.lon, 37.62, 1e-7);
  const utm = new CrsService({ ...DEFAULT_CRS, kind: 'utm', zone: 0 });
  const u = utm.projectRaw(55.75, 37.62)!;
  assert.ok(u.e > 400_000 && u.e < 420_000);
  // калибровка: поворот 10°, масштаб 1.0001, сдвиг
  const rot = deg2rad(10), sc = 1.0001;
  const src = [
    { e: 0, n: 0 },
    { e: 100, n: 0 },
    { e: 0, n: 200 },
  ];
  const dst = src.map((p) => ({ e: sc * (Math.cos(rot) * p.e - Math.sin(rot) * p.n) + 500, n: sc * (Math.sin(rot) * p.e + Math.cos(rot) * p.n) - 300 }));
  const h = solveHelmert(src, dst)!;
  near(Math.hypot(h.a, h.b), sc, 1e-12);
  near(Math.atan2(h.b, h.a), rot, 1e-12);
  near(Math.max(...h.residuals), 0, 1e-9);
});
