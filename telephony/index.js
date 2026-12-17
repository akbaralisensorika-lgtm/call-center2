// Telefoniya: SIP agentini ishga tushiradi, har bir qo'ng'iroqqa AI operator biriktiradi,
// veb-panel uchun holat (ro'yxatdan o'tish, faol va oxirgi qo'ng'iroqlar) beradi.

const os = require('os');
const { SipUA } = require('./sip');
const { RtpSession } = require('./rtp');
const { CallAgent } = require('./callAgent');

const env = process.env;
const enabled = (env.SIP_ENABLED || 'true').toLowerCase() !== 'false';

function localIp() {
  if (env.SIP_LOCAL_IP) return env.SIP_LOCAL_IP;
  const ifs = os.networkInterfaces();
  const prefer = ['en0', 'en1', 'eth0', 'wlan0'];
  const all = [...prefer.map((n) => [n, ifs[n]]), ...Object.entries(ifs)];
  for (const [, list] of all) {
    const a = (list || []).find((x) => x.family === 'IPv4' && !x.internal);
    if (a) return a.address;
  }
  return '127.0.0.1';
}

const cfg = {
  port: Number(env.SIP_PORT) || 5060,
  localIp: localIp(),
  domain: (env.SIP_DOMAIN || '').trim(),
  username: (env.SIP_USERNAME || '').trim(),
  password: env.SIP_PASSWORD || '',
  authUser: (env.SIP_AUTH_USER || '').trim(),
  proxy: (env.SIP_PROXY || '').trim(),
  // tls (tavsiya — ko'p tarmoqlarda oddiy SIP bloklangan), tcp yoki udp
  transport: (env.SIP_TRANSPORT || 'tls').toLowerCase(),
  tlsInsecure: (env.SIP_TLS_INSECURE || '').toLowerCase() === 'true',
  displayName: env.SIP_DISPLAY_NAME || 'Bank AI Operator',
  extension: env.SIP_EXTENSION || '100',
  expires: Number(env.SIP_EXPIRES) || 300,
  rtpFactory: () => new RtpSession({ portMin: Number(env.RTP_PORT_MIN) || 10000, portMax: Number(env.RTP_PORT_MAX) || 10200 }),
};
if (cfg.domain && !cfg.username) cfg.domain = '';

let ua = null;
let startError = null;
const agents = new Map();      // callId -> { agent, call }
const recent = [];             // tugagan qo'ng'iroqlar (oxirgi 20 ta)

function start() {
  if (!enabled) { console.log('[SIP] Telefoniya o\'chirilgan (SIP_ENABLED=false)'); return; }
  ua = new SipUA(cfg);

  ua.on('call', (call) => {
    const agent = new CallAgent(call, { hangup: () => ua.hangup(call.callId) });
    agents.set(call.callId, { agent, call });
  });
  ua.on('call-confirmed', (call) => {
    const entry = agents.get(call.callId);
    if (entry && entry.agent.state === 'connecting') entry.agent.start().catch((e) => console.warn('[CALL]', e.message));
  });
  ua.on('call-ended', (call) => {
    const entry = agents.get(call.callId);
    if (entry) {
      entry.agent.ended(call.endReason || 'tugadi');
      agents.delete(call.callId);
      recent.unshift(snapshot(entry, Date.now()));
      recent.length = Math.min(recent.length, 20);
    }
  });

  ua.start()
    .then(() => {
      console.log(`[SIP] Lokal qo'ng'iroq manzili: sip:${cfg.extension}@${cfg.localIp}:${cfg.port}`);
      if (cfg.domain) console.log(`[SIP] Provayderga ro'yxatdan o'tilmoqda: sip:${cfg.username}@${cfg.domain} ...`);
      else console.log('[SIP] SIP provayder sozlanmagan (.env: SIP_DOMAIN, SIP_USERNAME, SIP_PASSWORD) — faqat lokal tarmoq rejimi');
    })
    .catch((e) => {
      startError = e.code === 'EADDRINUSE'
        ? `${cfg.port}-UDP port band (boshqa softfon yoki SIP dastur ishlayaptimi?). .env da SIP_PORT ni o'zgartiring.`
        : e.message;
      console.warn('[SIP] ❌ Telefoniya ishga tushmadi:', startError);
    });

  const shutdown = async () => {
    await Promise.race([ua.stop(), new Promise((r) => setTimeout(r, 1500))]);
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

function snapshot({ agent, call }, endedAt = null) {
  return {
    id: call.callId.slice(0, 12),
    caller: call.caller,
    codec: call.rtp?.codec,
    state: agent.state,
    startedAt: call.startedAt,
    endedAt,
    endReason: call.endReason || null,
    ttsChars: agent.ttsChars,
    transcript: agent.transcript.slice(-60),
  };
}

function status() {
  const reg = ua?.reg;
  return {
    enabled,
    error: startError,
    local: { uri: `sip:${cfg.extension}@${cfg.localIp}:${cfg.port}`, ip: cfg.localIp, port: cfg.port },
    provider: cfg.domain
      ? {
          aor: `sip:${cfg.username}@${cfg.domain}`,
          transport: cfg.transport.toUpperCase(),
          state: reg?.state || 'registering',
          error: reg?.error || null,
          publicAddr: reg?.publicAddr || null,
          expiresAt: reg?.expiresAt || null,
        }
      : null,
    active: [...agents.values()].map((e) => snapshot(e)),
    recent,
  };
}

module.exports = { start, status };
