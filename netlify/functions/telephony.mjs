// Netlify Function: telefoniya holati.
// IP telefoniya (SIP/RTP) doimiy ulanish va UDP talab qiladi — serverless (Netlify) muhitida ishlay olmaydi.
// Shuning uchun bu yerda faqat tushuntiruvchi holat qaytariladi; telefoniya `npm start` bilan kompyuter/VPS'da ishlaydi.
import handlers from '../../lib/handlers.js';

export default (req) =>
  handlers.checkAccess(req) ||
  handlers.json(200, {
    enabled: false,
    hosted: 'netlify',
    error: null,
    local: null,
    provider: null,
    active: [],
    recent: [],
  });

export const config = { path: '/api/telephony', method: 'GET' };
