const CACHE="canada-trip-v2";
self.addEventListener("install",e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(["./","./index.html","./manifest.webmanifest","./icon.svg"])).then(()=>self.skipWaiting()))});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener("fetch",e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=="GET"||u.origin!==location.origin) return; // Sheet 等跨來源直接走網路
  e.respondWith(fetch(e.request).then(r=>{const c=r.clone();caches.open(CACHE).then(cache=>cache.put(e.request,c));return r;}).catch(()=>caches.match(e.request).then(m=>m||caches.match("./index.html"))));
});

self.addEventListener("push",e=>{
  let d={title:"加拿大行程已更新",body:"行程有異動，點開看最新版",tag:"canada-trip-update",url:"https://guitar0317.github.io/canada-trip-2027/"};
  try{Object.assign(d,e.data.json());}catch(_){}
  e.waitUntil(clients.matchAll({type:"window",includeUncontrolled:true}).then(cs=>{
    if(cs.some(c=>c.visibilityState==="visible"&&c.focused)) return; // 前景開著只靠頁面橫幅
    return self.registration.showNotification(d.title,{body:d.body,tag:d.tag,icon:"icon.svg",data:{url:d.url}});
  }));
});
self.addEventListener("notificationclick",e=>{
  e.notification.close();
  const url=(e.notification.data&&e.notification.data.url)||"https://guitar0317.github.io/canada-trip-2027/";
  e.waitUntil(clients.matchAll({type:"window",includeUncontrolled:true}).then(cs=>{
    for(const c of cs){if(c.url.startsWith("https://guitar0317.github.io/canada-trip-2027")){return c.focus();}}
    return clients.openWindow(url);
  }));
});
