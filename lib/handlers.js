// API so'rovlarini qayta ishlash — standart Web Request -> Response ko'rinishida.
// Bir xil kod ham Netlify Functions'da, ham lokal Node serverda (server.js) ishlaydi.

const ai = require('./ai');

const json = (status, obj) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

/**
 * Ixtiyoriy himoya: APP_ACCESS_CODE o'rnatilgan bo'lsa, har bir API so'rovida
 * "X-Access-Code" sarlavhasi shu kodga teng bo'lishi kerak (begonalar API kalitlaringizni sarflamasligi uchun).
 */
function checkAccess(req) {
  const code = process.env.APP_ACCESS_CODE;
  if (!code) return null;
  if (req.headers.get('x-access-code') === code) return null;
  return json(401, { error: 'Kirish kodi kerak', code: 'access_required' });
}

async function readLimited(req, limit) {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > limit) throw Object.assign(new Error('too_large'), { status: 413 });
  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length > limit) throw Object.assign(new Error('too_large'), { status: 413 });
  return buf;
}

// ---- POST /api/chat — Gemini javobi oqim (SSE) bilan ----
async function chat(req) {
  const denied = checkAccess(req);
  if (denied) return denied;
  let payload;
  try {
    payload = JSON.parse((await readLimited(req, 1_000_000)).toString('utf8'));
  } catch {
    return json(400, { error: 'Noto\'g\'ri so\'rov formati' });
  }

  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  // Faqat oxirgi 30 ta xabarni yuboramiz va formatni tekshiramiz
  const contents = messages
    .slice(-30)
    .filter((m) => m && typeof m.text === 'string' && m.text.trim())
    .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.text.slice(0, 8000) }] }));
  if (!contents.length || contents[contents.length - 1].role !== 'user') {
    return json(400, { error: 'Savol bo\'sh' });
  }

  const abort = new AbortController();
  req.signal?.addEventListener('abort', () => abort.abort());

  let stream;
  try {
    // mode: 'call' — veb-ilovadagi jonli ovozli qo'ng'iroq (qisqa javoblar, tezroq model)
    const isCall = payload.mode === 'call';
    stream = await ai.openGeminiStream({
      systemText: ai.SYSTEM_PROMPT + (isCall ? ai.PHONE_PROMPT : payload.voice ? ai.VOICE_PROMPT : ''),
      contents,
      signal: abort.signal,
      ...(isCall ? { maxOutputTokens: 600, preferModel: ai.PHONE_MODEL } : {}),
    });
  } catch (e) {
    if (e.aborted) return new Response(null, { status: 499 });
    return json(502, { error: e.userMessage || e.message });
  }
  console.log(`[chat] ${stream.model} javob bermoqda`);

  const enc = new TextEncoder();
  const body = new ReadableStream({
    async start(controller) {
      const send = (obj) => controller.enqueue(enc.encode(`data: ${typeof obj === 'string' ? obj : JSON.stringify(obj)}\n\n`));
      try {
        await ai.readGeminiStream(stream, {
          onText: (text) => send({ text }),
          onFinish: (finish) => send({ finish }),
        });
        send('[DONE]');
      } catch (e) {
        if (!abort.signal.aborted) send({ error: e.idle ? 'AI javobi to\'xtab qoldi. Iltimos, savolni qayta yuboring.' : 'Oqim uzildi' });
      }
      controller.close();
    },
    cancel() { abort.abort(); stream.attemptCtl.abort(); },
  });
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' },
  });
}

// ---- POST /api/stt — ovozli xabarni matnga aylantirish ----
async function stt(req) {
  const denied = checkAccess(req);
  if (denied) return denied;
  if (!ai.XI_KEY) return json(503, { error: 'Ovozli xabar sozlanmagan (ELEVENLABS_API_KEY yo\'q)' });
  let audio;
  try {
    audio = await readLimited(req, 5 * 1024 * 1024);   // serverless chegarasi ~6 MB
  } catch (e) {
    return json(e.status === 413 ? 413 : 400, { error: e.status === 413 ? 'Ovozli xabar juda uzun' : 'Audio o\'qilmadi' });
  }
  if (audio.length < 1000) return json(400, { error: 'Ovoz yozilmadi — mikrofonni tekshiring' });
  try {
    const { text, language } = await ai.speechToText(audio, req.headers.get('content-type') || 'audio/webm');
    if (!text) return json(422, { error: 'Nutq aniqlanmadi. Iltimos, aniqroq gapirib qayta urinib ko\'ring.' });
    return json(200, { text, language });
  } catch (e) {
    return json(502, { error: e.userMessage || 'Ovoz xizmatiga ulanib bo\'lmadi: ' + e.message });
  }
}

// ---- POST /api/tts — javobni ovozga aylantirish (mp3 oqimi) ----
async function tts(req) {
  const denied = checkAccess(req);
  if (denied) return denied;
  if (!ai.XI_KEY) return json(503, { error: 'Ovozli javob sozlanmagan (ELEVENLABS_API_KEY yo\'q)' });
  let payload;
  try { payload = JSON.parse((await readLimited(req, 200_000)).toString('utf8')); } catch { return json(400, { error: 'Noto\'g\'ri so\'rov' }); }
  const text = ai.speakable(String(payload.text || ''));
  if (!text) return json(400, { error: 'O\'qish uchun matn yo\'q' });
  try {
    const r = await ai.textToSpeech(text, 'mp3_44100_64', { signal: req.signal });
    return new Response(r.body, {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store', 'X-Chars': String(text.length) },
    });
  } catch (e) {
    return json(502, { error: e.userMessage || 'Ovoz xizmatiga ulanib bo\'lmadi: ' + e.message });
  }
}

// ---- GET /api/health ----
function health() {
  return json(200, {
    ok: true,
    model: ai.MODEL,
    voice: !!ai.XI_KEY,
    accessCode: !!process.env.APP_ACCESS_CODE,
    hosting: ai.SERVERLESS ? 'netlify' : 'node',
  });
}

module.exports = { chat, stt, tts, health, json, checkAccess };
