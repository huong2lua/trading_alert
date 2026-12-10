// Web vào lệnh (server: src/web/server.js).
// Tin M15 đến qua SSE /api/stream (status, history, candle); lệnh gửi POST /api/command, trả lời dạng HTML kiểu Telegram.
'use strict';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

const MAX_REPLIES = 30;
const NEAR_BOTTOM_PX = 80;
const BASE_TITLE = document.title;
const finePointer = matchMedia('(pointer: fine)').matches; // có chuột => điền lệnh xong focus ô nhập (điện thoại thì không bật bàn phím)

const state = {
  es: null, // EventSource đang mở
  lastId: 0, // id tin M15 mới nhất đã nhận (Unix ms)
  offset: 0, // giờ server − giờ máy (ms), bù vào ts của lệnh
  keepMs: 48 * 3_600_000,
  tab: 'all',
  unread: { all: 0, star: 0 },
  hiddenNew: 0, // tin mới lúc trang nằm nền, hiện trên tiêu đề tab
  sent: [], // lệnh đã gửi, mới trước: ↑/↓ để gọi lại
  sentPos: -1,
  eaCount: 0,
  defaultPair: 'XAUUSD',
};
const ids = new Set(); // id tin đang hiện, bỏ trùng khi kết nối lại

const feed = $('feed');
const input = $('cmd');

// ===== Đăng nhập =====

// true = đã đăng nhập, false = chưa (401), null = không hỏi được server
async function authState() {
  try {
    const r = await fetch('/api/me', { cache: 'no-store' });
    if (r.status === 401) return false;
    return r.ok ? true : null;
  } catch {
    return null;
  }
}

function showLogin() {
  state.es?.close();
  state.es = null;
  $('app').hidden = true;
  $('login').hidden = false;
  $('password').focus();
}

function showApp() {
  $('login').hidden = true;
  $('app').hidden = false;
  connect();
}

const postJson = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

$('login-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const err = $('login-error');
  err.textContent = '';
  try {
    const r = await postJson('/api/login', { password: $('password').value });
    if (r.ok) {
      $('password').value = '';
      return showApp();
    }
    err.textContent = (await r.json().catch(() => ({}))).error || `Lỗi ${r.status}`;
  } catch {
    err.textContent = 'Không kết nối được server.';
  }
});

$('logout').addEventListener('click', async () => {
  await postJson('/api/logout', {}).catch(() => {});
  showLogin();
});

// ===== SSE =====

function setConn(s) {
  const dot = $('conn');
  dot.className = `dot ${s}`;
  dot.title = { on: 'Đang nhận tin', off: 'Mất kết nối, đang thử lại…' }[s] ?? 'Đang kết nối…';
}

function connect() {
  state.es?.close();
  setConn('');
  const es = new EventSource(`/api/stream?since=${state.lastId}`);
  state.es = es;
  es.addEventListener('open', () => setConn('on'));
  es.addEventListener('status', (ev) => applyStatus(JSON.parse(ev.data)));
  // lần đầu: cả lịch sử; kết nối lại: các tin bị lỡ (tính là tin mới)
  es.addEventListener('history', (ev) => addEntries(JSON.parse(ev.data), ids.size === 0));
  es.addEventListener('candle', (ev) => addEntries([JSON.parse(ev.data)], false));
  es.addEventListener('error', () => {
    if (state.es !== es) return;
    setConn('off');
    if (es.readyState !== EventSource.CLOSED) return; // mất mạng: trình duyệt tự thử lại
    // Server trả lỗi (vd 401 hết phiên) => trình duyệt thôi thử lại, tự xem nên đăng nhập lại hay chờ
    state.es = null;
    authState().then((ok) => (ok === false ? showLogin() : setTimeout(reconnectIfNeeded, 5000)));
  });
}

function reconnectIfNeeded() {
  if ($('app').hidden) return;
  if (!state.es || state.es.readyState === EventSource.CLOSED) connect();
}

// Điện thoại có thể cắt kết nối khi trang nằm nền: quay lại là nối lại ngay
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  state.hiddenNew = 0;
  updateTitle();
  reconnectIfNeeded();
});
window.addEventListener('pageshow', reconnectIfNeeded);

function applyStatus(s) {
  state.offset = s.now - Date.now();
  state.keepMs = s.keepHours * 3_600_000;
  state.eaCount = s.eas.length;
  state.defaultPair = s.pairs[0];
  document.querySelector('.title').textContent = s.label;

  const ea = $('ea');
  ea.textContent = `EA ${s.eas.length}`;
  ea.title = s.eas.length ? s.eas.join('\n') : 'Không có EA nào đang kết nối';
  ea.classList.toggle('warn', s.eas.length === 0);
  $('settings').textContent = `TP ${s.tpR}R · EXP ${s.expMin > 0 ? `${s.expMin}p` : 'GTC'}`;

  const pair = $('pair');
  if (!pair.options.length) {
    for (const p of s.pairs) pair.append(new Option(p, p));
    pair.append(new Option('ALL (mọi cặp)', 'ALL'));
  }
}

