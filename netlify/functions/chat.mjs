// Netlify Function: AI maslahatchi bilan chat (oqimli javob, 60 s gacha)
// Mantiq lib/handlers.js da — lokal server (server.js) bilan umumiy.
import handlers from '../../lib/handlers.js';

export default (req) => handlers.chat(req);

export const config = { path: '/api/chat', method: 'POST' };
