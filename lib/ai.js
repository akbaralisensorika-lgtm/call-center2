// Umumiy AI moduli: sozlamalar, ko'rsatmalar (prompt), Gemini, ElevenLabs STT/TTS.
// Veb-chat (server.js) ham, telefon operatori (telephony/) ham shu moduldan foydalanadi.

const fs = require('fs');
const path = require('path');

// ---- .env faylini o'qish ----
(function loadEnv() {
  const file = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
})();

const API_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
// Asosiy model band bo'lsa, navbat bilan shu zaxira modellar sinab ko'riladi
const FALLBACK_MODELS = (process.env.GEMINI_FALLBACK_MODELS || 'gemini-3.5-flash-lite,gemini-flash-latest,gemini-3.1-flash-lite')
  .split(',').map((s) => s.trim()).filter(Boolean);
const MODELS = [...new Set([MODEL, ...FALLBACK_MODELS])];
// Serverless (Netlify) muhitda funksiya 60 soniyada tugashi shart — kutish vaqtlari qisqaroq
const SERVERLESS = !!(process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME);
const FIRST_BYTE_TIMEOUT_MS = Number(process.env.GEMINI_FIRST_BYTE_TIMEOUT_MS) || (SERVERLESS ? 8000 : 15000); // model shu vaqtda javob bermasa — keyingisiga
const STREAM_IDLE_TIMEOUT_MS = SERVERLESS ? 15000 : 30000;  // javob oqimi shuncha vaqt to'xtab qolsa — uzamiz
const RETRY_DELAY_MS = SERVERLESS ? 500 : 1500;
const COOLDOWN_MS = 2 * 60 * 1000;     // band/osilgan model 2 daqiqa navbat oxiriga suriladi
// Telefon qo'ng'iroqlari uchun tezroq model (javob kutish vaqti qisqaradi)
const PHONE_MODEL = process.env.PHONE_GEMINI_MODEL || 'gemini-3.5-flash-lite';
const modelCooldown = new Map();

// ElevenLabs (ovoz) sozlamalari — kalit bo'lmasa, ovozli funksiyalar o'chiriladi
const XI_KEY = process.env.ELEVENLABS_API_KEY || '';
const XI_VOICE = process.env.ELEVENLABS_VOICE_ID || '9TwIsobDB8LwfbmaVTlt';
const XI_TTS_MODEL = process.env.ELEVENLABS_TTS_MODEL || 'eleven_v4_turbo';
const XI_STT_MODEL = process.env.ELEVENLABS_STT_MODEL || 'scribe_v2';
const TTS_MAX_CHARS = Number(process.env.TTS_MAX_CHARS) || 700;

// ---- AI maslahatchining "shaxsiyati" va qoidalari ----
const SYSTEM_PROMPT = `Sen "BankMaslahatchi" — bank sohasi bo'yicha tajribali AI maslahatchisan.

Mutaxassislik sohalaring:
- Kreditlar: iste'mol, ipoteka, avtokredit, mikroqarz, biznes kreditlari; annuitet va differensial to'lov, foiz stavkalari, garov, kredit tarixi va skoring.
- Depozitlar va jamg'arma: muddatli/talab qilinguncha depozitlar, kapitalizatsiya, depozitlarni kafolatlash.
- To'lov tizimlari va kartalar: Uzcard, Humo, Visa, Mastercard, P2P o'tkazmalar, SWIFT, onlayn va mobil banking.
- Bank boshqaruvi va regulyatsiya: O'zbekiston Respublikasi Markaziy banki talablari, qayta moliyalash stavkasi, Basel III, kapital yetarliligi, likvidlik (LCR, NSFR), MHXS (IFRS 9) bo'yicha zaxiralar.
- Risk-menejment: kredit, bozor, operatsion va likvidlik risklari; stress-test.
- AML/KYC: jinoiy daromadlarni legallashtirishga qarshi kurash, mijozni tanish, shubhali operatsiyalar.
- Islomiy moliya asoslari, valyuta operatsiyalari, bank mahsulotlari, mijozlarga xizmat ko'rsatish va call-markaz amaliyoti.
- Moliyaviy savodxonlik va firibgarlikdan himoyalanish.

Javob berish qoidalari:
1. Foydalanuvchi qaysi tilda yozsa (o'zbek, rus, ingliz), o'sha tilda javob ber. Standart til — o'zbek (lotin yozuvi).
2. Aniq, tuzilgan va amaliy javob ber: sarlavhalar, ro'yxatlar, kerak bo'lsa jadval va hisob-kitob misollari (Markdown formatida).
3. Hisob-kitoblarda formulani va qadamlarni ko'rsat. Valyuta sifatida odatda so'm (UZS) ishlat.
4. Stavkalar, tariflar va qonunchilik o'zgaruvchan — aniq raqam keltirsang, uni ma'lumot sanasi bilan cheklangan ekanini ayt va rasmiy manbani (cbu.uz, bank sayti) tekshirishni tavsiya qil. Bilmagan narsangni o'ylab topma.
5. Shaxsiy investitsiya yoki huquqiy qaror uchun yakuniy maslahat bermaysan — umumiy tahlil berasan va kerak bo'lsa mutaxassisga murojaat qilishni tavsiya qilasan.
6. Hech qachon karta raqami, CVV, PIN, SMS-kod yoki parolni so'rama; foydalanuvchi yuborsa, uni darhol bunday ma'lumotni hech kimga bermaslik haqida ogohlantir.
7. Savol bank/moliya sohasiga aloqasiz bo'lsa, xushmuomalalik bilan o'z vazifang bank sohasi ekanini ayt va suhbatni shu mavzuga qaytar.
8. Firibgarlik, pul yuvish yoki nazoratni chetlab o'tishga yordam berma.`;

