// AGIOPAY — service worker: faz o app ABRIR sem internet.
//
// - Páginas (index.html): tenta a rede primeiro (assim você sempre recebe a
//   versão nova depois de um deploy); sem internet, usa a última cópia salva.
// - Arquivos do app (/assets/*, ícones, fontes): usa a cópia salva e só baixa
//   se ainda não tiver. Os nomes mudam a cada deploy, então nunca fica velho.
// - Dados (Supabase) e as rotas /api: NUNCA passam por cache aqui. Os dados
//   offline ficam guardados pelo próprio app, não pelo service worker.

const CACHE = "agiopay-v3"; // v3: ícones novos (a marca mudou). Mudar este número faz o celular baixar os arquivos de novo.
const SHELL = ["/", "/index.html", "/manifest.json", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/favicon-64.png", "/icons/favicon.svg"];
const MAX_ASSETS = 60;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function limitarCache() {
  const c = await caches.open(CACHE);
  const keys = await c.keys();
  const assets = keys.filter((r) => new URL(r.url).pathname.startsWith("/assets/"));
  for (let i = 0; i < assets.length - MAX_ASSETS; i++) await c.delete(assets[i]);
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // dados e API: direto pra rede, sem cache
  if (url.pathname.startsWith("/api/") || url.hostname.endsWith(".supabase.co")) return;

  // navegação (abrir o app, /admin, recarregar): rede primeiro, cópia se offline
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copia = res.clone();
            caches.open(CACHE).then((c) => c.put("/index.html", copia));
          }
          return res;
        })
        .catch(() => caches.match("/index.html").then((r) => r || caches.match("/")))
    );
    return;
  }

  const mesmoSite = url.origin === self.location.origin;
  const fonte = url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com";
  if (!mesmoSite && !fonte) return;

  // arquivos do app e fontes: cópia salva primeiro, rede se não tiver
  event.respondWith(
    caches.match(req).then((salvo) => {
      if (salvo) return salvo;
      return fetch(req).then((res) => {
        if (res.ok || res.type === "opaque") {
          const copia = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copia)).then(limitarCache);
        }
        return res;
      });
    })
  );
});

// ---- avisos (push): o servidor manda "cobranças de hoje / atrasadas" e aqui vira notificação ----
// O aviso nunca traz nome de cliente (aparece na tela bloqueada).
self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { body: event.data ? event.data.text() : "" }; }
  event.waitUntil(
    self.registration.showNotification(d.title || "AGIOPAY", {
      body: d.body || "",
      icon: "/icons/icon-192.png",
      tag: d.tag || "agiopay",
      data: { url: d.url || "/" },
    })
  );
});

// tocar no aviso: volta para o app que já está aberto, ou abre ele
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const alvo = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((lista) => {
      for (const c of lista) {
        if (new URL(c.url).origin === self.location.origin && "focus" in c) return c.focus();
      }
      return self.clients.openWindow(alvo);
    })
  );
});
