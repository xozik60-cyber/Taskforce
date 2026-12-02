'use strict';
// Авторизация. Сейчас — offline (только ник). UUID считается так же, как у ванильного сервера
// в online-mode=false: UUID v3 от "OfflinePlayer:<ник>", поэтому инвентарь/права привязаны к нику.
const crypto = require('crypto');

const NICK_RE = /^[A-Za-z0-9_]{3,16}$/;

function offlineUUID(name) {
  const b = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  b[6] = (b[6] & 0x0f) | 0x30;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function validateNick(nick) {
  if (!NICK_RE.test(nick || '')) return 'Ник: 3–16 символов, латиница, цифры и _';
  return null;
}

/** Профиль для запуска. mode: "offline" (Microsoft — см. README, требует client_id Azure). */
function getProfile(nick, mode = 'offline') {
  if (mode !== 'offline') throw new Error(`Режим авторизации "${mode}" пока не подключён`);
  return { name: nick, uuid: offlineUUID(nick), accessToken: '0', userType: 'legacy', xuid: '0' };
}

module.exports = { offlineUUID, validateNick, getProfile, NICK_RE };