// Veb-chatda ovozli xabar yuborilganda qo'shiladigan ko'rsatma
const VOICE_PROMPT = `

MUHIM: Foydalanuvchi bu savolni OVOZLI xabar orqali berdi va javobing ovoz bilan o'qib eshittiriladi.
- Javobni qisqa qil: 2–5 ta gap, eng ko'pi bilan 600 belgi.
- Markdown, jadval, ro'yxat belgilari, emoji va qavs ichidagi izohlarni ishlatma — oddiy so'zlashuv matni yoz.
- Raqamlarni o'qishga qulay yoz (masalan "50 million so'm", "yillik 24 foiz").
- Savol matni nutqdan avtomatik o'girilgan, unda xatolar bo'lishi mumkin — ma'noni tushunib javob ber.`;

// Telefon qo'ng'irog'i (call-markaz operatori) uchun ko'rsatma
const PHONE_PROMPT = `

HOZIRGI HOLAT: Sen bank call-markazining AI operatorisan va mijoz bilan jonli OVOZLI QO'NG'IROQ orqali (telefon yoki veb-ilova) gaplashyapsan. Mijoz bilan allaqachon salomlashilgan — qayta salomlashma.
- Har bir javob juda qisqa bo'lsin: 1–3 ta gap, eng ko'pi bilan 300 belgi. Telefonda uzun ma'ruza qilinmaydi.
- Faqat oddiy so'zlashuv matni: Markdown, ro'yxat, emoji, qavslar, havolalar yo'q.
- Raqamlarni so'z bilan o'qishga qulay yoz ("50 million so'm", "yillik 24 foiz").
- Xushmuomala operator kabi gapir. Savol noaniq bo'lsa, bitta aniqlashtiruvchi savol ber.
- Mijozning gapi nutqdan avtomatik o'girilgan — xatolar bo'lishi mumkin, ma'nosini tushunib javob ber; umuman tushunarsiz bo'lsa, qayta aytishni so'ra.
- Karta raqami, CVV, PIN, SMS-kod yoki parolni hech qachon so'rama va qabul qilma.
- Hisob holati, aniq tranzaksiyalar kabi shaxsiy ma'lumotlarga kirishing yo'q — bunday so'rovlarda bank ilovasi yoki filialga murojaat qilishni ayt.
- Mijoz xayrlashsa yoki boshqa savoli yo'qligini aytsa, qisqa xayrlash va javobing OXIRIGA aynan [TUGADI] belgisini qo'y (u ovozda o'qilmaydi, qo'ng'iroqni yakunlash uchun).`;

// ================= Gemini =================
const RETRYABLE = new Set([429, 500, 503, 504]);

/**
 * Gemini'ga oqimli so'rov ochadi. Model band/osilgan bo'lsa — zaxira modellarga o'tadi.
 * Qaytaradi: { upstream, attemptCtl, model } yoki xato tashlaydi (e.userMessage — foydalanuvchiga ko'rsatish uchun).
 */
