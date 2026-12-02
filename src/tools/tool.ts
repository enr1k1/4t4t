import type { App } from '../app.ts';
import type { SnapResult } from '../core/snap.ts';
import type { Entity, Pt } from '../core/types.ts';

export interface ToolAction {
  label: string;
  fn: () => void;
  primary?: boolean;
}

/**
 * Интерактивный инструмент. Точки поступают из касания (с привязкой), из прицела
 * в центре экрана, с клавиатуры (координаты), из GPS.
 */
export abstract class Tool {
  abstract title: string;
  app: App;
  /** Последняя введённая точка (для относительного ввода @dx,dy и полярного @d<α). */
  last: Pt | null = null;
  /** Инструмент принимает точки (показывать прицел и поле координат). */
  wantsPoints = true;
  /** Инструмент выбирает объекты (касание = выбор объекта). */
  picksEntities = false;

  constructor(app: App) {
    this.app = app;
  }

  abstract prompt(): string;
  start(): void {}
  onPoint(_p: Pt, _snap: SnapResult | null): void {}
  onEntity(_e: Entity | null, _p: Pt): void {}
  /** Свой разбор ввода (например, число — длина). true — обработано. */
  onText(_text: string): boolean {
    return false;
  }
  preview(_ctx: CanvasRenderingContext2D, _cursor: Pt | null): void {}
  actions(): ToolAction[] {
    return [];
  }
  /** «Готово» / Enter / долгое нажатие. */
  finish(): void {
    this.app.setTool(null);
  }
  cancel(): void {
    this.app.setTool(null);
  }
  /** Перерисовать панель инструмента (подсказку и кнопки). */
  refresh() {
    this.app.updateToolPanel();
    this.app.redraw();
  }

  // ---- помощники отрисовки
  protected line(ctx: CanvasRenderingContext2D, a: Pt, b: Pt, color = '#fc3', dash: number[] = []) {
    const v = this.app.view;
    const [x1, y1] = v.toScreen(a.x, a.y);
    const [x2, y2] = v.toScreen(b.x, b.y);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();
  }

  protected poly(ctx: CanvasRenderingContext2D, pts: Pt[], closed = false, color = '#fc3', fill?: string) {
    if (pts.length < 2) return;
    const v = this.app.view;
    ctx.save();
    ctx.beginPath();
    pts.forEach((p, i) => {
      const [x, y] = v.toScreen(p.x, p.y);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    if (closed) ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
  }

  protected mark(ctx: CanvasRenderingContext2D, p: Pt, color = '#fc3', label?: string) {
    const [x, y] = this.app.view.toScreen(p.x, p.y);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.stroke();
    if (label) {
      ctx.font = 'bold 12px Arial';
      ctx.fillStyle = color;
      ctx.fillText(label, x + 8, y - 8);
    }
    ctx.restore();
  }

  protected circle(ctx: CanvasRenderingContext2D, c: Pt, r: number, color = '#fc3') {
    const [x, y] = this.app.view.toScreen(c.x, c.y);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, r * this.app.view.scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}
