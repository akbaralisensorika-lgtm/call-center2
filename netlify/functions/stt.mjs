// Netlify Function: ovozli xabarni matnga aylantirish (ElevenLabs)
// Mantiq lib/handlers.js da — lokal server (server.js) bilan umumiy.
import handlers from '../../lib/handlers.js';

export default (req) => handlers.stt(req);

export const config = { path: '/api/stt', method: 'POST' };
