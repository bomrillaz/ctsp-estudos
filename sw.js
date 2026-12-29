/* Service Worker — Prontidão (Fase 2 + hotfix v1.106)
   REGRA DE OURO: só o APP (same-origin: index, assets) e os SCRIPTS ESTATICOS
   do Firebase SDK (gstatic /firebasejs/) passam pelo cache. TUDO que e Firebase DINAMICO
   (RTDB firebaseio.com, Auth googleapis.com, reCAPTCHA) passa DIRETO, sem intercept —
   senao o SW cacheava as chamadas do banco e o app abria zerado / "sem conexao".
   PS1 (b220): o `data.js` SAIU do SHELL — o conteúdo agora vem do RTDB (nó `conteudo`,
   atrás do login) via `carregarConteudo()`, e passa por aqui DIRETO junto com o resto do
   Firebase dinâmico. Nunca reintroduzir `data.js` aqui.
   - navegacao (HTML): network-first (offline cai no cache).
   - demais GET elegiveis: stale-while-revalidate.
   Atualizacao (b267, D1/PWA-03): skipWaiting no install (hotfix chega automatico); o index.html
   recarrega UMA vez no controllerchange, mas ADIA enquanto houver sessao de estudo aberta
   (sessaoEstudoAberta). Sem banner e sem canal de mensagem: o SW novo ja assume sozinho. */

/* ── Fase 4: FCM em background (SW ÚNICO, sem guerra de escopo) ──
   Importamos SÓ app+messaging (NUNCA database) — a regra de ouro continua valendo:
   este SW não toca o RTDB dinâmico. onBackgroundMessage usa o evento 'push', não
   intercepta o fetch handler abaixo. Se o gstatic estiver fora do ar no start do SW,
   o try/catch evita que a falha derrube o resto (cache/offline seguem funcionando). */
try {
  importScripts('https://www.gstatic.com/firebasejs/9.23.0/firebase-app-compat.js');
  importScripts('https://www.gstatic.com/firebasejs/9.23.0/firebase-messaging-compat.js');
  firebase.initializeApp({
    apiKey: 'AIzaSyCnwg94KLWwyFB2-bzJOqRotsaSICdFtoM',
    authDomain: 'ctsp-estudos.firebaseapp.com',
    projectId: 'ctsp-estudos',
    messagingSenderId: '267159679171',
    appId: '1:267159679171:web:1ffb1853f07aff3ae2b276'
  });
  // DATA-ONLY (bloco 50): o remetente manda tudo em `data` e SEM `notification`, então o FCM
  // não exibe nada sozinho — este handler é a ÚNICA exibição. Fim da notificação duplicada.
  firebase.messaging().onBackgroundMessage((payload) => {
    const d = (payload && payload.data) || {};
    self.registration.showNotification(d.title || 'Prontidão', {
      body: d.body || '',
      icon: d.icon || 'assets/icon-192.png',
      badge: 'assets/icon-192.png',
      data: { link: d.link || '/ctsp-estudos/' }
    });
  });
} catch (_) {}

// Clique na notificação: foca uma aba já aberta do app ou abre o link (data-only precisa disto,
// que antes vinha de graça pelo fcmOptions.link do payload notification).
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const link = (e.notification.data && e.notification.data.link) || '/ctsp-estudos/';
  e.waitUntil((async () => {
    const cl = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of cl) { if (c.url.indexOf('/ctsp-estudos') !== -1 && 'focus' in c) return c.focus(); }
    if (clients.openWindow) return clients.openWindow(link);
  })());
});

