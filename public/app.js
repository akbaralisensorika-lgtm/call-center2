// Bank AI Maslahatchi — frontend
(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => document.querySelectorAll(s);

  // ================= API so'rovlari (ixtiyoriy kirish kodi bilan) =================
  // Serverda APP_ACCESS_CODE o'rnatilgan bo'lsa, kod bir marta so'raladi va shu brauzerda eslab qolinadi.
  const CODE_KEY = 'bank-ai-access-code';
  const getCode = () => { try { return localStorage.getItem(CODE_KEY) || ''; } catch { return ''; } };
  const setCode = (c) => { try { c ? localStorage.setItem(CODE_KEY, c) : localStorage.removeItem(CODE_KEY); } catch {} };
  let codePrompt = null;

  async function apiFetch(url, opts = {}, retried = false) {
    const headers = new Headers(opts.headers || {});
    const code = getCode();
    if (code) headers.set('X-Access-Code', code);
    const res = await fetch(url, { ...opts, headers });
    if (res.status === 401 && !retried) {
      const j = await res.clone().json().catch(() => ({}));
      if (j.code === 'access_required') {
        // Bir vaqtda bir nechta so'rov bo'lsa — kodni faqat bir marta so'raymiz
        codePrompt ||= Promise.resolve().then(() => {
          const c = window.prompt(code ? 'Kirish kodi noto\'g\'ri. Qaytadan kiriting:' : 'Bu ilovadan foydalanish uchun kirish kodini kiriting:');
          setCode((c || '').trim());
          return (c || '').trim();
        }).finally(() => setTimeout(() => (codePrompt = null), 0));
        const entered = await codePrompt;
        if (entered) return apiFetch(url, opts, true);
      }
    }
    return res;
  }

  // ================= Tayyor savollar =================
  const SUGGESTIONS = [
    ['Kredit', 'Annuitet va differensial to\'lovning farqi nima? Qaysi biri foydali?'],
    ['Ipoteka', 'Ipoteka krediti olish uchun qanday hujjatlar va shartlar kerak?'],
    ['Depozit', 'Depozitda kapitalizatsiya nima va daromadga qanday ta\'sir qiladi?'],
    ['Kredit tarixi', 'Kredit tarixi qanday shakllanadi va uni qanday yaxshilash mumkin?'],
    ['Regulyatsiya', 'Markaziy bankning qayta moliyalash stavkasi kredit va depozitlarga qanday ta\'sir qiladi?'],
    ['Risk', 'Basel III bo\'yicha kapital yetarliligi va LCR koeffitsiyentini oddiy tushuntirib bering.'],
    ['AML/KYC', 'KYC jarayoni nima va bank mijozdan qanday ma\'lumotlarni so\'raydi?'],
    ['Xavfsizlik', 'Kartadagi firibgarliklarning eng keng tarqalgan turlari va ulardan himoyalanish yo\'llari.'],
  ];

  // ================= Holat (localStorage) =================
  const STORE_KEY = 'bank-ai-chats-v1';
  let chats = [];
  try { chats = JSON.parse(localStorage.getItem(STORE_KEY)) || []; } catch { chats = []; }
  let currentId = null;
  let controller = null;

  const save = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(chats.slice(0, 50))); } catch {} };
  const current = () => chats.find((c) => c.id === currentId);

  // ================= Markdown (xavfsiz, oddiy) =================
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function inline(s) {
    return s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  }
  function markdown(src) {
    const lines = esc(src).split('\n');
    let html = '', i = 0;
    const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
    const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => inline(c.trim()));
    while (i < lines.length) {
      const l = lines[i];
      if (/^```/.test(l)) {
        let code = ''; i++;
        while (i < lines.length && !/^```/.test(lines[i])) code += lines[i++] + '\n';
        i++; html += `<pre><code>${code}</code></pre>`; continue;
      }
      let m;
      if ((m = l.match(/^(#{1,4})\s+(.*)/))) { html += `<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`; i++; continue; }
      if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(l)) { html += '<hr>'; i++; continue; }
      if (l.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        let t = '<div class="table-wrap"><table><thead><tr>' + cells(l).map((c) => `<th>${c}</th>`).join('') + '</tr></thead><tbody>';
        i += 2;
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          t += '<tr>' + cells(lines[i]).map((c) => `<td>${c}</td>`).join('') + '</tr>'; i++;
        }
        html += t + '</tbody></table></div>'; continue;
      }
      if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
        const ordered = /^\s*\d+[.)]/.test(l);
        let items = '';
        while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
          const nested = /^\s{2,}/.test(lines[i]);
          const txt = inline(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, ''));
          items += nested ? `<li style="margin-left:18px">${txt}</li>` : `<li>${txt}</li>`;
          i++;
        }
        html += ordered ? `<ol>${items}</ol>` : `<ul>${items}</ul>`; continue;
      }
      if (/^&gt;\s?/.test(l)) {
        let q = '';
        while (i < lines.length && /^&gt;\s?/.test(lines[i])) q += inline(lines[i++].replace(/^&gt;\s?/, '')) + '<br>';
        html += `<blockquote>${q}</blockquote>`; continue;
      }
      if (!l.trim()) { i++; continue; }
      let p = inline(l); i++;
      while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|\s*([-*+]|\d+[.)])\s|&gt;)/.test(lines[i]) &&
             !(lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))) {
        p += '<br>' + inline(lines[i++]);
      }
      html += `<p>${p}</p>`;
    }
    return html;
  }

  // ================= Chat UI =================
  const messagesEl = $('#messages');
  const welcomeEl = $('#welcome');
  const input = $('#input');
  const sendBtn = $('#sendBtn');
  const statusEl = $('#status');

  $('#suggestions').innerHTML = SUGGESTIONS.map(
    ([t, q]) => `<button class="suggestion" data-q="${esc(q)}"><b>${t}</b><span>${esc(q)}</span></button>`
  ).join('');
  $('#suggestions').addEventListener('click', (e) => {
    const b = e.target.closest('.suggestion');
    if (b) ask(b.dataset.q);
  });

  function addMessage(role, text, { error = false, voice = false } = {}) {
    welcomeEl.style.display = 'none';
    const wrap = document.createElement('div');
    wrap.className = `msg ${role === 'user' ? 'user' : 'bot'}${error ? ' error' : ''}`;
    if (role === 'user') {
      wrap.innerHTML = `<div class="bubble">${voice ? '<span class="voice-tag">🎤 Ovozli xabar</span>\n' : ''}</div>`;
      wrap.querySelector('.bubble').appendChild(document.createTextNode(text));
    } else {
      wrap.innerHTML = `<div class="avatar">🏦</div><div class="bubble"></div>`;
      setBotText(wrap, text);
    }
    messagesEl.appendChild(wrap);
    scrollDown(true);
    return wrap;
  }

  function setBotText(wrap, text, done = true) {
    const b = wrap.querySelector('.bubble');
    if (!text) { b.innerHTML = '<div class="typing"><span></span><span></span><span></span></div>'; return; }
    b.innerHTML = markdown(text);
    if (done && !wrap.classList.contains('error')) {
      const a = document.createElement('div');
      a.className = 'msg-actions';
      a.innerHTML = '<button data-act="listen">🔊 Tinglash</button><button data-act="copy">📋 Nusxa olish</button>';
      a.querySelector('[data-act=listen]').onclick = (e) => speak(text, e.currentTarget);
      a.querySelector('[data-act=copy]').onclick = (e) => {
        navigator.clipboard?.writeText(text);
        e.target.textContent = '✓ Nusxa olindi';
        setTimeout(() => (e.target.textContent = '📋 Nusxa olish'), 1500);
      };
      b.appendChild(a);
    }
  }

  function scrollDown(force) {
    const nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 120;
    if (force || nearBottom) messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function renderChat() {
    messagesEl.querySelectorAll('.msg').forEach((n) => n.remove());
    const c = current();
    if (!c || !c.messages.length) { welcomeEl.style.display = ''; renderHistory(); return; }
    c.messages.forEach((m) => addMessage(m.role, m.text, { voice: m.voice }));
    renderHistory();
  }

  function renderHistory() {
    const ul = $('#history');
    if (!chats.length) { ul.innerHTML = '<li style="opacity:.5;cursor:default">Hali suhbat yo\'q</li>'; return; }
    ul.innerHTML = chats.map((c) =>
      `<li data-id="${c.id}" class="${c.id === currentId ? 'active' : ''}"><span>${esc(c.title)}</span><button class="del" title="O'chirish">✕</button></li>`
    ).join('');
  }
  $('#history').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-id]');
    if (!li || controller) return;
    if (e.target.classList.contains('del')) {
      chats = chats.filter((c) => c.id !== li.dataset.id);
      if (currentId === li.dataset.id) currentId = null;
      save(); renderChat(); return;
    }
    currentId = li.dataset.id; switchView('chat'); renderChat(); closeSidebar();
  });

  $('#newChat').onclick = () => {
    if (controller) return;
    currentId = null; switchView('chat'); renderChat(); input.focus(); closeSidebar();
  };

  function setBusy(busy) {
    statusEl.classList.toggle('busy', busy);
    statusEl.innerHTML = `<span class="dot"></span> ${busy ? 'Javob yozilmoqda...' : 'Onlayn'}`;
    sendBtn.classList.toggle('stop', busy);
    sendBtn.innerHTML = busy
      ? '<svg viewBox="0 0 24 24" width="18" height="18"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>'
      : '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M3 20 21 12 3 4v6l12 2-12 2z" fill="currentColor"/></svg>';
    sendBtn.setAttribute('aria-label', busy ? 'To\'xtatish' : 'Yuborish');
  }

  async function ask(text, opts = {}) {
    text = text.trim();
    if (!text || controller) return;
    switchView('chat');
    const voice = !!opts.voice;

    let c = current();
    if (!c) {
      c = { id: Date.now().toString(36), title: (voice ? '🎤 ' : '') + text.slice(0, 60), messages: [] };
      chats.unshift(c); currentId = c.id;
    }
    c.messages.push(voice ? { role: 'user', text, voice: true } : { role: 'user', text });
    save(); renderHistory();
    addMessage('user', text, { voice });
    input.value = ''; autosize();

    const botEl = addMessage('assistant', '');
    let answer = '';
    controller = new AbortController();
    setBusy(true);

    try {
      const res = await apiFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: c.messages, voice }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || `Server xatosi (${res.status})`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const events = buf.split('\n\n');
        buf = events.pop();
        for (const ev of events) {
          const line = ev.trim();
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') continue;
          const j = JSON.parse(data);
          if (j.error) throw new Error(j.error);
          if (j.text) { answer += j.text; setBotText(botEl, answer, false); scrollDown(); }
          if (j.finish === 'MAX_TOKENS') answer += '\n\n_…javob uzunlik chegarasiga yetdi. "Davom ettir" deb yozing._';
          if (j.finish === 'SAFETY') answer += '\n\n_Javob xavfsizlik filtri tomonidan to\'xtatildi._';
        }
      }
      if (!answer) answer = 'Javob olinmadi. Iltimos, savolni boshqacha shaklda bering.';
    } catch (e) {
      if (e.name === 'AbortError') {
        answer = (answer || '') + '\n\n_(to\'xtatildi)_';
        opts.voice = false; // to'xtatilgan javobni ovozda o'qimaymiz
      } else {
        botEl.classList.add('error');
        setBotText(botEl, '⚠️ ' + e.message);
        controller = null; setBusy(false);
        c.messages.pop(); save(); // muvaffaqiyatsiz savolni tarixdan olib tashlaymiz
        input.value = text; autosize();
        return;
      }
    }
    setBotText(botEl, answer, true);
    c.messages.push({ role: 'assistant', text: answer });
    save();
    controller = null; setBusy(false); scrollDown();
    input.focus();
    // Ovozli savolga javob avtomatik ravishda ovoz bilan o'qiladi
    if (opts.voice) speak(answer, botEl.querySelector('[data-act=listen]'));
  }

  // ================= Ovozli javob (TTS) =================
  const player = new Audio();
  const ttsCache = new Map();          // bir xil matn uchun qayta pul to'lamaslik
  let playingBtn = null;
  let ttsAbort = null;

  function resetPlayingBtn() {
    if (playingBtn) { playingBtn.textContent = '🔊 Tinglash'; playingBtn.classList.remove('playing'); }
    playingBtn = null;
  }
  function stopSpeaking() {
    ttsAbort?.abort(); ttsAbort = null;
    player.pause();
    resetPlayingBtn();
  }
  player.onended = resetPlayingBtn;

  async function speak(text, btn) {
    if (btn && btn === playingBtn) { stopSpeaking(); return; } // ikkinchi bosish — to'xtatish
    stopSpeaking();
    playingBtn = btn || null;
    if (btn) { btn.textContent = '⏳ Tayyorlanmoqda…'; btn.classList.add('playing'); }
    try {
      let url = ttsCache.get(text);
      if (!url) {
        ttsAbort = new AbortController();
        const r = await apiFetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }),
          signal: ttsAbort.signal,
        });
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          throw new Error(j.error || `Ovoz xatosi (${r.status})`);
        }
        url = URL.createObjectURL(await r.blob());
        ttsCache.set(text, url);
        ttsAbort = null;
      }
      if (btn && btn !== playingBtn) return; // foydalanuvchi bu orada boshqasini bosgan
      player.src = url;
      await player.play();
      if (btn) btn.textContent = '⏹ To\'xtatish';
    } catch (e) {
      if (e.name === 'AbortError') return;
      resetPlayingBtn();
      if (e.name === 'NotAllowedError') { if (btn) btn.textContent = '🔊 Tinglash (bosing)'; return; }
      addMessage('assistant', '⚠️ ' + e.message, { error: true });
    }
  }

  // Safari/iOS: ovozni keyinroq (asinxron) qo'yish uchun foydalanuvchi bosgan paytda pleyerni "ochib" qo'yamiz
  function unlockAudio() {
    try {
      const sr = 8000, n = 800, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
      const w = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
      w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt ');
      v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
      w(36, 'data'); v.setUint32(40, n * 2, true);
      player.src = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
      player.play().catch(() => {});
    } catch {}
  }

  // ================= Ovozli xabar yozish (STT) =================
  const micBtn = $('#micBtn');
  const recIndicator = $('#recIndicator');
  const MIC_ICON = micBtn.innerHTML;
  const STOP_ICON = '<svg viewBox="0 0 24 24" width="16" height="16"><rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor"/></svg>';
  const MAX_REC_SEC = 90;
  let rec = null, recStream = null, recChunks = [], recTimer = null, recStart = 0, recCancelled = false;

  function recUI(on) {
    micBtn.classList.toggle('recording', on);
    micBtn.innerHTML = on ? STOP_ICON : MIC_ICON;
    micBtn.setAttribute('aria-label', on ? 'Yozishni tugatish' : 'Ovozli xabar yozish');
    recIndicator.hidden = !on;
    input.style.display = on ? 'none' : '';
    sendBtn.style.display = on ? 'none' : '';
  }

  async function startRecording() {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      addMessage('assistant', '⚠️ Brauzeringiz ovoz yozishni qo\'llab-quvvatlamaydi. Chrome, Edge yoki Safari\'ning yangi versiyasidan foydalaning.', { error: true });
      return;
    }
    try {
      recStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      addMessage('assistant', '⚠️ Mikrofonga ruxsat berilmadi. Brauzer manzil satridagi 🔒 belgisini bosib, mikrofonga ruxsat bering.', { error: true });
      return;
    }
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
      .find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
    rec = new MediaRecorder(recStream, mime ? { mimeType: mime } : undefined);
    recChunks = []; recCancelled = false;
    rec.ondataavailable = (e) => { if (e.data.size) recChunks.push(e.data); };
    rec.onstop = onRecordingStop;
    rec.start(250);
    recStart = Date.now();
    $('#recTime').textContent = '0:00';
    recTimer = setInterval(() => {
      const s = Math.floor((Date.now() - recStart) / 1000);
      $('#recTime').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      if (s >= MAX_REC_SEC) stopRecording();
    }, 250);
    recUI(true);
  }

  function stopRecording(cancel = false) {
    recCancelled = cancel;
    clearInterval(recTimer);
    if (rec && rec.state !== 'inactive') rec.stop();
  }

  async function onRecordingStop() {
    const type = rec.mimeType || 'audio/webm';
    const duration = Date.now() - recStart;
    recStream.getTracks().forEach((t) => t.stop());
    rec = null; recStream = null;
    recUI(false);
    if (recCancelled) return;
    if (duration < 700) {
      addMessage('assistant', '⚠️ Ovozli xabar juda qisqa. Tugmani bosib, gapirib bo\'lgach yana bosing.', { error: true });
      return;
    }
    const blob = new Blob(recChunks, { type });
    micBtn.classList.add('processing');
    statusEl.classList.add('busy');
    statusEl.innerHTML = '<span class="dot"></span> Ovoz matnga aylantirilmoqda...';
    try {
      const r = await apiFetch('/api/stt', { method: 'POST', headers: { 'Content-Type': type }, body: blob });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Ovozni aniqlashda xato (${r.status})`);
      micBtn.classList.remove('processing');
      setBusy(false);
      ask(j.text, { voice: true });
    } catch (e) {
      micBtn.classList.remove('processing');
      setBusy(false);
      addMessage('assistant', '⚠️ ' + e.message, { error: true });
    }
  }

  micBtn.onclick = () => {
    if (controller || micBtn.classList.contains('processing')) return;
    if (rec) { stopRecording(); return; }
    stopSpeaking();
    unlockAudio();
    startRecording();
  };
  $('#recCancel').onclick = () => stopRecording(true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && rec) stopRecording(true); });

  $('#composer').addEventListener('submit', (e) => {
    e.preventDefault();
    if (controller) { controller.abort(); return; }
    ask(input.value);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#composer').requestSubmit(); }
  });
  function autosize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 180) + 'px'; }
  input.addEventListener('input', autosize);

  // ================= Jonli ovozli qo'ng'iroq (brauzerda) =================
  // Mikrofon -> ovoz faolligini aniqlash (VAD) -> /api/stt -> /api/chat (mode: 'call') -> /api/tts (gapma-gap) -> karnay.
  // Telefoniya serverisiz ishlaydi — lokal serverda ham, Netlify'da ham.
  const CALL_GREETING = 'Assalomu alaykum! BankMaslahatchi sizni eshitadi. Bank xizmatlari bo\'yicha savolingizni bering.';
  const GREET_KEY = 'bank-ai-greeting-v1';
  const V = {
    minTh: 0.012,      // shundan past — sukunat (RMS, 0..1)
    noiseMul: 3,       // shovqin darajasidan necha barobar baland — nutq
    startMs: 120,      // shuncha ms baland ovoz — gap boshlandi
    endMs: 900,        // shuncha ms sukunat — gap tugadi
    minSpeechMs: 350,  // bundan qisqa tovushlar (yo'tal, taqillash) e'tiborsiz
    maxMs: 30000,      // bitta gap maksimal uzunligi
    preRollMs: 350,    // gap boshidan oldingi qism ham saqlanadi (birinchi bo'g'in yo'qolmasin)
    bargePreRollMs: 1200, // AI gapirayotganda gap bo'linsa — aniqlashga vaqt ketadi, shuning uchun ko'proq saqlanadi
    bargeMs: 300,      // AI gapirayotganda shuncha ms baland nutq — gap bo'lindi
    bargeFactor: 2.2, bargeMin: 0.035,
  };
  const IDLE_END_MS = 3 * 60000;   // 3 daqiqa jimlik — qo'ng'iroq avtomatik tugaydi
  const CALL_STATE_UZ = {
    connecting: 'Ulanmoqda…', greeting: 'Salomlashmoqda…', listening: 'Tinglayapman…', hearing: 'Eshityapman…',
    thinking: 'O\'ylayapman…', speaking: 'Gapiryapman… (gapimni bo\'lishingiz mumkin)', muted: 'Mikrofon o\'chirilgan', ended: 'Qo\'ng\'iroq tugadi',
  };
  const overlay = $('#callOverlay');
  const orb = $('#callOrb');
  let C = null;   // joriy qo'ng'iroq holati

  function setCallState(s) {
    if (!C) return;
    C.state = s;
    const shown = C.muted && (s === 'listening' || s === 'hearing') ? 'muted' : s;
    orb.dataset.state = shown === 'hearing' ? 'listening' : shown;
    $('#callState').textContent = CALL_STATE_UZ[shown] || s;
    if (s !== 'listening' && s !== 'hearing') orb.style.setProperty('--lvl', 0);
  }

  function addCaption(role, text) {
    const box = $('#callCaptions');
    const el = document.createElement('div');
    el.className = `cap ${role === 'user' ? 'user' : role === 'sys' ? 'sys' : 'bot'}`;
    el.textContent = text;
    if (!text) el.hidden = true;
    box.appendChild(el);
    while (box.children.length > 8) box.firstChild.remove();
    box.scrollTop = box.scrollHeight;
    return el;
  }
  const setCaption = (el, text) => { el.textContent = text; el.hidden = !text; $('#callCaptions').scrollTop = 1e9; };

  // ---- Audio yordamchilari ----
  /** Mikrofon kadrini (Float32, masalan 48 kHz) 16 kHz Int16 ga o'tkazish */
  function downsample(f32, sr) {
    const ratio = sr / 16000;
    const n = Math.floor(f32.length / ratio);
    const out = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i * ratio), b = Math.min(f32.length, Math.floor((i + 1) * ratio));
      let s = 0;
      for (let j = a; j < b; j++) s += f32[j];
      const v = s / Math.max(1, b - a);
      out[i] = Math.max(-1, Math.min(1, v)) * 0x7fff;
    }
    return out;
  }

  /** Int16 kadrlar -> WAV (16 kHz, mono) */
  function framesToWav(frames) {
    const len = frames.reduce((a, f) => a + f.length, 0);
    const buf = new ArrayBuffer(44 + len * 2);
    const v = new DataView(buf);
    const w = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + len * 2, true); w(8, 'WAVEfmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, len * 2, true);
    let off = 44;
    for (const f of frames) for (let i = 0; i < f.length; i++, off += 2) v.setInt16(off, f[i], true);
    return new Blob([buf], { type: 'audio/wav' });
  }

  const b64encode = (ab) => { let s = ''; const u = new Uint8Array(ab); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
  const b64decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer;

  /** Matnni ovozga aylantirib, AudioBuffer qaytaradi. Salomlashuv brauzerda saqlanadi (kredit tejaladi). */
  async function ttsBuffer(text, signal, cacheKey) {
    let ab = null;
    if (cacheKey) { try { const s = localStorage.getItem(cacheKey); if (s) ab = b64decode(s); } catch {} }
    if (!ab) {
      const r = await apiFetch('/api/tts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal,
      });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `Ovoz xatosi (${r.status})`); }
      ab = await r.arrayBuffer();
      if (cacheKey) { try { localStorage.setItem(cacheKey, b64encode(ab)); } catch {} }
    }
    return C.ctx.decodeAudioData(ab.slice(0));
  }

  function playBuffer(buffer) {
    return new Promise((resolve) => {
      if (!C) return resolve();
      const src = C.ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(C.ctx.destination);
      src.onended = () => { C?.sources.delete(src); resolve(); };
      C.sources.add(src);
      src.start();
    });
  }

  function stopPlayback() {
    if (!C) return;
    for (const s of C.sources) { try { s.stop(); } catch {} }
    C.sources.clear();
  }

  function newAbort() { const a = new AbortController(); C.aborts.add(a); return a; }
  function abortAll() { if (!C) return; for (const a of C.aborts) a.abort(); C.aborts.clear(); }

  // ---- Qo'ng'iroqni boshlash ----
  async function startCall() {
    if (C || controller || rec) return;
    stopSpeaking();
    if (!navigator.mediaDevices?.getUserMedia || !(window.AudioContext || window.webkitAudioContext)) {
      alert('Brauzeringiz ovozli qo\'ng\'iroqni qo\'llab-quvvatlamaydi. Chrome, Edge yoki Safari\'ning yangi versiyasidan foydalaning.');
      return;
    }
    // AudioContext foydalanuvchi bosgan paytda yaratiladi — shunda brauzer ovoz chiqarishga ruxsat beradi
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    C = {
      ctx, state: 'connecting', turn: 0, muted: false, ended: false,
      messages: [], transcript: [], sources: new Set(), aborts: new Set(),
      noise: 0.004, inSpeech: false, loudMs: 0, silMs: 0, speechMs: 0, bargeMs: 0,
      preRoll: [], preRollMs: 0, utter: [], pendingText: '', pendingCap: null, carry: null,
      startAt: Date.now(), lastActivity: Date.now(),
    };
    overlay.hidden = false;
    $('#callCaptions').innerHTML = '';
    $('#callMute').classList.remove('off');
    $('#callTimer').textContent = '00:00';
    setCallState('connecting');
    ctx.resume().catch(() => {});

    try {
      C.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
    } catch (e) {
      addCaption('sys', 'Mikrofonga ruxsat berilmadi. Brauzer manzil satridagi 🔒 belgisini bosib, mikrofonga ruxsat bering.');
      setTimeout(() => endCall(null), 3500);
      return;
    }
    if (!C || C.ended) { C?.stream?.getTracks().forEach((t) => t.stop()); return; }

    // Mikrofon oqimini kadrlarga bo'lib tahlil qilamiz
    const src = ctx.createMediaStreamSource(C.stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const sink = ctx.createGain();
    sink.gain.value = 0;                      // mikrofon ovozi karnayga chiqmasin
    src.connect(proc); proc.connect(sink); sink.connect(ctx.destination);
    proc.onaudioprocess = (e) => onCallAudio(e.inputBuffer.getChannelData(0));
    C.nodes = [src, proc, sink];

    C.timer = setInterval(() => {
      if (!C) return;
      const s = Math.floor((Date.now() - C.startAt) / 1000);
      $('#callTimer').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
      if (C.state === 'listening' && !C.inSpeech && Date.now() - C.lastActivity > IDLE_END_MS) {
        addCaption('sys', 'Uzoq vaqt jimlik — qo\'ng\'iroq yakunlandi');
        endCall('jimlik');
      }
    }, 500);

    // Salomlashuv
    const turn = ++C.turn;
    setCallState('greeting');
    const cap = addCaption('bot', CALL_GREETING);
    C.transcript.push({ role: 'assistant', text: CALL_GREETING });
    try {
      const buf = await ttsBuffer(CALL_GREETING, newAbort().signal, GREET_KEY);
      if (C && turn === C.turn) await playBuffer(buf);
    } catch (e) {
      if (C && e.name !== 'AbortError') addCaption('sys', '⚠️ ' + e.message + ' — matnli rejimda davom etamiz');
    }
    if (C && turn === C.turn && C.state === 'greeting') { setCallState('listening'); C.lastActivity = Date.now(); }
    void cap;
  }

  // ---- Mikrofon kadrlarini tahlil qilish (VAD) ----
  function onCallAudio(f32) {
    if (!C || C.ended || C.state === 'connecting') return;
    const frameMs = (f32.length / C.ctx.sampleRate) * 1000;
    let sum = 0;
    for (let i = 0; i < f32.length; i++) sum += f32[i] * f32[i];
    const level = Math.sqrt(sum / f32.length);
    if (C.muted) return;
    const th = Math.max(V.minTh, C.noise * V.noiseMul);
    const loud = level > th;
    if (!loud && !C.inSpeech) C.noise = C.noise * 0.95 + level * 0.05;
    if (C.state === 'listening' || C.state === 'hearing') orb.style.setProperty('--lvl', Math.min(1, level / 0.12).toFixed(2));

    const pcm = downsample(f32, C.ctx.sampleRate);
    const pushPre = (limit = V.preRollMs) => {
      C.preRoll.push(pcm); C.preRollMs += frameMs;
      while (C.preRollMs > limit && C.preRoll.length > 1) { C.preRoll.shift(); C.preRollMs -= frameMs; }
    };
    const beginSpeech = () => {
      C.inSpeech = true; C.utter = [...C.preRoll]; C.silMs = 0; C.speechMs = C.loudMs || V.bargeMs;
      C.lastActivity = Date.now();
      setCallState('hearing');
    };

    // AI gapirayotgan/o'ylayotgan paytda mijoz baland gapirsa — to'xtab, tinglaymiz
    if (C.state === 'speaking' || C.state === 'greeting' || C.state === 'thinking') {
      pushPre(V.bargePreRollMs);
      const barge = level > Math.max(th * V.bargeFactor, V.bargeMin);
      C.bargeMs = barge ? C.bargeMs + frameMs : 0;
      if (C.bargeMs >= V.bargeMs) { C.bargeMs = 0; bargeIn(); beginSpeech(); }
      return;
    }
    if (C.state !== 'listening' && C.state !== 'hearing') return;

    if (!C.inSpeech) {
      pushPre();
      C.loudMs = loud ? C.loudMs + frameMs : 0;
      if (C.loudMs >= V.startMs) beginSpeech();
      return;
    }
    C.utter.push(pcm);
    if (loud) { C.silMs = 0; C.speechMs += frameMs; C.lastActivity = Date.now(); } else C.silMs += frameMs;
    if (C.silMs >= V.endMs || C.utter.length * frameMs >= V.maxMs) {
      let frames = C.utter;
      const speech = C.speechMs;
      C.inSpeech = false; C.utter = []; C.preRoll = []; C.preRollMs = 0; C.loudMs = 0; C.silMs = 0;
      if (speech < V.minSpeechMs) { setCallState('listening'); return; }   // shovqin
      if (C.carry) { frames = [...C.carry, ...frames]; C.carry = null; }
      processCallUtterance(frames);
    }
  }

  function bargeIn() {
    const was = C.state;
    C.turn++;
    abortAll();
    stopPlayback();
    if (was === 'thinking') {
      // Mijoz gapini davom ettirdi — oldingi qism yo'qolmasin
      if (!C.pendingText && C.lastFrames) C.carry = C.lastFrames;
    } else {
      if (C.current) {
        // Bo'lingan javobni ham suhbat tarixiga qo'shamiz (AI nimani aytganini bilsin)
        const partial = C.current.full.replace(/\[TUGADI\]/g, '').trim();
        C.messages.push({ role: 'user', text: C.current.user }, { role: 'assistant', text: (partial || '…') + ' (mijoz gapni bo\'ldi)' });
        C.transcript.push({ role: 'assistant', text: (partial || '…') + ' …' });
        C.current = null;
      }
      C.pendingText = ''; C.pendingCap = null;
    }
  }

  async function processCallUtterance(frames) {
    const turn = ++C.turn;
    const ab = newAbort();
    C.lastFrames = frames;
    setCallState('thinking');
    let text = '';
    try {
      const r = await apiFetch('/api/stt', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: framesToWav(frames), signal: ab.signal });
      const j = await r.json().catch(() => ({}));
      if (r.status === 422) text = '';
      else if (!r.ok) throw new Error(j.error || `Ovozni aniqlashda xato (${r.status})`);
      else text = j.text || '';
    } catch (e) {
      if (!C || turn !== C.turn || e.name === 'AbortError') return;
      addCaption('sys', '⚠️ ' + e.message);
      setCallState('listening');
      return;
    }
    if (!C || turn !== C.turn) return;

    text = ((C.pendingText ? C.pendingText + ' ' : '') + text.trim()).trim();
    if (text.replace(/[^\p{L}\p{N}]/gu, '').length < 2) {
      C.pendingText = '';
      addCaption('sys', 'Eshitilmadi — iltimos, qaytadan ayting');
      setCallState('listening');
      return;
    }
    // Davom ettirilgan gap — oldingi taglavhani yangilaymiz
    if (C.pendingCap) setCaption(C.pendingCap, text); else C.pendingCap = addCaption('user', text);
    C.pendingText = text;
    await callAnswer(text, turn, ab);
  }

  async function callAnswer(userText, turn, ab) {
    C.current = { user: userText, full: '' };
    const cap = addCaption('bot', '');
    let pend = '';
    let ended = false;
    let chain = Promise.resolve();
    let failed = null;

    // Gap tayyor bo'lishi bilan ovozga aylantirishni boshlaymiz, ijro esa navbat bilan
    const enqueue = (sentence) => {
      const clean = sentence.replace(/\[TUGADI\]/g, '').trim();
      if (!clean || !C) return;
      const bufP = ttsBuffer(clean, ab.signal);
      bufP.catch(() => {});
      chain = chain.then(async () => {
        if (!C || turn !== C.turn) return;
        let buf;
        try { buf = await bufP; } catch (e) { if (e.name !== 'AbortError') failed = e; return; }
        if (!C || turn !== C.turn) return;
        setCallState('speaking');
        await playBuffer(buf);
      });
    };
    const flush = (force) => {
      const re = /^([\s\S]*?[.!?…])(\s+)(?=\S)/;
      let m;
      while ((m = pend.match(re)) && m[1].length >= 25) { enqueue(m[1]); pend = pend.slice(m[0].length); }
      if (force && pend.trim()) { enqueue(pend); pend = ''; }
    };

    try {
      const res = await apiFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [...C.messages, { role: 'user', text: userText }], mode: 'call' }),
        signal: ab.signal,
      });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || `Server xatosi (${res.status})`); }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!C || turn !== C.turn) { reader.cancel().catch(() => {}); return; }
        buf += dec.decode(value, { stream: true });
        const events = buf.split('\n\n');
        buf = events.pop();
        for (const ev of events) {
          const data = ev.trim().replace(/^data:\s*/, '');
          if (!data || data === '[DONE]') continue;
          const j = JSON.parse(data);
          if (j.error) throw new Error(j.error);
          if (j.text) {
            C.current.full += j.text;
            if (C.current.full.includes('[TUGADI]')) ended = true;
            pend += j.text.replace(/\[TUGADI\]/g, '');
            setCaption(cap, C.current.full.replace(/\[TUGADI\]/g, '').trim());
            flush(false);
          }
        }
      }
      if (!C || turn !== C.turn) return;
      flush(true);
      await chain;
    } catch (e) {
      if (!C || turn !== C.turn || e.name === 'AbortError') return;
      addCaption('sys', '⚠️ ' + e.message);
      if (!cap.textContent) cap.remove();
      C.current = null;
      setCallState('listening');
      return;
    }
    if (!C || turn !== C.turn) return;
    if (failed) addCaption('sys', '⚠️ ' + failed.message);

    const answer = C.current.full.replace(/\[TUGADI\]/g, '').trim();
    C.messages.push({ role: 'user', text: userText }, { role: 'assistant', text: answer });
    if (C.messages.length > 24) C.messages = C.messages.slice(-24);
    C.transcript.push({ role: 'user', text: userText, voice: true }, { role: 'assistant', text: answer });
    C.current = null; C.pendingText = ''; C.pendingCap = null; C.lastFrames = null;
    C.aborts.delete(ab);

    if (ended) { setTimeout(() => endCall('AI xayrlashdi'), 500); return; }
    setCallState('listening');
    C.lastActivity = Date.now();
  }

  function toggleMute() {
    if (!C) return;
    C.muted = !C.muted;
    C.stream?.getAudioTracks().forEach((t) => (t.enabled = !C.muted));
    $('#callMute').classList.toggle('off', C.muted);
    if (C.muted) { C.inSpeech = false; C.utter = []; }
    setCallState(C.state);
  }

  /** Qo'ng'iroqni yakunlash va suhbat matnini chat tarixiga saqlash */
  function endCall(reason) {
    if (!C || C.ended) return;
    const call = C;
    call.ended = true;
    call.turn++;
    abortAll();
    stopPlayback();
    clearInterval(call.timer);
    call.stream?.getTracks().forEach((t) => t.stop());
    call.nodes?.forEach((n) => { try { n.disconnect(); } catch {} });
    setCallState('ended');
    setTimeout(() => call.ctx.close().catch(() => {}), 300);

    const dialog = call.transcript.filter((t) => t.text);
    if (dialog.some((t) => t.role === 'user')) {
      const time = new Date(call.startAt).toLocaleTimeString('uz-UZ', { hour: '2-digit', minute: '2-digit' });
      const chat = { id: Date.now().toString(36), title: `📞 Qo'ng'iroq — ${time}`, messages: dialog };
      chats.unshift(chat);
      currentId = chat.id;
      save();
    }
    setTimeout(() => {
      overlay.hidden = true;
      C = null;
      switchView('chat');
      renderChat();
    }, reason ? 900 : 0);
  }

  $('#callBtn').onclick = startCall;
  $('#callHeroBtn').onclick = startCall;
  $('#callEnd').onclick = () => endCall('foydalanuvchi');
  $('#callMute').onclick = toggleMute;

  // ================= Navigatsiya =================
  function switchView(v) {
    $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === v));
    $$('.view').forEach((s) => s.classList.toggle('active', s.id === 'view-' + v));
    $('#topTitle').textContent = { chat: 'AI Maslahatchi', calc: 'Kredit va depozit kalkulyatori', phone: 'AI Call-markaz (IP telefoniya)' }[v];
    if (v === 'phone') refreshPhone();
  }

  // ================= Call-markaz paneli =================
  const STATE_UZ = {
    connecting: 'Ulanmoqda', greeting: 'Salomlashmoqda', listening: 'Tinglamoqda',
    thinking: 'O\'ylamoqda', speaking: 'Gapirmoqda', ended: 'Tugadi',
  };
  const REG_UZ = {
    registered: ['ok', 'Ulangan — qo\'ng\'iroqlarni qabul qilmoqda'],
    registering: ['wait', 'Ulanmoqda…'],
    failed: ['bad', 'Ulanmadi'],
    disabled: ['', 'Sozlanmagan'],
    unregistered: ['', 'O\'chirilgan'],
  };
  const fmtTime = (ms) => new Date(ms).toLocaleTimeString('uz-UZ', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const dur = (a, b) => { const s = Math.round(((b || Date.now()) - a) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  function callCard(c, live) {
    const tx = c.transcript.map((t) => t.role === 'system'
      ? `<div class="system">${esc(t.text)}</div>`
      : `<div class="${t.role}"><b>${t.role === 'user' ? '👤 Mijoz' : '🤖 Operator'}:</b> ${esc(t.text)}</div>`).join('');
    return `<div class="callcard${live ? ' live' : ''}">
      <div class="callhead"><b>📞 ${esc(c.caller)}</b>
        <span class="pill ${c.state}">${STATE_UZ[c.state] || c.state}</span>
        <span>${fmtTime(c.startedAt)} · ${dur(c.startedAt, c.endedAt)}</span>
        <span>${c.codec || ''}</span><span>🔊 ${c.ttsChars} belgi</span>
        ${c.endReason ? `<span>${esc(c.endReason)}</span>` : ''}</div>
      <div class="tx">${tx}</div></div>`;
  }

  let phoneTimer = null, lastPhoneJson = '';
  async function refreshPhone() {
    clearTimeout(phoneTimer);
    try {
      // Fon so'rovi — kirish kodini so'rab bezovta qilmaydi (retried=true)
      const r = await apiFetch('/api/telephony', { cache: 'no-store' }, true);
      if (!r.ok) throw new Error('status ' + r.status);
      const s = await r.json();
      if (s.hosted === 'netlify') {
        // Netlify (serverless) — telefoniya bu yerda ishlay olmaydi
        $('#phoneBadge').hidden = true;
        if (!$('#view-phone .hosted-note')) {
          $('#view-phone .phone-wrap').innerHTML = `<div class="card hosted-note">
            <h2>📞 Telefoniya alohida serverda ishlaydi</h2>
            <p>Bu sayt Netlify'da joylashgan. Netlify serverless funksiyalari doimiy SIP ulanish va
            UDP ovoz oqimini qo'llab-quvvatlamaydi, shuning uchun AI call-markaz operatori bu yerda ishga tushmaydi.</p>
            <p>Telefon operatorini ishga tushirish uchun loyihani kompyuter yoki VPS serverda <code class="mono">npm start</code>
            bilan ishga tushiring — u o'sha yerda SIP provayderga ulanadi va qo'ng'iroqlarni qabul qiladi.
            Chat, ovozli xabar va kalkulyator esa shu saytda to'liq ishlaydi.</p></div>`;
        }
        return;   // qayta so'ramaymiz
      }
      const json = JSON.stringify(s);
      const badge = $('#phoneBadge');
      badge.hidden = !s.active.length;
      badge.textContent = s.active.length;
      if (json !== lastPhoneJson && $('#view-phone').classList.contains('active')) {
        lastPhoneJson = json;
        const p = s.provider;
        const [cls, label] = !s.enabled ? ['bad', 'Telefoniya o\'chirilgan'] : s.error ? ['bad', 'Xato'] : p ? REG_UZ[p.state] || ['', p.state] : ['', 'Sozlanmagan'];
        $('#regState').className = 'reg-state ' + cls;
        $('#regState').textContent = label;
        $('#regAor').textContent = p ? `${p.aor} · ${p.transport}` : '.env faylida SIP_USERNAME va SIP_PASSWORD ni kiriting';
        const err = s.error || p?.error;
        $('#regError').hidden = !err;
        $('#regError').textContent = err || '';
        $('#localState').textContent = s.enabled && !s.error ? 'Tayyor' : '—';
        $('#localUri').textContent = s.local.uri;
        $('#dialAor').textContent = p ? p.aor.replace(/^sip:/, '') : '(provayder sozlanmagan)';
        $('#dialLocal').textContent = s.local.uri.replace(/^sip:/, '');
        $('#activeCalls').innerHTML = s.active.length ? s.active.map((c) => callCard(c, true)).join('') : '<div class="empty">Hozir faol qo\'ng\'iroq yo\'q</div>';
        $('#recentCalls').innerHTML = s.recent.length ? s.recent.map((c) => callCard(c, false)).join('') : '<div class="empty">Hali qo\'ng\'iroq bo\'lmagan</div>';
        $$('#activeCalls .tx').forEach((el) => (el.scrollTop = el.scrollHeight));
      }
    } catch { /* server qayta ishga tushayotgan bo'lishi mumkin */ }
    const active = $('#view-phone').classList.contains('active');
    phoneTimer = setTimeout(refreshPhone, active ? 1500 : 6000);
  }
  refreshPhone();
  $$('.tab').forEach((t) => (t.onclick = () => { switchView(t.dataset.view); closeSidebar(); }));
  const sidebar = $('#sidebar');
  $('#menuBtn').onclick = (e) => { e.stopPropagation(); sidebar.classList.toggle('open'); };
  function closeSidebar() { sidebar.classList.remove('open'); }
  document.addEventListener('click', (e) => {
    if (sidebar.classList.contains('open') && !sidebar.contains(e.target)) closeSidebar();
  });

  // ================= Kalkulyatorlar =================
  const fmt = (n) => Math.round(n).toLocaleString('ru-RU').replace(/,/g, ' ') + ' so\'m';
  const num = (el) => Number(String(el.value).replace(/[^\d.]/g, '')) || 0;
  const stat = (k, v, hl) => `<div class="stat${hl ? ' hl' : ''}"><div class="k">${k}</div><div class="v">${v}</div></div>`;

  // pul maydonlarini 50 000 000 ko'rinishida formatlash
  ['#lAmount', '#dAmount', '#dTopup'].forEach((s) => {
    const el = $(s);
    el.addEventListener('input', () => {
      const digits = el.value.replace(/\D/g, '');
      el.value = digits ? Number(digits).toLocaleString('ru-RU').replace(/\s|,/g, ' ') : '';
    });
  });

  let loanSummary = '';
  function calcLoan() {
    const P = num($('#lAmount')), rate = num($('#lRate')), n = Math.max(1, Math.round(num($('#lTerm'))));
    const type = $('#lType').value, r = rate / 100 / 12;
    let rows = [], balance = P, total = 0;
    if (type === 'annuity') {
      const pay = r === 0 ? P / n : (P * r) / (1 - Math.pow(1 + r, -n));
      for (let k = 1; k <= n; k++) {
        const int = balance * r, princ = pay - int;
        balance = Math.max(0, balance - princ); total += pay;
        rows.push([k, pay, princ, int, balance]);
      }
    } else {
      const princ = P / n;
      for (let k = 1; k <= n; k++) {
        const int = balance * r, pay = princ + int;
        balance = Math.max(0, balance - princ); total += pay;
        rows.push([k, pay, princ, int, balance]);
      }
    }
    const over = total - P;
    const first = rows[0]?.[1] || 0, last = rows[rows.length - 1]?.[1] || 0;
    $('#loanStats').innerHTML =
      stat(type === 'annuity' ? 'Oylik to\'lov' : 'Birinchi oy to\'lovi', fmt(first), true) +
      (type === 'diff' ? stat('Oxirgi oy to\'lovi', fmt(last)) : '') +
      stat('Ortiqcha to\'lov (foizlar)', fmt(over)) +
      stat('Jami to\'lov', fmt(total));
    $('#loanTable').innerHTML =
      '<thead><tr><th>Oy</th><th>To\'lov</th><th>Asosiy qarz</th><th>Foiz</th><th>Qoldiq</th></tr></thead><tbody>' +
      rows.map((r) => `<tr><td>${r[0]}</td>${r.slice(1).map((v) => `<td>${fmt(v)}</td>`).join('')}</tr>`).join('') +
      '</tbody>';
    loanSummary = `Men ${fmt(P)} miqdorida, yillik ${rate}% stavkada, ${n} oyga ${type === 'annuity' ? 'annuitet' : 'differensial'} usulida kredit olmoqchiman. Kalkulyator bo'yicha: ${type === 'annuity' ? 'oylik to\'lov' : 'birinchi oy to\'lovi'} ${fmt(first)}, ortiqcha to'lov ${fmt(over)}, jami ${fmt(total)}. Bu shartlarni tahlil qilib bering: foydali tomonlari, xavflari, nimalarga e'tibor berishim kerak va ortiqcha to'lovni qanday kamaytirish mumkin?`;
  }

  let depSummary = '';
  function calcDeposit() {
    const P = num($('#dAmount')), rate = num($('#dRate')), n = Math.max(1, Math.round(num($('#dTerm'))));
    const top = num($('#dTopup')), cap = $('#dCap').value === '1', r = rate / 100 / 12;
    let bal = P, interest = 0, contributed = P;
    for (let k = 1; k <= n; k++) {
      const inc = bal * r;
      interest += inc;
      if (cap) bal += inc;
      if (k < n && top) { bal += top; contributed += top; }
    }
    const final = cap ? bal : bal + interest;
    const eff = P > 0 && cap && !top ? (Math.pow(1 + r, 12) - 1) * 100 : null;
    $('#depStats').innerHTML =
      stat('Muddat oxirida', fmt(final), true) +
      stat('Foiz daromadi', fmt(interest)) +
      stat('Kiritilgan mablag\'', fmt(contributed)) +
      (eff !== null ? stat('Samarali yillik stavka', eff.toFixed(2) + ' %') : '');
    depSummary = `Men ${fmt(P)} ni yillik ${rate}% stavkada ${n} oyga depozitga qo'ymoqchiman (${cap ? 'oylik kapitalizatsiya bilan' : 'kapitalizatsiyasiz'}${top ? `, har oy ${fmt(top)} to'ldirib` : ''}). Kalkulyator bo'yicha foiz daromadi ${fmt(interest)}, yakuniy summa ${fmt(final)}. Bu depozitni tahlil qilib bering: inflyatsiyani hisobga olganda real daromad, xavflar, depozitlarni kafolatlash va muqobil variantlar.`;
  }

  $$('#calc-loan input, #calc-loan select').forEach((el) => el.addEventListener('input', calcLoan));
  $$('#calc-deposit input, #calc-deposit select').forEach((el) => el.addEventListener('input', calcDeposit));
  $$('.seg').forEach((b) => (b.onclick = () => {
    $$('.seg').forEach((x) => x.classList.toggle('active', x === b));
    $$('.calc-panel').forEach((p) => p.classList.toggle('active', p.id === 'calc-' + b.dataset.calc));
  }));
  $('#askLoan').onclick = () => { currentId = null; renderChat(); ask(loanSummary); };
  $('#askDep').onclick = () => { currentId = null; renderChat(); ask(depSummary); };

  calcLoan(); calcDeposit();
  renderHistory();
  input.focus();
})();
