const RELEASE="1.27.1";
const SCOPE=self.registration.scope;
const CACHE_PREFIX="rally-v2-"+encodeURIComponent(SCOPE)+"-";
const CACHE=CACHE_PREFIX+"788ac848ccfc";
const INDEX=new URL("index.html",SCOPE).href;
const VERSION=new URL("version.json",SCOPE);
const FILES=["assets/cloud-client-6f5d13db71.js","assets/cloud-31a49eacaf.js","assets/cloud-ui-6a2afba76a.js","assets/rally-guard-05c67ddbee.js","assets/rally-vision-0a37528ec8.js","assets/feature-requests-e819bc3116.js","assets/highlights-62fece7de0.js","assets/index-08a0d60a01.js","assets/index-fa5087a8ec.css","icon-192.png","icon-512.png","icon-maskable.png","index.html","manifest.webmanifest","version.json"];
self.addEventListener("install",event=>{
  event.waitUntil((async()=>{
    const cache=await caches.open(CACHE);
    // A partial deployment or stale HTTP response must never replace a
    // working offline copy. addAll is atomic and reload bypasses HTTP cache.
    await cache.addAll(FILES.map(file=>new Request(new URL(file,SCOPE),{cache:"reload",credentials:"same-origin"})));
    const index=await cache.match(INDEX);
    if(!index||!(await index.text()).includes('name="rally-version" content="'+RELEASE+'"')){
      await caches.delete(CACHE);
      throw new Error("Rally shell version does not match the service worker");
    }
    await self.skipWaiting();
  })());
});
self.addEventListener("activate",event=>{
  event.waitUntil((async()=>{
    const keys=await caches.keys();
    // Older workers used unscoped caches; leave those alone, since another
    // Rally installation on the same origin may still need them.
    await Promise.all(keys.filter(key=>key.startsWith(CACHE_PREFIX)&&key!==CACHE).map(key=>caches.delete(key)));
    await self.clients.claim();
  })());
});
async function fresh(request){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),4500);
  try{return await fetch(request,{cache:"no-store",signal:controller.signal});}
  finally{clearTimeout(timer);}
}
self.addEventListener("fetch",event=>{
  const request=event.request,url=new URL(request.url);
  if(request.method!=="GET"||url.origin!==self.location.origin||!url.href.startsWith(SCOPE))return;
  if(url.pathname===VERSION.pathname){
    // An update check must not read an old cached version.
    event.respondWith(fresh(request));
    return;
  }
  if(request.mode==="navigate"){
    event.respondWith((async()=>{
      // Give online launches a chance to load a newly published shell without
      // waiting for service-worker activation. Reject host error/placeholder HTML.
      try{
        const response=await fresh(INDEX);
        if(response.ok&&(await response.clone().text()).includes('name="rally-version" content="'))return response;
      }catch{}
      const cached=await (await caches.open(CACHE)).match(INDEX);
      return cached||fetch(request);
    })());
    return;
  }
  event.respondWith((async()=>{
    const cache=await caches.open(CACHE);
    return await cache.match(request)||fetch(request);
  })());
});