// ===== Feed =====

const nearBottom = (box) => box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_BOTTOM_PX;
const scrollBottom = (box) => {
  box.scrollTop = box.scrollHeight;
};

function renderButtons(rows) {
  const kb = el('div', 'kb');
  for (const row of rows) {
    const line = el('div', 'kb-row');
    for (const b of row) {
      const btn = el('button', b.cmd ? 'kb-btn cmd' : 'kb-btn copy', b.text);
      btn.type = 'button';
      btn.dataset.value = b.value;
      if (b.cmd) btn.dataset.cmd = '1';
      btn.title = b.cmd ? `Điền lệnh: ${b.value}` : `Copy: ${b.value}`;
      line.append(btn);
    }
    kb.append(line);
  }
  return kb;
}

function renderEntry(e) {
  const card = el('article', e.forward ? 'msg star' : 'msg');
  card.dataset.id = e.id;
  const body = el('div', 'body');
  body.innerHTML = e.html; // HTML kiểu Telegram do server dựng (b, code), như tin trên kênh
  card.append(body);
  if (e.buttons?.length) card.append(renderButtons(e.buttons));
  return card;
}

function addEntries(list, initial) {
  const stick = initial || nearBottom(feed);
  for (const e of list) {
    if (ids.has(e.id)) continue;
    ids.add(e.id);
    const card = renderEntry(e);
    if (e.id > state.lastId) feed.append(card);
    else {
      // tin bù (server dựng lại nến bị lỡ) cũ hơn tin đang hiện: chèn đúng chỗ theo thời gian
      const next = [...feed.querySelectorAll('.msg')].find((m) => Number(m.dataset.id) > e.id);
      feed.insertBefore(card, next ?? null);
    }
    state.lastId = Math.max(state.lastId, e.id);
    if (!initial) countNew(e);
  }
  prune();
  updateEmpty();
  if (stick) scrollBottom(feed);
}

// Bỏ tin quá 2 ngày khi trang mở lâu (tin xếp theo id tăng dần)
function prune() {
  const from = Date.now() + state.offset - state.keepMs;
  for (const card of feed.querySelectorAll('.msg')) {
    const id = Number(card.dataset.id);
    if (id >= from) break;
    ids.delete(id);
    card.remove();
  }
}

function updateEmpty() {
  const star = state.tab === 'star';
  const empty = $('empty');
  empty.hidden = Boolean(feed.querySelector(star ? '.msg.star' : '.msg'));
  empty.textContent = star ? 'Chưa có tín hiệu ⭐ nào trong 2 ngày qua.' : 'Chưa có tin nào trong 2 ngày qua.';
}

// Đang xem kênh ⭐ thì tin thường mới là "chưa xem" ở kênh Tất cả; kênh Tất cả thì thấy hết
function countNew(e) {
  if (state.tab === 'star' && !e.forward) state.unread.all++;
  if (document.hidden) state.hiddenNew++;
  renderBadges();
  updateTitle();
}

function renderBadges() {
  for (const tab of document.querySelectorAll('.tab')) {
    const n = state.unread[tab.dataset.tab];
    const badge = tab.querySelector('.badge');
    badge.hidden = n === 0;
    badge.textContent = n;
  }
}

const updateTitle = () => {
  document.title = state.hiddenNew ? `(${state.hiddenNew}) ${BASE_TITLE}` : BASE_TITLE;
};

function setTab(tab) {
  state.tab = tab;
  state.unread[tab] = 0;
  for (const b of document.querySelectorAll('.tab')) b.classList.toggle('active', b.dataset.tab === tab);
  feed.classList.toggle('only-star', tab === 'star');
  renderBadges();
  updateEmpty();
  scrollBottom(feed);
}

for (const b of document.querySelectorAll('.tab')) b.addEventListener('click', () => setTab(b.dataset.tab));

// ===== Copy, điền lệnh =====

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.hidden = true;
  }, 1800);
}

// navigator.clipboard chỉ có trên HTTPS/localhost; mở bằng IP:port thì dùng textarea + execCommand (phải chạy ngay trong lúc bấm)
async function copy(text) {
  let ok = false;
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {}
  }
  if (!ok) {
    const ta = el('textarea', 'clip');
    ta.value = text;
    ta.readOnly = true; // không bật bàn phím điện thoại
    document.body.append(ta);
    ta.focus({ preventScroll: true }); // không focus thì execCommand không thấy vùng chọn
    ta.select();
    ta.setSelectionRange(0, text.length);
    try {
      ok = document.execCommand('copy');
    } catch {}
    ta.remove();
  }
  toast(ok ? `Đã copy: ${text.length > 48 ? `${text.slice(0, 48)}…` : text}` : 'Không copy được');
}

