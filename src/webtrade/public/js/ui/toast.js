// Thông báo ngắn trên đầu màn hình. tone: info | ok | error | warn | buy | sell | profit | loss
export function toast(text, tone = 'info', ms = 4000) {
  const box = document.getElementById('toasts');
  const t = document.createElement('div');
  t.className = `toast ${tone}`;
  t.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  t.textContent = text;
  box.prepend(t);
  while (box.children.length > 4) box.lastElementChild.remove();
  requestAnimationFrame(() => t.classList.add('show'));
  const kill = () => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 200);
  };
  const timer = setTimeout(kill, ms);
  t.addEventListener('click', () => {
    clearTimeout(timer);
    kill();
  });
}
