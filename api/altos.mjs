// marioquiros.com/altos: página privada con código de acceso y lista compartida.
// El contenido viene cifrado en _altos-app.mjs; la llave sale del código de acceso.
// La lista se guarda en Upstash Redis (variables que Vercel agrega al conectar el storage).
import { createDecipheriv, createHmac, scryptSync, timingSafeEqual } from "node:crypto";
import bundle from "./_altos-app.mjs";

const B = "/altos", DAY = 864e5;
const COL = ["items", "plan", "places", "pack", "settings"];
const env = process.env;
const envEnd = s => env[s] || env[Object.keys(env).find(k => k.endsWith(s))];
const norm = s => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const kv = () => [envEnd("KV_REST_API_URL") || envEnd("REDIS_REST_URL"), envEnd("KV_REST_API_TOKEN") || envEnd("REDIS_REST_TOKEN")];
const mac = s => createHmac("sha256", "altos" + kv()[1]).update(s).digest("hex");
// Cambia solo si cambia el código de acceso; mientras siga igual, las sesiones valen.
const version = "5c7a40e5e422d52f";
const same = (a, b) => timingSafeEqual(Buffer.from(mac("c" + a)), Buffer.from(mac("c" + b)));

// Abre el contenido con una llave; devuelve null si la llave no es.
function decrypt(key) {
  const b = Buffer.from(bundle, "base64");
  try {
    const d = createDecipheriv("aes-256-gcm", key, b.subarray(12, 24));
    d.setAuthTag(b.subarray(24, 40));
    return JSON.parse(Buffer.concat([d.update(b.subarray(40)), d.final()]).toString("utf8"));
  } catch { return null; }
}
const keyFrom = code => scryptSync(norm(code), Buffer.from(bundle, "base64").subarray(0, 12), 32, { N: 2 ** 18, r: 8, p: 1, maxmem: 2 ** 29 });
// Tras el primer código correcto, la llave queda en la base para las visitas con sesión.
let app;
async function open() {
  if (app) return app;
  const [k] = await redis(["GET", "altos:key:" + version]);
  if (!k || !(app = decrypt(Buffer.from(k, "hex")))) throw new Error("falta llave");
  return app;
}
async function redis(...cmds) {
  const [url, tok] = kv();
  const r = await fetch(url + "/multi-exec", { method: "POST", headers: { authorization: "Bearer " + tok }, body: JSON.stringify(cmds), signal: AbortSignal.timeout(8000) });
  const j = await r.json();
  if (!r.ok || !Array.isArray(j) || j.some(x => x.error)) throw new Error("redis " + r.status);
  return j.map(x => x.result);
}
// Una sola vez: agrega los lugares de la guía y pone al día las notas que nadie editó.
let moved;
async function migrate() {
  if (moved) return;
  const [done, rev] = await redis(["GET", "altos:m2"], ["GET", "altos:rev"]);
  if (!done && rev) {
    const { seed, mig } = await open(), cmds = [];
    const old = await redis(...mig.map(([k]) => ["HGET", "altos:docs", k]));
    mig.forEach(([k, when, set], i) => {
      const v = old[i] && JSON.parse(old[i]);
      if (!v || Object.entries(when).some(([a, b]) => v[a] !== b)) return;
      for (const [a, b] of Object.entries(set)) if (b === null) delete v[a]; else v[a] = b;
      cmds.push(["HSET", "altos:docs", k, JSON.stringify(v)]);
    });
    for (const [id, v] of Object.entries(seed.places)) cmds.push(["HSETNX", "altos:docs", "places/" + id, JSON.stringify(v)]);
    await redis(...cmds, ["SET", "altos:m2", "1"], ["INCR", "altos:rev"]);
  }
  moved = !!rev;
}
async function state() {
  let [rev, h] = await redis(["GET", "altos:rev"], ["HGETALL", "altos:docs"]);
  if (!rev) {
    const a = [], { seed } = await open();
    for (const c of COL) for (const [id, v] of Object.entries(seed[c] || {})) a.push(c + "/" + id, JSON.stringify(v));
    const [first] = await redis(["SET", "altos:seed", "1", "NX"]);
    if (first) await redis(["HSET", "altos:docs", ...a], ["INCR", "altos:rev"]);
    [rev, h] = await redis(["GET", "altos:rev"], ["HGETALL", "altos:docs"]);
  }
  const data = Object.fromEntries(COL.map(c => [c, {}]));
  for (let i = 0; i < h.length; i += 2) { const [c, id] = h[i].split("/"); if (data[c]) data[c][id] = JSON.parse(h[i + 1]); }
  return { rev: Number(rev), data };
}

