#!/usr/bin/env node
/**
 * DiretoFlix BR — adaptador Node.js (roda localmente, Docker, Render, HF Spaces...).
 * A lógica do addon fica em core.js; para Cloudflare Workers/Deno Deploy use worker.js.
 */
import http from 'node:http';
import { handleRequest } from './core.js';

const PORT = Number(process.env.PORT || 7000);
const HOST = process.env.HOST || '0.0.0.0';
const BASE_URL = String(process.env.BASE_URL || '').replace(/\/+$/, '') || null;

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  try {
    const host = req.headers.host || `localhost:${PORT}`;
    const request = new Request(`http://${host}${req.url || '/'}`, {
      method: req.method,
      headers: req.headers,
    });
    const response = await handleRequest(request, { baseUrl: BASE_URL });
    const buf = Buffer.from(await response.arrayBuffer());
    const headers = {};
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });
    headers['content-length'] = String(buf.length);
    res.writeHead(response.status, headers);
    res.end(req.method === 'HEAD' ? undefined : buf);
  } catch (err) {
    console.error('[erro]', req.method, req.url, err?.message || err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'internal error' }));
    } else {
      res.end();
    }
  } finally {
    if (process.env.LOG_REQUESTS !== '0') {
      console.log(`${req.method} ${req.url} -> ${res.statusCode} (${Date.now() - started}ms)`);
    }
  }
});

server.listen(PORT, HOST, () => {
  const base = BASE_URL || `http://localhost:${PORT}`;
  console.log(`\n❄️  DiretoFlix BR rodando`);
  console.log(`   Manifest: ${base}/manifest.json`);
  console.log(`   Instalar: ${base}/`);
  console.log(`   Porta:    ${PORT}\n`);
});

process.on('SIGINT', () => server.close(() => process.exit(0)));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
