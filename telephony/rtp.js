// RTP ovoz sessiyasi: telefon ovozini qabul qilish (G.711 -> PCM) va har 20 ms da ovoz yuborish.

const dgram = require('dgram');
const crypto = require('crypto');
const EventEmitter = require('events');
const g711 = require('./g711');
const { isStun } = require('./stun');

const FRAME_BYTES = 160;   // 20 ms @ 8 kHz
const FRAME_MS = 20;

let nextPort = 0;

class RtpSession extends EventEmitter {
  constructor({ portMin = 10000, portMax = 10200 } = {}) {
    super();
    this.portMin = portMin;
    this.portMax = portMax;
    this.codec = 'PCMU';
    this.payloadType = 0;
    this.dtmfPayloadType = null;
    this.remote = null;         // { address, port }
    this.latched = false;       // simmetrik RTP: birinchi kelgan paket manziliga moslashamiz
    this.queue = [];            // yuboriladigan G.711 baytlar (Buffer bo'laklari)
    this.queued = 0;
    this.playing = false;
    this.seq = crypto.randomInt(0, 65535);
    this.ts = crypto.randomInt(0, 2 ** 31);
    this.ssrc = crypto.randomInt(1, 2 ** 31);
    this.marker = true;
    this.lastDtmfTs = null;
    this.packetsIn = 0;
    this.closed = false;
  }

  /** Bo'sh portga ulanadi (juft raqamli port, RTP an'anasi bo'yicha) */
  async bind() {
    const span = Math.floor((this.portMax - this.portMin) / 2);
    for (let i = 0; i < span; i++) {
      const port = this.portMin + ((nextPort + i) % span) * 2;
      try {
        await new Promise((resolve, reject) => {
          const s = dgram.createSocket('udp4');
          s.once('error', (e) => { s.close(); reject(e); });
          s.bind(port, () => { s.removeAllListeners('error'); this.socket = s; resolve(); });
        });
        nextPort = (nextPort + i + 1) % span;
        this.port = port;
        this.socket.on('message', (msg, rinfo) => this._onPacket(msg, rinfo));
        this.socket.on('error', (e) => console.warn('[RTP] soket xatosi:', e.message));
        return port;
      } catch { /* band — keyingisi */ }
    }
    throw new Error(`RTP uchun bo'sh port topilmadi (${this.portMin}-${this.portMax})`);
  }

  setRemote(address, port) {
    this.remote = { address, port };
  }

  setCodec(codec, payloadType, dtmfPayloadType) {
    this.codec = codec;
    this.payloadType = payloadType;
    this.dtmfPayloadType = dtmfPayloadType ?? null;
  }

  _onPacket(msg, rinfo) {
    if (this.closed || msg.length < 12 || isStun(msg)) return;
    if ((msg[0] >> 6) !== 2) return;                   // RTP versiya 2 emas
    const pt = msg[1] & 0x7f;
    if (pt >= 72 && pt <= 76) return;                  // RTCP
    // NAT ortidagi telefon uchun: ovozni aslida kelayotgan manzilga yuboramiz
    if (!this.latched || this.remote?.address !== rinfo.address || this.remote?.port !== rinfo.port) {
      if (!this.latched || this.packetsIn < 50) {
        this.remote = { address: rinfo.address, port: rinfo.port };
        this.latched = true;
      }
    }
    this.packetsIn++;
    const cc = msg[0] & 0x0f;
    let off = 12 + cc * 4;
    if (msg[0] & 0x10) {                               // header kengaytmasi
      if (msg.length < off + 4) return;
      off += 4 + msg.readUInt16BE(off + 2) * 4;
    }
    let end = msg.length;
    if (msg[0] & 0x20) end -= msg[msg.length - 1];     // padding
    if (off >= end) return;
    const payload = msg.subarray(off, end);

    if (pt === this.payloadType) {
      this.emit('audio', g711.decode(payload, this.codec));
    } else if (this.dtmfPayloadType !== null && pt === this.dtmfPayloadType && payload.length >= 4) {
      const ts = msg.readUInt32BE(4);
      const isEnd = (payload[1] & 0x80) !== 0;
      if (isEnd && ts !== this.lastDtmfTs) {
        this.lastDtmfTs = ts;
        this.emit('dtmf', '0123456789*#ABCD'[payload[0]] || '?');
      }
    }
  }

