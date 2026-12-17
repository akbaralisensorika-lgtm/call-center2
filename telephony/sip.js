// Minimal SIP foydalanuvchi agenti (UDP): provayderga ro'yxatdan o'tish (REGISTER + digest),
// kiruvchi qo'ng'iroqlarni qabul qilish (INVITE/ACK/BYE/CANCEL) va qo'ng'iroqni yakunlash.

const dgram = require('dgram');
const dns = require('dns').promises;
const crypto = require('crypto');
const EventEmitter = require('events');
const { stunBinding, isStun } = require('./stun');

const T1 = 500;
const USER_AGENT = 'BankMaslahatchi-AI/1.0';
const COMPACT = { v: 'via', f: 'from', t: 'to', i: 'call-id', m: 'contact', l: 'content-length', c: 'content-type', k: 'supported', s: 'subject' };

const rand = (n = 8) => crypto.randomBytes(n).toString('hex');
const branch = () => 'z9hG4bK' + rand(8);
const isPrivateIp = (ip) => /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(ip);

// ================= SIP xabarlarini tahlil qilish =================
function parse(buf) {
  const str = buf.toString('utf8');
  const sep = str.indexOf('\r\n\r\n');
  if (sep < 0) return null;
  const lines = str.slice(0, sep).split('\r\n');
  const first = lines.shift();
  const msg = { headers: {}, order: [] };
  let m;
  if ((m = first.match(/^SIP\/2\.0\s+(\d{3})\s*(.*)$/))) {
    msg.status = Number(m[1]);
    msg.reason = m[2];
  } else if ((m = first.match(/^([A-Z]+)\s+(\S+)\s+SIP\/2\.0$/))) {
    msg.method = m[1];
    msg.uri = m[2];
  } else return null;
  // Qator davomlarini (folding) birlashtirish
  const unfolded = [];
  for (const l of lines) {
    if (/^[ \t]/.test(l) && unfolded.length) unfolded[unfolded.length - 1] += ' ' + l.trim();
    else unfolded.push(l);
  }
  for (const l of unfolded) {
    const i = l.indexOf(':');
    if (i < 0) continue;
    let name = l.slice(0, i).trim().toLowerCase();
    name = COMPACT[name] || name;
    const value = l.slice(i + 1).trim();
    // Via/Contact/Route kabi sarlavhalar vergul bilan bir nechta qiymat saqlashi mumkin
    const multi = ['via', 'route', 'record-route', 'contact'].includes(name) ? splitComma(value) : [value];
    (msg.headers[name] ||= []).push(...multi);
  }
  msg.body = str.slice(sep + 4);
  return msg;
}

