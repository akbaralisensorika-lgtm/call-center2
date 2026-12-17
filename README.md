# BankMaslahatchi — bank sohasi uchun AI maslahatchi

Google Gemini asosidagi web ilova: bank sohasidagi savollarga javob beradigan AI maslahatchi va kredit/depozit kalkulyatori.

## Ishga tushirish

```bash
cp .env.example .env     # birinchi marta; GEMINI_API_KEY ni kiriting
npm start                # yoki: node server.js
```

Brauzerda oching: http://localhost:3100

Talab: Node.js 18+ (tashqi kutubxonalar shart emas, `npm install` kerak emas).

## Tuzilma

| Fayl | Vazifasi |
|------|----------|
| `server.js` | HTTP server, `/api/chat` → Gemini (oqimli javob), AI uchun tizim ko'rsatmasi (`SYSTEM_PROMPT`) |
| `public/index.html` | Interfeys |
| `public/app.js` | Chat, suhbatlar tarixi (brauzerda saqlanadi), Markdown, kalkulyatorlar |
| `public/styles.css` | Dizayn (yorug'/qorong'i rejim, mobil) |
| `.env` | API kalit, model, port (git'ga qo'shilmaydi) |

## Ovozli rejim (ElevenLabs)

- 🎤 tugmasini bosing → gapiring → ■ ni bosing. Ovoz matnga aylanadi (`/api/stt`, Scribe), AI qisqa javob beradi va javob avtomatik ovoz bilan o'qiladi (`/api/tts`).
- Har bir javob ostidagi **🔊 Tinglash** tugmasi istalgan javobni ovozda eshittiradi (bir marta yaratilgan ovoz qayta kredit sarflamaydi).
- Sozlamalar `.env` da: `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID` (ovoz), `ELEVENLABS_TTS_MODEL` (o'zbek tili uchun `eleven_v4_turbo`), `TTS_MAX_CHARS` (bitta javob uchun belgi chegarasi).

## 📞 Brauzerdan qo'ng'iroq (jonli ovozli suhbat)

Yuqori paneldagi yoki bosh sahifadagi **📞 Qo'ng'iroq** tugmasi AI maslahatchi bilan telefondagidek jonli suhbatni boshlaydi:
gapiring → gapingiz tugagani avtomatik aniqlanadi → AI qisqa ovozli javob beradi. AI gapirayotganda uning gapini bo'lishingiz,
mikrofonni o'chirishingiz yoki "xayr" deb suhbatni yakunlashingiz mumkin. Qo'ng'iroq matni chat tarixiga saqlanadi.

- Telefoniya serverisiz ishlaydi — lokal serverda ham, **Netlify'da ham**.
- Mikrofon uchun sayt `https://` yoki `localhost` da ochilishi kerak (Netlify — avtomatik https).
- Quloqchin bilan eng yaxshi ishlaydi (karnaydan chiqqan ovoz mikrofonga qaytmasligi uchun).
- Har bir javob ElevenLabs kreditini sarflaydi; salomlashuv ovozi brauzerda saqlanadi va qayta sarflanmaydi.

## ☁️ Netlify'ga joylash

Netlify'da **veb-sahifa + AI chat + ovozli xabar + kalkulyator** ishlaydi (`public/` + `netlify/functions/`).
**IP telefoniya Netlify'da ishlamaydi** (serverless funksiyalar doimiy SIP ulanish va UDP ovozni qo'llamaydi) —
uni kompyuter yoki VPS'da `npm start` bilan ishga tushiring.

### 1-usul: GitHub orqali (tavsiya)
1. Loyihani GitHub'ga yuklang (`.env` avtomatik chiqarib tashlanadi — `.gitignore`).
2. Netlify → **Add new site → Import an existing project** → repozitoriyni tanlang.
   Sozlamalar `netlify.toml` dan avtomatik olinadi (publish: `public`, functions: `netlify/functions`).
3. **Site configuration → Environment variables** ga qo'shing (scope: *Functions*):

| O'zgaruvchi | Qiymat |
|-------------|--------|
| `GEMINI_API_KEY` | Gemini kaliti (majburiy) |
| `ELEVENLABS_API_KEY` | ElevenLabs kaliti (ovoz uchun) |
| `APP_ACCESS_CODE` | **Tavsiya:** ixtiyoriy kirish kodi — begonalar kalitlaringizni sarflamasligi uchun |
| `GEMINI_MODEL`, `GEMINI_FALLBACK_MODELS`, `ELEVENLABS_VOICE_ID`, `ELEVENLABS_TTS_MODEL`, `TTS_MAX_CHARS` | ixtiyoriy (standart qiymatlar bor) |