const CACHE = 'ctsp-cache-v51';
const SAME = [
  './', 'index.html', 'manifest.webmanifest',
  'desafio/',   // b316: link de desafio abre offline em quem ja tem o app
  'assets/icon-192.png', 'assets/icon-512.png', 'assets/apple-touch-icon.png',
  'assets/cesar-coin.png', 'assets/qrcode.js',
  'assets/loading-poster.jpg',   // PWA-07: loading.mp4 NAO entra (video pede Range, que o SW nao serve; 738 KB baixados a toa por CACHE). apresentacao.mp4 fora de proposito.
  'assets/mascote/folha_v7.png', 'assets/mascote/escada.png',
  'assets/fonts/barlow-condensed-500.woff2', 'assets/fonts/barlow-condensed-600.woff2', 'assets/fonts/barlow-condensed-700.woff2'
];
const CROSS = [
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-auth-compat.js',
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-database-compat.js',
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-messaging-compat.js'
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // PWA-09: cache:'reload' ignora o cache HTTP (GitHub Pages serve max-age=600): o SW novo nao pre-cacheia index velho.
    await Promise.allSettled(SAME.map((u) => cache.add(new Request(u, { cache: 'reload' }))));
    // PWA-04: mode:'cors' (gstatic manda access-control-allow-origin:*) guarda a resposta com tamanho real;
    // a opaca contava ~7 MB de cota cada. O <script> sem crossorigin continua casando no cache.match (ignora o modo).
    await Promise.allSettled(CROSS.map(async (u) => {
      try { const r = await fetch(u, { mode: 'cors' }); if (r.ok) await cache.put(u, r); } catch (_) {}
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    // b323 G4: a origem e dividida com o app de Conferencia; apaga so as versoes antigas DESTE app.
    await Promise.all(keys.filter((k) => k.startsWith('ctsp-cache-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

function cachePut(req, res) {
  if (res && res.status === 200) {   // PWA-04: sem opaca (status 0)
    caches.open(CACHE).then((c) => c.put(req, res)).catch(() => {});
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (_) { return; }

  const sameOrigin = url.origin === self.location.origin;
  const sdkEstatico = url.hostname === 'www.gstatic.com' && url.pathname.indexOf('/firebasejs/') !== -1;
  // Firebase dinamico / terceiros: NAO intercepta, vai direto ao servidor.
  if (!sameOrigin && !sdkEstatico) return;

  if (req.mode === 'navigate') {
    // Navegacao com query (?mode=...&oobCode=... da acao do e-mail, utm etc.) nunca e guardada com a query:
    // o oobCode e segredo de uma acao de conta e nao pode ficar no Cache Storage. Chave = so origem + caminho.
    const chave = url.search ? new Request(url.origin + url.pathname) : req;
    e.respondWith(
      // PWA-09: revalida, nao serve index do cache HTTP. Motor/WebView que rejeite Request(navigate)+init cai em fetch(req)
      // puro (rede) antes do fallback de cache; sem isso o index ficaria preso no cache para sempre.
      fetch(req, { cache: 'no-cache' }).catch(() => fetch(req)).then((res) => { cachePut(chave, res.clone()); return res; })
        .catch(() => caches.match(chave, { ignoreSearch: true }).then((r) => r || caches.match('index.html')))
    );
    return;
  }

  // SDK do Firebase: versao fixada na URL (9.23.0), imutavel. Cache primeiro; no miss busca com cors (PWA-04)
  // e nunca revalida em segundo plano (o fetch(req) do <script> sem crossorigin voltaria opaco).
  if (sdkEstatico) {
    e.respondWith(caches.match(req).then((cached) =>
      cached || fetch(req.url, { mode: 'cors' }).then((res) => { cachePut(req, res.clone()); return res; })));
    return;
  }

  // Match EXATO (com querystring) pra qualquer URL same-origin QUE TENHA querystring —
  // generaliza a regra que antes só cobria 'data.js?v=': ignoreSearch geral deixava o SW
  // servir uma versao antiga cacheada mesmo depois de um bump de cache-buster (?v=...) sem
  // bump de CACHE. Sem querystring, ignoreSearch:true (comportamento normal).
  // Video: iPhone pede com Range; respondWith de cache/rede sem 206 quebra a reproducao.
  if (req.headers.has('range')) return; // b252: video do estribo (assets/landing) saiu; loading.mp4 (rede direto, fora do SHELL desde o b267) cai aqui

  const temQuery = url.search !== '';
  e.respondWith(
    caches.match(req, { ignoreSearch: !temQuery }).then((cached) => {
      const net = fetch(req).then((res) => { cachePut(req, res.clone()); return res; }).catch(() => cached);
      return cached || net;
    })
  );
});