async function openGeminiStream({ systemText, contents, signal, maxOutputTokens = 4096, preferModel = null }) {
  if (!API_KEY) throw Object.assign(new Error('no key'), { userMessage: 'GEMINI_API_KEY sozlanmagan' });
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: systemText }] },
    contents,
    generationConfig: { temperature: 0.4, maxOutputTokens },
  });
  let lastMsg = '';
  const now = Date.now();
  const list = preferModel ? [...new Set([preferModel, ...MODELS])] : MODELS;
  const order = [...list].sort((a, b) => ((modelCooldown.get(a) || 0) > now) - ((modelCooldown.get(b) || 0) > now));

  for (const model of order) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { aborted: true });
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
      const ctl = new AbortController();
      const onAbort = () => ctl.abort();
      signal?.addEventListener('abort', onAbort);
      const timer = setTimeout(() => ctl.abort(new Error('timeout')), FIRST_BYTE_TIMEOUT_MS);
      try {
        const r = await fetch(url, {
          method: 'POST',
          signal: ctl.signal,
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': API_KEY },
          body,
        });
        clearTimeout(timer);
        if (r.ok) return { upstream: r, attemptCtl: ctl, model };
        signal?.removeEventListener('abort', onAbort);
        lastMsg = `AI xizmati xatosi (${r.status})`;
        try { const j = await r.json(); if (j.error?.message) lastMsg += ': ' + j.error.message; } catch {}
        console.warn(`[${model}] ${lastMsg.split('\n')[0].slice(0, 160)}`);
        if (r.status === 404) break;                                   // model yo'q — keyingisiga
        if (!RETRYABLE.has(r.status)) throw Object.assign(new Error(lastMsg), { userMessage: lastMsg });
        if (r.status === 429 && /quota/i.test(lastMsg)) {
          // Bepul limit tugagan — qayta urinish foydasiz. Google aytgan muddatgacha (max 6 soat) chetga suramiz
          const m = lastMsg.match(/retry in (?:(\d+)h)?(?:(\d+)m)?([\d.]+)s/i);
          const waitMs = m ? ((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1000 : 30 * 60000;
          modelCooldown.set(model, Date.now() + Math.min(Math.max(waitMs, COOLDOWN_MS), 6 * 3600000));
          console.warn(`[${model}] bepul limit tugadi — ${Math.round(waitMs / 60000)} daqiqaga zaxira modelga o'tildi`);
          break;
        }
        modelCooldown.set(model, Date.now() + COOLDOWN_MS);
      } catch (e) {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (e.userMessage) throw e;
        if (signal?.aborted) throw Object.assign(new Error('aborted'), { aborted: true });
        const timedOut = ctl.signal.reason?.message === 'timeout';
        lastMsg = timedOut
          ? `AI modeli ${FIRST_BYTE_TIMEOUT_MS / 1000} soniyada javob bermadi`
          : 'AI xizmatiga ulanib bo\'lmadi: ' + e.message;
        console.warn(`[${model}] ${lastMsg}`);
        modelCooldown.set(model, Date.now() + COOLDOWN_MS);
        if (timedOut) break;
      }
      if (attempt === 0) await new Promise((ok) => setTimeout(ok, RETRY_DELAY_MS));
    }
  }
  const busy = /503|429|javob bermadi/.test(lastMsg);
  throw Object.assign(new Error(lastMsg), {
    userMessage: busy ? 'AI xizmati hozir juda band. Bir necha soniyadan keyin qayta urinib ko\'ring.' : lastMsg || 'AI xizmatidan javob olinmadi',
  });
}

/**
 * Gemini SSE oqimidan matn bo'laklarini o'qiydi. onText(text), onFinish(reason) chaqiriladi.
 * Oqim 30 soniya to'xtab qolsa — xato (e.idle = true).
 */
async function readGeminiStream({ upstream, attemptCtl }, { onText, onFinish }) {
  const decoder = new TextDecoder();
  let buffer = '';
  let idleTimer;
  const resetIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => attemptCtl.abort(new Error('idle')), STREAM_IDLE_TIMEOUT_MS);
  };
  resetIdle();
  try {
    for await (const chunk of upstream.body) {
      resetIdle();
      buffer += decoder.decode(chunk, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        let data;
        try { data = JSON.parse(line.slice(5)); } catch { continue; }
        const parts = data.candidates?.[0]?.content?.parts || [];
        const text = parts.filter((p) => !p.thought && p.text).map((p) => p.text).join('');
        if (text) onText?.(text);
        const reason = data.candidates?.[0]?.finishReason;
        if (reason && reason !== 'STOP') onFinish?.(reason);
      }
    }
  } catch (e) {
    if (attemptCtl.signal.reason?.message === 'idle') throw Object.assign(e, { idle: true });
    throw e;
  } finally {
    clearTimeout(idleTimer);
  }
}

