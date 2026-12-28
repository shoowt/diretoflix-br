# ❄️ DiretoFlix BR — Addon Stremio PT-BR (filmes, séries e TV ao vivo; sem torrent)

Addon para Stremio/Nuvio com **filmes e séries em PT-BR** (dublado + legendado) e **canais de TV ao vivo exclusivamente em português do Brasil** (abertos e fechados, organizados por categoria) usando apenas **streams HTTP diretos** (MP4 e HLS) — nada de torrent, nada de login. Zero dependências externas (JS puro, roda em Node 18+, Cloudflare Workers ou qualquer runtime Web Standard).

## ✅ Já está no ar (hospedado na Cloudflare, sempre ligado)

- **Instalar:** https://diretoflix-br.marcosgspires04.workers.dev/
- **Manifest:** `https://diretoflix-br.marcosgspires04.workers.dev/manifest.json`
- **Link direto Stremio:** `stremio://diretoflix-br.marcosgspires04.workers.dev/manifest.json`
- **Lista M3U (IPTV):** `https://diretoflix-br.marcosgspires04.workers.dev/playlist.m3u` (filtros: `?cat=esportes`, `?q=globo`, `?all=1`)

Qualquer pessoa pode usar essa URL no Stremio (PC, celular, TV) ou no Nuvio — não precisa de nada ligado no seu PC. O deploy é automático: todo `git push` na branch `main` gera uma nova versão no Worker.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/shoowt/diretoflix-br)

