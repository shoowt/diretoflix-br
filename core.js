/**
 * DiretoFlix BR — núcleo do addon (Web Standards: fetch/Request/Response).
 * Roda em Node 18+ (via server.js), Cloudflare Workers e Deno Deploy (via worker.js).
 *
 * Fontes de vídeo HTTP diretas (sem torrent):
 *   - FenixFlix      catálogos + streams MP4 (dublado e legendado, várias qualidades)
 *   - WatchPlay      HLS dublado (via TMDB; requer Referer -> behaviorHints.proxyHeaders)
 *   - VIP Player     HLS dublado (PlayerFlix/EmbedPlayer)
 *   - MegaEmbed      HLS dublado (filmes e séries via TMDB; requer Referer)
 *   - FSHD           HLS dublado 1080p (séries via TMDB; requer Referer/Origin)
 *   - AnimesDigital  HLS dublado/legendado (animes; requer Referer/Origin)
 *   - OpenSubtitles  legendas PT-BR (pob/por)
 */

import { CANAIS } from './canais-data.js';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SOURCES = {
  fenix: 'https://fenixflix.fenixhub.online',
  watchplay: 'https://v2.watchplay.shop',
  playerflix: 'https://playerflix.ink',
  embedplayer: 'https://embedplayer2.xyz',
  megaembed: 'https://megaembed.com',
  fshd: 'https://fshd.link',
  animesdigital: 'https://animesdigital.org',
  tmdb: 'https://api.themoviedb.org/3',
  cinemeta: 'https://v3-cinemeta.strem.io',
  opensubs: 'https://opensubtitles-v3.strem.io',
};
const TMDB_KEY = '68e094699525b18a70bab2f86b1fa706';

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
    // O FenixFlix exige Referer/Origin do próprio site (proteção anti-hotlink);
    // sem isso, IPs de datacenter (ex.: Cloudflare Workers) recebem 403.
    const fenixHeaders = /(^|\.)fenixhub\.online$/i.test(new URL(url).hostname)
      ? { Referer: `${SOURCES.fenix}/`, Origin: SOURCES.fenix }
      : {};
    const res = await fetchTimed(
      url,
      {
        headers: {
          'User-Agent': UA,
          'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
          ...fenixHeaders,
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

/** POST JSON (application/json) — usado pelas APIs do FSHD. */
async function postJsonBody(url, bodyObj, { headers = {}, timeout = 9000 } = {}) {
  try {
    const res = await fetchTimed(
      url,
      {
        method: 'POST',
        headers: {
          'User-Agent': UA,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...headers,
        },
        body: JSON.stringify(bodyObj),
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

/** Desempacota o `eval(function(p,a,c,k,e,d){...})` (Dean Edwards packer). */
function unpackPackerEval(html) {
  const m = String(html || '').match(
    /eval\(function\(p,a,c,k,e,[a-z]\)\{[\s\S]*?\}[\s\S]*?\('((?:[^'\\]|\\.)*)',(\d+),(\d+),'((?:[^'\\]|\\.)*)'\.split\('\|'\)/,
  );
  if (!m) return '';
  const unesc = (s) =>
    s
      .replace(/\\(['"\\/])/g, '$1')
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t');
  const radix = Number(m[2]) || 36;
  const keys = unesc(m[4]).split('|');
  const toBase = (n) => {
    const digits = [];
    let x = Math.max(0, n);
    do {
      const r = x % radix;
      digits.unshift(r < 36 ? r.toString(36) : String.fromCharCode(r + 29));
      x = Math.floor(x / radix);
    } while (x > 0);
    return digits.join('');
  };
  let code = unesc(m[1]);
  for (let i = keys.length - 1; i >= 0; i--) {
    const k = keys[i];
    if (!k) continue;
    const token = toBase(i).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!token) continue;
    code = code.replace(new RegExp(`\\b${token}\\b`, 'g'), k);
  }
  return code;
}

/** Rótulo de qualidade a partir da altura (ex.: 1080 -> "1080p", 2160 -> "4K"). */
function qualityLabel(height) {
  const h = Number(height) || 0;
  if (h >= 2160) return '4K';
  if (h >= 1080) return '1080p';
  if (h >= 720) return '720p';
  if (h >= 480) return '480p';
  if (h >= 360) return '360p';
  return '';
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
/* Gêneros exibidos em PT-BR -> nomes aceitos pelo Cinemeta (inglês) */
const GENEROS = [
  ['Ação', 'Action'],
  ['Aventura', 'Adventure'],
  ['Animação', 'Animation'],
  ['Biografia', 'Biography'],
  ['Comédia', 'Comedy'],
  ['Crime', 'Crime'],
  ['Documentário', 'Documentary'],
  ['Drama', 'Drama'],
  ['Família', 'Family'],
  ['Fantasia', 'Fantasy'],
  ['Ficção Científica', 'Sci-Fi'],
  ['Guerra', 'War'],
  ['História', 'History'],
  ['Terror', 'Horror'],
  ['Mistério', 'Mystery'],
  ['Romance', 'Romance'],
  ['Suspense', 'Thriller'],
  ['Faroeste', 'Western'],
  ['Música', 'Music'],
  ['Musical', 'Musical'],
  ['Esporte', 'Sport'],
  ['Cinema Noir', 'Film-Noir'],
  ['Curta-metragem', 'Short'],
];
const GENERO_LABELS = GENEROS.map(([pt]) => pt);
const ANOS = ['2026', '2025', '2024', '2023', '2022', '2021', '2020', '2019', '2018', '2017', '2016', '2015'];

const deaccent = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const normTxt = (s) => deaccent(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/* Canais ao vivo (TV) — agrupados por categoria, ids "canais_<categoria>" */
const TV_CATALOGOS = [
  ['abertos', '📺 Canais · Abertos'],
  ['infantil', '📺 Canais · Infantil'],
  ['filmes', '📺 Canais · Filmes e Séries'],
  ['esportes', '📺 Canais · Esportes'],
  ['noticias', '📺 Canais · Notícias'],
  ['documentarios', '📺 Canais · Documentários'],
  ['variedades', '📺 Canais · Variedades'],
  ['musica', '📺 Canais · Música'],
  ['religiosos', '📺 Canais · Religiosos'],
  ['regionais', '📺 Canais · Regionais'],
  ['todos', '📺 Canais · Todos'],
];
const CANAIS_POR_ID = new Map(CANAIS.map((c) => [c.id, c]));

const CATALOGS = [
  { type: 'movie', id: 'populares_fenix', name: '🔥 Filmes Populares', extra: [{ name: 'skip', isRequired: false }] },
  {
    type: 'movie',
    id: 'df_genero',
    name: '🎭 Filmes · por Gênero',
    extra: [
      { name: 'genre', options: GENERO_LABELS, isRequired: false },
      { name: 'skip', isRequired: false },
    ],
  },
  {
    type: 'movie',
    id: 'df_ano',
    name: '📅 Filmes · por Ano',
    extra: [
      { name: 'genre', options: ANOS, isRequired: false },
      { name: 'skip', isRequired: false },
    ],
  },
  { type: 'movie', id: 'recentes_servidor', name: '🆕 Filmes Recentes', extra: [{ name: 'skip', isRequired: false }] },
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
  { type: 'series', id: 'populares_fenix', name: '🔥 Séries Populares', extra: [{ name: 'skip', isRequired: false }] },
  {
    type: 'series',
    id: 'df_genero',
    name: '🎭 Séries · por Gênero',
    extra: [
      { name: 'genre', options: GENERO_LABELS, isRequired: false },
      { name: 'skip', isRequired: false },
    ],
  },
  {
    type: 'series',
    id: 'df_ano',
    name: '📅 Séries · por Ano',
    extra: [
      { name: 'genre', options: ANOS, isRequired: false },
      { name: 'skip', isRequired: false },
    ],
  },
  { type: 'series', id: 'recentes_servidor', name: '🆕 Séries Recentes', extra: [{ name: 'skip', isRequired: false }] },
  {
    type: 'series',
    id: 'busca_fenix',
    name: '🔎 Buscar Séries',
    extra: [
      { name: 'search', isRequired: true },
      { name: 'skip', isRequired: false },
    ],
  },
  ...TV_CATALOGOS.map(([cat, name]) => ({
    type: 'tv',
    id: `canais_${cat}`,
    name,
    extra: [{ name: 'skip', isRequired: false }],
  })),
  {
    type: 'tv',
    id: 'busca_canais',
    name: '🔎 Buscar Canais',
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

/* Canais ao vivo: pôster = logo https do canal ou SVG gerado pelo próprio addon */
function tvPoster(ch, base) {
  if (/^https:\/\//i.test(ch.logo || '')) return ch.logo;
  const slug = ch.id.replace(/^dfch:/, '');
  return `${base}/logo/${encodeURIComponent(slug)}.svg`;
}

function tvMetaItem(ch, base) {
  return {
    id: ch.id,
    type: 'tv',
    name: ch.name,
    poster: tvPoster(ch, base),
    posterShape: 'square',
    behaviorHints: { isLive: true },
  };
}

function getTvCatalog(id, extra, base) {
  const skip = Math.max(0, parseInt(extra.skip || '0', 10) || 0);
  const search = String(extra.search || '').trim();
  let list = [];
  if (id === 'busca_canais') {
    const q = normTxt(search);
    if (q) {
      const terms = q.split(' ').filter(Boolean);
      list = CANAIS.filter((c) => {
        const n = normTxt(c.name);
        return terms.every((t) => n.includes(t));
      });
    }
  } else {
    const cat = id.replace(/^canais_/, '');
    list = cat === 'todos' ? CANAIS : CANAIS.filter((c) => (c.cats || []).includes(cat));
  }
  const sliced = skip > 0 ? list.slice(skip) : list;
  return { metas: sliced.map((c) => tvMetaItem(c, base)) };
}

function generoParaIngles(label) {
  const raw = String(label || '').trim();
  if (!raw) return '';
  const exact = GENEROS.find(([pt]) => pt === raw);
  if (exact) return exact[1];
  const n = normTxt(raw);
  const loose = GENEROS.find(([pt]) => normTxt(pt) === n);
  if (loose) return loose[1];
  const byEn = GENEROS.find(([, en]) => normTxt(en) === n);
  return byEn ? byEn[1] : '';
}

async function getCinemetaCatalog(type, id, extra) {
  const skip = Math.max(0, parseInt(extra.skip || '0', 10) || 0);
  const pedido = String(extra.genre || '').trim();
  let url;
  if (id === 'df_ano') {
    const ano = /^\d{4}$/.test(pedido) ? pedido : ANOS[0];
    url = `${SOURCES.cinemeta}/catalog/${type}/year/genre=${encodeURIComponent(ano)}${skip ? `&skip=${skip}` : ''}.json`;
  } else {
    const en = generoParaIngles(pedido);
    url = en
      ? `${SOURCES.cinemeta}/catalog/${type}/top/genre=${encodeURIComponent(en)}${skip ? `&skip=${skip}` : ''}.json`
      : `${SOURCES.cinemeta}/catalog/${type}/top${skip ? `/skip=${skip}` : ''}.json`;
  }
  const list = await cached(`cinemeta:${type}:${url}`, 10 * 60 * 1000, async () => {
    const j = await getJson(url, { timeout: 10000, headers: { Accept: 'application/json' } });
    return Array.isArray(j?.metas) ? j.metas : [];
  });
  return { metas: list.filter((m) => m && m.id && m.name).slice(0, 100) };
}

async function getCatalog(type, id, extra, base = '') {
  if (type === 'tv') return getTvCatalog(id, extra, base);
  if (id === 'df_genero' || id === 'df_ano') return getCinemetaCatalog(type, id, extra);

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
 * TV ao vivo — meta e streams (canais de listas públicas IPTV validadas)
 * ------------------------------------------------------------------------- */
const CAT_NOMES = {
  abertos: 'Abertos',
  infantil: 'Infantil',
  filmes: 'Filmes e Séries',
  esportes: 'Esportes',
  noticias: 'Notícias',
  documentarios: 'Documentários',
  variedades: 'Variedades',
  musica: 'Música',
  religiosos: 'Religiosos',
  regionais: 'Regionais',
};

function getTvMeta(id, base) {
  const ch = CANAIS_POR_ID.get(id);
  if (!ch) return { meta: null };
  const cats = (ch.cats || []).map((c) => CAT_NOMES[c] || c).join(' · ');
  return {
    meta: {
      id: ch.id,
      type: 'tv',
      name: ch.name,
      poster: tvPoster(ch, base),
      posterShape: 'square',
      description: `📺 ${ch.name} — transmissão ao vivo${cats ? ` (${cats})` : ''}.\nFonte pública de IPTV; se um link falhar, escolha outra fonte.`,
      behaviorHints: { isLive: true },
      videos: [],
    },
  };
}

function getTvStreams(id) {
  const ch = CANAIS_POR_ID.get(id);
  if (!ch) return [];
  return (ch.streams || []).map((s, i) => {
    const isHls = /\.m3u8(\?|#|$)/i.test(s.u);
    const isHttps = /^https:\/\//i.test(s.u);
    const needsRef = Boolean(s.r);
    let host = 'servidor';
    try {
      host = new URL(s.u).hostname.replace(/^www\./, '');
    } catch {
      /* url inválida: mantém rótulo genérico */
    }
    const lines = [
      `📺 ${ch.name}`,
      `📡 Ao vivo · ${isHls ? 'HLS' : 'MPEG-TS/MP4'}${s.q ? ' · ' + s.q : ''} · Fonte ${i + 1}`,
      `🌐 ${host}`,
    ];
    const webReady = isHttps && isHls && !needsRef;
    if (!webReady) {
      lines.push(
        needsRef
          ? '⚠️ Abra no Stremio Desktop / player externo (requer Referer)'
          : '⚠️ Abra em player externo (Stremio Desktop, Nuvio, VLC)',
      );
    }
    const behaviorHints = {};
    if (needsRef) {
      behaviorHints.proxyHeaders = {
        request: { Referer: s.r, ...(s.a ? { 'User-Agent': s.a } : {}) },
      };
    }
    if (!webReady) behaviorHints.notWebReady = true;
    return {
      name: `DiretoFlix BR · ${isHls ? 'HLS' : 'TV'}`,
      title: lines.join('\n'),
      url: s.u,
      behaviorHints,
    };
  });
}

/* Lista M3U (IPTV) — canais ao vivo para TiviMate, IPTV Smarters, VLC, Kodi etc. */
const TV_GROUP_ORDER = [
  'abertos',
  'infantil',
  'filmes',
  'esportes',
  'noticias',
  'documentarios',
  'variedades',
  'musica',
  'religiosos',
  'regionais',
];

function m3uClean(s) {
  return String(s ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/"/g, "'")
    .trim();
}

function tvGroupTitle(ch) {
  const cats = ch.cats || [];
  const cat = TV_GROUP_ORDER.find((c) => cats.includes(c)) || 'variedades';
  return `📺 Canais · ${CAT_NOMES[cat] || cat}`;
}

/**
 * Monta a playlist M3U (UTF-8) dos canais ao vivo.
 * Filtros opcionais: cat (categoria/slug/rótulo), q (busca por nome), all (todas as fontes por canal).
 */
function buildM3uPlaylist({ base = '', cat = '', q = '', all = false } = {}) {
  const wantCat = normTxt(cat);
  const terms = normTxt(q).split(' ').filter(Boolean);
  const list = CANAIS.filter((ch) => {
    if (!(ch.streams || []).length) return false;
    if (wantCat && wantCat !== 'todos') {
      const hit = (ch.cats || []).some((c) => {
        const slug = normTxt(c);
        const label = normTxt(CAT_NOMES[c] || c);
        return slug === wantCat || label === wantCat;
      });
      if (!hit) return false;
    }
    if (terms.length) {
      const n = normTxt(ch.name);
      if (!terms.every((t) => n.includes(t))) return false;
    }
    return true;
  });

  const lines = ['#EXTM3U'];
  for (const ch of list) {
    const group = tvGroupTitle(ch);
    const logo = tvPoster(ch, base);
    const streams = all ? ch.streams : ch.streams.slice(0, 1);
    streams.forEach((s, i) => {
      const isHls = /\.m3u8(\?|#|$)/i.test(s.u);
      const label =
        all && ch.streams.length > 1 ? `${ch.name} (${isHls ? 'HLS' : 'TV'} · Fonte ${i + 1})` : ch.name;
      lines.push(
        `#EXTINF:-1 tvg-id="${m3uClean(ch.id)}" tvg-name="${m3uClean(ch.name)}" tvg-logo="${m3uClean(logo)}" group-title="${m3uClean(group)}",${m3uClean(label)}`,
      );
      if (s.a) lines.push(`#EXTVLCOPT:http-user-agent=${m3uClean(s.a)}`);
      if (s.r) lines.push(`#EXTVLCOPT:http-referrer=${m3uClean(s.r)}`);
      lines.push(String(s.u).trim());
    });
  }
  return lines.join('\n') + '\n';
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
    // O FenixFlix devolve um stream "Acesso Banido" (sem URL) para títulos bloqueados; descartamos.
    const list = Array.isArray(j?.streams)
      ? j.streams.filter(
          (s) => s && s.url && !/(acesso\s+banido|banido do servidor)/i.test(`${s.name || ''} ${s.title || ''}`),
        )
      : [];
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

/** MegaEmbed — HLS dublado por TMDB (filmes e séries). O CDN exige Referer. */
async function megaembedStreams(type, ids, season, episode) {
  if (!ids.tmdb) return [];
  const embedUrl =
    type === 'series'
      ? `${SOURCES.megaembed}/embed/${ids.tmdb}/${season}/${episode}`
      : `${SOURCES.megaembed}/embed/${ids.tmdb}`;
  const page = await httpGet(embedUrl, {
    timeout: 9000,
    headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', Referer: `${SOURCES.megaembed}/` },
  });
  if (!page.ok) return [];
  const m = page.text.match(/var\s+sources\s*=\s*(\[[\s\S]*?\])\s*;/);
  if (!m) return [];
  let sources = [];
  try {
    sources = JSON.parse(m[1]);
  } catch {
    return [];
  }
  if (!Array.isArray(sources) || !sources.length) return [];

  const out = [];
  const seen = new Set();
  for (const s of sources) {
    const file = String(s?.file || '').replace(/\\\//g, '/').trim();
    if (!file || !/^https?:\/\//i.test(file)) continue;
    const isHls =
      /\.m3u8(\?|#|$)/i.test(file) || /\/hls\.php\?/i.test(file) || /^hls$/i.test(String(s.type || ''));
    if (!isHls || seen.has(file)) continue;

    const headers = { Accept: '*/*', Referer: embedUrl, Origin: SOURCES.megaembed };
    const v = await httpGet(file, { timeout: 8000, headers });
    if (!v.ok || !/^\s*#EXTM3U/.test(v.text)) continue;

    const heights = [...v.text.matchAll(/RESOLUTION=\d+x(\d+)/g)].map((x) => Number(x[1]));
    const q = qualityLabel(Math.max(0, ...heights));
    seen.add(file);
    out.push({
      name: `MegaEmbed · Dublado (HLS${q ? ', ' + q : ''})`,
      title: `🇧🇷 Dublado • PT-BR\n🌐 Fonte: MegaEmbed (HLS${q ? ' · ' + q : ''})\n⚠️ Requer player com suporte a proxyHeaders (Stremio Desktop / Nuvio)`,
      url: file,
      behaviorHints: {
        proxyHeaders: { request: { Referer: embedUrl, Origin: SOURCES.megaembed } },
        bingeGroup: `megaembed-${type}-${ids.tmdb}`,
      },
    });
  }
  return out;
}

/** FSHD (séries) — HLS dublado 1080p via TMDB. Player exige Referer/Origin. */
async function fshdStreams(type, ids, season, episode) {
  if (type !== 'series' || !ids.tmdb || !season || !episode) return [];
  const pageUrl = `${SOURCES.fshd}/serie/${ids.tmdb}/${season}/${episode}`;
  const page = await httpGet(pageUrl, {
    timeout: 9000,
    headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', Referer: `${SOURCES.fshd}/` },
  });
  if (!page.ok) return [];

  const cid =
    (page.text.match(/episodeOption\s+active[^>]*data-contentid=["']?(\d+)/i) || [])[1] ||
    (page.text.match(/contentid=["']?(\d+)/i) || [])[1];
  if (!cid) return [];
  const ctype = (page.text.match(/CONTENT_TYPE\s*=\s*['"](\d+)['"]/i) || [])[1] || '2';
  const api = { Origin: SOURCES.fshd, Referer: pageUrl, Accept: 'application/json' };

  const opt = await postJsonBody(
    `${SOURCES.fshd}/api/options`,
    { content_id: Number(cid), content_type: ctype },
    { timeout: 9000, headers: api },
  );
  const options = Array.isArray(opt?.options) ? opt.options : [];
  if (!options.length) return [];

  const out = [];
  const seen = new Set();
  for (const o of options) {
    const vid = o?.ID;
    if (!vid) continue;
    const pl = await postJsonBody(
      `${SOURCES.fshd}/api/players`,
      { content_info: Number(cid), content_type: ctype, video_id: vid },
      { timeout: 9000, headers: api },
    );
    const vurl = pl?.video_url;
    if (!vurl) continue;

    const vh = await httpGet(vurl, {
      timeout: 9000,
      headers: { Accept: 'text/html,*/*', Referer: pageUrl },
    });
    if (!vh.ok) continue;

    const redir = (vh.text.match(/window\.location\.href\s*=\s*["']([^"']+)["']/i) || [])[1];
    let playerUrl = '';
    let playerHtml = vh.text;
    if (redir) {
      try {
        playerUrl = new URL(redir, vurl).href;
      } catch {
        playerUrl = '';
      }
      if (playerUrl) {
        const ph = await httpGet(playerUrl, {
          timeout: 9000,
          headers: { Accept: 'text/html,*/*', Referer: `${SOURCES.fshd}/` },
        });
        if (ph.ok) playerHtml = ph.text;
      }
    }

    const unpacked = unpackPackerEval(playerHtml).replace(/\\\//g, '/');
    const hash =
      (playerUrl && (playerUrl.match(/[?&]data=([a-z0-9]+)/i) || [])[1]) ||
      (unpacked.match(/vhash\s*=\s*["']([a-z0-9]+)["']/i) || [])[1] ||
      (playerHtml.match(/vhash\s*=\s*["']([a-z0-9]+)["']/i) || [])[1] ||
      '';
    let masterUrl = '';
    const vm =
      unpacked.match(/videoUrl\s*:\s*["']([^"']*?master\.txt)["']/i) ||
      unpacked.match(/(\/hls\/[a-z0-9]+\/master\.txt)/i);
    if (vm) {
      try {
        masterUrl = new URL(vm[1], playerUrl || vurl).href;
      } catch {
        masterUrl = '';
      }
    }
    if (!masterUrl && hash && playerUrl) {
      try {
        masterUrl = new URL(`/hls/${hash}/master.txt`, playerUrl).href;
      } catch {
        masterUrl = '';
      }
    }
    if (!masterUrl || seen.has(masterUrl)) continue;

    const origin = new URL(playerUrl || masterUrl).origin;
    const referer = playerUrl || `${origin}/`;
    const master = await httpGet(masterUrl, {
      timeout: 9000,
      headers: { Accept: '*/*', Referer: referer, Origin: origin },
    });
    if (!master.ok || !/^\s*#EXTM3U/.test(master.text)) continue;

    const heights = [...master.text.matchAll(/RESOLUTION=\d+x(\d+)/g)].map((x) => Number(x[1]));
    const q = qualityLabel(Math.max(0, ...heights));
    seen.add(masterUrl);
    out.push({
      name: `FSHD · Dublado (HLS${q ? ', ' + q : ''})`,
      title: `🇧🇷 Dublado • PT-BR\n🌐 Fonte: FSHD (HLS${q ? ' · ' + q : ''})\n⚠️ Requer player com suporte a proxyHeaders (Stremio Desktop / Nuvio)`,
      url: masterUrl,
      behaviorHints: {
        proxyHeaders: { request: { Referer: referer, Origin: origin } },
        bingeGroup: `fshd-${type}-${ids.tmdb}`,
      },
    });
  }
  return out;
}

/* ---------------- AnimesDigital (animes dublados/legendados em HLS) ---------------- */
function adNorm(s) {
  return deaccent(String(s || ''))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function adCleanTitle(t) {
  return String(t || '')
    .replace(/&amp;/g, '&')
    .replace(/&#0?38;/g, '&')
    .replace(/&#8211;|&#8212;/g, '-')
    .replace(/&#8217;|&#039;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s*Assistir\s+/i, '')
    .replace(/\s+Online em HD\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function adSeasonOf(title) {
  const t = deaccent(String(title || ''));
  const m =
    t.match(/\b(\d{1,2})\s*[ªº°o]?\s*temporada\b/i) ||
    t.match(/\btemporada\s*(\d{1,2})\b/i) ||
    t.match(/\bseason\s*(\d{1,2})\b/i);
  return m ? Number(m[1]) : 1;
}

function adBaseOf(title) {
  let s = deaccent(adCleanTitle(title)).toLowerCase();
  s = s.replace(/\b(?:assistir|online em hd|dublado|legendado)\b/g, ' ');
  s = s.replace(/\(?\s*\d{1,2}\s*[ªº°o]?\s*temporada\s*\)?/gi, ' ');
  s = s.replace(/\btemporada\s*\d{1,2}\b/gi, ' ');
  s = s.replace(/\bseason\s*\d{1,2}\b/gi, ' ');
  s = s.replace(/\(\s*\d{4}\s*\)/g, ' ');
  return s.replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function adParseEps(html) {
  const out = [];
  const seen = new Set();
  const re = /<div class="item_ep[^>]*>\s*<a href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const href = m[1];
    const inner = m[2];
    if (!href || seen.has(href)) continue;
    seen.add(href);
    const tm = inner.match(/title="([^"]+)"/i);
    const title = adCleanTitle(tm ? tm[1] : inner.replace(/<[^>]+>/g, ' '));
    const numM =
      title.match(/\bEpis[oó]dio\s*0*(\d+)\b/i) ||
      inner.match(/\bEpis[oó]dio\s*0*(\d+)\b/i) ||
      title.match(/\bEp\.?\s*0*(\d+)\b/i);
    let url;
    try {
      url = new URL(href, `${SOURCES.animesdigital}/`).href;
    } catch {
      continue;
    }
    out.push({ href: url, title, num: numM ? Number(numM[1]) : null });
  }
  return out;
}

async function tmdbInfo(ids, type) {
  if (!ids.tmdb) return null;
  const path = type === 'series' ? 'tv' : 'movie';
  return cached(`tmdbinfo:${path}:${ids.tmdb}`, 24 * 60 * 60 * 1000, async () => {
    const [d, alt] = await Promise.all([
      getJson(`${SOURCES.tmdb}/${path}/${ids.tmdb}?api_key=${TMDB_KEY}&language=pt-BR`, {
        timeout: 8000,
        headers: { Accept: 'application/json' },
      }),
      getJson(`${SOURCES.tmdb}/${path}/${ids.tmdb}/alternative_titles?api_key=${TMDB_KEY}`, {
        timeout: 8000,
        headers: { Accept: 'application/json' },
      }),
    ]);
    if (!d || !d.id) return null;
    const rawAlt = Array.isArray(alt?.results) ? alt.results : Array.isArray(alt?.titles) ? alt.titles : [];
    const altTitles = [];
    for (const a of rawAlt) {
      const t = a && (a.title || a.name);
      if (t && /^(JP|US|GB|BR|PT)?$/i.test(String(a.iso_3166_1 || ''))) altTitles.push(t);
    }
    return {
      title: d.title || d.name || '',
      originalTitle: d.original_title || d.original_name || '',
      altTitles,
      originalLanguage: d.original_language || '',
      originCountry: Array.isArray(d.origin_country) ? d.origin_country : [],
      isAnimation:
        Array.isArray(d.genres) &&
        d.genres.some((g) => g && (g.id === 16 || /animation|anima/i.test(String(g.name || '')))),
    };
  });
}

async function adSearch(query) {
  return cached(`ad:q:${adNorm(query)}`, 10 * 60 * 1000, async () => {
    const r = await httpGet(`${SOURCES.animesdigital}/pesquisa/${encodeURIComponent(query)}/`, {
      timeout: 9000,
      headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
    });
    if (!r.ok) return [];
    const out = [];
    const seen = new Set();
    let m;
    const re = /<div class="itemA">\s*<a href="([^"]+)"[^>]*title="([^"]+)"/g;
    while ((m = re.exec(r.text))) {
      let url;
      try {
        url = new URL(m[1], `${SOURCES.animesdigital}/`).href;
      } catch {
        continue;
      }
      if (seen.has(url)) continue;
      seen.add(url);
      out.push({ url, title: adCleanTitle(m[2]) });
    }
    if (!out.length) {
      const re2 =
        /<a href="(https?:\/\/animesdigital\.org\/(?:anime|filme|desenho|dorama|tokusatsu)\/[a-z]\/[^"]+)"[^>]*title="([^"]+)"/g;
      while ((m = re2.exec(r.text))) {
        if (seen.has(m[1])) continue;
        seen.add(m[1]);
        out.push({ url: m[1], title: adCleanTitle(m[2]) });
      }
    }
    return out;
  });
}

async function adPage(url) {
  return cached(`ad:page:${url}`, 10 * 60 * 1000, async () => {
    const r = await httpGet(url, {
      timeout: 9000,
      headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', Referer: `${SOURCES.animesdigital}/` },
    });
    if (!r.ok) return null;
    return { url: r.url || url, text: r.text };
  });
}

async function animesdigitalStreams(type, ids, season, episode) {
  if (!ids.tmdb) return [];
  const info = await tmdbInfo(ids, type);
  if (!info) return [];
  const isAnimeLike =
    info.originalLanguage === 'ja' || info.originCountry.includes('JP') || info.isAnimation;
  if (!isAnimeLike) return [];

  const titles = [];
  const addTitle = (t) => {
    const c = String(t || '').trim();
    if (!c) return;
    const n = adNorm(c);
    if (!n || titles.some((x) => adNorm(x) === n)) return;
    titles.push(c);
  };
  const addTitleWithVariants = (t) => {
    addTitle(t);
    // Variantes sem subtítulo ("Jujutsu Kaisen 0: O Filme" -> "Jujutsu Kaisen 0")
    const raw = String(t || '').trim();
    const short = raw.replace(/\s*[:–—-]\s+.*$/, '').trim();
    if (short && short.length >= 3 && adNorm(short) !== adNorm(raw)) addTitle(short);
  };
  addTitleWithVariants(info.title);
  addTitleWithVariants(info.originalTitle);
  for (const t of info.altTitles || []) addTitleWithVariants(t);

  const expected = new Set();
  for (const t of titles) {
    const b = adBaseOf(t);
    if (b) expected.add(b);
  }
  if (!expected.size || !titles.length) return [];

  const wantSeason = type === 'series' ? Math.max(1, Number(season) || 1) : 1;
  const wantEp = Math.max(1, Number(episode) || 1);

  const candidates = new Map();
  for (const q of titles.slice(0, 4)) {
    const results = await adSearch(q);
    for (const res of results) {
      const title = res.title;
      const base = adBaseOf(title);
      if (!base) continue;
      // Exige título-base exatamente igual (evita pegar filmes/especiais com o nome da série)
      if (!expected.has(base)) continue;
      const score = 100;
      if (type === 'series') {
        if (adSeasonOf(title) !== wantSeason) continue;
        // Para temporadas > 1, exige marcação explícita de temporada (evita episódio errado em animes longos)
        if (wantSeason > 1 && !/\btemporada\b|\bseason\b/i.test(deaccent(title))) continue;
      }
      const prev = candidates.get(res.url);
      if (!prev || prev.score < score) {
        candidates.set(res.url, { ...res, base, score, dubbed: /dublado/i.test(title) });
      }
    }
    if (candidates.size >= 3) break;
  }
  if (!candidates.size) return [];

  const ordered = [...candidates.values()].sort(
    (a, b) => b.score - a.score || Number(b.dubbed) - Number(a.dubbed),
  );
  const out = [];
  const seenFiles = new Set();
  for (const cand of ordered) {
    if (out.length >= 4) break;
    const page = await adPage(cand.url);
    if (!page || page.text.length < 5000 || !/\/video\/a\//.test(page.text)) continue;
    const pageBase = page.url.replace(/\/+$/, '');
    const page1Eps = adParseEps(page.text);
    if (!page1Eps.length) continue;

    let target = null;
    if (type === 'series') {
      target = page1Eps.find((e) => e.num === wantEp) || null;
      if (!target) {
        const maxEp = Math.max(0, ...page1Eps.map((e) => e.num || 0));
        if (maxEp > wantEp) {
          const guess = Math.max(1, Math.ceil((maxEp - wantEp + 1) / 50));
          const tries = [];
          for (const pn of [guess, guess - 1, guess + 1]) if (pn > 1 && !tries.includes(pn)) tries.push(pn);
          for (const pn of tries) {
            const pg = await adPage(`${pageBase}/page/${pn}/`);
            if (!pg) continue;
            target = adParseEps(pg.text).find((e) => e.num === wantEp) || null;
            if (target) break;
          }
        }
      }
      if (!target) continue;
    } else {
      // Filme: a página precisa ter um único vídeo (evita pegar séries com título parecido)
      if (page1Eps.length !== 1) continue;
      target = page1Eps[0];
    }

    const vp = await httpGet(target.href, {
      timeout: 9000,
      headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', Referer: page.url },
    });
    if (!vp.ok) continue;

    const iframes = [...vp.text.matchAll(/<iframe[^>]+src=["']([^"']+)["']/gi)]
      .map((m) => m[1].replace(/&amp;/g, '&'))
      .sort((a, b) => Number(/anivideo|videohls/i.test(b)) - Number(/anivideo|videohls/i.test(a)));

    let file = '';
    for (const src of iframes) {
      let iframeUrl;
      try {
        iframeUrl = new URL(src, target.href).href;
      } catch {
        continue;
      }
      const f = await httpGet(iframeUrl, {
        timeout: 9000,
        headers: {
          Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
          Referer: target.href,
          'Sec-Fetch-Dest': 'iframe',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'cross-site',
        },
      });
      if (f.ok) {
        const fm =
          f.text.match(/sources\s*:\s*\[\s*\{\s*file\s*:\s*["']([^"']+)["']/i) ||
          f.text.match(/file\s*:\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/i);
        if (fm) file = fm[1];
      }
      if (!file) {
        const d = iframeUrl.match(/[?&]d=([^&]+)/);
        if (d) {
          try {
            file = decodeURIComponent(d[1]);
          } catch {
            file = d[1];
          }
        }
      }
      if (file) break;
    }
    if (!file) {
      const direct = vp.text.match(/https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*/i);
      if (direct) file = direct[0];
    }
    file = String(file || '')
      .replace(/\\\//g, '/')
      .replace(/\\u0026/gi, '&')
      .trim();
    if (!/^https?:\/\//i.test(file) || !/\.m3u8(\?|#|$)/i.test(file) || seenFiles.has(file)) continue;

    const referer = `${SOURCES.animesdigital}/`;
    const v = await httpGet(file, {
      timeout: 8000,
      headers: { Accept: '*/*', Referer: referer, Origin: SOURCES.animesdigital },
    });
    if (!v.ok || !/^\s*#EXTM3U/.test(v.text)) continue;

    seenFiles.add(file);
    const lang = /dublado/i.test(cand.title) ? 'Dublado' : 'Legendado';
    out.push({
      name: `AnimesDigital · ${lang} (HLS)`,
      title: `🇧🇷 ${lang} • PT-BR\n🌐 Fonte: AnimesDigital (HLS)\n⚠️ Requer player com suporte a proxyHeaders (Stremio Desktop / Nuvio)`,
      url: file,
      behaviorHints: {
        proxyHeaders: { request: { Referer: referer, Origin: SOURCES.animesdigital } },
        bingeGroup: `animesdigital-${type}-${ids.tmdb}`,
      },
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
      megaembedStreams(type, ids, season, episode),
      fshdStreams(type, ids, season, episode),
      animesdigitalStreams(type, ids, season, episode),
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
  version: '1.3.0',
  name: 'DiretoFlix BR',
  description:
    'Filmes, séries e canais de TV ao vivo no Stremio — tudo em PT-BR: Dublado e Legendado, sem torrent. Filmes/séries por gênero e ano (FenixFlix MP4, WatchPlay HLS, VIP Player HLS, MegaEmbed HLS, FSHD HLS 1080p, AnimesDigital HLS, legendas PT-BR) e canais 100% em português do Brasil organizados em categorias: Abertos, Infantil, Filmes e Séries, Esportes, Notícias, Documentários, Variedades, Música, Religiosos, Regionais e Busca. Inclui lista M3U para apps de IPTV em /playlist.m3u.',
  resources: ['catalog', 'meta', 'stream', 'subtitles'],
  types: ['movie', 'series', 'tv'],
  idPrefixes: ['tt', 'tmdb:', 'dfch:'],
  catalogs: CATALOGS,
  behaviorHints: {
    configurable: false,
    configurationRequired: false,
  },
};

/** Pôster SVG de reserva para canais sem logo https (cores e iniciais determinísticas). */
function logoFallbackSvg(name) {
  const esc = (s) =>
    String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const words = String(name || '?')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const stop = new Set(['tv', 'canal', 'de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o', 'as', 'os', 'the', 'of']);
  const sig = words.filter((w) => !stop.has(w.toLowerCase()));
  const base = sig.length ? sig : words;
  const ini =
    base.length >= 2
      ? (base[0][0] + base[1][0]).toUpperCase()
      : (base[0] || '?').slice(0, 2).toUpperCase();
  let h = 0;
  for (const ch of String(name || '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  const hue = h % 360;
  const hue2 = (hue + 42) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300" width="300" height="300"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},72%,44%)"/><stop offset="1" stop-color="hsl(${hue2},74%,24%)"/></linearGradient></defs><rect width="300" height="300" rx="40" fill="url(#g)"/><circle cx="252" cy="46" r="96" fill="#ffffff" opacity="0.09"/><circle cx="40" cy="270" r="70" fill="#000000" opacity="0.12"/><text x="150" y="154" text-anchor="middle" dominant-baseline="central" font-family="system-ui,Segoe UI,Arial,sans-serif" font-size="118" font-weight="800" fill="#ffffff" letter-spacing="1">${esc(ini)}</text></svg>`;
}

/* ----------------------------------------------------------------------------
 * Landing page
 * ------------------------------------------------------------------------- */
function landingHtml(base) {
  const manifestUrl = `${base}/manifest.json`;
  const stremioUrl = manifestUrl.replace(/^https?:\/\//, 'stremio://');
  const webUrl = `https://web.stremio.com/#/addons?addon=${encodeURIComponent(manifestUrl)}`;
  const playlistUrl = `${base}/playlist.m3u`;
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
    <span class="badge"><span class="dot"></span> Addon Stremio • Filmes, Séries e TV ao Vivo • Sem torrent</span>
    <h1>DiretoFlix <span>BR</span></h1>
    <p class="lead">Filmes, séries e <b>canais de TV ao vivo</b> no Stremio — tudo em <b>PT-BR</b>, dublado e legendado, direto no player. Filmes e séries por <b>gênero</b> e <b>ano</b> (FenixFlix MP4, WatchPlay HLS, VIP Player HLS, MegaEmbed HLS, FSHD HLS, AnimesDigital HLS, legendas OpenSubtitles) e <b>canais exclusivamente em português do Brasil</b> organizados em <b>categorias</b>: Abertos, Infantil, Filmes e Séries, Esportes, Notícias, Documentários, Variedades, Música, Religiosos, Regionais, Todos e Busca.</p>
    <div class="actions">
      <a class="btn primary" href="${stremioUrl}">▶ Instalar no Stremio</a>
      <a class="btn ghost" href="${webUrl}" target="_blank" rel="noopener">Abrir no Stremio Web</a>
      <a class="btn ghost" href="${playlistUrl}" target="_blank" rel="noopener">📥 Lista M3U (IPTV)</a>
    </div>
    <div class="url"><span style="color:var(--dim);font-size:13px">URL do manifest:</span><code>${manifestUrl}</code></div>
    <div class="url"><span style="color:var(--dim);font-size:13px">Lista M3U dos canais:</span><code>${playlistUrl}</code></div>
    <div class="warn">⚠️ Você está acessando por <b>localhost</b>: esse endereço só funciona no seu computador. Para usar no celular, TV ou em qualquer lugar, publique o addon (veja o README) e use a URL pública.</div>
  </section>

  <section class="grid">
    <div class="card">
      <h3>📺 TV ao Vivo <span class="tag ok">100% PT-BR</span></h3>
      <p>Canais abertos (Globo, SBT, Record, Band, Cultura…) e fechados (Cartoon Network, Discovery Kids, Nickelodeon, SporTV, Premiere, Telecine, HBO, Megapix, Discovery, History, GloboNews…) em categorias: <b>Canais · Abertos</b>, <b>Infantil</b>, <b>Filmes e Séries</b>, <b>Esportes</b>, <b>Notícias</b>, <b>Documentários</b>, <b>Variedades</b>, <b>Música</b>, <b>Religiosos</b>, <b>Regionais</b>, <b>Todos</b> e <b>Buscar Canais</b>. Só canais em português do Brasil, sem canais em espanhol, inglês ou português de Portugal. Vários links por canal.</p>
    </div>
    <div class="card">
      <h3>📥 Lista M3U para IPTV <span class="tag ok">novo</span></h3>
      <p>Os 676 canais ao vivo também em uma playlist <b>M3U</b> pronta para <b>TiviMate, IPTV Smarters, VLC, Kodi</b> e similares: <code>/playlist.m3u</code>. Filtre por categoria com <code>?cat=esportes</code> (ou <code>abertos</code>, <code>filmes</code>, <code>noticias</code>…), por nome com <code>?q=globo</code>, e inclua todas as fontes de cada canal com <code>?all=1</code>.</p>
    </div>
    <div class="card">
      <h3>🎭 Catálogos por Gênero e Ano <span class="tag ok">novo</span></h3>
      <p>Linhas de filmes e séries por gênero (Ação, Comédia, Terror, Ficção Científica, Romance, Documentário…) e por ano (2015 a 2026) direto no catálogo do Stremio.</p>
    </div>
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
      <h3>🎬 MegaEmbed <span class="tag">HLS</span></h3>
      <p>Streams HLS dublados para filmes e séries (por ID do TMDB), com várias opções de servidor e qualidade detectada automaticamente.</p>
    </div>
    <div class="card">
      <h3>📺 FSHD <span class="tag">1080p</span></h3>
      <p>Streams HLS dublados em até 1080p para séries (por ID do TMDB), com seleção automática de qualidade.</p>
    </div>
    <div class="card">
      <h3>🍥 AnimesDigital <span class="tag">animes</span></h3>
      <p>Animes em HLS dublado e legendado (PT-BR), incluindo filmes e temporadas, com episódio e temporada corretos.</p>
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
      <li>Abra um filme ou série e escolha uma fonte: <b>FenixFlix</b> (MP4, dublado/legendado), <b>WatchPlay</b>, <b>VIP Player</b>, <b>MegaEmbed</b>, <b>FSHD</b> ou <b>AnimesDigital</b> (HLS). Se uma fonte falhar, tente outra — várias cobrem o mesmo título.</li>
      <li>Para TV ao vivo, abra a aba <b>Ao Vivo</b> (ou <b>Board/Descobrir</b>) e escolha uma categoria: <b>Canais · Abertos</b>, <b>Infantil</b>, <b>Filmes e Séries</b>, <b>Esportes</b>, <b>Notícias</b> etc. Cada canal tem várias fontes — se uma não abrir, escolha outra.</li>
      <li>Canais em <b>.m3u8 (HLS) via HTTPS</b> tocam direto no app. Links marcados com ⚠️ (MPEG-TS/HTTP ou que exigem Referer) abrem melhor no <b>Stremio Desktop</b>, Nuvio ou VLC. No Stremio Web, prefira o app desktop para as fontes WatchPlay.</li>
      <li>Prefere um app de IPTV? Copie a <b>Lista M3U</b> <code>${playlistUrl}</code> e cole em <b>TiviMate, IPTV Smarters, VLC, Kodi</b> etc. (aceita <code>?cat=</code>, <code>?q=</code> e <code>?all=1</code>).</li>
    </ol>
  </section>

  <footer>
    DiretoFlix BR v1.3.0 • Canais e streams vêm de fontes públicas de terceiros; o addon não hospeda nem transmite vídeo. Links de canais e fontes podem oscilar ou sair do ar sem aviso.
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

  const base = (baseUrl || url.origin).replace(/\/+$/, '');

  // GET /
  if (parts.length === 0) {
    return htmlPage(landingHtml(base));
  }

  // GET /health
  if (parts.length === 1 && parts[0] === 'health') {
    return json({ ok: true, addon: MANIFEST.id, version: MANIFEST.version });
  }

  // GET /manifest.json
  if (parts.length === 1 && parts[0] === 'manifest.json') {
    return json(MANIFEST, { cache: 'public, max-age=3600' });
  }

  // GET /playlist.m3u (alias: .m3u8, /lista.m3u, /canais.m3u) — lista IPTV dos canais ao vivo
  if (parts.length === 1 && /^(playlist|lista|canais)\.m3u8?$/i.test(parts[0])) {
    const q = url.searchParams;
    const text = buildM3uPlaylist({
      base,
      cat: q.get('cat') || q.get('categoria') || '',
      q: q.get('q') || q.get('busca') || '',
      all: /^(1|true|sim|all)$/i.test(String(q.get('all') || q.get('fontes') || '')),
    });
    return new Response(method === 'HEAD' ? null : text, {
      status: 200,
      headers: {
        'Content-Type': 'audio/x-mpegurl; charset=utf-8',
        'Content-Disposition': 'inline; filename="diretoflix-br.m3u"',
        'Cache-Control': 'public, max-age=600',
        ...CORS,
      },
    });
  }

  // GET /logo/:slug.svg — pôster de reserva dos canais sem logo
  if (parts[0] === 'logo' && parts.length === 2) {
    const slug = parts[1].replace(/\.svg$/i, '');
    const ch = CANAIS_POR_ID.get(`dfch:${slug}`);
    const name = ch?.name || slug.replace(/-/g, ' ');
    return new Response(logoFallbackSvg(name), {
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=86400',
        ...CORS,
      },
    });
  }

  // GET /catalog/:type/:id.json  ou  /catalog/:type/:id/:extra.json
  if (parts[0] === 'catalog' && parts.length >= 3) {
    const type = parts[1];
    if (type !== 'movie' && type !== 'series' && type !== 'tv') return json({ metas: [] });
    const id = parts[2].replace(/\.json$/i, '');
    const extraSeg = parts.length > 3 ? parts.slice(3).join('/').replace(/\.json$/i, '') : '';
    const data = await getCatalog(type, id, parseExtra(extraSeg), base);
    return json(data, { cache: 'public, max-age=300' });
  }

  // GET /meta/:type/:id.json
  if (parts[0] === 'meta' && parts.length === 3) {
    const type = parts[1];
    const id = parts[2].replace(/\.json$/i, '');
    if (type === 'tv') return json(getTvMeta(id, base), { cache: 'public, max-age=3600' });
    if (type !== 'movie' && type !== 'series') return json({ meta: null });
    const data = await cached(`meta:${type}:${id}`, 6 * 60 * 60 * 1000, () => getMeta(type, id));
    return json(data, { cache: 'public, max-age=3600' });
  }

  // GET /stream/:type/:id.json
  if (parts[0] === 'stream' && parts.length === 3) {
    const type = parts[1];
    const id = parts[2].replace(/\.json$/i, '');
    if (type === 'tv') return json({ streams: getTvStreams(id) });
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
