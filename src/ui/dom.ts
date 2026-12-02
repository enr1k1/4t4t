/** Мини-хелперы DOM без фреймворков. */

type Attrs = Record<string, any>;
type Child = Node | string | number | null | undefined | false | Child[];

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k in el && typeof v !== 'string') (el as any)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}

function append(el: Node, children: Child[]) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
}

let toastTimer = 0;
export function toast(msg: string, ms = 2500) {
  let t = document.getElementById('toast');
  if (!t) {
    t = h('div', { id: 'toast' });
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t!.classList.remove('show'), ms);
}

export interface DialogButton {
  label: string;
  primary?: boolean;
  /** Вернуть false, чтобы не закрывать окно. */
  onClick?: () => boolean | void | Promise<boolean | void>;
}

export interface DialogHandle {
  el: HTMLElement;
  body: HTMLElement;
  close: () => void;
}

/** Модальное окно (на телефоне — на весь экран снизу). */
export function dialog(title: string, body: Child, buttons: DialogButton[] = [{ label: 'Закрыть' }], opts: { wide?: boolean; onClose?: () => void } = {}): DialogHandle {
  const back = h('div', { class: 'modal-back' });
  const bodyEl = h('div', { class: 'modal-body' }, body);
  const close = () => {
    back.remove();
    opts.onClose?.();
  };
  const btns = buttons.map((b) =>
    h(
      'button',
      {
        class: b.primary ? 'btn primary' : 'btn',
        onclick: async () => {
          const r = await b.onClick?.();
          if (r !== false) close();
        },
      },
      b.label,
    ),
  );
  const box = h(
    'div',
    { class: 'modal' + (opts.wide ? ' wide' : '') },
    h('div', { class: 'modal-head' }, h('span', {}, title), h('button', { class: 'icon-btn', onclick: close, title: 'Закрыть' }, '✕')),
    bodyEl,
    btns.length ? h('div', { class: 'modal-foot' }, btns) : null,
  );
  back.appendChild(box);
  back.addEventListener('pointerdown', (e) => {
    if (e.target === back) close();
  });
  document.body.appendChild(back);
  const first = box.querySelector('input, select') as HTMLElement | null;
  if (first && matchMedia('(pointer: fine)').matches) setTimeout(() => first.focus(), 50);
  return { el: box, body: bodyEl, close };
}

/** Поле формы с подписью. */
export function field(label: string, input: HTMLElement, hint?: string): HTMLElement {
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input, hint ? h('small', { class: 'hint' }, hint) : null);
}

export function input(value: string | number = '', attrs: Attrs = {}): HTMLInputElement {
  return h('input', { value: String(value), autocomplete: 'off', spellcheck: false, ...attrs }) as HTMLInputElement;
}

export function numInput(value: number | string = '', attrs: Attrs = {}): HTMLInputElement {
  return input(value, { inputmode: 'decimal', ...attrs });
}

export function select<T extends string>(options: [T, string][], value: T, onchange?: (v: T) => void): HTMLSelectElement {
  const s = h('select', {}, options.map(([v, l]) => h('option', { value: v, selected: v === value }, l))) as HTMLSelectElement;
  if (onchange) s.addEventListener('change', () => onchange(s.value as T));
  return s;
}

export function checkbox(label: string, checked: boolean, onchange?: (v: boolean) => void): HTMLElement {
  const c = h('input', { type: 'checkbox', checked }) as HTMLInputElement;
  if (onchange) c.addEventListener('change', () => onchange(c.checked));
  return h('label', { class: 'check' }, c, h('span', {}, label));
}

/** Разбор числа с запятой или точкой. */
export function num(v: string | HTMLInputElement): number {
  const s = typeof v === 'string' ? v : v.value;
  return Number(s.trim().replace(/\s/g, '').replace(',', '.'));
}

export function confirmDialog(title: string, text: string): Promise<boolean> {
  return new Promise((res) => {
    let ok = false;
    dialog(title, h('p', {}, text), [{ label: 'Отмена' }, { label: 'Да', primary: true, onClick: () => void (ok = true) }], { onClose: () => res(ok) });
  });
}

/** Таблица результатов (пары «название — значение»). */
export function resultTable(rows: [string, string | number][]): HTMLElement {
  return h('table', { class: 'res' }, rows.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, String(v)))));
}

/** Нижняя «шторка» меню. */
export function sheet(title: string, items: { label: string; icon?: string; hint?: string; onClick: () => void; disabled?: boolean }[]) {
  const back = h('div', { class: 'sheet-back' });
  const close = () => back.remove();
  const box = h(
    'div',
    { class: 'sheet' },
    h('div', { class: 'sheet-title' }, title),
    h(
      'div',
      { class: 'sheet-items' },
      items.map((it) =>
        h(
          'button',
          {
            class: 'sheet-item',
            disabled: it.disabled,
            onclick: () => {
              close();
              it.onClick();
            },
          },
          h('span', { class: 'si-icon' }, it.icon ?? ''),
          h('span', { class: 'si-text' }, it.label, it.hint ? h('small', {}, it.hint) : null),
        ),
      ),
    ),
  );
  back.appendChild(box);
  back.addEventListener('pointerdown', (e) => {
    if (e.target === back) close();
  });
  document.body.appendChild(back);
  return close;
}
