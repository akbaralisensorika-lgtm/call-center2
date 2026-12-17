// Minimal STUN mijozi (RFC 5389): UDP soket uchun tashqi (public) IP:port ni aniqlaydi.
// NAT/router ortida bo'lsak, SDP'da shu manzilni ko'rsatamiz — shunda ovoz bizga yetib keladi.

const crypto = require('crypto');
const dns = require('dns').promises;

const MAGIC = 0x2112a442;

async function stunBinding(socket, server = 'stun.l.google.com', port = 19302, timeoutMs = 1500) {
  let host = server;
  try { host = (await dns.lookup(server, { family: 4 })).address; } catch { return null; }
  const tid = crypto.randomBytes(12);
  const req = Buffer.alloc(20);
  req.writeUInt16BE(0x0001, 0);          // Binding Request
  req.writeUInt16BE(0, 2);               // uzunlik
  req.writeUInt32BE(MAGIC, 4);
  tid.copy(req, 8);

  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(resend);
      socket.removeListener('message', onMsg);
      resolve(v);
    };
    const onMsg = (msg) => {
      if (msg.length < 20 || msg.readUInt16BE(0) !== 0x0101 || !msg.subarray(8, 20).equals(tid)) return;
      let off = 20;
      const end = 20 + msg.readUInt16BE(2);
      while (off + 4 <= end) {
        const type = msg.readUInt16BE(off);
        const len = msg.readUInt16BE(off + 2);
        const v = off + 4;
        if ((type === 0x0020 || type === 0x0001) && msg[v + 1] === 0x01) {
          const xor = type === 0x0020;
          const p = msg.readUInt16BE(v + 2) ^ (xor ? MAGIC >>> 16 : 0);
          const ipNum = msg.readUInt32BE(v + 4) ^ (xor ? MAGIC : 0);
          const ip = [24, 16, 8, 0].map((s) => (ipNum >>> s) & 255).join('.');
          return finish({ ip, port: p });
        }
        off = v + len + ((4 - (len % 4)) % 4);
      }
    };
    socket.on('message', onMsg);
    const send = () => socket.send(req, port, host, () => {});
    send();
    const resend = setInterval(send, 400);
    const timer = setTimeout(() => finish(null), timeoutMs);
  });
}

/** STUN javob paketimi? (RTP/SIP oqimidan ajratish uchun) */
const isStun = (msg) => msg.length >= 20 && msg[0] < 2 && msg.readUInt32BE(4) === MAGIC;

module.exports = { stunBinding, isStun };