function splitComma(v) {
  const out = [];
  let cur = '', inQ = false, inA = false;
  for (const ch of v) {
    if (ch === '"') inQ = !inQ;
    if (!inQ && ch === '<') inA = true;
    if (!inQ && ch === '>') inA = false;
    if (ch === ',' && !inQ && !inA) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const hdr = (msg, name) => msg.headers[name]?.[0];
const tagOf = (v) => (v || '').match(/;\s*tag=([^;>\s]+)/i)?.[1];
const uriOf = (v) => { const m = (v || '').match(/<([^>]+)>/); return m ? m[1] : (v || '').split(';')[0].trim(); };
const paramOf = (v, p) => (v || '').match(new RegExp(';\\s*' + p + '(?:=([^;,\\s]*))?', 'i'));
const userOf = (uri) => (uri || '').match(/^sips?:([^@;>]+)@/)?.[1];

/** sip:user@host:port;params -> { host, port } */
function hostPortOf(uri) {
  const m = (uri || '').replace(/^sips?:/, '').replace(/^[^@]*@/, '').split(/[;>?]/)[0].match(/^\[?([^\]]+?)\]?(?::(\d+))?$/);
  return m ? { host: m[1], port: m[2] ? Number(m[2]) : null } : null;
}

// ================= SDP =================
function parseSdp(body) {
  if (!body || !/^v=0/m.test(body)) return null;
  const sdp = { ip: null, port: null, profile: null, formats: [], rtpmap: {} };
  let mediaIp = null, inAudio = false;
  for (const line of body.split(/\r?\n/)) {
    let m;
    if ((m = line.match(/^c=IN IP4 (\S+)/))) { if (inAudio) mediaIp = m[1]; else sdp.ip = m[1]; }
    else if ((m = line.match(/^m=(\w+) (\d+) (\S+) (.*)$/))) {
      inAudio = m[1] === 'audio';
      if (inAudio && sdp.port === null) {
        sdp.port = Number(m[2]);
        sdp.profile = m[3];
        sdp.formats = m[4].trim().split(/\s+/).map(Number);
      }
    } else if (inAudio && (m = line.match(/^a=rtpmap:(\d+) ([^/\s]+)\/(\d+)/))) {
      sdp.rtpmap[Number(m[1])] = { name: m[2].toUpperCase(), rate: Number(m[3]) };
    } else if (inAudio && !sdp.srflx && (m = line.match(/^a=candidate:\S+ 1 udp \d+ (\d+\.\d+\.\d+\.\d+) (\d+) typ (srflx|relay)/i))) {
      // ICE: mijozning tashqi (NAT ortidagi) manzili
      sdp.srflx = { ip: m[1], port: Number(m[2]) };
    }
  }
  if (mediaIp) sdp.ip = mediaIp;
  return sdp;
}

/** Taklif qilingan kodeklardan G.711 ni tanlaydi */
function chooseCodec(sdp) {
  if (!sdp || !sdp.port) return null;
  if (/SAVP/.test(sdp.profile)) return { error: 'srtp' };
  const nameOf = (pt) => sdp.rtpmap[pt]?.name || (pt === 0 ? 'PCMU' : pt === 8 ? 'PCMA' : null);
  let chosen = null;
  for (const pt of sdp.formats) {
    const n = nameOf(pt);
    if (n === 'PCMU' || n === 'PCMA') { chosen = { codec: n, pt }; break; }
  }
  if (!chosen) return { error: 'codec' };
  const dtmf = sdp.formats.find((pt) => sdp.rtpmap[pt]?.name === 'TELEPHONE-EVENT' && sdp.rtpmap[pt].rate === 8000);
  return { ...chosen, dtmfPt: dtmf ?? null };
}

function buildSdp({ ip, port, codec, pt, dtmfPt, sessId, profile = 'RTP/AVP' }) {
  const fmts = [pt, ...(dtmfPt != null ? [dtmfPt] : [])].join(' ');
  return [
    'v=0',
    `o=BankAI ${sessId} ${sessId} IN IP4 ${ip}`,
    's=BankMaslahatchi',
    `c=IN IP4 ${ip}`,
    't=0 0',
    `m=audio ${port} ${profile} ${fmts}`,
    `a=rtpmap:${pt} ${codec}/8000`,
    ...(dtmfPt != null ? [`a=rtpmap:${dtmfPt} telephone-event/8000`, `a=fmtp:${dtmfPt} 0-16`] : []),
    'a=ptime:20',
    'a=sendrecv',
    '',
  ].join('\r\n');
}

// ================= Digest autentifikatsiya =================
function parseChallenge(v) {
  const out = { scheme: v.split(/\s/)[0] };
  const re = /(\w+)=(?:"([^"]*)"|([^,\s]+))/g;
  let m;
  while ((m = re.exec(v))) out[m[1].toLowerCase()] = m[2] ?? m[3];
  return out;
}

