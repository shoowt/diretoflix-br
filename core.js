/**
 * DiretoFlix BR — núcleo do addon (Web Standards: fetch/Request/Response).
 * Roda em Node 18+ (via server.js), Cloudflare Workers e Deno Deploy (via worker.js).
 *
 * Fontes de vídeo HTTP diretas (sem torrent):
 *   - FenixFlix      catálogos + streams MP4 (dublado e legendado, várias qualidades)
 *   - WatchPlay      HLS dublado (via TMDB; requer Referer -> behaviorHints.proxyHeaders)
 *   - VIP Player     HLS dublado (PlayerFlix/EmbedPlayer)
 *   - OpenSubtitles  legendas PT-BR (pob/por)
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SOURCES = {
  fenix: 'https://fenixflix.fenixhub.online',
  watchplay: 'https://v2.watchplay.shop',
  playerflix: 'https://playerflix.ink',
  embedplayer: 'https://embedplayer2.xyz',
  cinemeta: 'https://v3-cinemeta.strem.io',
  opensubs: 'https://opensubtitles-v3.strem.io',
};

const IMDB_RE = /^tt\d+$/;
const TMDB_RE = /^tmdb:\d+$/;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': 'GET,OPTIONS',
};

/* ----------------------------------------------------------------------------
 * Cache em memória (por isolate/processo)
 * ------------------------------------------------------------------------- */
const cache = new Map();

async function cached(key, ttlMs, fn) {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.exp > now) return hit.val;
  const val = await fn();
  if (val !== undefined && val !== null) {
    cache.set(key, { val, exp: now + ttlMs });
    if (cache.size > 800) {
      for (const [k, v] of cache) if (v.exp <= now) cache.delete(k);
      while (cache.size > 800) cache.delete(cache.keys().next().value);
    }
  }
  return val;
}

/* ----------------------------------------------------------------------------
 * HTTP helpers (Web Standard fetch + timeout via AbortController)
 * ------------------------------------------------------------------------- */
