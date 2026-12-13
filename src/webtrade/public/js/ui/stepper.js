// Ô số có nút − / + (giữ nút để lặp). Bàn phím số thập phân, tự đổi dấu phẩy thành dấu chấm.
// allowEmpty: để trống = không đặt (SL/TP). base(): giá trị bắt đầu khi ô đang trống mà bấm −/+
import { parseNum } from '../format.js';

export function stepper({ value = null, step, digits, min = null, placeholder = '', clearable = false, base = null, onChange = null, label = '' }) {
  const root = document.createElement('div');
  root.className = 'stepper';
  root.innerHTML = `<button type="button" data-d="-1" aria-label="Giảm ${label}">−</button><input inputmode="decimal" autocomplete="off" enterkeyhint="done" aria-label="${label}"><button type="button" data-d="1" aria-label="Tăng ${label}">+</button>`;
  const input = root.querySelector('input');
  input.placeholder = placeholder;
  let cfg = { step, digits, min };
  const fmt = (v) => (v == null || Number.isNaN(v) ? '' : Number(v).toFixed(cfg.digits));
  input.value = fmt(value);

  const get = () => parseNum(input.value); // null | số | NaN
  // ô trống thì ẩn nút ✕ (đỡ chiếm chỗ)
  const mark = () => root.classList.toggle('no-value', input.value.trim() === ''); // không dùng tên .empty: trùng class chung (padding lớn)
  const fire = () => onChange?.(get());
  const set = (v, notify = true) => {
    input.value = fmt(v);
    mark();
    if (notify) fire();
  };
  mark();

  function bump(dir) {
    let v = get();
    if (v == null || Number.isNaN(v)) {
      v = typeof base === 'function' ? base() : base;
      if (v == null) return;
    } else v += dir * cfg.step;
    v = Number(v.toFixed(cfg.digits));
    if (cfg.min != null && v < cfg.min) v = cfg.min;
    set(v);
  }

  for (const b of root.querySelectorAll('button[data-d]')) {
    let hold = null;
    let rep = null;
    const stop = () => {
      clearTimeout(hold);
      clearInterval(rep);
      hold = rep = null;
    };
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault(); // giữ bàn phím đóng, không cướp focus
      const d = Number(b.dataset.d);
      bump(d);
      hold = setTimeout(() => {
        rep = setInterval(() => bump(d), 70);
      }, 420);
    });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, stop);
    b.addEventListener('click', (e) => {
      e.preventDefault();
      if (e.detail === 0) bump(Number(b.dataset.d)); // bấm bằng bàn phím (Enter/Space): không có pointerdown
    });
  }

  if (clearable) {
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'clear';
    x.setAttribute('aria-label', `Xoá ${label}`);
    x.textContent = '✕';
    x.addEventListener('click', () => set(null));
    root.insertBefore(x, root.lastElementChild);
  }

  input.addEventListener('input', () => {
    if (input.value.includes(',')) input.value = input.value.replace(/,/g, '.');
    mark();
    fire();
  });
  input.addEventListener('blur', () => {
    const v = get();
    if (v != null && !Number.isNaN(v)) input.value = fmt(v);
  });

  return {
    el: root,
    input,
    get,
    set,
    setInvalid(bad) {
      root.classList.toggle('invalid', Boolean(bad));
    },
    configure(next) {
      cfg = { ...cfg, ...next };
    },
  };
}