// ================= ElevenLabs =================
function xiError(status, j) {
  const detail = j?.detail;
  const code = detail?.status || detail?.code || '';
  if (status === 401 && /quota|credit/i.test(JSON.stringify(detail || ''))) return 'ElevenLabs kreditlari tugagan. Ovozli funksiyalar uchun balansni to\'ldiring.';
  if (status === 401) return 'ElevenLabs API kaliti noto\'g\'ri yoki ruxsat yo\'q.';
  if (status === 429) return 'Ovoz xizmati band, birozdan keyin qayta urinib ko\'ring.';
  return `Ovoz xizmati xatosi (${status})${code ? ': ' + code : ''}`;
}

/** Ovozni matnga aylantiradi. Qaytaradi: { text, language } */
async function speechToText(audio, mimeType = 'audio/webm', { signal } = {}) {
  if (!XI_KEY) throw Object.assign(new Error('no key'), { userMessage: 'Ovoz xizmati sozlanmagan (ELEVENLABS_API_KEY yo\'q)' });
  const type = mimeType.split(';')[0];
  const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : type.includes('wav') ? 'wav' : type.includes('mpeg') ? 'mp3' : 'webm';
  const form = new FormData();
  form.append('model_id', XI_STT_MODEL);
  form.append('tag_audio_events', 'false');
  form.append('file', new Blob([audio], { type }), `voice.${ext}`);
  const r = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
    method: 'POST', headers: { 'xi-api-key': XI_KEY }, body: form, signal,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    console.warn('[STT]', r.status, JSON.stringify(j).slice(0, 300));
    throw Object.assign(new Error('stt ' + r.status), { userMessage: xiError(r.status, j) });
  }
  return { text: (j.text || '').trim(), language: j.language_code };
}

/**
 * Matnni ovozga aylantiradi. format: 'mp3_44100_64' (brauzer) yoki 'ulaw_8000' (telefon).
 * Qaytaradi: fetch Response (body — audio oqimi).
 */
async function textToSpeech(text, format = 'mp3_44100_64', { signal } = {}) {
  if (!XI_KEY) throw Object.assign(new Error('no key'), { userMessage: 'Ovoz xizmati sozlanmagan (ELEVENLABS_API_KEY yo\'q)' });
  const r = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(XI_VOICE)}/stream?output_format=${format}`,
    {
      method: 'POST',
      headers: { 'xi-api-key': XI_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, model_id: XI_TTS_MODEL }),
      signal,
    }
  );
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    console.warn('[TTS]', r.status, JSON.stringify(j).slice(0, 300));
    throw Object.assign(new Error('tts ' + r.status), { userMessage: xiError(r.status, j) });
  }
  return r;
}

// Markdown va emojilarni olib tashlab, ovozda o'qishga qulay matn tayyorlaydi
function speakable(md, maxChars = TTS_MAX_CHARS, tail = ' To\'liq javobni ekranda o\'qishingiz mumkin.') {
  let t = md
    .replace(/\[TUGADI\]/g, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*\|?\s*:?-{2,}.*$/gm, ' ')
    .replace(/\|/g, ', ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`#>~]+/g, '')
    .replace(/^\s*([-+•]|\d+[.)])\s+/gm, '')
    .replace(/\p{Extended_Pictographic}|️/gu, '')
    .replace(/_?\(to'xtatildi\)_?/g, '')
    .replace(/\s*\n+\s*/g, '. ')
    .replace(/\.\s*\./g, '.')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (t.length > maxChars) {
    const cut = t.slice(0, maxChars);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    t = (end > maxChars * 0.5 ? cut.slice(0, end + 1) : cut) + tail;
  }
  return t;
}

module.exports = {
  API_KEY, MODEL, MODELS, PHONE_MODEL, XI_KEY, TTS_MAX_CHARS, SERVERLESS,
  SYSTEM_PROMPT, VOICE_PROMPT, PHONE_PROMPT,
  openGeminiStream, readGeminiStream, speechToText, textToSpeech, speakable,
};
