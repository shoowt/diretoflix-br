/**
 * DiretoFlix BR — entrada Web Standard para Cloudflare Workers
 * (e qualquer runtime que aceite `export default { fetch(request, env) }`).
 *
 * Deploy:   npx wrangler deploy   (ou botão "Deploy to Cloudflare" no README)
 * Dev:      npx wrangler dev
 */
import { handleRequest } from './core.js';

export default {
  async fetch(request, env = {}) {
    const baseUrl = String(env?.BASE_URL || '').replace(/\/+$/, '') || null;
    return handleRequest(request, { baseUrl });
  },
};
