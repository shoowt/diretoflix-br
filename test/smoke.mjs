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
  ok(/^1\.3\./.test(manifest.version || ''), 'manifest versão 1.3.x', manifest.version);
  ok(/MegaEmbed/.test(manifest.description || '') && /FSHD/.test(manifest.description || '') && /AnimesDigital/.test(manifest.description || ''), 'manifest cita MegaEmbed, FSHD e AnimesDigital');
  ok(['catalog', 'meta', 'stream', 'subtitles'].every((r) => manifest.resources.includes(r)), 'manifest resources');
  ok(manifest.catalogs.length >= 5, 'manifest catálogos', String(manifest.catalogs.length));
  ok(['movie', 'series', 'tv'].every((t) => manifest.types.includes(t)), 'manifest types inclui tv', manifest.types.join(', '));
  ok((manifest.idPrefixes || []).includes('dfch:'), 'manifest idPrefixes inclui dfch:');
  const catIds = new Set(manifest.catalogs.map((c) => `${c.type}:${c.id}`));
  ok(
    ['movie:df_genero', 'movie:df_ano', 'series:df_genero', 'series:df_ano', 'tv:canais_abertos', 'tv:canais_infantil', 'tv:canais_todos', 'tv:busca_canais'].every(
      (k) => catIds.has(k),
    ),
    'manifest tem catálogos de gênero/ano e TV por categoria',
  );
  const tvCats = manifest.catalogs.filter((c) => c.type === 'tv');
  ok(
    (manifest.catalogs.find((c) => c.type === 'movie' && c.id === 'df_genero')?.extra || []).some((e) => e.name === 'genre' && e.options.length >= 15),
    'catálogo de gêneros com opções PT-BR',
  );
  ok(tvCats.length >= 12, 'catálogos de canais por categoria', `${tvCats.length} (${tvCats.map((c) => c.name).slice(0, 4).join(', ')}…)`);

  // 2) catálogo popular + busca
  const pop = await getJson('/catalog/movie/populares_fenix.json');
  ok((pop.metas || []).length > 0, 'catálogo populares_fenix', `${(pop.metas || []).length} itens`);
  ok((pop.metas || []).every((m) => m.id && m.name && m.type === 'movie'), 'itens do catálogo válidos');

  const search = await getJson('/catalog/movie/busca_fenix/search=matrix.json');
  ok((search.metas || []).some((m) => /matrix/i.test(m.name)), 'busca movie "matrix"', `${(search.metas || []).length} resultados`);
  const searchSkip = await getJson('/catalog/movie/busca_fenix/search=matrix&skip=2.json');
  ok((searchSkip.metas || []).length === Math.max(0, (search.metas || []).length - 2), 'busca com skip');

  // 2b) catálogos por gênero e por ano (Cinemeta, rótulos PT-BR)
  const genAcao = await getJson('/catalog/movie/df_genero/genre=A%C3%A7%C3%A3o.json');
  ok((genAcao.metas || []).length >= 10 && genAcao.metas.every((m) => m.type === 'movie' && m.id && m.name), 'filmes por gênero "Ação"', `${(genAcao.metas || []).length} itens`);
  const genSkip = await getJson('/catalog/movie/df_genero/genre=A%C3%A7%C3%A3o&skip=20.json');
  ok((genSkip.metas || []).length >= 10 && genSkip.metas[0]?.id !== genAcao.metas[0]?.id, 'gênero com skip (paginação)');
  const genSerie = await getJson('/catalog/series/df_genero/genre=Drama.json');
  ok((genSerie.metas || []).length >= 10 && genSerie.metas.every((m) => m.type === 'series'), 'séries por gênero "Drama"', `${(genSerie.metas || []).length} itens`);
  const anoFilme = await getJson('/catalog/movie/df_ano/genre=2025.json');
  ok((anoFilme.metas || []).length >= 10 && anoFilme.metas.every((m) => m.type === 'movie'), 'filmes por ano 2025', `${(anoFilme.metas || []).length} itens`);
  const anoSerie = await getJson('/catalog/series/df_ano.json');
  ok((anoSerie.metas || []).length >= 10, 'séries por ano (padrão = ano atual)', `${(anoSerie.metas || []).length} itens`);

  // 2c) TV ao vivo: categorias, busca, meta, stream e pôster SVG de reserva
  const tvAbertos = await getJson('/catalog/tv/canais_abertos.json');
  const nomesAbertosArr = (tvAbertos.metas || []).map((m) => m.name);
  ok(
    (tvAbertos.metas || []).length >= 20 &&
      ['Globo', 'SBT', 'Record', 'Band', 'RedeTV!', 'TV Cultura', 'TV Brasil'].every((n) => nomesAbertosArr.some((x) => x === n || x.startsWith(n + ' '))),
    'TV · Canais Abertos (Globo, SBT, Record, Band…)',
    `${(tvAbertos.metas || []).length} canais`,
  );
  ok(
    (tvAbertos.metas || []).every((m) => /^dfch:/.test(m.id) && m.type === 'tv' && m.poster && m.posterShape === 'square' && m.behaviorHints?.isLive === true),
    'itens de TV no formato Stremio (isLive, square, dfch:)',
  );
  const tvInfantil = await getJson('/catalog/tv/canais_infantil.json');
  const nomesInfantil = (tvInfantil.metas || []).map((m) => m.name).join(' | ');
  ok(
    ['Cartoon Network', 'Discovery Kids', 'Nickelodeon', 'Gloob', 'Cartoonito', 'Nicktoons'].every((n) => new RegExp(n, 'i').test(nomesInfantil)),
    'TV · Canais Infantil (Cartoon Network, Discovery Kids, Nickelodeon, Gloob…)',
    `${(tvInfantil.metas || []).length} canais`,
  );
  const tvFilmes = await getJson('/catalog/tv/canais_filmes.json');
  const nomesFilmes = (tvFilmes.metas || []).map((m) => m.name).join(' | ');
  ok(['Telecine', 'HBO', 'Megapix', 'TNT'].every((n) => new RegExp(n, 'i').test(nomesFilmes)), 'TV · Canais Filmes e Séries (Telecine, HBO, Megapix, TNT…)', `${(tvFilmes.metas || []).length} canais`);
  const tvEsportes = await getJson('/catalog/tv/canais_esportes.json');
  const nomesEsportes = (tvEsportes.metas || []).map((m) => m.name).join(' | ');
  ok([/SporTV/i, /ESPN/i, /Premiere/i, /Combate/i].every((re) => re.test(nomesEsportes)), 'TV · Canais Esportes (SporTV, ESPN, Premiere, Combate)', `${(tvEsportes.metas || []).length} canais`);
  const tvNoticias = await getJson('/catalog/tv/canais_noticias.json');
  ok((tvNoticias.metas || []).length >= 10 && /GloboNews|CNN Brasil/i.test((tvNoticias.metas || []).map((m) => m.name).join(' | ')), 'TV · Canais Notícias', `${(tvNoticias.metas || []).length} canais`);
  const tvRegionais = await getJson('/catalog/tv/canais_regionais.json');
  ok((tvRegionais.metas || []).length >= 50, 'TV · Canais Regionais', `${(tvRegionais.metas || []).length} canais`);
  const tvTodos = await getJson('/catalog/tv/canais_todos.json');
  ok((tvTodos.metas || []).length >= 600, 'TV · Todos os canais (≥ 600)', `${(tvTodos.metas || []).length} canais`);
  // Canais exclusivamente PT-BR: nenhum nome de emissora estrangeira conhecida nos catálogos
  const foreignRe =
    /\b(?:SIC|TVI|RTP ?[123]?|CNN (?:Internacional|International|Portugal)|Bloomberg|EuroNews|Rai ?[123]?|NHK|CBS News|DAZN ?[1-4]?|Eurosport|Real Madrid TV|Benfica TV|Sport ?TV ?[123]|Las Estrellas|Televisa|Canal ?7|Mir ?24|TV5 ?Monde|TV Zimbo|Kuriakos|Film ?& ?Arts|Univision|El Trece|Cine Latino|Ve Vo Latino|Vevo Latino|3ABN Latino|Sum ?TV Latino|Canal ?Caribe|RT\b|beIN Sports|Fox Sports|ESPN Latino|Fashion TV|HBO Boxing|Retro Music|World Poker|NFL Network|Trace Sport Stars|Coreano by CJ ?ENM)\b/i;
  const tvAllNames = [...new Set([tvTodos, tvAbertos, tvInfantil, tvFilmes, tvEsportes, tvNoticias, tvRegionais].flatMap((c) => (c.metas || []).map((m) => m.name)))];
  // "SIC TV" é emissora brasileira (Rondônia), não o canal português SIC
  const foreignHits = tvAllNames.filter((n) => foreignRe.test(n) && !/^SIC TV\b/i.test(n));
  ok(foreignHits.length === 0, 'catálogos de TV sem canais estrangeiros', foreignHits.join(' | ') || `${tvAllNames.length} nomes conferidos`);
  ok(manifest.catalogs.filter((c) => c.type === 'tv').length >= 12, 'manifest mantém 12+ catálogos de TV');
  const tvBusca = await getJson('/catalog/tv/busca_canais/search=globo.json');
  ok((tvBusca.metas || []).length >= 5 && (tvBusca.metas || []).every((m) => /globo/i.test(m.name)), 'TV · Buscar Canais "globo"', `${(tvBusca.metas || []).length} canais`);

  // playlist M3U (IPTV) dos canais ao vivo
  {
    const r = await fetch(`${BASE}/playlist.m3u`, { signal: AbortSignal.timeout(30000) });
    const m3u = await r.text();
    const extinf = (m3u.match(/^#EXTINF/gm) || []).length;
    const urls = (m3u.match(/^https?:\/\//gm) || []).length;
    ok(
      r.ok && /^#EXTM3U/.test(m3u) && extinf === (tvTodos.metas || []).length && urls === extinf && /group-title="📺 Canais · Abertos"/.test(m3u),
      'playlist M3U completa (/playlist.m3u)',
      `${extinf} canais · ${urls} links · ${r.headers.get('content-type')}`,
    );
    const rEsp = await fetch(`${BASE}/playlist.m3u?cat=esportes`, { signal: AbortSignal.timeout(30000) });
    const m3uEsp = await rEsp.text();
    const extEsp = (m3uEsp.match(/^#EXTINF/gm) || []).length;
    const groupsEsp = [...new Set([...m3uEsp.matchAll(/group-title="([^"]+)"/g)].map((m) => m[1]))];
    ok(rEsp.ok && extEsp === (tvEsportes.metas || []).length && groupsEsp.length === 1 && /Esportes/.test(groupsEsp[0]), 'playlist M3U filtrada por categoria (?cat=esportes)', `${extEsp} canais`);
    const rBusca = await fetch(`${BASE}/lista.m3u?q=globo`, { signal: AbortSignal.timeout(30000) });
    const m3uBusca = await rBusca.text();
    const nomesBusca = [...m3uBusca.matchAll(/tvg-name="([^"]+)"/g)].map((m) => m[1]);
    ok(rBusca.ok && nomesBusca.length >= 5 && nomesBusca.every((n) => /globo/i.test(n)), 'playlist M3U filtrada por busca (?q=globo)', `${nomesBusca.length} canais`);
    const rAll = await fetch(`${BASE}/canais.m3u8?all=1`, { signal: AbortSignal.timeout(30000) });
    const m3uAll = await rAll.text();
    const extAll = (m3uAll.match(/^#EXTINF/gm) || []).length;
    const extTotal = (tvTodos.metas || []).length;
    const allPath = new URL(rAll.url).pathname;
    const linksAll = (m3uAll.match(/^https?:\/\//gm) || []).length;
    const vlcOpt = (m3uAll.match(/^#EXTVLCOPT:/gm) || []).length;
    ok(rAll.ok && extAll > extTotal && linksAll === extAll && vlcOpt > 0 && /\.m3u8?$/i.test(allPath), 'playlist M3U com todas as fontes (?all=1)', `${extAll} links p/ ${extTotal} canais`);
  }

  // pôster de reserva: canais sem logo usam SVG gerado pelo addon
  const semLogo = [...(tvInfantil.metas || []), ...(tvTodos.metas || [])].find((m) => /\/logo\/.+\.svg$/.test(m.poster || ''));
  if (semLogo) {
    const r = await fetch(semLogo.poster, { signal: AbortSignal.timeout(10000) });
    const svg = await r.text();
    ok(r.ok && /<svg[\s>]/.test(svg), 'pôster SVG de reserva para canal sem logo', semLogo.name);
  } else {
    console.log('ℹ️  Todos os canais têm logo https; SVG de reserva não exercitado via catálogo.');
  }

  const tvMeta = await getJson('/meta/tv/dfch:globo-sp.json');
  ok(
    tvMeta.meta && tvMeta.meta.id === 'dfch:globo-sp' && tvMeta.meta.type === 'tv' && tvMeta.meta.name === 'Globo SP' && tvMeta.meta.behaviorHints?.isLive === true && Array.isArray(tvMeta.meta.videos),
    'meta de canal TV',
    tvMeta.meta?.name,
  );
  const canalCartoon = (tvInfantil.metas || []).find((m) => m.name === 'Cartoon Network') || (tvTodos.metas || []).find((m) => /Cartoon Network/i.test(m.name));
  ok(!!canalCartoon, 'canal Cartoon Network localizado no catálogo');
  if (canalCartoon) {
    const stTv = await getJson(`/stream/tv/${encodeURIComponent(canalCartoon.id)}.json`);
    const stTvList = (stTv.streams || []).filter((s) => s && /^https?:\/\//i.test(s.url || ''));
    ok(stTvList.length >= 1, 'streams de TV ao vivo (Cartoon Network)', `${stTvList.length} fontes`);
    ok(stTvList.every((s) => /Ao vivo/i.test(s.title || '') && s.name && !/Banido/i.test(`${s.name} ${s.title}`)), 'streams de TV com título/ao vivo e sem "Banido"');
    // sonda informativa: tenta achar uma fonte HLS que responda agora (não falha o teste se todas oscilarem)
    let probeOk = '';
    for (const s of stTvList.filter((x) => /\.m3u8/i.test(x.url)).slice(0, 4)) {
      try {
        const ref = s.behaviorHints?.proxyHeaders?.request?.Referer;
        const r = await fetch(s.url, { headers: { 'User-Agent': UA, ...(ref ? { Referer: ref } : {}) }, signal: AbortSignal.timeout(10000) });
        const t = await r.text();
        if (r.ok && /^\s*#EXTM3U/.test(t)) {
          probeOk = new URL(s.url).hostname;
          break;
        }
      } catch {
        /* fonte oscilou: tenta a próxima */
      }
    }
    console.log(probeOk ? `ℹ️  Fonte HLS de TV respondendo agora: ${probeOk}` : 'ℹ️  Nenhuma das fontes HLS testadas do Cartoon Network respondeu neste instante (normal em listas públicas; há várias fontes por canal).');
  }

  // 3) meta
  const metaTt = await getJson('/meta/movie/tt1160419.json');
  ok(metaTt.meta && /duna|dune/i.test(metaTt.meta.name), 'meta tt1160419', metaTt.meta?.name);
  const metaTmdb = await getJson('/meta/series/tmdb:1396.json');
  ok(metaTmdb.meta && metaTmdb.meta.id === 'tmdb:1396' && (metaTmdb.meta.videos || []).length > 0, 'meta série tmdb:1396 (com episódios)', `${(metaTmdb.meta?.videos || []).length} eps`);

  // 4) streams — filme Duna (dublado + legendado)
  const st = await getJson('/stream/movie/tt1160419.json');
  const streams = st.streams || [];
  ok(streams.length >= 1, 'streams tt1160419', `${streams.length} fontes`);
  const bySource = {
    fenix: streams.filter((s) => /FenixFlix/i.test(s.name || '')),
    watchplay: streams.filter((s) => /WatchPlay/i.test(s.name || '')),
    vip: streams.filter((s) => /VIP Player/i.test(s.name || '')),
    megaembed: streams.filter((s) => /MegaEmbed/i.test(s.name || '')),
  };
  if (bySource.fenix.length > 0) {
    ok(true, 'FenixFlix presente', `${bySource.fenix.length} (${bySource.fenix.filter((s) => /Dublado/i.test(s.title || '')).length} dubladas / ${bySource.fenix.filter((s) => /Legendado/i.test(s.title || '')).length} legendadas)`);
  } else {
    // O FenixFlix às vezes responde "Acesso Banido" para o IP do servidor de teste (rate-limit/anti-datacenter);
    // o addon descarta esse placeholder e mantém as demais fontes.
    console.log('ℹ️  FenixFlix sem streams para tt1160419 agora (título bloqueado na fonte com "Acesso Banido"); WatchPlay/VIP seguem.');
  }
  ok(!streams.some((s) => /Banido/i.test(`${s.name || ''} ${s.title || ''}`)), 'sem streams "Acesso Banido" em tt1160419');
  ok(bySource.watchplay.length > 0 || bySource.vip.length > 0, 'WatchPlay ou VIP Player presente');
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
  // 4c) MegaEmbed (pode responder 403/desafio Cloudflare para o IP local; no Worker costuma funcionar)
  if (bySource.megaembed[0]) {
    const me = bySource.megaembed[0];
    const mh = me.behaviorHints?.proxyHeaders?.request || {};
    ok(!!mh.Referer, 'MegaEmbed tem proxyHeaders.request.Referer', mh.Referer);
    try {
      const r = await fetch(me.url, { headers: { 'User-Agent': UA, Accept: '*/*', ...mh }, signal: AbortSignal.timeout(15000) });
      const t = await r.text();
      ok(r.ok && t.trimStart().startsWith('#EXTM3U'), 'MegaEmbed HLS responde com Referer', `${me.name} — HTTP ${r.status}`);
    } catch (e) {
      ok(false, 'MegaEmbed HLS responde com Referer', e.message);
    }
  } else {
    console.log('ℹ️  MegaEmbed sem streams para tt1160419 neste IP (403/desafio Cloudflare ou fonte sem o título); as demais fontes seguem.');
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

  // 5b) FSHD (série Game of Thrones 1x1): HLS 1080p com Referer/Origin
  const serFshd = sList.find((s) => /FSHD/i.test(s.name || ''));
  ok(!!serFshd && /1080p/i.test(serFshd?.name || ''), 'FSHD presente em tt0944947:1:1 (HLS 1080p)', serFshd?.name || 'ausente');
  if (serFshd) {
    const fh = serFshd.behaviorHints?.proxyHeaders?.request || {};
    ok(!!fh.Referer && !!fh.Origin, 'FSHD tem proxyHeaders Referer/Origin', JSON.stringify(fh));
    try {
      const r = await fetch(serFshd.url, { headers: { 'User-Agent': UA, Accept: '*/*', ...fh }, signal: AbortSignal.timeout(15000) });
      const t = await r.text();
      ok(r.ok && t.trimStart().startsWith('#EXTM3U') && /RESOLUTION=\d+x1080/.test(t), 'FSHD master HLS responde com Referer/Origin', `HTTP ${r.status}`);
    } catch (e) {
      ok(false, 'FSHD master HLS responde com Referer/Origin', e.message);
    }
  }

  // 5c) AnimesDigital (Naruto Shippuden 1x1): HLS dublado e legendado
  const naruto = await getJson('/stream/series/tmdb:31910:1:1.json');
  const nList = naruto.streams || [];
  const adDub = nList.filter((s) => /AnimesDigital/i.test(s.name || '') && /Dublado/i.test(s.name || ''));
  const adLeg = nList.filter((s) => /AnimesDigital/i.test(s.name || '') && /Legendado/i.test(s.name || ''));
  ok(adDub.length >= 1 && adLeg.length >= 1, 'AnimesDigital presente em tmdb:31910:1:1 (dublado + legendado)', `${adDub.length} dub / ${adLeg.length} leg`);
  if (adDub[0]) {
    const ah = adDub[0].behaviorHints?.proxyHeaders?.request || {};
    ok(!!ah.Referer, 'AnimesDigital tem proxyHeaders.request.Referer', ah.Referer);
    try {
      const r = await fetch(adDub[0].url, { headers: { 'User-Agent': UA, Accept: '*/*', ...ah }, signal: AbortSignal.timeout(15000) });
      const t = await r.text();
      const segLine = t.split(/\r?\n/).map((x) => x.trim()).find((x) => x && !x.startsWith('#'));
      const segUrl = segLine ? new URL(segLine, adDub[0].url).href : '';
      let segOk = false;
      let segInfo = '';
      if (segUrl) {
        const sr = await fetch(segUrl, { headers: { 'User-Agent': UA, Accept: '*/*', ...ah, Range: 'bytes=0-1023' }, signal: AbortSignal.timeout(15000) });
        segOk = sr.status === 200 || sr.status === 206;
        segInfo = `segmento HTTP ${sr.status}`;
        await sr.arrayBuffer();
      }
      ok(r.ok && t.trimStart().startsWith('#EXTM3U') && segOk, 'AnimesDigital HLS responde (playlist + segmento)', `HTTP ${r.status} / ${segInfo}`);
    } catch (e) {
      ok(false, 'AnimesDigital HLS responde (playlist + segmento)', e.message);
    }
  }

  // 6) streams — id tmdb (Duna 2021)
  const stTmdb = await getJson('/stream/movie/tmdb:438631.json');
  const tmdbStreams = stTmdb.streams || [];
  ok(
    tmdbStreams.length >= 1 && tmdbStreams.every((s) => /^https?:\/\//.test(s.url || '')),
    'stream tmdb:438631 resolve ID e retorna fontes',
    `${tmdbStreams.length} fontes (${tmdbStreams.some((s) => /FenixFlix/i.test(s.name || '')) ? 'com FenixFlix' : 'FenixFlix indisponível agora'})`,
  );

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
  const wTv = await worker.fetch(new Request('https://addon.exemplo.dev/catalog/tv/canais_abertos.json'), {});
  const wtv = await wTv.json();
  ok(wTv.ok && (wtv.metas || []).length >= 20 && wtv.metas.every((m) => m.type === 'tv' && m.behaviorHints?.isLive), 'worker.js responde catálogo de TV ao vivo');
  const wTvMeta = await worker.fetch(new Request('https://addon.exemplo.dev/meta/tv/dfch:globo-sp.json'), {});
  const wtm = await wTvMeta.json();
  ok(wTvMeta.ok && wtm.meta?.id === 'dfch:globo-sp' && wtm.meta?.behaviorHints?.isLive === true, 'worker.js responde meta de canal TV');
  const wTvMetaFallback = await worker.fetch(new Request('https://addon.exemplo.dev/meta/tv/dfch:globo-nsc-florianopolis.json'), {});
  const wtf = await wTvMetaFallback.json();
  ok(wTvMetaFallback.ok && wtf.meta?.poster === 'https://addon.exemplo.dev/logo/globo-nsc-florianopolis.svg', 'worker.js usa URL pública no pôster SVG de canal sem logo', wtf.meta?.poster);
  const wLogoSvg = await worker.fetch(new Request('https://addon.exemplo.dev/logo/globo-sp.svg'), {});
  const wls = await wLogoSvg.text();
  ok(wLogoSvg.ok && /svg\+xml/.test(wLogoSvg.headers.get('content-type') || '') && /<svg[\s>]/.test(wls), 'worker.js gera pôster SVG de reserva');
  const wTvStream = await worker.fetch(new Request('https://addon.exemplo.dev/stream/tv/dfch:globo-sp.json'), {});
  const wts = await wTvStream.json();
  ok(wTvStream.ok && (wts.streams || []).length >= 1 && (wts.streams || []).every((s) => /^https?:\/\//.test(s.url || '')), 'worker.js responde streams de TV ao vivo', `${(wts.streams || []).length} fontes`);

  console.log(`\n${failures === 0 ? '✨ Tudo certo!' : `⚠️  ${failures} verificação(ões) falharam.`}`);
} catch (e) {
  console.error('Erro no smoke test:', e);
  console.error(serverLog.slice(-2000));
  failures++;
} finally {
  child.kill();
}
process.exit(failures === 0 ? 0 : 1);
