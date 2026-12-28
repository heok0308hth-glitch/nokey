// 하는 일은 두 가지뿐이다: 다른 앱에서 공유한 답을 받아 두기, 알림을 누르면 그 방 열기.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "POST" || u.origin !== location.origin || u.pathname !== "/share") return;
  e.respondWith((async () => {
    const f = await e.request.formData(), text = [f.get("text"), f.get("url")].filter((x, i, a) => x && a.indexOf(x) === i).join("\n").slice(0, 12000);
    const c = await caches.open("nk-share"); await c.put("/shared", new Response(text)); return Response.redirect("/share", 303);
  })());
});
self.addEventListener("notificationclick", (e) => { e.notification.close(); e.waitUntil((async () => { const all = await self.clients.matchAll({ type: "window" }), to = e.notification.data || "/", hit = all.find((c) => new URL(c.url).pathname === to) || all[0]; if (hit) { await hit.focus(); if (new URL(hit.url).pathname !== to) await hit.navigate(to); } else await self.clients.openWindow(to); })()); });