  /** Yuborishni boshlaydi: navbatda ovoz bo'lmasa — jimlik yuboriladi (NAT ochiq tursin) */
  start() {
    if (this.timer) return;
    this.startAt = process.hrtime.bigint();
    this.sent = 0;
    this.timer = setInterval(() => this._tick(), 10);
  }

  _tick() {
    if (this.closed || !this.remote) return;
    const elapsedMs = Number(process.hrtime.bigint() - this.startAt) / 1e6;
    let due = Math.floor(elapsedMs / FRAME_MS) - this.sent;
    if (due > 10) { this.sent += due - 1; due = 1; }   // tizim qotib qolgan bo'lsa — yetishib olishga urinmaymiz
    while (due-- > 0) {
      this.sent++;
      this._sendFrame(this._nextFrame());
    }
  }

  _nextFrame() {
    if (this.queued === 0) {
      if (this.playing) {
        this.playing = false;
        this.marker = true;
        this.emit('drain');
      }
      return Buffer.alloc(FRAME_BYTES, g711.SILENCE[this.codec]);
    }
    const frame = Buffer.alloc(FRAME_BYTES, g711.SILENCE[this.codec]);
    let filled = 0;
    while (filled < FRAME_BYTES && this.queue.length) {
      const head = this.queue[0];
      const n = Math.min(head.length, FRAME_BYTES - filled);
      head.copy(frame, filled, 0, n);
      filled += n;
      if (n === head.length) this.queue.shift();
      else this.queue[0] = head.subarray(n);
    }
    this.queued -= filled;
    return frame;
  }

  _sendFrame(payload) {
    const h = Buffer.alloc(12);
    h[0] = 0x80;
    h[1] = (this.marker ? 0x80 : 0) | this.payloadType;
    this.marker = false;
    h.writeUInt16BE(this.seq, 2);
    h.writeUInt32BE(this.ts >>> 0, 4);
    h.writeUInt32BE(this.ssrc, 8);
    this.seq = (this.seq + 1) & 0xffff;
    this.ts = (this.ts + FRAME_BYTES) >>> 0;
    this.socket.send(Buffer.concat([h, payload]), this.remote.port, this.remote.address, () => {});
  }

  /** Ovoz qo'shish. ulawBuf — ElevenLabs'dan kelgan μ-law baytlar */
  playUlaw(ulawBuf) {
    if (this.closed || !ulawBuf.length) return;
    const buf = this.codec === 'PCMA' ? g711.ulawToAlawBuf(ulawBuf) : ulawBuf;
    if (!this.playing) { this.playing = true; this.marker = true; }
    this.queue.push(Buffer.from(buf));
    this.queued += buf.length;
  }

  /** Navbatdagi barcha ovoz yuborilib bo'lguncha kutish */
  waitDrain() {
    if (!this.playing && this.queued === 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { this.off('drain', done); this.off('cleared', done); this.off('closed', done); resolve(); };
      this.on('drain', done); this.on('cleared', done); this.on('closed', done);
    });
  }

  /** Gapirish to'xtatiladi (mijoz gapni bo'lganda) */
  clearPlayback() {
    this.queue = [];
    this.queued = 0;
    if (this.playing) { this.playing = false; this.marker = true; this.emit('cleared'); }
  }

  get isPlaying() { return this.playing; }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.emit('closed');
    try { this.socket?.close(); } catch {}
  }
}

module.exports = { RtpSession, FRAME_BYTES };
