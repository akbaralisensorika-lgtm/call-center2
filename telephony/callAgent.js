// AI call-markaz operatori: bitta telefon qo'ng'irog'idagi suhbatni boshqaradi.
// Tinglash (VAD) -> nutqni matnga (ElevenLabs) -> javob (Gemini, oqimli) -> ovoz (ElevenLabs ulaw_8000) -> telefon.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ai = require('../lib/ai');

const CACHE_DIR = path.join(__dirname, 'cache');

// ---- Ovoz faolligini aniqlash (VAD) sozlamalari — 20 ms kadrlarda ----
const VAD = {
  minThreshold: 450,      // shundan past — sukunat (16-bit RMS)
  noiseMultiplier: 3,     // shovqin darajasidan necha barobar baland bo'lsa — nutq
  startFrames: 4,         // 80 ms ketma-ket nutq — gap boshlandi
  endFrames: 40,          // 800 ms sukunat — gap tugadi
  minSpeechFrames: 15,    // 300 ms dan qisqa tovushlar e'tiborsiz (yo'tal, shovqin)
  maxFrames: 1000,        // 20 soniyadan uzun gap majburan kesiladi
  preRollFrames: 15,      // gap boshidan oldingi 300 ms ham saqlanadi
  bargeInFrames: 12,      // operator gapirayotganda 240 ms baland nutq — mijoz gapni bo'ldi
  bargeInFactor: 1.8,
};

const PHRASES = {
  greeting: process.env.PHONE_GREETING ||
    'Assalomu alaykum! BankMaslahatchi call-markaziga xush kelibsiz. Men sun\'iy intellekt operatoriman. Kredit, depozit, kartalar va boshqa bank xizmatlari bo\'yicha savolingizni bering.',
  notHeard: 'Kechirasiz, sizni yaxshi eshitmadim. Iltimos, savolingizni qaytadan ayting.',
  stillThere: 'Meni eshityapsizmi? Savolingiz bo\'lsa, bemalol gapiring.',
  goodbye: 'Qo\'ng\'iroq uchun rahmat! Sizga omad tilayman. Xayr!',
  techError: 'Kechirasiz, texnik nosozlik yuz berdi. Iltimos, savolingizni qaytadan ayting.',
  timeLimit: 'Qo\'ng\'iroq vaqti tugadi. Qo\'shimcha savollaringiz bo\'lsa, qaytadan qo\'ng\'iroq qiling. Xayr!',
};

const SILENCE_PROMPT_MS = 20000;   // 20 s jimlik — "Meni eshityapsizmi?"
const SILENCE_HANGUP_MS = 15000;   // yana 15 s — xayrlashib tugatish
const MAX_CALL_MS = (Number(process.env.PHONE_MAX_CALL_MIN) || 10) * 60000;