function digestHeader(ch, { method, uri, user, pass }) {
  const algo = (ch.algorithm || 'MD5').toUpperCase();
  const H = (s) => crypto.createHash(algo.startsWith('SHA-256') ? 'sha256' : 'md5').update(s).digest('hex');
  const ha1 = H(`${user}:${ch.realm}:${pass}`);
  const ha2 = H(`${method}:${uri}`);
  const qop = ch.qop ? ch.qop.split(',').map((s) => s.trim()).find((q) => q === 'auth') : null;
  const nc = '00000001';
  const cnonce = rand(8);
  const response = qop ? H(`${ha1}:${ch.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : H(`${ha1}:${ch.nonce}:${ha2}`);
  let h = `Digest username="${user}", realm="${ch.realm}", nonce="${ch.nonce}", uri="${uri}", response="${response}", algorithm=${algo}`;
  if (qop) h += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`;
  if (ch.opaque) h += `, opaque="${ch.opaque}"`;
  return h;
}

/** Bir nechta challenge bo'lsa (MD5 va SHA-256), SHA-256 ni afzal ko'ramiz */
function pickChallenge(values) {
  const chs = values.map(parseChallenge).filter((c) => /digest/i.test(c.scheme));
  return chs.find((c) => /SHA-256/i.test(c.algorithm || '')) || chs[0];
}


// ================= SIP agent =================
// Transport manzili (dst/src):
//   UDP:      { proto: 'udp', address, port }
//   TLS/TCP:  { proto: 'tls'|'tcp', conn, address, port }  — doimiy ulanish orqali
const net = require('net');
const tls = require('tls');

const cleanIp = (ip) => (ip || '').replace(/^::ffff:/, '');

class SipUA extends EventEmitter {
  /**
   * cfg: { port, localIp, domain, username, password, authUser, proxy, transport ('tls'|'tcp'|'udp'),
   *        displayName, expires, extension, rtpFactory, tlsInsecure }
   */
  constructor(cfg) {
    super();
    this.cfg = { transport: 'tls', ...cfg };
    this.calls = new Map();          // Call-ID -> dialog
    this.transactions = new Map();   // branch -> mijoz tranzaksiyasi
    this.seenRequests = new Map();   // server tranzaksiyalari (qayta yuborilgan so'rovlarni aniqlash)
    this.reg = {
      state: cfg.domain && cfg.username ? 'registering' : 'disabled',
      error: null, callId: rand(12) + '@bankai', cseq: 0, fromTag: rand(6), expiresAt: null, publicAddr: null,
      transport: this.cfg.transport,
    };
    this.instanceId = crypto.randomUUID();
    this.flow = null;                // provayder bilan TLS/TCP ulanish
    this.udpContact = { host: cfg.localIp, port: cfg.port };
  }

  async start() {
    this.socket = dgram.createSocket('udp4');
    await new Promise((resolve, reject) => {
      this.socket.once('error', reject);
      this.socket.bind(this.cfg.port, () => { this.socket.removeListener('error', reject); resolve(); });
    });
    this.socket.on('error', (e) => console.warn('[SIP] soket xatosi:', e.message));
    this.socket.on('message', (buf, rinfo) => this._onMessage(buf, { proto: 'udp', address: rinfo.address, port: rinfo.port }));
    if (this.reg.state !== 'disabled') this._register().catch((e) => console.warn('[SIP]', e.message));
    // Eski tranzaksiya yozuvlarini tozalash
    setInterval(() => {
      const now = Date.now();
      for (const [k, v] of this.seenRequests) if (now - v.at > 64 * T1) this.seenRequests.delete(k);
    }, 10000).unref();
  }

  // ================= Tarmoq =================
  _send(text, dst) {
    if (dst.conn) {
      if (!dst.conn.destroyed) dst.conn.write(text);
    } else {
      this.socket.send(Buffer.from(text), dst.port, dst.address, () => {});
    }
  }

  /** Provayder manzilini DNS orqali aniqlash (SRV, keyin A yozuvi) */
  async _resolveRegistrar() {
    const proto = this.cfg.transport;
    const target = this.cfg.proxy || this.cfg.domain;
    const hp = hostPortOf('sip:' + target);
    let host = hp.host, port = hp.port;
    if (!port && !/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      const srvName = proto === 'tls' ? `_sips._tcp.${host}` : `_sip._${proto}.${host}`;
      try {
        const srv = await dns.resolveSrv(srvName);
        srv.sort((a, b) => a.priority - b.priority || b.weight - a.weight);
        if (srv[0]) { host = srv[0].name; port = srv[0].port; }
      } catch { /* SRV yo'q */ }
    }
    const { address } = await dns.lookup(host, { family: 4 });
    return { host, address, port: port || (proto === 'tls' ? 5061 : 5060) };
  }

  /** Provayder bilan TLS/TCP ulanish (bir marta ochiladi, uzilsa — qayta ulanadi) */
  async _connectFlow() {
    if (this.flow && !this.flow.conn.destroyed) return this.flow;
    const r = await this._resolveRegistrar();
    const proto = this.cfg.transport;
    const conn = await new Promise((resolve, reject) => {
      const opts = { host: r.address, port: r.port };
      const s = proto === 'tls'
        ? tls.connect({ ...opts, servername: r.host.replace(/\.$/, ''), rejectUnauthorized: !this.cfg.tlsInsecure })
        : net.connect(opts);
      const t = setTimeout(() => { s.destroy(); reject(new Error(`${r.host}:${r.port} ga ulanib bo'lmadi (timeout)`)); }, 10000);
      s.once(proto === 'tls' ? 'secureConnect' : 'connect', () => { clearTimeout(t); resolve(s); });
      s.once('error', (e) => { clearTimeout(t); reject(e); });
    });
    conn.setKeepAlive(true, 15000);
    conn.setNoDelay(true);
    const flow = { proto, conn, address: r.address, port: r.port, host: r.host };
    this.flow = flow;

    // Oqimdan SIP xabarlarini ajratib olish (Content-Length bo'yicha)
    let buf = Buffer.alloc(0);
    conn.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        while (buf.length >= 2 && buf[0] === 13 && buf[1] === 10) buf = buf.subarray(2);   // keep-alive javobi (CRLF)
        const sep = buf.indexOf('\r\n\r\n');
        if (sep < 0) break;
        const head = buf.subarray(0, sep).toString('utf8');
        const cl = Number(head.match(/^(?:content-length|l)\s*:\s*(\d+)/im)?.[1] || 0);
        const total = sep + 4 + cl;
        if (buf.length < total) break;
        const msg = buf.subarray(0, total);
        buf = buf.subarray(total);
        this._onMessage(msg, flow);
      }
    });
    conn.on('error', (e) => console.warn(`[SIP] ${proto.toUpperCase()} ulanish xatosi:`, e.message));
    conn.on('close', () => {
      if (this.flow !== flow) return;
      this.flow = null;
      clearInterval(this._keepAlive); this._keepAlive = null;
      if (this.stopping) return;
      console.warn(`[SIP] Provayder bilan ulanish uzildi — 5 soniyadan keyin qayta ulanamiz`);
      this.reg.state = 'registering';
      clearTimeout(this.reg.refreshTimer);
      this.reg.refreshTimer = setTimeout(() => this._register().catch(() => {}), 5000);
    });
    return flow;
  }

  /** So'rov yuborish. UDP'da qayta yuborish bilan, TLS/TCP'da bir marta. Yakuniy javobni qaytaradi. */
  _request(buildFn, dst, { timeout = 32000 } = {}) {
    return new Promise((resolve, reject) => {
      const br = branch();
      const text = buildFn(br);
      let interval = T1;
      let timer;
      const tx = {
        onResponse: (msg) => {
          if (msg.status < 200) { clearTimeout(timer); timer = setTimeout(fail, timeout); return; }
          clearTimeout(timer); clearTimeout(tx.retr);
          this.transactions.delete(br);
          resolve(msg);
        },
      };
      const fail = () => { clearTimeout(tx.retr); this.transactions.delete(br); reject(new Error('SIP javob kelmadi (timeout)')); };
      this.transactions.set(br, tx);
      timer = setTimeout(fail, dst.conn ? Math.min(timeout, 15000) : timeout);
      this._send(text, dst);
      if (!dst.conn) {
        const retransmit = () => {
          this._send(text, dst);
          interval = Math.min(interval * 2, 4000);
          tx.retr = setTimeout(retransmit, interval);
        };
        tx.retr = setTimeout(retransmit, interval);
      }
    });
  }

  /** Via sarlavhasi (biz yuborayotgan so'rovlar uchun) */
  _via(dst, br) {
    if (dst.conn) {
      return `Via: SIP/2.0/${dst.proto.toUpperCase()} ${cleanIp(dst.conn.localAddress)}:${dst.conn.localPort};rport;branch=${br};alias`;
    }
    const usePublic = !isPrivateIp(dst.address) && this.reg.publicAddr;
    const h = usePublic ? `${this.reg.publicAddr.ip}:${this.reg.publicAddr.port}` : `${this.cfg.localIp}:${this.cfg.port}`;
    return `Via: SIP/2.0/UDP ${h};rport;branch=${br}`;
  }

  /** Contact sarlavhasi — qo'ng'iroq qaysi transportdan kelgan bo'lsa, o'shanga mos */
  _contactUri(src) {
    const user = this.cfg.username || this.cfg.extension;
    if (src.conn) {
      return `sip:${user}@${cleanIp(src.conn.localAddress)}:${src.conn.localPort};transport=${src.proto};ob`;
    }
    const usePublic = !isPrivateIp(src.address) && this.reg.publicAddr;
    const host = usePublic ? this.reg.publicAddr.ip : this.cfg.localIp;
    const port = usePublic ? this.reg.publicAddr.port : this.cfg.port;
    return `sip:${user}@${host}:${port};transport=udp`;
  }

  // ================= Ro'yxatdan o'tish (REGISTER) =================
  get aor() { return `sip:${this.cfg.username}@${this.cfg.domain}`; }

  _buildRegister(br, dst, auth, expires) {
    const { username, domain, displayName } = this.cfg;
    this.reg.cseq++;
    let contact;
    if (dst.conn) {
      // RFC 5626 (outbound): provayder kiruvchi qo'ng'iroqlarni shu ulanish orqali yuboradi — NAT muammosi yo'q
      contact = `<${this._contactUri(dst)}>;+sip.instance="<urn:uuid:${this.instanceId}>";reg-id=1`;
    } else {
      contact = `<sip:${username}@${this.udpContact.host}:${this.udpContact.port};transport=udp>`;
    }
    return [
      `REGISTER sip:${domain}${dst.conn ? ';transport=' + dst.proto : ''} SIP/2.0`,
      dst.conn ? this._via(dst, br) : `Via: SIP/2.0/UDP ${this.udpContact.host}:${this.udpContact.port};rport;branch=${br}`,
      'Max-Forwards: 70',
      `From: "${displayName}" <sip:${username}@${domain}>;tag=${this.reg.fromTag}`,
      `To: <sip:${username}@${domain}>`,
      `Call-ID: ${this.reg.callId}`,
      `CSeq: ${this.reg.cseq} REGISTER`,
      `Contact: ${contact}`,
      `Expires: ${expires}`,
      ...(dst.conn ? ['Supported: outbound, path'] : []),
      'Allow: INVITE, ACK, CANCEL, BYE, OPTIONS, INFO, UPDATE, NOTIFY, MESSAGE',
      `User-Agent: ${USER_AGENT}`,
      ...(auth ? [auth] : []),
      'Content-Length: 0',
      '', '',
    ].join('\r\n');
  }

  async _register(expires = this.cfg.expires || 300, depth = 0) {
    clearTimeout(this.reg.refreshTimer);
    const stream = this.cfg.transport !== 'udp';
    let dst;
    try {
      if (stream) {
        dst = await this._connectFlow();
      } else {
        const r = await this._resolveRegistrar();
        dst = { proto: 'udp', address: r.address, port: r.port };
        if (depth === 0 && !this.reg.publicAddr) {
          const pub = await stunBinding(this.socket).catch(() => null);
          if (pub) { this.reg.publicAddr = pub; this.udpContact = { host: pub.ip, port: pub.port }; }
        }
      }
    } catch (e) {
      return this._regFail(`SIP serverga ulanib bo'lmadi (${this.cfg.proxy || this.cfg.domain}, ${this.cfg.transport.toUpperCase()}): ${e.message}`);
    }

    let auth = null;
    let res;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        res = await this._request((br) => this._buildRegister(br, dst, auth, expires), dst);
      } catch (e) {
        return this._regFail(`SIP server javob bermadi (${this.cfg.transport.toUpperCase()}): ${e.message}` +
          (this.cfg.transport === 'udp' ? '. Tarmog\'ingizda UDP SIP bloklangan bo\'lishi mumkin — SIP_TRANSPORT=tls qilib ko\'ring' : ''));
      }
      if (res.status === 401 || res.status === 407) {
        const name = res.status === 401 ? 'www-authenticate' : 'proxy-authenticate';
        const ch = pickChallenge(res.headers[name] || []);
        if (!ch || (attempt > 0 && !/stale=true/i.test((res.headers[name] || []).join(',')))) {
          return this._regFail('Login yoki parol noto\'g\'ri (SIP ' + res.status + ')');
        }
        const value = digestHeader(ch, {
          method: 'REGISTER', uri: `sip:${this.cfg.domain}${stream ? ';transport=' + dst.proto : ''}`,
          user: this.cfg.authUser || this.cfg.username, pass: this.cfg.password,
        });
        auth = `${res.status === 401 ? 'Authorization' : 'Proxy-Authorization'}: ${value}`;
        continue;
      }
      break;
    }

    if (res.status >= 200 && res.status < 300) {
      if (expires === 0) { this.reg.state = 'unregistered'; return; }
      const via = hdr(res, 'via') || '';
      const recv = paramOf(via, 'received')?.[1];
      const rport = Number(paramOf(via, 'rport')?.[1]) || null;
      if (recv) this.reg.publicAddr = { ip: recv, port: rport || this.reg.publicAddr?.port };
      // UDP: server bizni boshqa tashqi manzildan ko'rsa — Contact'ni yangilab qayta ro'yxatdan o'tamiz
      if (!stream && recv && rport && (recv !== this.udpContact.host || rport !== this.udpContact.port) && depth < 1) {
        this.udpContact = { host: recv, port: rport };
        return this._register(expires, depth + 1);
      }
      const contacts = res.headers.contact || [];
      const ours = contacts.find((c) => c.includes(this.instanceId)) || contacts[0];
      const granted = Number(paramOf(ours, 'expires')?.[1]) || Number(hdr(res, 'expires')) || expires;
      this.reg.state = 'registered';
      this.reg.error = null;
      this.reg.expiresAt = Date.now() + granted * 1000;
      const refreshIn = Math.max(20, Math.min(granted * 0.8, 240)) * 1000;
      this.reg.refreshTimer = setTimeout(() => this._register().catch(() => {}), refreshIn);
      this._startKeepAlive(dst);
      if (!this._announced) { this._announced = true; console.log(`[SIP] ✅ Ro'yxatdan o'tildi: ${this.aor} (${dst.proto.toUpperCase()})`); }
      this.emit('registered');
      return;
    }
    const msg = res.status === 403 || res.status === 404
      ? `Hisob topilmadi, faollashtirilmagan yoki parol noto'g'ri (SIP ${res.status} ${res.reason})`
      : `Ro'yxatdan o'tish rad etildi: SIP ${res.status} ${res.reason}`;
    this._regFail(msg);
  }

  _regFail(error) {
    this.reg.state = 'failed';
    this.reg.error = error;
    this._announced = false;
    console.warn('[SIP] ❌', error, '— 30 soniyadan keyin qayta urinamiz');
    clearTimeout(this.reg.refreshTimer);
    this.reg.refreshTimer = setTimeout(() => this._register().catch(() => {}), 30000);
  }

  /** NAT/ulanish yopilib qolmasligi uchun har 20 soniyada CRLF keep-alive */
  _startKeepAlive(dst) {
    clearInterval(this._keepAlive);
    this._keepAlive = setInterval(() => this._send('\r\n\r\n', dst), 20000);
    this._keepAlive.unref();
  }

  async stop() {
    this.stopping = true;
    clearInterval(this._keepAlive);
    clearTimeout(this.reg.refreshTimer);
    for (const call of [...this.calls.values()]) this.hangup(call.callId);
    if (this.reg.state === 'registered') await this._register(0).catch(() => {});
    this.flow?.conn.end();
  }

  // ================= Kelgan xabarlar =================
  _onMessage(buf, src) {
    if (buf.length < 4 || isStun(buf)) return;
    if (buf.toString('utf8').trim() === '') return;   // keep-alive
    const msg = parse(buf);
    if (!msg) return;
    if (msg.status) {
      const br = paramOf(hdr(msg, 'via'), 'branch')?.[1];
      this.transactions.get(br)?.onResponse(msg, src);
      return;
    }
    try { this._onRequest(msg, src); } catch (e) { console.warn('[SIP] so\'rovni qayta ishlashda xato:', e.message); }
  }

  /** So'rovga javob tuzish (Via, From, To, Call-ID, CSeq ko'chiriladi) */
  _response(req, status, reason, { toTag, extra = [], body = '', contentType } = {}) {
    let to = hdr(req, 'to');
    if (toTag && !tagOf(to)) to += `;tag=${toTag}`;
    const src = req._src;
    const vias = (req.headers.via || []).map((v, i) => {
      if (i !== 0 || !src) return v;
      let out = v;
      if (/;\s*rport(?!=)/i.test(out)) out = out.replace(/;\s*rport(?!=)/i, `;rport=${src.port}`);
      if (!/;\s*received=/i.test(out)) out += `;received=${src.address}`;
      return out;
    });
    const rr = status < 300 && req.method === 'INVITE' ? (req.headers['record-route'] || []) : [];
    return [
      `SIP/2.0 ${status} ${reason}`,
      ...vias.map((v) => `Via: ${v}`),
      ...rr.map((r) => `Record-Route: ${r}`),
      `From: ${hdr(req, 'from')}`,
      `To: ${to}`,
      `Call-ID: ${hdr(req, 'call-id')}`,
      `CSeq: ${hdr(req, 'cseq')}`,
      `Server: ${USER_AGENT}`,
      ...extra,
      ...(body ? [`Content-Type: ${contentType || 'application/sdp'}`] : []),
      `Content-Length: ${Buffer.byteLength(body)}`,
      '',
      body,
    ].join('\r\n');
  }

  _reply(req, src, status, reason, opts) {
    const text = this._response(req, status, reason, opts);
    this._send(text, src);    // javob so'rov kelgan yo'l bilan qaytadi (NAT uchun eng ishonchli)
    return text;
  }

  _onRequest(req, src) {
    req._src = src;
    const callId = hdr(req, 'call-id');
    const cseq = hdr(req, 'cseq') || '';
    const br = paramOf(hdr(req, 'via'), 'branch')?.[1];
    const key = `${br}|${req.method}`;
    const allow = 'Allow: INVITE, ACK, CANCEL, BYE, OPTIONS, INFO, UPDATE, NOTIFY, MESSAGE';

    // Qayta yuborilgan so'rov — oxirgi javobni takrorlaymiz
    if (req.method !== 'ACK' && this.seenRequests.has(key)) {
      const prev = this.seenRequests.get(key);
      if (prev.last) this._send(prev.last, src);
      return;
    }
    const remember = (text) => { this.seenRequests.set(key, { at: Date.now(), last: text }); };
    this.seenRequests.set(key, { at: Date.now(), last: null });

    switch (req.method) {
      case 'OPTIONS':
        return remember(this._reply(req, src, 200, 'OK', { extra: [allow, 'Accept: application/sdp'] }));

      case 'INVITE': {
        const existing = this.calls.get(callId);
        if (existing && tagOf(hdr(req, 'to'))) return this._onReInvite(existing, req, src, remember);
        if (existing) return;
        return this._onInvite(req, src, remember).catch((e) => {
          console.warn('[SIP] INVITE xatosi:', e.message);
          remember(this._reply(req, src, 500, 'Server Internal Error'));
        });
      }

      case 'ACK': {
        const call = this.calls.get(callId);
        // ACK'ning CSeq raqami INVITE'nikiga teng bo'ladi (usuli esa "ACK")
        const inviteCseqNum = call ? parseInt(hdr(call.invite, 'cseq'), 10) : NaN;
        if (call && parseInt(cseq, 10) === inviteCseqNum && call.state === 'answering') {
          clearTimeout(call.okTimer);
          clearTimeout(call.okGiveUp);
          call.state = 'confirmed';
          if (call.lateOffer) {
            const sdp = parseSdp(req.body);
            if (sdp) { const m = mediaTarget(sdp); call.rtp.setRemote(m.ip, m.port); }
          }
          this.emit('call-confirmed', call);
        }
        return;
      }

      case 'BYE': {
        const call = this.calls.get(callId);
        remember(this._reply(req, src, call ? 200 : 481, call ? 'OK' : 'Call/Transaction Does Not Exist'));
        if (call) this._endCall(call, 'mijoz qo\'ng\'iroqni tugatdi');
        return;
      }

      case 'CANCEL': {
        const call = this.calls.get(callId);
        remember(this._reply(req, src, call ? 200 : 481, call ? 'OK' : 'Call/Transaction Does Not Exist'));
        if (call && call.state !== 'confirmed') {
          this._send(this._response(call.invite, 487, 'Request Terminated', { toTag: call.localTag }), call.src);
          this._endCall(call, 'mijoz javobni kutmasdan qo\'ng\'iroqni bekor qildi');
        }
        return;
      }

      case 'UPDATE':
      case 'INFO':
      case 'NOTIFY':
      case 'MESSAGE': {
        const call = this.calls.get(callId);
        if (req.method === 'INFO' && call) {
          const d = req.body.match(/Signal\s*=\s*(\S)/i)?.[1];
          if (d) call.rtp.emit('dtmf', d);
        }
        if (req.method === 'UPDATE' && call && req.body) {
          return remember(this._reply(req, src, 200, 'OK', { toTag: call.localTag, extra: [`Contact: <${this._contactUri(src)}>`], body: call.localSdp }));
        }
        return remember(this._reply(req, src, 200, 'OK', call ? { toTag: call.localTag } : {}));
      }

      default:
        return remember(this._reply(req, src, 405, 'Method Not Allowed', { extra: [allow] }));
    }
  }

  async _onInvite(req, src, remember) {
    const callId = hdr(req, 'call-id');
    const localTag = rand(6);
    const sdp = parseSdp(req.body);
    const choice = sdp ? chooseCodec(sdp) : { codec: 'PCMU', pt: 0, dtmfPt: 101, late: true };

    if (!choice || choice.error) {
      const why = choice?.error === 'srtp'
        ? 'shifrlangan ovoz (SRTP) qo\'llab-quvvatlanmaydi — softfonda "Media encryption: None" qiling'
        : 'softfonda G.711 (PCMU/PCMA) kodeki yoqilmagan';
      console.warn(`[SIP] Qo'ng'iroq rad etildi: ${why}`);
      return remember(this._reply(req, src, 488, 'Not Acceptable Here', { toTag: localTag, extra: [`Warning: 399 bankai "${why}"`] }));
    }

    const call = {
      callId, localTag, invite: req, src, state: 'ringing',
      from: hdr(req, 'from'), to: hdr(req, 'to'),
      remoteTarget: uriOf((req.headers.contact || [])[0]) || uriOf(hdr(req, 'from')),
      routeSet: req.headers['record-route'] || [],
      localCseq: 1,
      caller: displayCaller(hdr(req, 'from')),
      transport: src.proto,
      lateOffer: !!choice.late,
      startedAt: Date.now(),
    };
    this.calls.set(callId, call);
    remember(this._reply(req, src, 100, 'Trying'));

    // Ovoz uchun RTP sessiyasi
    const rtp = this.cfg.rtpFactory();
    call.rtp = rtp;
    await rtp.bind();
    rtp.setCodec(choice.codec, choice.pt, choice.dtmfPt);
    if (sdp) { const m = mediaTarget(sdp); rtp.setRemote(m.ip, m.port); }

    // SDP'da qaysi IP: lokal tarmoqdan qo'ng'iroq — lokal IP; internet/provayder orqali — STUN'dagi tashqi IP
    let mediaIp = this.cfg.localIp, mediaPort = rtp.port;
    if (!isPrivateIp(src.address)) {
      const pub = await stunBinding(rtp.socket).catch(() => null);
      if (pub) { mediaIp = pub.ip; mediaPort = pub.port; }
    }
    if (call.state === 'ended') { rtp.close(); return; }

    const contact = `Contact: <${this._contactUri(src)}>`;
    remember(this._reply(req, src, 180, 'Ringing', { toTag: localTag, extra: [contact] }));
    this.emit('call-ringing', call);
    await new Promise((r) => setTimeout(r, 800));        // qisqa "jiringlash"
    if (call.state === 'ended') return;

    // NAT teshigini ochish: mijozga darhol bir necha bo'sh paket yuboramiz
    rtp.start();
    call.localSdp = buildSdp({
      ip: mediaIp, port: mediaPort, codec: choice.codec, pt: choice.pt, dtmfPt: choice.dtmfPt,
      sessId: Date.now() % 1e9, profile: /AVPF/.test(sdp?.profile || '') ? 'RTP/AVPF' : 'RTP/AVP',
    });
    const ok = this._reply(req, src, 200, 'OK', {
      toTag: localTag,
      extra: [contact, 'Allow: INVITE, ACK, CANCEL, BYE, OPTIONS, INFO, UPDATE', 'Supported: replaces, outbound'],
      body: call.localSdp,
    });
    remember(ok);
    call.state = 'answering';
    // 200 OK ni ACK kelguncha qayta yuboramiz (UDP); TLS/TCP'da ham xavfsiz
    let iv = T1;
    const resend = () => {
      if (call.state !== 'answering') return;
      this._send(ok, src);
      iv = Math.min(iv * 2, 4000);
      call.okTimer = setTimeout(resend, iv);
    };
    call.okTimer = setTimeout(resend, iv);
    call.okGiveUp = setTimeout(() => {
      if (call.state === 'answering') {
        console.warn('[SIP] ACK kelmadi — qo\'ng\'iroq tugatildi (NAT/firewall muammosi bo\'lishi mumkin)');
        this.hangup(callId);
      }
    }, 64 * T1);
    this.emit('call', call);
  }

  _onReInvite(call, req, src, remember) {
    const sdp = parseSdp(req.body);
    if (sdp?.port && sdp.ip && sdp.ip !== '0.0.0.0') { const m = mediaTarget(sdp); call.rtp.setRemote(m.ip, m.port); }
    remember(this._reply(req, src, 200, 'OK', {
      toTag: call.localTag, extra: [`Contact: <${this._contactUri(src)}>`], body: call.localSdp,
    }));
  }

  /** Qo'ng'iroqni biz tomondan yakunlash (BYE) */
  hangup(callId) {
    const call = this.calls.get(callId);
    if (!call || call.state === 'ended') return;
    if (call.state === 'ringing') {
      this._send(this._response(call.invite, 486, 'Busy Here', { toTag: call.localTag }), call.src);
      return this._endCall(call, 'operator tugatdi');
    }
    call.localCseq++;
    const dst = call.src;    // INVITE kelgan yo'l (provayder ulanishi yoki telefon manzili)
    const build = (br) => [
      `BYE ${call.remoteTarget} SIP/2.0`,
      this._via(dst, br),
      'Max-Forwards: 70',
      ...call.routeSet.map((r) => `Route: ${r}`),
      `From: ${call.to}${tagOf(call.to) ? '' : `;tag=${call.localTag}`}`,
      `To: ${call.from}`,
      `Call-ID: ${call.callId}`,
      `CSeq: ${call.localCseq} BYE`,
      `User-Agent: ${USER_AGENT}`,
      'Content-Length: 0',
      '', '',
    ].join('\r\n');
    this._request(build, dst, { timeout: 8000 }).catch(() => {});
    this._endCall(call, 'AI operator qo\'ng\'iroqni yakunladi');
  }

  _endCall(call, reason) {
    if (call.state === 'ended') return;
    call.state = 'ended';
    call.endReason = reason;
    clearTimeout(call.okTimer);
    clearTimeout(call.okGiveUp);
    call.rtp?.close();
    this.calls.delete(call.callId);
    this.emit('call-ended', call);
  }
}

/** Ovoz qayerga yuboriladi: c=/m= manzil; agar u lokal (private) bo'lsa va ICE srflx nomzodi bo'lsa — o'sha */
function mediaTarget(sdp) {
  if (isPrivateIp(sdp.ip || '') && sdp.srflx) return sdp.srflx;
  return { ip: sdp.ip, port: sdp.port };
}

function displayCaller(from) {
  const name = (from || '').match(/^\s*"([^"]+)"/)?.[1];
  const user = userOf(uriOf(from)) || 'noma\'lum';
  const host = hostPortOf(uriOf(from))?.host || '';
  return name ? `${name} (${user})` : `${user}${host && !/^\d/.test(host) ? '@' + host : ''}`;
}

module.exports = { SipUA, parse, parseSdp, chooseCodec, digestHeader };