async function fetchTimed(url, init = {}, timeout = 9000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function httpGet(url, { headers = {}, timeout = 9000 } = {}) {
  try {
    const res = await fetchTimed(
      url,
      {
        headers: {
          'User-Agent': UA,
          'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
          ...headers,
        },
        redirect: 'follow',
      },
      timeout,
    );
    const text = await res.text();
    return { ok: res.ok, status: res.status, text, headers: res.headers, url: res.url };
  } catch (e) {
    return { ok: false, status: 0, text: '', error: e?.message || String(e), url };
  }
}

async function getJson(url, opts = {}) {
  const r = await httpGet(url, opts);
  if (!r.ok) return null;
  try {
    return JSON.parse(r.text);
  } catch {
    return null;
  }
}

async function postJson(url, bodyObj, { headers = {}, timeout = 9000 } = {}) {
  try {
    const res = await fetchTimed(
      url,
      {
        method: 'POST',
        headers: {
          'User-Agent': UA,
          'Content-Type': 'application/x-www-form-urlencoded',
          ...headers,
        },
        body: new URLSearchParams(bodyObj).toString(),
      },
      timeout,
    );
    if (!res.ok) return null;
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  } catch {
    return null;
  }
}

/* ----------------------------------------------------------------------------
 * IDs
 * ------------------------------------------------------------------------- */
function parseId(type, rawId) {
  const raw = String(rawId || '');
  if (type === 'series') {
    const m = raw.match(/^(.+):(\d+):(\d+)$/);
    if (m) return { base: m[1], season: Number(m[2]), episode: Number(m[3]) };
  }
  return { base: raw, season: null, episode: null };
}

function idKind(base) {
  if (IMDB_RE.test(base)) return 'imdb';
  if (TMDB_RE.test(base)) return 'tmdb';
  return 'other';
}

/**
 * Resolve IMDb <-> TMDB para o item.
 * - tt...   -> Cinemeta (moviedb_id) com fallback FenixFlix
 * - tmdb:.. -> meta do FenixFlix (imdb_id)
 */
async function resolveIds(type, base) {
  return cached(`ids:${type}:${base}`, 24 * 60 * 60 * 1000, async () => {
    const out = { imdb: null, tmdb: null };
    const kind = idKind(base);
    if (kind === 'tmdb') {
      out.tmdb = Number(base.slice(5));
      const f = await getJson(`${SOURCES.fenix}/meta/${type}/${base}.json`, { timeout: 8000 });
      const imdb = f?.meta?.imdb_id;
      if (imdb && IMDB_RE.test(imdb)) out.imdb = imdb;
    } else if (kind === 'imdb') {
      out.imdb = base;
      const c = await getJson(`${SOURCES.cinemeta}/meta/${type}/${base}.json`, { timeout: 8000 });
      const tmdb = c?.meta?.moviedb_id;
      if (tmdb && /^\d+$/.test(String(tmdb))) {
        out.tmdb = Number(tmdb);
      } else {
        const f = await getJson(`${SOURCES.fenix}/meta/${type}/${base}.json`, { timeout: 8000 });
        if (f?.meta?.moviedb_id && /^\d+$/.test(String(f.meta.moviedb_id))) {
          out.tmdb = Number(f.meta.moviedb_id);
        }
      }
    }
    return out;
  });
}

/* ----------------------------------------------------------------------------
 * Catálogos (espelham todo o catálogo do FenixFlix + fallback Cinemeta)
 * ------------------------------------------------------------------------- */
const CATALOGS = [
  { type: 'movie', id: 'populares_fenix', name: '🔥 Filmes Populares', extra: [{ name: 'skip', isRequired: false }] },
  { type: 'series', id: 'populares_fenix', name: '🔥 Séries Populares', extra: [{ name: 'skip', isRequired: false }] },
  { type: 'movie', id: 'recentes_servidor', name: '🆕 Filmes Recentes', extra: [{ name: 'skip', isRequired: false }] },
  { type: 'series', id: 'recentes_servidor', name: '🆕 Séries Recentes', extra: [{ name: 'skip', isRequired: false }] },
  { type: 'movie', id: 'sazonal_fenix', name: '🎄 Datas Especiais', extra: [{ name: 'skip', isRequired: false }] },
  {
    type: 'movie',
    id: 'busca_fenix',
    name: '🔎 Buscar Filmes',
    extra: [
      { name: 'search', isRequired: true },
      { name: 'skip', isRequired: false },
    ],
  },
  {
    type: 'series',
    id: 'busca_fenix',
    name: '🔎 Buscar Séries',
    extra: [
      { name: 'search', isRequired: true },
      { name: 'skip', isRequired: false },
    ],
  },
];

function parseExtra(seg) {
  const extra = {};
  for (const part of String(seg || '').split('&')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i);
    let v = part.slice(i + 1).replace(/\+/g, ' ');
    try {
      v = decodeURIComponent(v);
    } catch {
      /* mantém como está */
    }
    extra[k] = v;
  }
  return extra;
}

async function getCatalog(type, id, extra) {
  const skip = Math.max(0, parseInt(extra.skip || '0', 10) || 0);
  const search = String(extra.search || '').trim();
  const isSearch = search.length > 0;

  const cacheKey = `cat:${type}:${id}:${isSearch ? search : ''}`;
  const metas = await cached(cacheKey, 10 * 60 * 1000, async () => {
    const url = isSearch
      ? `${SOURCES.fenix}/catalog/${type}/${id}/search=${encodeURIComponent(search)}.json`
      : `${SOURCES.fenix}/catalog/${type}/${id}.json`;
    const j = await getJson(url, { timeout: 10000, headers: { Accept: 'application/json' } });
    let list = Array.isArray(j?.metas) ? j.metas : null;

    // Fallback Cinemeta para populares/busca se o FenixFlix falhar
    if (!list && (id === 'populares_fenix' || id === 'busca_fenix')) {
      const q = isSearch ? `/search=${encodeURIComponent(search)}` : '';
      const fj = await getJson(`${SOURCES.cinemeta}/catalog/${type}/top${q}.json`, { timeout: 10000 });
      list = Array.isArray(fj?.metas) ? fj.metas : [];
    }
    return (list || []).filter((m) => m && m.id && m.name).slice(0, 120);
  });

  const sliced = skip > 0 ? metas.slice(skip) : metas;
  return { metas: sliced };
}

/* ----------------------------------------------------------------------------
 * Meta (FenixFlix primeiro: títulos PT-BR; Cinemeta como fallback)
 * ------------------------------------------------------------------------- */