/** 8 kHz 16-bit mono PCM -> WAV fayl (nutqni matnga aylantirish uchun) */
function pcmToWav(pcm) {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(8000, 24); h.writeUInt32LE(16000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

function rms(frame) {
  let s = 0;
  for (let i = 0; i < frame.length; i++) s += frame[i] * frame[i];
  return Math.sqrt(s / frame.length);
}

/** Doimiy iboralarni bir marta ovozga aylantirib, faylda saqlaymiz (kredit tejaladi) */
async function cachedPhrase(text) {
  const file = path.join(CACHE_DIR, crypto.createHash('sha1').update(text + '|' + (process.env.ELEVENLABS_VOICE_ID || '')).digest('hex').slice(0, 16) + '.ulaw');
  try { return fs.readFileSync(file); } catch {}
  const r = await ai.textToSpeech(text, 'ulaw_8000');
  const buf = Buffer.from(await r.arrayBuffer());
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(file, buf);
  return buf;
}

class CallAgent {
  constructor(call, { hangup, onUpdate }) {
    this.call = call;
    this.rtp = call.rtp;
    this.hangupFn = hangup;
    this.onUpdate = onUpdate || (() => {});
    this.state = 'connecting';       // connecting | greeting | listening | thinking | speaking | ended
    this.transcript = [];            // { role: 'user'|'assistant'|'system', text, at }
    this.history = [];               // Gemini uchun suhbat
    this.ttsChars = 0;
    this.noise = 200;
    this.speechRun = 0; this.silenceRun = 0; this.inSpeech = false;
    this.preRoll = [];
    this.utter = [];
    this.pendingUserText = '';       // mijoz o'ylash paytida gapni davom ettirsa — birlashtiramiz
    this.turnId = 0;
    this.lastActivity = Date.now();
    this.silencePrompted = false;
    this.rtp.on('audio', (pcm) => this._onAudio(pcm));
    this.rtp.on('dtmf', (d) => this._log('system', `Mijoz ${d} tugmasini bosdi`));
  }

  async start() {
    this._log('system', `Qo'ng'iroq qabul qilindi: ${this.call.caller} (${this.rtp.codec})`);
    this.state = 'greeting';
    this._emit();
    await this._sayPhrase('greeting');
    if (this.state === 'greeting') this._listen();
    this.watchdog = setInterval(() => this._checkSilence(), 1000);
    this.maxTimer = setTimeout(() => this._finish('timeLimit'), MAX_CALL_MS);
  }

  // ---------- Tinglash ----------
  _listen() {
    if (this.state === 'ended') return;
    this.state = 'listening';
    this.lastActivity = Date.now();
    this._emit();
  }

  _onAudio(pcm) {
    if (this.state === 'ended' || this.state === 'connecting') return;
    const level = rms(pcm);
    const threshold = Math.max(VAD.minThreshold, this.noise * VAD.noiseMultiplier);
    const loud = level > threshold;
    if (!loud && !this.inSpeech) this.noise = this.noise * 0.98 + level * 0.02;   // shovqin darajasini moslashtiramiz

    // Operator gapirayotganda yoki o'ylayotganda mijoz gapirsa — to'xtab, tinglaymiz
    if (this.state === 'speaking' || this.state === 'greeting' || this.state === 'thinking') {
      const bargeLoud = level > threshold * VAD.bargeInFactor;
      this.preRoll.push(pcm);
      if (this.preRoll.length > VAD.preRollFrames) this.preRoll.shift();
      this.bargeRun = bargeLoud ? (this.bargeRun || 0) + 1 : 0;
      if (this.bargeRun >= VAD.bargeInFrames) {
        this.bargeRun = 0;
        this._bargeIn();
        this.inSpeech = true;
        this.utter = [...this.preRoll];
        this.silenceRun = 0;
      }
      return;
    }
    if (this.state !== 'listening') return;

    if (!this.inSpeech) {
      this.preRoll.push(pcm);
      if (this.preRoll.length > VAD.preRollFrames) this.preRoll.shift();
      this.speechRun = loud ? this.speechRun + 1 : 0;
      if (this.speechRun >= VAD.startFrames) {
        this.inSpeech = true;
        this.utter = [...this.preRoll];
        this.silenceRun = 0;
        this.lastActivity = Date.now();
        this.silencePrompted = false;
      }
      return;
    }
    this.utter.push(pcm);
    this.silenceRun = loud ? 0 : this.silenceRun + 1;
    if (loud) this.lastActivity = Date.now();
    if (this.silenceRun >= VAD.endFrames || this.utter.length >= VAD.maxFrames) {
      let frames = this.utter;
      this.inSpeech = false; this.utter = []; this.preRoll = []; this.speechRun = 0;
      if (frames.length - this.silenceRun < VAD.minSpeechFrames) return;  // juda qisqa — shovqin
      if (this.carryFrames) { frames = [...this.carryFrames, ...frames]; this.carryFrames = null; }
      this._processUtterance(frames);
    }
  }

  _bargeIn() {
    const wasThinking = this.state === 'thinking';
    this.turnId++;                         // joriy javobni bekor qilamiz
    this.abort?.abort();
    this.rtp.clearPlayback();
    if (!wasThinking) this.pendingUserText = '';
    // Gapning birinchi qismi hali matnga aylanmagan bo'lsa — ovozini keyingi qismga qo'shamiz
    else if (!this.pendingUserText && this.lastFrames) this.carryFrames = this.lastFrames;
    this.silencePrompted = false;
    this._log('system', wasThinking ? 'Mijoz gapini davom ettirdi' : 'Mijoz gapni bo\'ldi — operator to\'xtadi');
    this.state = 'listening';
    this.lastActivity = Date.now();
    this._emit();
  }

  // ---------- Savolni qayta ishlash ----------
  async _processUtterance(frames) {
    const turn = ++this.turnId;
    this.state = 'thinking';
    this._emit();
    const abort = new AbortController();
    this.abort = abort;
    this.lastFrames = frames;
    const pcm = new Int16Array(frames.length * 160);
    frames.forEach((f, i) => pcm.set(f, i * 160));

    let text;
    try {
      const stt = await ai.speechToText(pcmToWav(pcm), 'audio/wav', { signal: abort.signal });
      text = stt.text;
    } catch (e) {
      if (turn !== this.turnId || this.state === 'ended') return;
      console.warn('[CALL] STT xatosi:', e.userMessage || e.message);
      this._log('system', 'Nutqni aniqlashda xato: ' + (e.userMessage || e.message));
      return this._sayAndListen('techError', turn);
    }
    if (turn !== this.turnId || this.state === 'ended') return;

    text = (this.pendingUserText ? this.pendingUserText + ' ' : '') + (text || '').trim();
    if (!text || text.replace(/[^\p{L}\p{N}]/gu, '').length < 2) {
      this.pendingUserText = '';
      return this._sayAndListen('notHeard', turn);
    }
    this.pendingUserText = text;            // agar mijoz hozir gapni davom ettirsa — shu matnga qo'shiladi
    this._log('user', text);
    await this._answer(text, turn, abort);
  }

  async _answer(userText, turn, abort) {
    const contents = [...this.history, { role: 'user', parts: [{ text: userText }] }];
    let full = '';
    let pendingSentence = '';
    let ended = false;
    let ttsChain = Promise.resolve();
    let spokeAnything = false;

    // Gapni tayyor bo'lishi bilan ovozga aylantirib, navbatga qo'yamiz (kutish kamayadi)
    const speakSentence = (s) => {
      const clean = ai.speakable(s, 400, '');
      if (!clean) return;
      ttsChain = ttsChain.then(async () => {
        if (turn !== this.turnId || this.state === 'ended') return;
        const r = await ai.textToSpeech(clean, 'ulaw_8000', { signal: abort.signal });
        this.ttsChars += clean.length;
        if (this.state === 'thinking') { this.state = 'speaking'; this._emit(); }
        for await (const chunk of r.body) {
          if (turn !== this.turnId || this.state === 'ended') return;
          this.rtp.playUlaw(Buffer.from(chunk));
          spokeAnything = true;
        }
      });
    };
    const flush = (force) => {
      // Gap chegarasi: . ! ? dan keyin bo'sh joy (raqamlardagi nuqtani hisobga olmaymiz)
      const re = /^([\s\S]*?[.!?…])(\s+)(?=\S)/;
      let m;
      while ((m = pendingSentence.match(re)) && m[1].length >= 25) {
        speakSentence(m[1]);
        pendingSentence = pendingSentence.slice(m[0].length);
      }
      if (force && pendingSentence.trim()) { speakSentence(pendingSentence); pendingSentence = ''; }
    };

    try {
      const stream = await ai.openGeminiStream({
        systemText: ai.SYSTEM_PROMPT + ai.PHONE_PROMPT,
        contents,
        signal: abort.signal,
        maxOutputTokens: 600,
        preferModel: ai.PHONE_MODEL,
      });
      await ai.readGeminiStream(stream, {
        onText: (t) => {
          if (turn !== this.turnId) return;
          full += t;
          if (full.includes('[TUGADI]')) ended = true;
          pendingSentence += t.replace(/\[TUGADI\]/g, '');
          flush(false);
        },
      });
      if (turn !== this.turnId || this.state === 'ended') return;
      flush(true);
      await ttsChain;
    } catch (e) {
      if (turn !== this.turnId || this.state === 'ended' || e.aborted || abort.signal.aborted) return;
      console.warn('[CALL] Javob xatosi:', e.userMessage || e.message);
      this._log('system', 'Javob tayyorlashda xato: ' + (e.userMessage || e.message));
      if (!spokeAnything) return this._sayAndListen('techError', turn);
    }
    if (turn !== this.turnId || this.state === 'ended') return;

    const answer = full.replace(/\[TUGADI\]/g, '').trim();
    this.pendingUserText = '';
    this.history.push({ role: 'user', parts: [{ text: userText }] }, { role: 'model', parts: [{ text: answer }] });
    if (this.history.length > 24) this.history = this.history.slice(-24);
    this._log('assistant', answer);

    await this.rtp.waitDrain();
    if (turn !== this.turnId || this.state === 'ended') return;
    if (ended) return this._finish(null);   // mijoz xayrlashdi — operator ham xayrlashdi
    this._listen();
  }

  async _sayAndListen(key, turn) {
    this.state = 'speaking';
    this._emit();
    await this._sayPhrase(key);
    if (turn === this.turnId && this.state === 'speaking') this._listen();
  }

  async _sayPhrase(key) {
    try {
      const audio = await cachedPhrase(PHRASES[key]);
      if (this.state === 'ended') return;
      this.rtp.playUlaw(audio);
      if (key !== 'notHeard' && key !== 'techError') this._log('assistant', PHRASES[key]);
      await this.rtp.waitDrain();
    } catch (e) {
      console.warn('[CALL] Ovozli ibora xatosi:', e.userMessage || e.message);
      this._log('system', 'Ovoz xatosi: ' + (e.userMessage || e.message));
    }
  }

  _checkSilence() {
    if (this.state !== 'listening' || this.inSpeech) return;
    const idle = Date.now() - this.lastActivity;
    if (!this.silencePrompted && idle > SILENCE_PROMPT_MS) {
      this.silencePrompted = true;
      this._sayAndListen('stillThere', this.turnId).then(() => { this.lastActivity = Date.now(); });
    } else if (this.silencePrompted && idle > SILENCE_HANGUP_MS) {
      this._finish('goodbye');
    }
  }

  /** Xayrlashib, qo'ng'iroqni yakunlash */
  async _finish(phraseKey) {
    if (this.state === 'ended' || this.finishing) return;
    this.finishing = true;
    this.turnId++;
    this.abort?.abort();
    if (phraseKey) { this.rtp.clearPlayback(); this.state = 'speaking'; this._emit(); await this._sayPhrase(phraseKey); }
    await new Promise((r) => setTimeout(r, 400));
    this.hangupFn();
  }

  /** SIP tomonidan qo'ng'iroq tugaganda chaqiriladi */
  ended(reason) {
    if (this.state === 'ended') return;
    this.state = 'ended';
    this.turnId++;
    this.abort?.abort();
    clearInterval(this.watchdog);
    clearTimeout(this.maxTimer);
    this._log('system', 'Qo\'ng\'iroq tugadi: ' + reason);
    this._emit();
  }

  _log(role, text) {
    this.transcript.push({ role, text, at: Date.now() });
    const label = { user: '👤 Mijoz', assistant: '🤖 Operator', system: 'ℹ️ ' }[role];
    console.log(`[CALL ${this.call.callId.slice(0, 8)}] ${label}: ${text}`);
    this._emit();
  }

  _emit() { this.onUpdate(this); }
}

module.exports = { CallAgent, pcmToWav, PHRASES };