const H = { "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY" };
const out = (b, s = 200, h = {}) => new Response(b, { status: s, headers: { ...H, ...h } });
const page = (b, s = 200, h = {}) => out(b, s, { "content-type": "text/html; charset=utf-8", ...h });
const json = (o, s = 200, h = {}) => out(JSON.stringify(o), s, { "content-type": "application/json", ...h });
// Si cambia el código, todos vuelven a entrar.
const token = exp => exp + "." + mac(exp + version);
function inside(req) {
  const m = (req.headers.get("cookie") || "").match(/(?:^|;\s*)altos=(\d+)\.([0-9a-f]{64})/);
  return !!m && +m[1] > Date.now() && same(m[1] + "." + m[2], token(+m[1]));
}
const okDoc = v => v && typeof v === "object" && !Array.isArray(v) && JSON.stringify(v).length < 3000 && Object.values(v).every(x => ["string", "number", "boolean"].includes(typeof x));

async function handle(req) {
  const u = new URL(req.url, "https://x"), route = u.searchParams.get("r") || u.pathname.replace(/\/+$/, "").split("/altos/")[1] || "";
  if (route === "sw.js") return out(SW, 200, { "content-type": "text/javascript", "service-worker-allowed": B });
  if (!kv()[0] || !kv()[1])
    return page("<meta charset=utf-8><title>Página privada</title><p>Esta página todavía se está configurando.", 503);
  if (route === "entrar" && req.method === "POST") {
    const k = "altos:try:" + Math.floor(Date.now() / 6e4), [n] = await redis(["INCR", k], ["EXPIRE", k, "120"]);
    if (n > 20) return json({ e: "Demasiados intentos. Espera 1 minuto." }, 429);
    const { code } = (await req.json().catch(() => null)) || {};
    const key = norm(code).length === 8 && keyFrom(code), got = key && decrypt(key);
    if (!got) return json({ e: "Ese código no es. Revísalo y prueba otra vez." }, 401);
    app = got;
    await redis(["SET", "altos:key:" + version, key.toString("hex")]);
    return json({ ok: 1 }, 200, { "set-cookie": `altos=${token(Date.now() + 45 * DAY)}; Path=${B}; Max-Age=${45 * 86400}; HttpOnly; Secure; SameSite=Lax` });
  }
  if (route === "api") {
    if (!inside(req)) return json({ e: "sesion" }, 401);
    if (req.method === "POST") {
      if (!(req.headers.get("content-type") || "").includes("application/json")) return json({ e: "tipo" }, 415);
      const { ops } = (await req.json().catch(() => null)) || {};
      if (!Array.isArray(ops) || !ops.length || ops.length > 200 || ops.some(o => !COL.includes(o?.c) || !/^(?!__)[\w-]{1,40}$/.test(o?.id) || !(o.v === null || okDoc(o.v)))) return json({ e: "dato" }, 400);
      await state();
      await redis(...ops.map(o => o.v === null ? ["HDEL", "altos:docs", o.c + "/" + o.id] : ["HSET", "altos:docs", o.c + "/" + o.id, JSON.stringify(o.v)]), ["INCR", "altos:rev"]);
      return json(await state());
    }
    await migrate();
    const [rev] = await redis(["GET", "altos:rev"]);
    return rev && u.searchParams.get("rev") === String(rev) ? out(null, 204) : json(await state());
  }
  if (route) return out("No encontrado", 404);
  return inside(req) ? page((await open()).html, 200, { "x-altos": "app" }) : page(LOGIN);
}
const run = req => handle(req).catch(e => { console.error("altos", e?.message); return page("<meta charset=utf-8><title>Página privada</title><p>Ahora mismo no carga. Prueba en un minuto.", 503); });
export const GET = run, POST = run;