let flashTimer;
function fillCommand(value) {
  input.value = value;
  input.classList.add('flash');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => input.classList.remove('flash'), 1200);
  if (finePointer) {
    input.focus();
    input.setSelectionRange(value.length, value.length);
  }
  toast('Đã điền lệnh: kiểm tra rồi bấm Gửi');
}

// Nút dưới tin / dưới trả lời: nút lệnh => điền ô lệnh, nút giá => copy. Bấm <code> => copy như Telegram
document.addEventListener('click', (ev) => {
  const btn = ev.target.closest('.kb-btn');
  if (btn) return btn.dataset.cmd ? fillCommand(btn.dataset.value) : copy(btn.dataset.value);
  const code = ev.target.closest('.body code, .reply .a code');
  if (code) copy(code.textContent);
});

// ===== Gửi lệnh =====

function addReply(text) {
  const box = $('replies');
  const item = el('div', 'reply');
  const answer = el('div', 'a');
  const extra = el('div');
  item.append(el('div', 'q', text), answer, extra);
  box.append(item);
  box.hidden = false;
  while (box.children.length > MAX_REPLIES) box.firstElementChild.remove();

  const set = (cls, fill) => {
    item.className = `reply ${cls}`;
    answer.replaceChildren();
    extra.replaceChildren();
    fill();
    scrollBottom(box);
  };
  return {
    pending: () => set('pending', () => (answer.textContent = 'Đang gửi…')),
    done: (data) =>
      set(data.level, () => {
        answer.innerHTML = data.html; // HTML kiểu Telegram do server dựng
        if (data.buttons?.length) extra.append(renderButtons(data.buttons));
      }),
    fail: (msg, retry) =>
      set('warn', () => {
        answer.textContent = `⚠️ ${msg}`;
        if (!retry) return;
        const b = el('button', 'retry', 'Gửi lại');
        b.type = 'button';
        b.addEventListener('click', retry, { once: true });
        extra.append(b);
      }),
  };
}

async function post(payload, item) {
  item.pending();
  try {
    const r = await postJson('/api/command', payload);
    if (r.status === 401) {
      item.fail('Hết phiên đăng nhập: đăng nhập lại rồi gửi lại lệnh.');
      return showLogin();
    }
    const data = await r.json();
    if (!r.ok) return item.fail(data.error || `Lỗi ${r.status}`);
    item.done(data);
  } catch {
    // Không biết lệnh đã tới server chưa. Gửi lại dùng đúng reqId cũ: đã tới thì server trả lại kết quả cũ, không bắn 2 lần
    item.fail('Không nhận được trả lời (mất mạng?). Lệnh có thể đã tới EA: kiểm tra MT5, hoặc bấm Gửi lại (không bị gửi trùng).', () =>
      post(payload, item),
    );
  }
}

function sendCommand(raw) {
  const text = raw.trim();
  if (!text) return;
  state.sent = [text, ...state.sent.filter((t) => t !== text)].slice(0, 30);
  state.sentPos = -1;
  const reqId = Date.now().toString(36) + Math.random().toString(36).slice(2, 10); // HTTP thường không có crypto.randomUUID
  post({ text, reqId, ts: Date.now() + state.offset }, addReply(text));
}

// Xoá ô ngay khi gửi: Enter 2 lần không thành 2 lệnh. Lệnh /liq, /range chậm cũng không chặn lệnh trade gửi sau
$('cmd-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const text = input.value;
  input.value = '';
  sendCommand(text);
});

input.addEventListener('keydown', (ev) => {
  if ((ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') || !state.sent.length) return;
  ev.preventDefault();
  const step = ev.key === 'ArrowUp' ? 1 : -1;
  state.sentPos = Math.max(-1, Math.min(state.sent.length - 1, state.sentPos + step));
  input.value = state.sentPos < 0 ? '' : state.sent[state.sentPos];
});

// BE / CANCEL / CLOSE cho cặp đang chọn (vàng thì không cần tiền tố); CANCEL/CLOSE hỏi lại trước khi gửi
document.querySelector('.quick').addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-quick]');
  if (!btn) return;
  const pair = $('pair').value;
  const text = `${pair && pair !== state.defaultPair ? `${pair} ` : ''}${btn.dataset.quick}`;
  if ('confirm' in btn.dataset && !confirm(`Gửi "${text}" tới ${state.eaCount} EA đang kết nối?`)) return;
  btn.disabled = true; // chống bấm đúp
  setTimeout(() => {
    btn.disabled = false;
  }, 1000);
  sendCommand(text);
});

$('ea').addEventListener('click', () => sendCommand('/ea'));

// ===== Khởi động =====
authState().then((ok) => (ok === false ? showLogin() : showApp()));
