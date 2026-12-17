// Netlify Function: javobni ovozga aylantirish (ElevenLabs, mp3 oqimi)
// Mantiq lib/handlers.js da — lokal server (server.js) bilan umumiy.
import handlers from '../../lib/handlers.js';

export default (req) => handlers.tts(req);

export const config = { path: '/api/tts', method: 'POST' };