> Quer hospedar na **sua própria conta** Cloudflare? Clique no botão acima, faça login grátis e o addon ganha uma URL pública HTTPS (`https://diretoflix-br.<seu-subdominio>.workers.dev/manifest.json`). Veja o passo a passo em [Publicar de graça](#publicar-de-graça-recomendado).

## Fontes agregadas

| Fonte | O que entrega | Como |
|---|---|---|
| **FenixFlix** `fenixflix.fenixhub.online` | Catálogo completo (populares, recentes, datas especiais, busca) + streams **MP4 diretos** em 4K/1080p/HD, **dublados e legendados**, vários backends (Atlas, Zeus, Farah, Magix, Badger, FenixHub) | `/catalog/...`, `/meta/...`, `/stream/...` do próprio addon |
| **WatchPlay** `v2.watchplay.shop` | Streams **HLS dublados** por ID do TMDB (filme e episódio) | Página `/movie/<tmdb>` ou `/tvshow/<tmdb>/<s>/<e>` → `url: "...m3u8"` |
| **VIP Player** `embedplayer2.xyz` (via PlayerFlix) | Streams **HLS dublados** | `playerflix.ink/inc/Ajax.php?type=movie\|tv&id=<tmdb>&season&episode` → opção `embedplayer` → POST `getVideo` → `securedLink` |
| **MegaEmbed** `megaembed.com` | Streams **HLS dublados** por ID do TMDB, filmes e séries (uma ou várias opções de servidor) | `/embed/<tmdb>` ou `/embed/<tmdb>/<s>/<e>` → `sources` → valida o master HLS (exige `Referer`) e detecta a qualidade |
| **FSHD** `fshd.link` | Streams **HLS dublados em até 1080p** para séries (por ID do TMDB) | `/serie/<tmdb>/<s>/<e>` → `contentid` → POST `/api/options` e `/api/players` → player desempacotado → `/hls/<hash>/master.txt` (exige `Referer`/`Origin` do player) |
| **AnimesDigital** `animesdigital.org` | Animes (séries e filmes) em **HLS dublado e legendado**; escolhe temporada e episódio corretos | busca por título (PT-BR/alternativos) → página do anime → episódio → iframe `api.anivideo.net` → HLS `maximaimg.online` |
| **OpenSubtitles v3** `opensubtitles-v3.strem.io` | Legendas **PT-BR** (`pob`/`por`) para qualquer título | proxy de `/subtitles/<type>/<id>.json` |
| **Cinemeta** `v3-cinemeta.strem.io` | Catálogos extras de filmes e séries **por gênero** (rótulos em PT-BR) e **por ano** (2015–2026) | `/catalog/<type>/top/genre=<inglês>.json` e `/catalog/<type>/year/genre=<ano>.json` |
| **Canais de TV ao vivo** (IPTV público) | **676 canais 100% PT-BR** validados (iptv-org + listas M3U públicas brasileiras), com **1.897 links** HTTP/HLS, logos e categorias | Dados estáticos em `canais-data.js`, gerados a partir de validação real dos streams e filtro de idioma (sem canais em espanhol, inglês ou português de Portugal) |

> O ID do TMDB é resolvido automaticamente (`tt…` → Cinemeta → `moviedb_id`; `tmdb:…` → meta do FenixFlix → `imdb_id`), então tudo funciona tanto com IDs IMDb quanto `tmdb:`.

## 📺 TV ao vivo — canais e categorias

Os canais ficam na aba **Ao Vivo** / **Board** do Stremio, agrupados em linhas/categorias no padrão pedido — tudo com o prefixo `📺 Canais ·`:

| Catálogo (`type: tv`) | ID | Exemplos |
|---|---|---|
| 📺 Canais · Abertos | `canais_abertos` | Globo (SP, RJ, Minas, Brasília), SBT, Record, Band, RedeTV!, TV Cultura, TV Brasil, TV Gazeta, Rede CNT, Loading, TV Câmara, TV Senado, TV Justiça, Canal Gov, TV Aparecida, Canção Nova… |
| 📺 Canais · Infantil | `canais_infantil` | Cartoon Network, Cartoonito, Discovery Kids, Gloob, Gloobinho, Nickelodeon (Toons, Teen, iCarly), Nicktoons, NickOnline, Tooncast, Canal Woohoo, TV Rá Tim Bum, Pluto TV Kids/Junior, Gospel Cartoon, canais FAST (Pokémon, Naruto, Turma da Mônica, Bob Esponja…) |
| 📺 Canais · Filmes e Séries | `canais_filmes` | Telecine (Action, Cult, Fun, Pipoca, Premium, Touch), HBO (2, Family, Mundi, Plus, Pop, Signature, Xtreme…), Megapix, TNT, TNT Series, TNT Novelas, Space, Warner, Universal, Sony, AXN, AMC, Cinemax, TCM, USA, Studio Universal, A&E, E!, Lifetime, Comedy Central, Globoplay Novelas, Pluto TV Cine/Séries… |
| 📺 Canais · Esportes | `canais_esportes` | ESPN (1–6), SporTV (1–3), Premiere (Clubes, 2–7), Combate, Band Sports, Cazé TV, Canal GOAT, CONMEBOL TV, NSports, FIFA+, NBA League Pass, UFC Fight Pass, Xsports, PFL MMA… |
| 📺 Canais · Notícias | `canais_noticias` | GloboNews, CNN Brasil, CNN Brasil Money, Band News, Record News, SBT News, Jovem Pan News, BM&C News, Metrópoles TV, Veja+, Canal UOL… |
| 📺 Canais · Documentários | `canais_documentarios` | Discovery (Channel, Science, Turbo, World, Theater, Home & Health), History, H2, Animal Planet, Investigação Discovery, Smithsonian Channel (Pluto TV), Canal Rural, Canal do Boi, Fish TV, AgroMais, DOGTV, Modo Viagem, Travel Box Brazil, Pluto TV Docs… |
| 📺 Canais · Variedades | `canais_variedades` | GNT, TLC, Viva, HGTV, Food Network, Tastemade, Arte 1, TV Brasil variantes, canais locais/regionais e FAST… |
| 📺 Canais · Música | `canais_musica` | Multishow, MTV (e variantes Pluto TV), BIS, Music Box Brazil, Trace Brazuca/Brasil, KpopTV, TikTok Radio, Stingray, Gospel Music TV… |
| 📺 Canais · Religiosos | `canais_religiosos` | TV Aparecida, Canção Nova, Rede Vida, RIT, TV Evangelizar, Rede Gospel, TV Pai Eterno, Novo Tempo, Rede Século 21, Boa Vontade, Igreja Universal… |
| 📺 Canais · Regionais | `canais_regionais` | 254 afiliadas: Globo EPTV/RBS/RPC/NSC/TV TEM/Anhanguera/Mirante/Liberal/Verdes Mares/Inter TV/Rede Amazônica…, SBT, Record e Band regionais, TVs locais |
| 📺 Canais · Todos | `canais_todos` | Todos os 676 canais em ordem de relevância |
| 🔎 Buscar Canais | `busca_canais` | Busca por nome (ex.: `globo`, `esport`, `disney`) |

Detalhes técnicos:

- IDs dos canais: `dfch:<slug>` (ex.: `dfch:globo-sp`, `dfch:cartoon-network`) — adicionado em `idPrefixes` do manifest.
- Itens do catálogo seguem o padrão de Live TV do Stremio: `{ id, type: 'tv', name, poster, posterShape: 'square', behaviorHints: { isLive: true } }`; o `/meta` devolve `{ meta: { …, behaviorHints: { isLive: true }, videos: [] } }`.
- **Pôster:** usa o logo `https` do canal; quando não há logo, o próprio addon gera um SVG em `/logo/<slug>.svg` (iniciais + gradiente).
- **Fontes:** cada canal tem até 8 links ordenados (https > http, `.m3u8` > `.ts/.mp4`, menor latência). O `/stream/tv/dfch:<slug>.json` devolve todas as fontes com título (`📺 canal · 📡 Ao vivo · HLS/MPEG-TS · Fonte N · 🌐 host`).
- **Compatibilidade:** links `.m3u8` em HTTPS sem Referer tocam direto no app; links HTTP, `.ts` ou com Referer são marcados com `behaviorHints.notWebReady: true` e instrução para abrir no **Stremio Desktop / Nuvio / VLC** (e recebem `proxyHeaders.request.Referer` quando necessário).
- **Manutenção:** os dados de canais ficam em `canais-data.js` (`export const CANAIS = [{ id, name, logo, cats, streams: [{ u, r?, a?, q? }] }]`), gerados a partir de listas IPTV públicas validadas por sonda HTTP real. Links de canais gratuitos podem cair com o tempo; cada canal tem várias fontes alternativas.
- **Lista M3U (IPTV):** os mesmos canais também saem em `GET /playlist.m3u` (`#EXTM3U` + `#EXTINF` com `tvg-id`, `tvg-name`, `tvg-logo`, `group-title`, e `#EXTVLCOPT` de User-Agent/Referer quando a fonte exige). Aceita `?cat=esportes`, `?q=globo` e `?all=1` para incluir todas as fontes de cada canal.

## O que descobrimos sobre o FrostStream

- O FrostStream atual (`https://froststream.cc`, v2.5.0) **exige autenticação pessoal via Google**. Sem login, os catálogos vêm vazios e os streams retornam `⚠️ FrostStream - Não autenticado` (com `externalUrl` para `froststream.cc`), além de alguns endpoints responderem `403 {"error":"Acesso permanentemente bloqueado."}`. Ou seja: **não dá para puxar o catálogo do FrostStream sem uma conta autenticada**.
- O antigo `froststream.cloutteam.com` só redireciona para o novo endereço.
- O que o FrostStream faz, na prática, é agregar provedores diretos. O próprio `manifest.json` dele lista os provedores: `IPTV`, `MyEmbed`, `Otakulogia`, `Animy`. Investigando os dois últimos (repositórios públicos de plugins) chegamos às fontes reais que ele consome:
  - **MyEmbed / EmbedMovies** = `playerflix.ink` → que agrega **WatchPlay**, **EmbedPlayer (VIP Player)**, EmbedPlay, SuperFlixAPI, VidRift, VidStuck.
  - **Otakulogia / Animy** = animes (fica como expansão futura).
- Então este addon usa **as mesmas fontes abertas que alimentam o FrostStream** (WatchPlay + EmbedPlayer/PlayerFlix) **e mais o FenixFlix** (catálogo e MP4 diretos dublados/legendados sem auth), **MegaEmbed**, **FSHD** e **AnimesDigital** (HLS PT-BR). Resultado: catálogo rico e funcional sem depender do FrostStream.

## Publicar de graça (recomendado)

O Stremio **não executa código**: ele carrega o addon por uma URL pública (`.../manifest.json`). Publicando uma vez, você nunca mais precisa ligar nada no seu PC e **qualquer pessoa** pode instalar o addon usando a mesma URL.

### Opção A — Cloudflare Workers (grátis, sempre ligado, sem cartão)

O addon já está pronto para Workers (`worker.js` + `wrangler.toml`). Escolha **uma** das formas:

1. **Botão Deploy to Cloudflare** (mais fácil): clique no botão no topo deste README (ou abra `https://deploy.workers.cloudflare.com/?url=https://github.com/shoowt/diretoflix-br`), faça login/crie sua conta Cloudflare (grátis), autorize o GitHub e confirme o deploy. Ao final a Cloudflare mostra a URL, algo como `https://diretoflix-br.SEU-SUBDOMINIO.workers.dev`.
2. **Pelo dashboard (Workers Builds, deploy automático a cada `git push`)**: Cloudflare Dashboard → *Workers & Pages* → *Create* → *Connect to Git* (ou *Import a repository*) → selecione seu repositório `diretoflix-br` → nome `diretoflix-br` → Deploy command `npx wrangler deploy` → *Save and Deploy*.
3. **Pela CLI (uma vez, do seu PC)**:
   ```bash
   npx wrangler login     # abre o navegador para autorizar
   npm run deploy:cf      # npx wrangler deploy
   ```
   O Wrangler imprime a URL pública ao final.

Pronto: instale `https://diretoflix-br.<seu-subdominio>.workers.dev/manifest.json` no Stremio (ou abra a raiz da URL e clique em *Instalar no Stremio*). O plano Free dos Workers dá 100.000 requisições/dia, sem dormir e sem cold start — de sobra para uso pessoal e de amigos.

> A URL pública é detectada automaticamente em `worker.js` (não precisa configurar `BASE_URL`). Para usar domínio próprio, adicione em `wrangler.toml` → `[vars] BASE_URL = "https://addon.seudominio.com"`.

### Opção B — Hugging Face Spaces (Docker, grátis)

1. Crie um Space novo (login grátis) em `https://huggingface.co/new-space` → SDK **Docker** → template *Blank*.
2. Envie os arquivos do projeto (ou clone o Space e copie tudo, inclusive `Dockerfile`).
3. Ajuste o `README.md` do Space com o cabeçalho (o HF usa isto para saber a porta):
   ```yaml
   ---
   title: DiretoFlix BR
   sdk: docker
   app_port: 7860
   ---
   ```
   O servidor já lê a variável `PORT` (o HF define `PORT=7860`).
4. A URL pública fica `https://SEU-USUARIO-NOMEDOESPACO.hf.space/manifest.json`.

O Space dorme após ~48h sem uso; a primeira requisição depois disso pode demorar ~30s.

### Opção C — Render / Railway / Fly.io / VPS (Docker)

O `Dockerfile` já está pronto (porta 7000, respeita `PORT`). Ex.: no Render, crie um *Web Service* a partir do repositório do GitHub, runtime **Docker**, plano Free, e defina `BASE_URL` com a URL gerada. Observação: o plano Free do Render hiberna após 15 min de inatividade, e o cold start (~50s) pode estourar o tempo limite do Stremio — por isso a opção A é melhor.

## Instalar no Stremio

1. Instale o addon pela URL pública: abra `https://SUA-URL/` e clique em **Instalar no Stremio**, ou cole `https://SUA-URL/manifest.json` em **Addons → Community Addons** (no app desktop: *Addons → Install from URL*; no Nuvio: adicionar addon pela URL do manifest).
2. Abra um filme/série e escolha a fonte:
   - **FenixFlix** — MP4 direto, várias qualidades, 🇧🇷 Dublado e 🇺🇸 Legendado (dublados primeiro).
   - **WatchPlay · Dublado (HLS)** — precisa de `Referer`; funciona no **Stremio Desktop** e em players que respeitam `behaviorHints.proxyHeaders` (o addon envia `Referer: https://v2.watchplay.shop/`).
   - **VIP Player · Dublado (HLS)** — HLS direto, sem cabeçalhos extras.
   - **MegaEmbed · Dublado (HLS)** — filmes e séries por TMDB; exige `Referer` (`proxyHeaders`).
   - **FSHD · Dublado (HLS, 1080p)** — séries por TMDB; exige `Referer`/`Origin` do player (`proxyHeaders`).
   - **AnimesDigital · Dublado/Legendado (HLS)** — animes (séries e filmes); escolhe temporada/episódio pelo número.
3. Para **TV ao vivo**, abra a aba **Ao Vivo** (ou **Board/Descobrir**) → escolha uma categoria (`📺 Canais · Abertos`, `📺 Canais · Infantil`, `📺 Canais · Filmes e Séries`, `📺 Canais · Esportes`…) → abra o canal e escolha uma das fontes. Se uma fonte não abrir, tente a próxima; links marcados com ⚠️ pedem player externo (Stremio Desktop, Nuvio, VLC).
4. Extras de filmes/séries: use as linhas **🎭 Filmes/Séries · por Gênero** (dropdown de gênero em PT-BR) e **📅 Filmes/Séries · por Ano** (2015–2026), além de Populares, Recentes, Datas Especiais e Busca.

## Rodar localmente (opcional)

```bash
npm start            # http://localhost:7000  (ou: PORT=7000 node server.js)
npm test             # smoke test ao vivo (precisa de internet)
```

Sem `npm install` (não há dependências). Requer Node 18+.

Variáveis de ambiente: `PORT` (default `7000`), `HOST` (default `0.0.0.0`), `BASE_URL` (default: detectado pela requisição), `LOG_REQUESTS` (`0` desliga o log).

Atalhos para Windows (para não digitar `npm start` sempre):
- `iniciar-oculto.vbs` — sobe em segundo plano, sem janela (log em `%LOCALAPPDATA%\diretoflix-br.log`).
- `iniciar.bat` — sobe com janela de console.
- `instalar-autostart.bat` — cria atalho em *Inicializar* do Windows (sobe sozinho ao ligar o PC).
- `parar.bat` — encerra o servidor da porta 7000.

Com o servidor local rodando, a URL do addon é `http://127.0.0.1:7000/manifest.json` (funciona só no seu PC).

## Rotas

| Rota | Descrição |
|---|---|
| `GET /` | Página inicial com instalação |
| `GET /manifest.json` | Manifest (`types: movie, series, tv`; 23 catálogos: Populares, Recentes, Datas Especiais, Busca, Gênero/Ano de filmes e séries, e 12 de TV) |
| `GET /playlist.m3u` | **Lista M3U (IPTV)** com os canais ao vivo em PT-BR, pronta para TiviMate, IPTV Smarters, VLC, Kodi etc. Alias: `/lista.m3u`, `/canais.m3u`, `/playlist.m3u8`. Filtros: `?cat=<categoria>` (ex.: `esportes`, `noticias`, `abertos`, `filmes`…), `?q=<nome>` e `?all=1` (todas as fontes de cada canal; padrão = 1 por canal) |
| `GET /catalog/:type/:id.json` | Catálogo: filmes/séries (FenixFlix; Cinemeta em populares/busca, gênero e ano) e TV (`canais_<categoria>`, `busca_canais`). Suporta `search=`, `genre=`, `skip` |
| `GET /meta/:type/:id.json` | Metadados de filmes/séries (FenixFlix com fallback Cinemeta) e de canais `dfch:<slug>` (`isLive: true`) |
| `GET /stream/:type/:id.json` | Filmes/séries: FenixFlix + WatchPlay + VIP Player + MegaEmbed + FSHD + AnimesDigital (deduplicado, cache de 2 min). TV: todas as fontes do canal |
| `GET /logo/:slug.svg` | Pôster SVG de reserva para canal sem logo (iniciais + gradiente) |
| `GET /subtitles/:type/:id.json` | Legendas PT-BR (`pob`/`por`) via OpenSubtitles v3 |
| `GET /health` | `{ ok: true, version }` |

## Testes

`npm test` sobe o servidor numa porta aleatória e valida ao vivo: manifest, catálogos (FenixFlix, gênero/ano e TV por categoria), total de canais e ausência de canais estrangeiros, busca de canais, playlist M3U completa/filtrada (`/playlist.m3u`, `?cat=`, `?q=`, `?all=1`), meta e streams de TV (incluindo pôster SVG de reserva), streams de filme e série, playability do MP4 do FenixFlix (HTTP Range), HLS do WatchPlay/FSHD/AnimesDigital com Referer, HLS do MegaEmbed quando disponível, legendas PT-BR e a entrada `worker.js` (Web Standard) usada pela Cloudflare.

## Limitações e avisos

- **WatchPlay**, **MegaEmbed**, **FSHD** e **AnimesDigital** exigem `Referer`/`Origin`; por isso os streams são marcados com `behaviorHints.proxyHeaders`. No Stremio Web puro (navegador) podem falhar; use o app desktop ou Nuvio.
- Links do **VIP Player**, **WatchPlay**, **MegaEmbed**, **FSHD** e **AnimesDigital** (HLS) podem expirar; o addon resolve na hora e mantém cache curto (2 min).
- O **MegaEmbed** pode responder desafio/403 do Cloudflare para alguns IPs, e o proxy `hls.php` dele expira assinaturas rápido; nesses casos o addon ignora silenciosamente e as demais fontes seguem.
- **AnimesDigital** só é consultado para títulos de anime (origem japonesa ou animação) e depende do catálogo do site; filmes e temporadas são localizados pelo título em PT-BR/alternativo.
- O **FenixFlix** exige `Referer`/`Origin` do próprio site nas chamadas de API (o addon já envia) e bloqueia alguns títulos específicos no endpoint de stream (responde "Acesso Banido", que o addon descarta — nesses títulos sobram WatchPlay/VIP Player).
- O **FenixFlix** retorna 28 itens por catálogo e ignora paginação; o addon repassa `skip` cortando a lista localmente (páginas seguintes ficam vazias, comportamento esperado).
- **Canais de TV ao vivo** vêm de listas IPTV públicas gratuitas (iptv-org + listas M3U da comunidade). Todos os links foram validados por sonda HTTP no momento da geração, mas podem sair do ar ou mudar de endereço sem aviso — por isso cada canal tem várias fontes (até 8) e o addon mostra todas; se uma falhar, escolha outra. Não há EPG (guia de programação).
- No **Stremio Web** (navegador), streams `http://` são bloqueados pelo mixed content e links que exigem `Referer` não funcionam; esses casos vêm marcados com `notWebReady: true` e funcionam melhor no **Stremio Desktop**, **Nuvio** ou **VLC**. `.m3u8` em HTTPS sem Referer tocam direto no app.
- A disponibilidade dos canais depende dos provedores públicos; canais pagos só aparecem quando há um link público ativo naquele momento.
- Fontes de terceiros podem mudar de domínio/estrutura sem aviso. Se um provedor cair, os demais continuam funcionando (cada provedor roda isolado com `Promise.allSettled` + timeout).
- O addon **não hospeda nem transmite vídeo**; apenas agrega links públicos, igual ao FrostStream/FenixFlix.
- Direitos autorais e termos de uso das fontes são de responsabilidade de cada provedor/usuário.

## Estrutura

```
core.js         # lógica do addon (Web Standard: fetch/Request/Response), provedores, TV, catálogos, cache, landing page
canais-data.js  # canais de TV ao vivo validados (676 canais 100% PT-BR, 1897 links, logos e categorias) — gerado a partir de listas IPTV públicas
server.js       # adaptador Node.js (local/Docker)
worker.js       # entrada para Cloudflare Workers (e outros runtimes Web Standard)
wrangler.toml   # configuração do Worker
test/smoke.mjs  # testes de fumaça ao vivo
package.json
Dockerfile
iniciar*.bat / iniciar-oculto.vbs / instalar-autostart.bat / parar.bat  # atalhos Windows
```
