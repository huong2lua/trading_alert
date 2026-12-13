// Bảng trượt từ dưới lên (bottom sheet). Mỗi sheet đẩy 1 mục history: nút Back của Android/vuốt lùi đóng sheet trên cùng
import { ICONS } from '../icons.js';
import { esc } from '../format.js';

const stack = [];
let waiters = [];

function host() {
  return document.getElementById('sheets');
}

// Ẩn sheet và gọi onClose (1 lần). Mục history của nó vẫn còn tới khi popstate gỡ khỏi stack
function hide(entry) {
  if (entry.hidden) return;
  entry.hidden = true;
  entry.sheet.classList.remove('open');
  entry.backdrop.classList.remove('open');
  setTimeout(() => {
    entry.sheet.remove();
    entry.backdrop.remove();
  }, 230);
  for (const off of entry.cleanups) off();
  entry.onClose?.();
}

// history.go(-n) chỉ phát 1 popstate: đóng mọi sheet nằm sâu hơn mục history hiện tại
window.addEventListener('popstate', (e) => {
  const depth = e.state?.sheet ?? 0;
  while (stack.length > depth) hide(stack.pop());
  if (!stack.length) {
    const w = waiters;
    waiters = [];
    for (const r of w) r();
  }
});

// title/sub là chữ thường (tự esc). body: Element. Trả { el, body, close(), setTitle(), onCleanup(fn) }
export function openSheet({ title = '', sub = '', body = null, full = false, flush = false, onClose = null, headExtra = null } = {}) {
  const backdrop = document.createElement('div');
  backdrop.className = 'sheet-backdrop';
  const sheet = document.createElement('div');
  sheet.className = `sheet${full ? ' full' : ''}`;
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.innerHTML = `<div class="sheet-head"><h2></h2><span class="sheet-extra"></span><button type="button" class="icon-btn" data-close aria-label="Đóng">${ICONS.close}</button></div><div class="sheet-body${flush ? ' flush' : ''}"></div>`;
  const h2 = sheet.querySelector('h2');
  const setTitle = (t, s = '') => {
    h2.innerHTML = `${esc(t)}${s ? `<span class="sub">${esc(s)}</span>` : ''}`;
  };
  setTitle(title, sub);
  if (headExtra) sheet.querySelector('.sheet-extra').append(headExtra);
  const bodyEl = sheet.querySelector('.sheet-body');
  if (body) bodyEl.append(body);
  host().append(backdrop, sheet);
  requestAnimationFrame(() => {
    backdrop.classList.add('open');
    sheet.classList.add('open');
  });

  const entry = {
    el: sheet,
    sheet,
    backdrop,
    body: bodyEl,
    onClose,
    cleanups: [],
    setTitle,
    onCleanup(fn) {
      entry.cleanups.push(fn);
    },
    close() {
      if (entry.hidden || !stack.includes(entry)) return;
      // sheet trên cùng (không tính sheet đã ẩn): lùi history để popstate đóng, giữ history khớp với stack.
      // sheet nằm dưới: ẩn ngay, mục history của nó được gỡ khi lùi tới
      const visibleTop = [...stack].reverse().find((x) => !x.hidden);
      if (visibleTop === entry) {
        const idx = stack.indexOf(entry);
        history.go(idx - stack.length);
      } else hide(entry);
    },
  };
  stack.push(entry);
  history.pushState({ sheet: stack.length }, '');
  backdrop.addEventListener('click', () => entry.close());
  sheet.querySelector('[data-close]').addEventListener('click', () => entry.close());
  return entry;
}

// Đóng mọi sheet, xong mới resolve (dùng trước khi chuyển tab)
export function closeAllSheets() {
  if (!stack.length) return Promise.resolve();
  return new Promise((resolve) => {
    waiters.push(resolve);
    history.go(-stack.length);
  });
}

export const sheetCount = () => stack.filter((x) => !x.hidden).length;

// Menu dạng danh sách. items: [{ label, icon?, danger?, onClick }]
export function actionSheet({ title = '', sub = '', items }) {
  const list = document.createElement('div');
  const s = openSheet({ title, sub, body: list, flush: true });
  for (const it of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `menu-item${it.danger ? ' danger' : ''}`;
    b.innerHTML = `${it.icon ? ICONS[it.icon] ?? '' : ''}<span>${esc(it.label)}</span>`;
    b.addEventListener('click', async () => {
      if (it.keepOpen) return it.onClick?.();
      await new Promise((r) => {
        s.onClose = r;
        s.close();
      });
      it.onClick?.();
    });
    list.append(b);
  }
  return s;
}

// Hộp xác nhận. Trả Promise<boolean>
export function confirmSheet({ title = 'Xác nhận', body, okText = 'Xác nhận', okClass = 'btn-primary', cancelText = 'Huỷ' }) {
  return new Promise((resolve) => {
    let result = false;
    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '14px';
    if (typeof body === 'string') wrap.insertAdjacentHTML('beforeend', body);
    else if (body) wrap.append(body);
    const row = document.createElement('div');
    row.className = 'btn-row';
    row.innerHTML = `<button type="button" class="btn" data-no>${esc(cancelText)}</button><button type="button" class="btn ${okClass}" data-ok>${esc(okText)}</button>`;
    wrap.append(row);
    const s = openSheet({ title, body: wrap, onClose: () => resolve(result) });
    row.querySelector('[data-no]').addEventListener('click', () => s.close());
    row.querySelector('[data-ok]').addEventListener('click', () => {
      result = true;
      s.close();
    });
  });
}