async function getMeta(type, id) {
  const kind = idKind(id);
  if (kind !== 'tmdb' && kind !== 'imdb') return { meta: null };

  const f = await getJson(`${SOURCES.fenix}/meta/${type}/${id}.json`, { timeout: 9000 });
  if (f?.meta) {
    f.meta.id = id;
    f.meta.type = type;
    return { meta: f.meta };
  }

  if (kind === 'imdb') {
    const c = await getJson(`${SOURCES.cinemeta}/meta/${type}/${id}.json`, { timeout: 9000 });
    if (c?.meta) return { meta: c.meta };
  }
  return { meta: null };
}

/* ----------------------------------------------------------------------------
 * Provedores de stream
 * ------------------------------------------------------------------------- */

/** FenixFlix — MP4 direto (302 -> CDN), dublado + legendado, várias qualidades. */
async function fenixStreams(type, ids, season, episode) {
  const suffix = type === 'series' ? `:${season}:${episode}` : '';
  const urls = [];
  if (ids.imdb) urls.push(`${SOURCES.fenix}/stream/${type}/${ids.imdb}${suffix}.json`);
  if (ids.tmdb) urls.push(`${SOURCES.fenix}/stream/${type}/tmdb:${ids.tmdb}${suffix}.json`);

  for (const u of urls) {
    const j = await getJson(u, { timeout: 9000, headers: { Accept: 'application/json' } });
    const list = Array.isArray(j?.streams) ? j.streams.filter((s) => s && s.url) : [];
    if (list.length) {
      return list.map((s) => ({
        ...s,
        name: s.name || 'FenixFlix',
        title: s.title || '🇧🇷 DiretoFlix BR',
      }));
    }
  }
  return [];
}