const SW = `const C='altos-1';self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{const r=e.request,u=new URL(r.url);if(r.method!=='GET'||r.mode!=='navigate'||u.pathname.replace(/\\/+$/,'')!=='/altos')return;
e.respondWith((async()=>{const c=await caches.open(C),old=await c.match('/altos');const net=fetch(r).then(async x=>{if(x.ok&&x.headers.get('x-altos'))await c.put('/altos',x.clone());else if(x.ok)await c.delete('/altos');return x});
if(!old)return net;return Promise.race([net.catch(()=>old),new Promise(k=>setTimeout(()=>k(old),5000))]).then(x=>(x.status>=500?old:x).clone())})())});`;

const LOGIN = `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="theme-color" content="#FF9F1C"><title>Página privada</title>
<link href="https://fonts.googleapis.com/css2?family=Figtree:wght@500;600;700&family=Gabarito:wght@700&display=swap" rel="stylesheet">
<style>*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:flex;flex-direction:column;background:#FFF3E0;color:#0D3B41;font:500 17px/1.5 Figtree,system-ui,sans-serif}
.t{flex:1;min-height:240px;background:#FF9F1C;position:relative;overflow:hidden}svg{position:absolute;inset:0;width:100%;height:100%}form{width:100%;max-width:460px;margin:0 auto;padding:30px 22px 44px}h1{font:700 36px/1.05 Gabarito,system-ui,sans-serif;margin:0 0 22px}
label{font-weight:700}input{display:block;width:100%;min-height:60px;margin:8px 0 14px;padding:0 18px;border:2px solid #145C63;border-radius:16px;background:#fff;color:#0D3B41;font:700 24px Figtree,sans-serif;letter-spacing:.08em;text-transform:uppercase}
input:focus{outline:4px solid #2EC4B6;outline-offset:1px}button{width:100%;min-height:58px;border:0;border-radius:16px;background:#FF6B35;color:#08343A;font:700 18px Figtree,sans-serif}p{margin:14px 0 0;font-weight:600;min-height:26px}</style></head><body>
<div class="t"><svg viewBox="0 0 400 260" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><path fill="#FF9F1C" d="M0 0h400v260H0z"/><circle cx="300" cy="82" r="38" fill="#FFF3E0"/><path d="M0 150c60-70 110-60 170-20s110-50 230 10v120H0z" fill="#FF6B35"/><path d="M0 190c70-50 130-40 200-14s130-30 200-6v90H0z" fill="#2EC4B6"/><path d="M0 222c60-26 110-30 160-16h50c60-20 120-16 190 0v54H0z" fill="#145C63"/><path d="M162 206h46c-2 18 2 36 6 54h-58c5-18 8-36 6-54z" fill="#fff"/></svg></div>
<form><h1>Escribe el código para entrar</h1><label for="c">Código de acceso</label><input id="c" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" required maxlength="20" autofocus><button>Entrar</button><p role="alert"></p></form>
<script>document.querySelector('form').onsubmit=async e=>{e.preventDefault();const p=document.querySelector('p'),b=document.querySelector('button');b.disabled=true;p.textContent='Entrando';try{const r=await fetch('/altos/entrar',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:c.value})});if(r.ok)return location.reload();p.textContent=(await r.json()).e}catch{p.textContent='Sin conexión. Prueba otra vez.'}b.disabled=false}</script></body></html>`;
