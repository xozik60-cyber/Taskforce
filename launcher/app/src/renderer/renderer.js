'use strict';
const $ = (id) => document.getElementById(id);
const nick = $('nick');
const go = $('go');
const label = $('label');
const fill = go.querySelector('.fill');
const msg = $('msg');
const state = $('state');
const stateText = $('stateText');

let installed = false;
let phase = 'ready';
let lastError = null;
let stageText = '';

function setMsg(text, err = false, withLogs = false) {
  msg.className = `msg${err ? ' err' : ''}`;
  msg.textContent = text || '';
  if (withLogs) {
    const a = document.createElement('a');
    a.textContent = ' · логи';
    a.onclick = () => window.tf.openLogs();
    msg.appendChild(a);
  }
}

function setState(cls, text) { state.className = `state ${cls}`; stateText.textContent = text; }

function render() {
  const busy = phase === 'installing' || phase === 'launching';
  go.classList.toggle('busy', busy);
  go.classList.toggle('running', phase === 'running');
  nick.disabled = busy || phase === 'running';
  go.disabled = busy || phase === 'running';
  $('repair').disabled = busy || phase === 'running';
  if (phase === 'installing') { setState('busy', stageText || 'Загрузка…'); return; }   // текст кнопки — проценты
  fill.style.width = '0';
  if (phase === 'launching') { label.textContent = 'Запуск…'; setState('busy', 'Запуск игры…'); }
  else if (phase === 'running') { label.textContent = 'В бою'; setState('play', 'Игра запущена'); }
  else {
    label.textContent = installed ? 'В бой' : 'Установить';
    if (lastError) setState('err', 'Ошибка');
    else if (installed) setState('ok', 'Готов');
    else setState('warn', 'Требуется установка');
  }
}

window.tf.onProgress(({ stage, percent }) => {
  if (phase !== 'installing' && phase !== 'launching') return;
  fill.style.width = `${percent}%`;
  if (phase === 'installing') { label.textContent = `${percent}%`; stageText = stage || ''; setState('busy', stageText); }
});

window.tf.onState((s) => {
  phase = s.phase;
  if (s.installed) installed = true;
  lastError = s.error || null;
  if (s.error) setMsg(s.error, true, true);
  else if (phase === 'ready') setMsg('');
  render();
});

async function act(repair) {
  if (go.disabled) return;
  setMsg(''); lastError = null;
  const res = await window.tf.action(nick.value.trim(), repair);
  if (res && res.error) {
    lastError = res.error;
    const nickErr = /^Ник/.test(res.error);
    setMsg(res.error, true, !nickErr);
    if (nickErr) nick.focus();
    render();
  }
}

$('form').addEventListener('submit', (e) => { e.preventDefault(); act(false); });
// Shift+клик — полная проверка файлов (то же, что «Проверить и починить» в настройках)
go.addEventListener('click', (e) => {
  if (!e.shiftKey || go.disabled) return;
  e.preventDefault(); e.stopImmediatePropagation();
  act(true);
}, true);

nick.addEventListener('input', () => {
  nick.value = nick.value.replace(/[^A-Za-z0-9_]/g, '');
  if (msg.classList.contains('err')) { setMsg(''); lastError = null; render(); }
});
nick.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); nick.blur(); act(false); } });

$('min').onclick = () => window.tf.win('min');
$('close').onclick = () => window.tf.win('close');

// настройки (шестерёнка)
const panel = $('settings');
$('gear').onclick = (e) => { e.stopPropagation(); panel.hidden = !panel.hidden; $('gear').classList.toggle('on', !panel.hidden); };
document.addEventListener('click', (e) => { if (!panel.hidden && !panel.contains(e.target)) { panel.hidden = true; $('gear').classList.remove('on'); } });
$('memory').onchange = () => window.tf.setMemory($('memory').value);
$('repair').onclick = () => { panel.hidden = true; $('gear').classList.remove('on'); act(true); };
$('gamedir').onclick = () => window.tf.openGameDir();
$('logs').onclick = () => window.tf.openLogs();

// оформление с GitHub (картинка карты, эмблема, ссылки)
function applyTheme(t) {
  if (!t) return;
  if (t.images && t.images.map) document.querySelector('.map img').src = t.images.map;
  if (t.images && t.images.emblem) document.querySelector('.emblem').src = t.images.emblem;
  const links = document.querySelectorAll('.link');
  if (t.telegram) links[0].href = t.telegram;
  if (t.discord) links[1].href = t.discord;
}
window.tf.onTheme(applyTheme);
window.tf.onUpdated(() => { if (phase === 'ready') setState('busy', 'Обновление лаунчера…'); });

async function pollStatus() {
  const on = $('online');
  const bars = $('bars');
  try {
    const s = await window.tf.status();
    if (s.online) {
      on.className = 'online';
      on.textContent = s.players ? `ONLINE: ${s.players.online} / ${s.players.max}` : 'ONLINE';
      const ms = s.latency || 0;
      bars.dataset.l = !ms ? 4 : ms < 80 ? 4 : ms < 150 ? 3 : ms < 300 ? 2 : 1;
      bars.title = ms ? `Пинг ${ms} мс` : '';
    } else {
      on.className = 'online off'; on.textContent = 'OFFLINE'; bars.dataset.l = 0; bars.title = 'Сервер недоступен';
    }
  } catch {
    on.className = 'online off'; on.textContent = 'OFFLINE'; bars.dataset.l = 0;
  }
}

(async () => {
  window.tf.theme().then(applyTheme).catch(() => {});
  const init = await window.tf.init();
  installed = init.installed;
  nick.value = init.nick;
  $('memory').value = init.memory || 'auto';
  phase = init.running ? 'running' : 'ready';
  render();
  pollStatus();
  setInterval(pollStatus, (await window.tf.statusInterval()) * 1000);
})();