4. **Deploys → Trigger deploy**.

### 2-usul: Netlify CLI orqali (terminaldan)
```bash
npm run netlify:login          # brauzerda Netlify hisobiga kirish
npx netlify-cli init           # yangi sayt yaratish / bog'lash
npx netlify-cli env:set GEMINI_API_KEY "..."
npx netlify-cli env:set ELEVENLABS_API_KEY "..."
npx netlify-cli env:set APP_ACCESS_CODE "o'zingiz-o'ylagan-kod"
npm run deploy                 # production'ga joylash
```
`npm run netlify:dev` — Netlify muhitini lokal sinash.

> ⚠️ Netlify sayti internetda ochiq. `APP_ACCESS_CODE` o'rnatmasangiz, istalgan kishi Gemini limitingiz va
> ElevenLabs kreditlaringizni sarflashi mumkin. Kod o'rnatilsa, sayt birinchi marta kodni so'raydi va brauzerda eslab qoladi.

| Fayl | Vazifasi |
|------|----------|
| `netlify.toml` | Netlify sozlamalari (publish, functions, sarlavhalar) |
| `netlify/functions/*.mjs` | `/api/chat`, `/api/stt`, `/api/tts`, `/api/health`, `/api/telephony` |
| `lib/handlers.js` | API mantiqi — Netlify va lokal server uchun umumiy |

## 📞 AI Call-markaz (IP telefoniya)

AI maslahatchi telefon operatori sifatida SIP qo'ng'iroqlarni qabul qiladi: salomlashadi, mijozni tinglaydi,
javob beradi (gapni bo'lsa — to'xtaydi), xayrlashganda qo'ng'iroqni o'zi yakunlaydi. Qo'shimcha dastur o'rnatish shart emas.

**Ulash (bepul SIP provayder — sip.linphone.org):**
1. https://subscribe.linphone.org da operator uchun bepul SIP hisob oching (email orqali tasdiqlanadi).
2. `.env` ga kiriting: `SIP_USERNAME=...`, `SIP_PASSWORD=...` (`SIP_DOMAIN=sip.linphone.org`, `SIP_TRANSPORT=tls`).
3. `npm start` → veb-ilovadagi **📞 Call-markaz** bo'limida holat "Ulangan" bo'lishi kerak.
4. Boshqa qurilmada Linphone ilovasini o'rnating, **ikkinchi** (o'zingizning) hisobingiz bilan kiring va `operator_login@sip.linphone.org` ga qo'ng'iroq qiling.

**Lokal tarmoq (hisobsiz):** shu Wi-Fi'dagi istalgan softfondan `100@<kompyuter IP>:5060` ga to'g'ridan-to'g'ri qo'ng'iroq qilish mumkin.

**Talablar va eslatmalar:**
- Softfonda: Media encryption — **None**, kodeklar — **PCMU/PCMA** yoqilgan.
- Ko'p tarmoqlarda (jumladan O'zbekistonda) oddiy SIP (UDP/TCP 5060) bloklangan — shuning uchun standart transport **TLS (5061)**.
- Har bir qo'ng'iroq ElevenLabs kreditini sarflaydi (salomlashuv bir marta yaratilib, `telephony/cache/` da saqlanadi).
- Telefon uchun tezroq model: `PHONE_GEMINI_MODEL` (standart `gemini-3.5-flash-lite`).

| Fayl | Vazifasi |
|------|----------|
| `telephony/sip.js` | SIP agent: REGISTER (digest, TLS/TCP/UDP), INVITE/ACK/BYE/CANCEL |
| `telephony/rtp.js` | RTP ovoz oqimi (20 ms kadrlar, simmetrik RTP) |
| `telephony/g711.js` | Telefon kodeki μ-law/A-law |
| `telephony/stun.js` | NAT ortidagi tashqi IP ni aniqlash |
| `telephony/callAgent.js` | AI operator: VAD, nutq→matn, Gemini, matn→nutq, gapni bo'lish |
| `lib/ai.js` | Umumiy AI moduli (chat va telefon uchun) |

## Sozlash

- **Model**: `.env` dagi `GEMINI_MODEL` (masalan `gemini-3.5-flash-lite` — tezroq va arzonroq).
- **AI xulqi**: `server.js` dagi `SYSTEM_PROMPT` — mavzular, til, qoidalar.
- **Tayyor savollar**: `public/app.js` dagi `SUGGESTIONS` ro'yxati.

API kalit faqat serverda ishlatiladi va brauzerga yuborilmaydi.