/** WatchPlay — HLS dublado por TMDB. O CDN exige Referer (proxyHeaders). */
async function watchplayStreams(type, ids, season, episode) {
  if (!ids.tmdb) return [];
  const page =
    type === 'series'
      ? `${SOURCES.watchplay}/tvshow/${ids.tmdb}/${season}/${episode}`
      : `${SOURCES.watchplay}/movie/${ids.tmdb}`;
  const referer = `${SOURCES.watchplay}/`;

  const r = await httpGet(page, {
    timeout: 9000,
    headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', Referer: referer },
  });
  if (!r.ok) return [];

  const m = r.text.match(/url:\s*["'](https?:\\?\/\\?\/[^"']+?\.m3u8[^"']*)["']/i);
  if (!m) return [];
  const m3u8 = m[1].replace(/\\\//g, '/');

  // valida que o manifesto abre com o Referer correto
  const v = await httpGet(m3u8, { timeout: 7000, headers: { Accept: '*/*', Referer: referer } });
  if (!v.ok || !/^\s*#EXTM3U/.test(v.text)) return [];

  return [
    {
      name: 'WatchPlay · Dublado (HLS)',
      title:
        '🇧🇷 Dublado • PT-BR\n🌐 Fonte: WatchPlay (HLS)\n⚠️ Requer player com suporte a proxyHeaders (Stremio Desktop / Nuvio)',
      url: m3u8,
      behaviorHints: {
        proxyHeaders: {
          request: { Referer: referer, Origin: SOURCES.watchplay },
        },
        bingeGroup: `watchplay-${type}-${ids.tmdb}`,
      },
    },
  ];
}

/** PlayerFlix/EmbedMovies -> EmbedPlayer (VIP Player) — HLS dublado. */
async function playerflixStreams(type, ids, season, episode) {
  if (!ids.tmdb) return [];
  const q =
    type === 'series'
      ? `type=tv&id=${ids.tmdb}&season=${season}&episode=${episode}`
      : `type=movie&id=${ids.tmdb}&season=null&episode=null`;
  const ajaxUrl = `${SOURCES.playerflix}/inc/Ajax.php?${q}`;
  const aj = await getJson(ajaxUrl, {
    timeout: 9000,
    headers: {
      Referer: `${SOURCES.playerflix}/`,
      'X-Requested-With': 'XMLHttpRequest',
      Accept: 'application/json, text/javascript, */*; q=0.01',
    },
  });
  const opts = Array.isArray(aj?.data?.options) ? aj.data.options : [];
  if (!opts.length) return [];

  const pageRef =
    type === 'series'
      ? `${SOURCES.playerflix}/serie/${ids.tmdb}/${season}/${episode}`
      : `${SOURCES.playerflix}/filme/${ids.tmdb}`;

  const out = [];
  for (const o of opts) {
    if (!o || o.lang !== 'pt-br') continue;
    const hash = (String(o.embed || '').match(/embedplayer2\.xyz\/video\/([a-f0-9]{32})/i) || [])[1];
    if (!hash) continue;

    const embedUrl = `${SOURCES.embedplayer}/video/${hash}`;
    let pj = null;
    for (const ref of [pageRef, `${SOURCES.playerflix}/`]) {
      pj = await postJson(
        `${SOURCES.embedplayer}/player/index.php?data=${hash}&do=getVideo`,
        { hash, r: ref },
        {
          timeout: 9000,
          headers: {
            Referer: embedUrl,
            Origin: SOURCES.embedplayer,
            'X-Requested-With': 'XMLHttpRequest',
            Accept: '*/*',
          },
        },
      );
      if (pj && (pj.securedLink || pj.videoSource)) break;
    }
    if (!pj) continue;

    const link =
      (pj.securedLink && /\.m3u8/i.test(pj.securedLink) && pj.securedLink) ||
      (pj.videoSource && /\.m3u8/i.test(pj.videoSource) && pj.videoSource) ||
      '';
    if (!link) continue;

    const v = await httpGet(link, { timeout: 7000, headers: { Accept: '*/*' } });
    if (!v.ok || !/^\s*#EXTM3U/.test(v.text)) continue;

    out.push({
      name: 'VIP Player · Dublado (HLS)',
      title: '🇧🇷 Dublado • PT-BR\n🌐 Fonte: PlayerFlix / EmbedPlayer (HLS)',
      url: link,
      behaviorHints: { bingeGroup: `vip-${type}-${ids.tmdb}` },
    });
  }
  return out;
}

const STREAM_TTL = 120 * 1000; // links expiram; cache curto

async function getStreams(type, rawId) {
  const { base, season, episode } = parseId(type, rawId);
  const ids = await resolveIds(type, base);
  if (!ids.imdb && !ids.tmdb) return [];

  return cached(`stream:${type}:${rawId}`, STREAM_TTL, async () => {
    const settled = await Promise.allSettled([
      fenixStreams(type, ids, season, episode),
      watchplayStreams(type, ids, season, episode),
      playerflixStreams(type, ids, season, episode),
    ]);

    const seen = new Set();
    const merged = [];
    for (const res of settled) {
      if (res.status !== 'fulfilled' || !Array.isArray(res.value)) continue;
      for (const s of res.value) {
        if (!s || !s.url || seen.has(s.url)) continue;
        seen.add(s.url);
        merged.push(s);
      }
    }
    return merged;
  });
}

/* ----------------------------------------------------------------------------
 * Legendas PT-BR (OpenSubtitles v3)
 * ------------------------------------------------------------------------- */
async function getSubtitles(type, rawId) {
  const { base, season, episode } = parseId(type, rawId);
  let lookup = base;
  if (idKind(base) === 'tmdb') {
    const ids = await resolveIds(type, base);
    if (!ids.imdb) return { subtitles: [] };
    lookup = ids.imdb;
  }
  if (idKind(lookup) !== 'imdb') return { subtitles: [] };

  const key = type === 'series' ? `${lookup}:${season}:${episode}` : lookup;
  return cached(`subs:${type}:${key}`, 30 * 60 * 1000, async () => {
    const j = await getJson(`${SOURCES.opensubs}/subtitles/${type}/${key}.json`, {
      timeout: 9000,
      headers: { Accept: 'application/json' },
    });
    const list = Array.isArray(j?.subtitles) ? j.subtitles : [];
    const pt = list.filter((s) => s && s.url && /^(pob|por|pb|pt)/i.test(String(s.lang || '')));
    pt.sort((a, b) => (a.lang === 'pob' ? 0 : 1) - (b.lang === 'pob' ? 0 : 1));
    return { subtitles: pt.slice(0, 40) };
  });
}

/* ----------------------------------------------------------------------------
 * Manifest
 * ------------------------------------------------------------------------- */
const MANIFEST = {
  id: 'org.diretoflix.br',
  version: '1.0.0',
  name: 'DiretoFlix BR',
  description:
    'Filmes e séries em PT-BR direto no player — Dublado e Legendado, sem torrent. Fontes HTTP diretas: FenixFlix (MP4), WatchPlay (HLS), VIP Player (HLS) e legendas PT-BR via OpenSubtitles.',
  resources: ['catalog', 'meta', 'stream', 'subtitles'],
  types: ['movie', 'series'],
  idPrefixes: ['tt', 'tmdb:'],
  catalogs: CATALOGS,
  behaviorHints: {
    configurable: false,
    configurationRequired: false,
  },
};

/* ----------------------------------------------------------------------------
 * Landing page
 * ------------------------------------------------------------------------- */
function landingHtml(base) {
  const manifestUrl = `${base}/manifest.json`;
  const stremioUrl = manifestUrl.replace(/^https?:\/\//, 'stremio://');
  const webUrl = `https://web.stremio.com/#/addons?addon=${encodeURIComponent(manifestUrl)}`;
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(base);
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>DiretoFlix BR — Addon Stremio PT-BR</title>
<style>
  :root { color-scheme: dark; --bg:#070b14; --card:#101827; --line:#1f2b42; --txt:#e8eefc; --dim:#94a3b8; --acc:#22d3ee; --acc2:#a78bfa; --ok:#34d399; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color:var(--txt);
         background: radial-gradient(1200px 600px at 15% -10%, #12305a55, transparent 60%), radial-gradient(900px 500px at 110% 10%, #5b21b644, transparent 55%), var(--bg); }
  main { max-width: 920px; margin: 0 auto; padding: 48px 20px 64px; }
  .hero { display:flex; flex-direction:column; gap:14px; }
  .badge { display:inline-flex; align-items:center; gap:8px; width:max-content; padding:6px 12px; border-radius:999px; border:1px solid var(--line); background:#ffffff0a; color:var(--dim); font-size:13px; }
  .dot { width:8px; height:8px; border-radius:50%; background:var(--ok); box-shadow:0 0 10px var(--ok); }
  h1 { margin:0; font-size: clamp(32px, 5vw, 52px); line-height:1.05; letter-spacing:-0.02em; }
  h1 span { background: linear-gradient(90deg, var(--acc), var(--acc2)); -webkit-background-clip:text; background-clip:text; color:transparent; }
  p.lead { margin:0; max-width: 680px; color:var(--dim); font-size:17px; line-height:1.6; }
  .actions { display:flex; flex-wrap:wrap; gap:12px; margin-top:10px; }
  .btn { display:inline-flex; align-items:center; gap:10px; padding:13px 20px; border-radius:12px; font-weight:650; font-size:15px; text-decoration:none; border:1px solid transparent; transition: transform .12s ease, filter .12s ease; }
  .btn:hover { transform: translateY(-1px); filter: brightness(1.08); }
  .btn.primary { background: linear-gradient(90deg, #06b6d4, #8b5cf6); color:#04101c; }
  .btn.ghost { background:#ffffff0b; border-color:var(--line); color:var(--txt); }
  .url { margin-top:14px; display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:13px; background:#ffffff0d; border:1px solid var(--line); padding:8px 12px; border-radius:9px; word-break:break-all; color:#c7d2fe; }
  .grid { display:grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap:14px; margin-top:34px; }
  .card { background: linear-gradient(180deg, #ffffff0a, #ffffff04); border:1px solid var(--line); border-radius:16px; padding:18px; }
  .card h3 { margin:0 0 6px; font-size:15px; display:flex; align-items:center; gap:8px; }
  .card p { margin:0; color:var(--dim); font-size:13.5px; line-height:1.55; }
  .tag { font-size:11px; padding:2px 8px; border-radius:999px; border:1px solid #ffffff22; color:var(--dim); margin-left:auto; }
  .tag.ok { color:#062a1e; background:var(--ok); border-color:transparent; font-weight:700; }
  .steps { margin-top:34px; }
  .steps h2 { font-size:20px; margin:0 0 14px; }
  .steps ol { margin:0; padding-left:20px; color:var(--dim); line-height:1.8; font-size:14.5px; }
  .steps b { color:var(--txt); }
  .warn { margin-top:18px; padding:12px 14px; border-radius:12px; border:1px solid #f59e0b55; background:#f59e0b12; color:#fcd34d; font-size:13.5px; line-height:1.55; display:${isLocal ? 'block' : 'none'}; }
  footer { margin-top:42px; color:#64748b; font-size:12.5px; line-height:1.6; }
</style>
</head>
<body>
<main>
  <section class="hero">
    <span class="badge"><span class="dot"></span> Addon Stremio • Streams HTTP diretos • Sem torrent</span>
    <h1>DiretoFlix <span>BR</span></h1>
    <p class="lead">Filmes e séries em <b>PT-BR</b> — <b>dublados</b> e <b>legendados</b> — direto no player. O addon agrega fontes HTTP (MP4/HLS) do FenixFlix, WatchPlay, VIP Player e legendas PT-BR do OpenSubtitles.</p>
    <div class="actions">
      <a class="btn primary" href="${stremioUrl}">▶ Instalar no Stremio</a>
      <a class="btn ghost" href="${webUrl}" target="_blank" rel="noopener">Abrir no Stremio Web</a>
    </div>
    <div class="url"><span style="color:var(--dim);font-size:13px">URL do manifest:</span><code>${manifestUrl}</code></div>
    <div class="warn">⚠️ Você está acessando por <b>localhost</b>: esse endereço só funciona no seu computador. Para usar no celular, TV ou em qualquer lugar, publique o addon (veja o README) e use a URL pública.</div>
  </section>

  <section class="grid">
    <div class="card">
      <h3>🐦‍🔥 FenixFlix <span class="tag ok">principal</span></h3>
      <p>Catálogo completo (populares, recentes, datas especiais e busca) + streams MP4 diretos em 4K/1080p/HD, dublados e legendados, com vários backends.</p>
    </div>
    <div class="card">
      <h3>🌐 WatchPlay <span class="tag">HLS</span></h3>
      <p>Streams HLS dublados por ID do TMDB. Usa <code>proxyHeaders</code> (Referer) — funciona no Stremio Desktop e em players compatíveis.</p>
    </div>
    <div class="card">
      <h3>⚡ VIP Player <span class="tag">HLS</span></h3>
      <p>Streams HLS dublados obtidos via PlayerFlix/EmbedMovies, sem necessidade de cabeçalhos extras.</p>
    </div>
    <div class="card">
      <h3>💬 Legendas PT-BR <span class="tag">pob / por</span></h3>
      <p>Legendas em português do OpenSubtitles para qualquer título, dublado ou legendado.</p>
    </div>
  </section>

  <section class="steps">
    <h2>Como instalar</h2>
    <ol>
      <li>Clique em <b>Instalar no Stremio</b> (ou cole a URL do manifest em <b>Addons → Community Addons</b>).</li>
      <li>Abra um filme ou série e escolha uma fonte: <b>FenixFlix</b> (MP4, dublado/legendado), <b>WatchPlay</b> ou <b>VIP Player</b> (HLS dublado).</li>
      <li>No Stremio Web, use de preferência o app desktop para as fontes WatchPlay (precisam de Referer).</li>
    </ol>
  </section>

  <footer>
    DiretoFlix BR v1.0.0 • Fontes públicas de terceiros; o addon não hospeda nem transmite vídeo.
  </footer>
</main>
</body>
</html>`;
}

/* ----------------------------------------------------------------------------
 * Respostas e roteamento (Web Standard Request -> Response)
 * ------------------------------------------------------------------------- */
function json(data, { status = 200, cache = 'no-store' } = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cache,
      ...CORS,
    },
  });
}

function htmlPage(text, status = 200) {
  return new Response(text, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS,
    },
  });
}

/**
 * @param {Request} request
 * @param {{ baseUrl?: string | null }} [opts]
 * @returns {Promise<Response>}
 */
export async function handleRequest(request, { baseUrl = null } = {}) {
  const method = request.method || 'GET';
  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (method !== 'GET' && method !== 'HEAD') return json({ error: 'method not allowed' }, { status: 405 });

  const url = new URL(request.url);
  const parts = url.pathname
    .split('/')
    .filter(Boolean)
    .map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    });

  // GET /
  if (parts.length === 0) {
    const base = (baseUrl || url.origin).replace(/\/+$/, '');
    return htmlPage(landingHtml(base));
  }

  // GET /health
  if (parts.length === 1 && parts[0] === 'health') {
    return json({ ok: true, addon: MANIFEST.id, version: MANIFEST.version });
  }

  // GET /diag (diagnóstico temporário)
  if (parts.length === 1 && parts[0] === 'diag') {
    const target = `${SOURCES.fenix}/catalog/movie/populares_fenix.json`;
    const sample = url.searchParams.get('s') || '';
    const probes = {
      allorigins_raw: `https://api.allorigins.win/raw?url=${encodeURIComponent(target)}`,
      allorigins_get: `https://api.allorigins.win/get?url=${encodeURIComponent(target)}`,
      whateverorigin: `https://whateverorigin.org/get?url=${encodeURIComponent(target)}`,
      corsproxy_html: `https://cors-proxy.htmldriven.com/?url=${encodeURIComponent(target)}`,
      corsfix: `https://proxy.corsfix.com/?${target}`,
      yacdn: `https://yacdn.org/proxy/${target}`,
      cors_anywhere: `https://cors-anywhere.herokuapp.com/${target}`,
      cors_eu: `https://cors.eu.org/${target}`,
      api_microlink: `https://api.microlink.io/?url=${encodeURIComponent(target)}&meta=false&data.text.selector=body&data.text.type=text`,
      jsonp_afeld: `https://jsonp.afeld.me/?url=${encodeURIComponent(target)}`,
      fenix_http: target.replace('https://', 'http://'),
    };
    if (sample && /^https:\/\/[a-z0-9.-]*fenixhub\.online\//.test(sample)) probes.stream_fenix = sample;
    const variants = {
      v_origin: [target, { headers: { Origin: 'https://fenixflix.fenixhub.online', Referer: 'https://fenixflix.fenixhub.online/' } }],
      v_any: [target, { headers: { Accept: '*/*', Referer: 'https://fenixflix.fenixhub.online/' } }],
      v_cf: [target, { headers: { 'User-Agent': 'curl/8.5.0', Accept: '*/*', 'Accept-Encoding': 'identity' } }],
      v_plain: [target, { headers: {} }],
    };
    const out = {};
    await Promise.all(
      [
        ...Object.entries(probes).map(([k, u]) => [k, u, {}]),
        ...Object.entries(variants).map(([k, v]) => [k, v[0], { ...v[1], timeout: 20000 }]),
      ].map(async ([k, u, extra]) => {
        const t0 = Date.now();
        const r = await httpGet(u, { timeout: 20000, ...extra });
        out[k] = { ok: r.ok, status: r.status, err: r.error || null, ms: Date.now() - t0, bytes: r.text.length, sample: r.text.slice(0, 80).replace(/\s+/g, ' ') };
      }),
    );
    return json({ runtime: typeof navigator !== 'undefined' && navigator.userAgent ? navigator.userAgent : 'node', out });
  }

  // GET /manifest.json
  if (parts.length === 1 && parts[0] === 'manifest.json') {
    return json(MANIFEST, { cache: 'public, max-age=3600' });
  }

  // GET /catalog/:type/:id.json  ou  /catalog/:type/:id/:extra.json
  if (parts[0] === 'catalog' && parts.length >= 3) {
    const type = parts[1];
    if (type !== 'movie' && type !== 'series') return json({ metas: [] });
    const id = parts[2].replace(/\.json$/i, '');
    const extraSeg = parts.length > 3 ? parts.slice(3).join('/').replace(/\.json$/i, '') : '';
    const data = await getCatalog(type, id, parseExtra(extraSeg));
    return json(data, { cache: 'public, max-age=300' });
  }

  // GET /meta/:type/:id.json
  if (parts[0] === 'meta' && parts.length === 3) {
    const type = parts[1];
    const id = parts[2].replace(/\.json$/i, '');
    if (type !== 'movie' && type !== 'series') return json({ meta: null });
    const data = await cached(`meta:${type}:${id}`, 6 * 60 * 60 * 1000, () => getMeta(type, id));
    return json(data, { cache: 'public, max-age=3600' });
  }

  // GET /stream/:type/:id.json
  if (parts[0] === 'stream' && parts.length === 3) {
    const type = parts[1];
    const id = parts[2].replace(/\.json$/i, '');
    if (type !== 'movie' && type !== 'series') return json({ streams: [] });
    const streams = await getStreams(type, id);
    return json({ streams });
  }

  // GET /subtitles/:type/:id.json
  if (parts[0] === 'subtitles' && parts.length === 3) {
    const type = parts[1];
    const id = parts[2].replace(/\.json$/i, '');
    if (type !== 'movie' && type !== 'series') return json({ subtitles: [] });
    const data = await getSubtitles(type, id);
    return json(data, { cache: 'public, max-age=600' });
  }

  return json({ error: 'not found' }, { status: 404 });
}

export { MANIFEST };
