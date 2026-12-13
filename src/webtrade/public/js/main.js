// Khởi động app: đăng nhập, khung app (thanh trên, 5 tab dưới), luồng SSE, chuyển tab, service worker
import { S, on, emit, prefs, applyHello, applyState, applyAccount, applyTicks, applyInfo } from './store.js';
import { getJson, postJson, openStream, closeStream, syncClock, isMine } from './api.js';
import { ICONS } from './icons.js';
import { esc } from './format.js';
import { toast } from './ui/toast.js';
import { closeAllSheets } from './ui/sheet.js';
import * as quotes from './views/quotes.js';
import * as chart from './views/chart.js';
import * as tradeView from './views/trade.js';
import * as historyView from './views/history.js';
import * as settings from './views/settings.js';

const TABS = [
  ['quotes', 'Báo giá', quotes],
  ['chart', 'Biểu đồ', chart],
  ['trade', 'Giao dịch', tradeView],
  ['history', 'Lịch sử', historyView],
  ['settings', 'Cài đặt', settings],
];
const VIEWS = Object.fromEntries(TABS.map(([k, , v]) => [k, v]));
const $ = (id) => document.getElementById(id);

let current = null;
let started = false;

function applyTheme() {
  document.documentElement.dataset.theme = prefs.theme === 'light' ? 'light' : 'dark';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', prefs.theme === 'light' ? '#ffffff' : '#101318');
}

// ===== Thanh trên cùng =====
function renderAppbar() {
  const view = VIEWS[current];
  const bar = view?.appbar?.() ?? {};
  const title = $('appbar-title');
  title.replaceChildren();
  if (bar.title instanceof Node) title.append(bar.title);
  else title.textContent = bar.title ?? '';
  $('appbar-left').replaceChildren(...(bar.left ?? []));
  $('appbar-right').replaceChildren(...(bar.right ?? []));
}

function updateChrome() {
  const badge = $('mode-badge');
  const label = { dry: 'CHẠY THỬ', mock: 'GIẢ LẬP', 'mock-dry': 'GIẢ LẬP · THỬ' }[S.mode];
  badge.hidden = !label;
  badge.textContent = label ?? '';
  badge.className = `badge${S.mode?.startsWith('mock') ? ' mock' : ''}`;
  const dot = $('conn-dot');
  let state = 'on';
  if (S.sse !== 'open' || !S.ready) state = 'off';
  else if (S.conn.events === 'off' || S.conn.ticks === 'off') state = 'off';
  else if (S.conn.events === 'poll' || S.conn.ticks === 'poll') state = 'poll';
  dot.className = `conn-dot ${state}`;
  dot.title = { on: 'Đang kết nối', off: 'Mất kết nối', poll: 'Kết nối dự phòng' }[state];
  const banner = $('banner');
  let text = '';
  let error = false;
  if (S.sse !== 'open') text = 'Mất kết nối tới server, đang thử lại…';
  else if (!S.ready) {
    text = S.bootError ? `Chưa kết nối được Exness: ${S.bootError}` : 'Đang kết nối Exness…';
    error = Boolean(S.bootError);
  } else if (S.conn.events === 'off') text = 'Mất luồng sự kiện Exness, đang kết nối lại…';
  else if (S.conn.ticks === 'off') text = 'Mất luồng giá Exness, đang kết nối lại…';
  banner.hidden = !text;
  banner.textContent = text;
  banner.className = `banner${error ? ' error' : ''}`;
}

// ===== Tab =====
function showTab(tab) {
  if (!VIEWS[tab]) tab = 'quotes';
  if (current === tab) return;
  if (current) VIEWS[current].hide?.();
  current = tab;
  for (const v of document.querySelectorAll('.view')) v.classList.toggle('active', v.dataset.tab === tab);
  for (const b of document.querySelectorAll('.tab')) {
    b.classList.toggle('active', b.dataset.tab === tab);
    b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false');
  }
  document.body.className = `tab-${tab}`;
  // đổi tab không tạo mục history: nút Back chỉ dùng để đóng sheet
  history.replaceState(history.state, '', `#${tab}`);
  renderAppbar();
  VIEWS[tab].show?.();
}

function buildTabbar() {
  $('tabbar').innerHTML = TABS.map(([k, label]) => `<button type="button" class="tab" data-tab="${k}">${ICONS[k]}<span>${esc(label)}</span></button>`).join('');
  $('tabbar').addEventListener('click', (e) => {
    const b = e.target.closest('.tab');
    if (b) showTab(b.dataset.tab);
  });
}

// ===== Luồng SSE =====
const NOTICE_TONE = { buy: 'buy', sell: 'sell', profit: 'profit', loss: 'loss', error: 'error', neutral: 'info' };
const handlers = {
  hello(d) {
    syncClock(d.now);
    applyHello(d);
    updateChrome();
    if (current) renderAppbar();
  },
  state: (d) => applyState(d),
  account: (d) => applyAccount(d),
  ticks: (d) => applyTicks(d),
  info: (d) => applyInfo(d),
  conn(d) {
    S.conn = d;
    emit('conn');
  },
  clock: (d) => syncClock(d.now),
  watchlist(d) {
    S.watchlist = d;
    emit('watchlist');
  },
  notice(n) {
    // lệnh do chính máy này gửi đã có toast kết quả riêng
    if (isMine(n.idem)) return;
    toast(n.text, NOTICE_TONE[n.tone] ?? 'info', n.tone === 'error' ? 8000 : 5000);
  },
};

function startApp() {
  $('login').hidden = true;
  $('app').hidden = false;
  if (!started) {
    started = true;
    buildTabbar();
    for (const [k, , v] of TABS) v.mount($(`view-${k}`));
    on('sse', updateChrome);
    on('conn', updateChrome);
    on('appbar', renderAppbar);
    on('prefs', (k) => k === 'theme' && applyTheme());
    on('navigate', ({ tab }) => closeAllSheets().then(() => showTab(tab)));
  }
  const tab = location.hash.slice(1);
  current = null;
  showTab(VIEWS[tab] ? tab : 'quotes');
  openStream(handlers);
  updateChrome();
}

// ===== Đăng nhập =====
function showLogin(message = '') {
  closeStream();
  $('app').hidden = true;
  $('login').hidden = false;
  $('login-error').textContent = message;
  setTimeout(() => $('login-password').focus(), 50);
}

$('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('login-password');
  const btn = $('login').querySelector('button[type="submit"]');
  btn.disabled = true;
  $('login-error').textContent = '';
  try {
    await postJson('/api/login', { password: input.value });
    input.value = '';
    startApp();
  } catch (err) {
    $('login-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

on('unauthorized', () => {
  closeAllSheets();
  showLogin('Phiên đăng nhập đã hết, đăng nhập lại');
});
on('logout', () => {
  closeAllSheets();
  showLogin();
});

// ===== Service worker (cần HTTPS hoặc localhost) =====
function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  if (location.protocol !== 'https:' && !local) return;
  navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('Không đăng ký được service worker', err));
}

async function boot() {
  applyTheme();
  if (history.state?.sheet) history.replaceState(null, '', location.href); // tải lại trang khi đang mở sheet
  registerSW();
  let authed = false;
  try {
    authed = (await getJson('/api/me')).authed;
  } catch (err) {
    $('splash').hidden = true;
    showLogin(err.message);
    return;
  }
  $('splash').hidden = true;
  if (authed) startApp();
  else showLogin();
}

boot();
