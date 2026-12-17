// Netlify Function: holat tekshiruvi
// Mantiq lib/handlers.js da — lokal server (server.js) bilan umumiy.
import handlers from '../../lib/handlers.js';

export default (req) => handlers.health(req);

export const config = { path: '/api/health', method: 'GET' };
