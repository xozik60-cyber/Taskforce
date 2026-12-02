'use strict';
// Мониторинг сервера: HTTP-endpoint (если задан) или прямой Minecraft Server List Ping по TCP.
const net = require('net');
const dns = require('dns').promises;

function varint(n) {
  const out = [];
  n >>>= 0;
  do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n);
  return Buffer.from(out);
}

function readVarint(buf, off) {
  let val = 0; let shift = 0; let i = off;
  for (;;) {
    if (i >= buf.length) return null;
    const b = buf[i++];
    val |= (b & 0x7f) << shift;
    if (!(b & 0x80)) return { value: val, size: i - off };
    shift += 7;
    if (shift > 35) throw new Error('varint too big');
  }
}

function packet(id, payload) {
  const body = Buffer.concat([varint(id), payload]);
  return Buffer.concat([varint(body.length), body]);
}

function mcString(s) { const b = Buffer.from(s, 'utf8'); return Buffer.concat([varint(b.length), b]); }

async function resolveTarget(host, port) {
  if (port && port !== 25565) return { host, port };
  try {
    const srv = await dns.resolveSrv(`_minecraft._tcp.${host}`);
    if (srv && srv.length) return { host: srv[0].name, port: srv[0].port };
  } catch { /* SRV нет */ }
  return { host, port: port || 25565 };
}

function slp(host, port, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const sock = net.connect({ host, port });
    let buf = Buffer.alloc(0);
    const done = (res) => { sock.destroy(); resolve(res); };
    sock.setTimeout(timeoutMs, () => done({ online: false }));
    sock.on('error', () => done({ online: false }));
    sock.on('connect', () => {
      const hs = Buffer.concat([varint(763), mcString(host), Buffer.from([port >> 8, port & 0xff]), varint(1)]);
      sock.write(packet(0x00, hs));
      sock.write(packet(0x00, Buffer.alloc(0)));
    });
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      try {
        const len = readVarint(buf, 0);
        if (!len || buf.length < len.size + len.value) return;
        const id = readVarint(buf, len.size);
        const sl = readVarint(buf, len.size + id.size);
        const start = len.size + id.size + sl.size;
        const json = JSON.parse(buf.toString('utf8', start, start + sl.value));
        done({
          online: true,
          players: json.players ? { online: json.players.online, max: json.players.max } : null,
          version: json.version && json.version.name,
          latency: Date.now() - started,
        });
      } catch { done({ online: false }); }
    });
  });
}

async function httpStatus(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { 'Cache-Control': 'no-cache' } });
    if (!res.ok) return { online: false };
    const j = await res.json();
    // Поддерживаем свой формат {online, players:{online,max}} и формат mcsrvstat.us / mcstatus.io
    const p = j.players || {};
    return { online: !!j.online, players: j.online ? { online: p.online ?? p.now ?? 0, max: p.max ?? 0 } : null };
  } catch { return { online: false }; }
}

async function getStatus({ host, port, httpUrl }) {
  if (httpUrl) return httpStatus(httpUrl);
  const t = await resolveTarget(host, port);
  return slp(t.host, t.port);
}

module.exports = { getStatus, slp, httpStatus, varint, readVarint };
