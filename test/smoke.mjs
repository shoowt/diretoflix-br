#!/usr/bin/env node
/**
 * Smoke test (rede): sobe o servidor em uma porta aleatória e valida as rotas
 * principais + playability dos streams retornados.
 *   node test/smoke.mjs
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const PORT = 7300 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

const child = spawn(process.execPath, [path.join(root, 'server.js')], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', LOG_REQUESTS: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (d) => (serverLog += d));
child.stderr.on('data', (d) => (serverLog += d));

let failures = 0;
const ok = (cond, label, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(1000) });
      if (r.ok) return true;
    } catch {
      /* ainda subindo */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

const getJson = async (p) => {
  const r = await fetch(BASE + p, { signal: AbortSignal.timeout(60000) });
  ok(r.ok, `GET ${p}`, `HTTP ${r.status}`);
  return r.json();
};

try {
  if (!(await waitForServer())) {
    console.error('Servidor não subiu.\n' + serverLog);
    process.exit(1);
  }

  // 1) manifest
  const manifest = await getJson('/manifest.json');
  ok(manifest.id === 'org.diretoflix.br', 'manifest id', manifest.id);
  ok(['catalog', 'meta', 'stream', 'subtitles'].every((r) => manifest.resources.includes(r)), 'manifest resources');
  ok(manifest.catalogs.length >= 5, 'manifest catálogos', String(manifest.catalogs.length));

  // 2) catálogo popular + busca
  const pop = await getJson('/catalog/movie/populares_fenix.json');
  ok((pop.metas || []).length > 0, 'catálogo populares_fenix', `${(pop.metas || []).length} itens`);
  ok((pop.metas || []).every((m) => m.id && m.name && m.type === 'movie'), 'itens do catálogo válidos');

  const search = await getJson('/catalog/movie/busca_fenix/search=matrix.json');
  ok((search.metas || []).some((m) => /matrix/i.test(m.name)), 'busca movie "matrix"', `${(search.metas || []).length} resultados`);
  const searchSkip = await getJson('/catalog/movie/busca_fenix/search=matrix&skip=2.json');
  ok((searchSkip.metas || []).length === Math.max(0, (search.metas || []).length - 2), 'busca com skip');

  // 3) meta
  const metaTt = await getJson('/meta/movie/tt1160419.json');
  ok(metaTt.meta && /duna|dune/i.test(metaTt.meta.name), 'meta tt1160419', metaTt.meta?.name);
  const metaTmdb = await getJson('/meta/series/tmdb:1396.json');
  ok(metaTmdb.meta && metaTmdb.meta.id === 'tmdb:1396' && (metaTmdb.meta.videos || []).length > 0, 'meta série tmdb:1396 (com episódios)', `${(metaTmdb.meta?.videos || []).length} eps`);

  // 4) streams — filme Duna (dublado + legendado)
  const st = await getJson('/stream/movie/tt1160419.json');
  const streams = st.streams || [];
  ok(streams.length >= 3, 'streams tt1160419', `${streams.length} fontes`);
  const bySource = {
    fenix: streams.filter((s) => /FenixFlix/i.test(s.name || '')),
    watchplay: streams.filter((s) => /WatchPlay/i.test(s.name || '')),
    vip: streams.filter((s) => /VIP Player/i.test(s.name || '')),
  };
  ok(bySource.fenix.length > 0, 'FenixFlix presente', `${bySource.fenix.length} (${bySource.fenix.filter((s) => /Dublado/i.test(s.title || '')).length} dubladas / ${bySource.fenix.filter((s) => /Legendado/i.test(s.title || '')).length} legendadas)`);
  ok(bySource.watchplay.length > 0, 'WatchPlay presente');
  console.log('   fontes:', streams.map((s) => s.name).filter((v, i, a) => a.indexOf(v) === i).join(' | '));

  // 4a) FenixFlix: primeiro MP4 direto responde vídeo
  if (bySource.fenix[0]) {
    try {
      const r = await fetch(bySource.fenix[0].url, { headers: { 'User-Agent': UA, Range: 'bytes=0-255' }, signal: AbortSignal.timeout(20000) });
      const buf = Buffer.from(await r.arrayBuffer());
      const isMp4 = buf.subarray(4, 8).toString('latin1') === 'ftyp';
      ok((r.status === 200 || r.status === 206) && isMp4, 'FenixFlix MP4 responde (Range)', `HTTP ${r.status} ${r.headers.get('content-type')}`);
    } catch (e) {
      ok(false, 'FenixFlix MP4 responde', e.message);
    }
  }
  // 4b) WatchPlay: HLS responde com Referer
  if (bySource.watchplay[0]) {
    const w = bySource.watchplay[0];
    const ref = w.behaviorHints?.proxyHeaders?.request?.Referer;
    ok(!!ref, 'WatchPlay tem proxyHeaders.request.Referer');
    try {
      const r = await fetch(w.url, { headers: { 'User-Agent': UA, Referer: ref }, signal: AbortSignal.timeout(15000) });
      const t = await r.text();
      ok(r.ok && t.trimStart().startsWith('#EXTM3U'), 'WatchPlay HLS responde com Referer', `HTTP ${r.status}`);
    } catch (e) {
      ok(false, 'WatchPlay HLS responde com Referer', e.message);
    }
  }

  // 5) streams — série (Game of Thrones 1x1) com id IMDb
  // Obs.: o FenixFlix bloqueia alguns títulos específicos (ex.: Breaking Bad) e devolve "Acesso Banido";
  // nesses casos o addon descarta o bloqueado e sobram WatchPlay/VIP Player.
  const ser = await getJson('/stream/series/tt0944947:1:1.json');
  const sList = ser.streams || [];
  ok(sList.length > 0, 'série tt0944947:1:1 tem fontes', `${sList.length} fontes`);
  ok(sList.some((s) => /WatchPlay/i.test(s.name || '')), 'série tt0944947:1:1 tem WatchPlay');
  ok(!sList.some((s) => /Banido/i.test(`${s.name || ''} ${s.title || ''}`)), 'sem streams "Acesso Banido"');
  const serFenix = sList.filter((s) => /FenixFlix/i.test(s.name || ''));
  if (serFenix.length) {
    const serTitle = serFenix[0].title || '';
    ok(/S01|T01|1x01/i.test(serTitle), 'título do episódio presente', serTitle.replace(/\n/g, ' / ').slice(0, 80));
  } else {
    console.log('ℹ️  FenixFlix sem streams para tt0944947:1:1 agora (título bloqueado na fonte); WatchPlay/VIP seguem.');
  }

  // 6) streams — id tmdb (Duna 2021)
  const stTmdb = await getJson('/stream/movie/tmdb:438631.json');
  ok((stTmdb.streams || []).some((s) => /FenixFlix/i.test(s.name || '')), 'stream tmdb:438631 resolve IMDb via meta', `${(stTmdb.streams || []).length} fontes`);

  // 7) legendas PT-BR
  const subs = await getJson('/subtitles/movie/tt0133093.json');
  const ptSubs = (subs.subtitles || []).filter((s) => /^(pob|por)/i.test(s.lang));
  ok(ptSubs.length > 0, 'legendas PT-BR para tt0133093', `${ptSubs.length} (pob: ${ptSubs.filter((s) => s.lang === 'pob').length})`);

  // 8) landing page
  const home = await fetch(`${BASE}/`);
  const html = await home.text();
  ok(home.ok && /stremio:\/\//.test(html) && /DiretoFlix/.test(html), 'landing page com botão de instalação');

  // 9) entrada Web Standard (worker.js -> core.js), usada por Cloudflare Workers / Deno Deploy
  const { default: worker } = await import(pathToFileURL(path.join(root, 'worker.js')).href);
  const wManifest = await worker.fetch(new Request('https://addon.exemplo.dev/manifest.json'), {});
  const wm = await wManifest.json();
  ok(wManifest.ok && wm.id === 'org.diretoflix.br', 'worker.js responde manifest');
  const wHome = await worker.fetch(new Request('https://addon.exemplo.dev/'), {});
  const wh = await wHome.text();
  ok(wHome.ok && wh.includes('https://addon.exemplo.dev/manifest.json') && wh.includes('display:none'), 'worker.js usa a URL pública na landing page');
  const wCat = await worker.fetch(new Request('https://addon.exemplo.dev/catalog/movie/populares_fenix.json'), {});
  const wc = await wCat.json();
  ok(wCat.ok && (wc.metas || []).length > 0, 'worker.js responde catálogo');

  console.log(`\n${failures === 0 ? '✨ Tudo certo!' : `⚠️  ${failures} verificação(ões) falharam.`}`);
} catch (e) {
  console.error('Erro no smoke test:', e);
  console.error(serverLog.slice(-2000));
  failures++;
} finally {
  child.kill();
}
process.exit(failures === 0 ? 0 : 1);
