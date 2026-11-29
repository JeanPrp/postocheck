/* PostoCheck web — mapa de postos com dados da ANP + comunidade (Supabase). */
(function () {
"use strict";

const CFG = window.POSTOCHECK || {};
const DATA = (CFG.dataUrl || "./data").replace(/\/$/, "");
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ic = (id) => `<svg class="i"><use href="#${id}"/></svg>`;
const brl = (v) => v.toFixed(2).replace(".", ",");
const one = (v) => (v == null ? "–" : v.toFixed(1).replace(".", ","));
const store = {
  get(k, d) { try { const v = localStorage.getItem("pc:" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("pc:" + k, JSON.stringify(v)); } catch {} },
};

/* ---------------- Bandeiras e combustíveis ---------------- */
const BRANDS = {
  Petrobras: { c: "#00843D", t: "BR" }, Ipiranga: { c: "#0052A5", t: "I" }, Shell: { c: "#E8A300", t: "S" },
  Ale: { c: "#0072BB", t: "A" }, "Bandeira branca": { c: "#7A828D", t: "" },
};
function brandOf(b) { return BRANDS[b] || (b ? { c: "#5B6573", t: b[0].toUpperCase() } : BRANDS["Bandeira branca"]); }
function logo(b, size) { const x = brandOf(b); return `<span class="logo ${size || ""}" style="background:${x.c}" aria-hidden="true">${x.t || ic("i-pump")}</span>`; }
const FUELS = { gas: "Gasolina", eta: "Etanol", gasad: "Gasolina aditivada", s10: "Diesel S10", s500: "Diesel S500", gnv: "GNV" };
const CAR = [["gas", "Gasolina"], ["eta", "Etanol"], ["s10", "Diesel"], ["gnv", "GNV"], ["gasad", "Aditivada"]];
const TRUCK = [["s10", "Diesel S10"], ["s500", "Diesel S500"], ["gas", "Gasolina"]];

/* ---------------- Estado ---------------- */
const S = {
  veh: store.get("veh", "car"), fuel: store.get("fuel", "gas"), sort: "value", rank: "best",
  tank: store.get("tank", { car: 50, truck: 600 }),
  me: null, sel: null, exp: false, open: null,
  favs: store.get("favs", {}), unlocked: store.get("unlocked", {}),
  all: new Map(), coms: {}, view: [],
};

/* ---------------- Nota ---------------- */
const W = { q: .30, f: .20, b: .15, u: .20, r: .15 };
function score(s) {
  const com = S.coms[s.id];
  const c = Object.assign({}, s.comp || {});
  let ev = s.ev || 0;
  if (com && com.rating_n >= 3 && com.rating_avg != null) { c.u = Number(com.rating_avg) * 2; ev += Math.min(com.rating_n, 10); }
  if (com && com.problems_90d > 0) c.r = Math.max(0, 10 - 2 * com.problems_90d);
  else if (Object.keys(c).length) c.r = 10;
  const ks = Object.keys(c);
  if (!ks.length) return null;
  const tot = ks.reduce((a, k) => a + W[k], 0);
  const raw = ks.reduce((a, k) => a + c[k] * W[k], 0) / tot;
  let n = 7 + (raw - 7) * (ev / (ev + 2));
  if (s.int) n = Math.min(n, 4.9);
  return Math.round(n * 10) / 10;
}
const low = (n) => n != null && n < 5.5;
const word = (n) => (n == null ? "Sem dados" : n >= 7.5 ? "Confiável" : n >= 5.5 ? "Regular" : "Atenção");

function priceOf(s, fuel) {
  const com = S.coms[s.id], cp = com && com.prices && com.prices[fuel];
  if (cp && (!s.pd || cp.d.slice(0, 10) > s.pd)) return { v: Number(cp.v), src: "motorista", d: cp.d };
  if (s.p && s.p[fuel] != null) return { v: s.p[fuel], src: "ANP", d: s.pd };
  return null;
}
function hav(a, b) {
  const R = 6371, r = Math.PI / 180, dLa = (b.lat - a.lat) * r, dLo = (b.lng - a.lng) * r;
  const x = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
/* Distância: a partir de você quando o mapa está perto de você; senão, do centro do mapa (e não mostra). */
function refPoint() {
  const c = map ? { lat: map.getCenter().lat, lng: map.getCenter().lng } : null;
  if (S.me && (!c || hav(S.me, c) < 40)) return { p: S.me, mine: true };
  return { p: c, mine: false };
}
function enrich(s) {
  const r = refPoint();
  const pr = priceOf(s, S.fuel);
  const km = r.p ? hav(r.p, s) : null;
  return Object.assign({}, s, { km, kmShow: r.mine ? km : null, nota: score(s), pr, price: pr ? pr.v : null });
}
const kmTxt = (k) => (k == null ? "" : k < 0.1 ? "aqui perto" : k < 1 ? Math.round(k * 1000 / 50) * 50 + " m" : one(k) + " km");
function when(iso) {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? iso + "T12:00" : iso), days = Math.floor((Date.now() - d) / 864e5);
  if (days <= 0) return "hoje"; if (days === 1) return "ontem"; if (days < 30) return `há ${days} dias`;
  return d.toLocaleDateString("pt-BR");
}
function toast(t) { const e = $("#toast"); e.textContent = t; e.classList.add("on"); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove("on"), 2800); }

/* ---------------- Dados da ANP (arquivos por quadrado de 1°) ---------------- */
let INDEX = null;
const TILES = new Map();
async function loadIndex() {
  if (!INDEX) INDEX = fetch(DATA + "/index.json").then((r) => { if (!r.ok) throw 0; return r.json(); }).catch((e) => { INDEX = null; throw e; });
  return INDEX;
}
function loadTile(f) {
  if (!TILES.has(f)) {
    TILES.set(f, fetch(DATA + "/t/" + f).then((r) => r.json()).then((arr) => { for (const s of arr) S.all.set(s.id, s); return arr; })
      .catch(() => { TILES.delete(f); return []; }));
  }
  return TILES.get(f);
}
async function loadArea() {
  if (!map) return;
  const z = map.getZoom();
  if (z < 9) { msg("Aproxime o mapa para ver os postos"); refresh(); return; }
  let idx;
  try { idx = await loadIndex(); } catch { msg("Sem conexão com os dados. Tente de novo."); return; }
  const b = map.getBounds(), have = new Set(idx.tiles.map((t) => t.f)), want = [];
  for (let la = Math.floor(b.getSouth()); la <= Math.floor(b.getNorth()); la++)
    for (let ln = Math.floor(b.getWest()); ln <= Math.floor(b.getEast()); ln++) {
      const f = `${la}_${ln}.json`; if (have.has(f)) want.push(f);
    }
  const missing = want.filter((f) => !TILES.has(f));
  if (missing.length) msg('<span class="spin"></span>Carregando postos…');
  await Promise.all(want.slice(0, 16).map(loadTile));
  msg(null);
  refresh();
  fetchComs(S.view.slice(0, 300).map((s) => s.id));
}
function msg(h) { const e = $("#mapMsg"); if (!h) { e.hidden = true; return; } e.innerHTML = h; e.hidden = false; }

/* ---------------- Comunidade (Supabase) ---------------- */
const sb = CFG.supabaseUrl && CFG.supabaseKey && window.supabase ? window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey) : null;
const asked = new Set();
let comT = null, comQ = new Set();
function fetchComs(ids) {
  if (!sb) return;
  ids.forEach((id) => { if (!asked.has(id)) { asked.add(id); comQ.add(id); } });
  clearTimeout(comT);
  comT = setTimeout(async () => {
    const q = [...comQ].slice(0, 300); comQ = new Set([...comQ].slice(300));
    if (!q.length) return;
    const { data, error } = await sb.rpc("station_summaries", { ids: q });
    if (error || !data) return;
    data.forEach((r) => (S.coms[r.station_id] = r));
    if (data.length) { refresh(); if (S.open) openSheet(S.open, true); }
  }, 300);
}
async function ensureUser() {
  if (!sb) throw new Error("As avaliações ainda não estão ativadas neste site.");
  const { data } = await sb.auth.getSession();
  if (data.session) return data.session.user;
  const r = await sb.auth.signInAnonymously();
  if (r.error) throw new Error("Não foi possível conectar. Tente de novo.");
  return r.data.user;
}
function nice(e) {
  const m = (e && e.message) || "";
  if (/Limite|permitido/.test(m)) return m;
  if (/ativadas/.test(m)) return m;
  return "Não deu para enviar agora. Verifique a internet e tente de novo.";
}
async function refreshOne(id) { asked.delete(id); fetchComs([id]); }

/* ---------------- Mapa ---------------- */
let map = null, meMk = null;
const PINS = new Map();
function initMap(center, zoom) {
  if (!window.maplibregl) { $("#map").innerHTML = '<div class="no-map">O mapa precisa de internet para carregar.</div>'; return; }
  map = new maplibregl.Map({
    container: "map", style: "https://tiles.openfreemap.org/styles/liberty",
    center: [center.lng, center.lat], zoom, dragRotate: false, pitchWithRotate: false,
    attributionControl: { compact: true }, maxBounds: [[-80, -40], [-28, 10]],
  });
  map.touchZoomRotate.disableRotation();
  map.on("load", () => { loadArea(); });
  map.on("moveend", () => { clearTimeout(map._t); map._t = setTimeout(loadArea, 150); });
  map.on("click", (e) => { if (!e.originalEvent.target.closest(".mk") && S.sel) { S.sel = null; renderHome(); } });
  map.on("error", (e) => { if (e && e.error && /style/i.test(String(e.error.message))) msg("Não foi possível carregar o mapa."); });
  $("#zIn").onclick = () => map.zoomIn();
  $("#zOut").onclick = () => map.zoomOut();
}
function setMe(p) {
  S.me = p;
  if (!map) return;
  if (!meMk) { const el = document.createElement("div"); el.className = "me"; meMk = new maplibregl.Marker({ element: el }).setLngLat([p.lng, p.lat]).addTo(map); }
  else meMk.setLngLat([p.lng, p.lat]);
}
function locate(fly = true) {
  if (!navigator.geolocation) { toast("Seu navegador não informa a localização."); return; }
  $("#locBtn").classList.add("busy");
  navigator.geolocation.getCurrentPosition((pos) => {
    $("#locBtn").classList.remove("busy");
    const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    setMe(p); store.set("lastPos", p);
    if (fly && map) map.flyTo({ center: [p.lng, p.lat], zoom: 13.5, speed: 1.6 });
  }, () => {
    $("#locBtn").classList.remove("busy");
    toast("Não consegui sua localização. Busque a cidade no campo de cima.");
  }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 120000 });
}

/* Balões: os mais importantes ficam completos; os que encavalariam viram só a bolinha. */
function drawPins() {
  if (!map) return;
  const z = map.getZoom();
  const list = z < 9 ? [] : [...S.view];
  const pri = (s) => (s.id === S.sel ? 1e7 : 0) + (best && s.id === best.id ? 1e6 : 0) + (s.price != null ? 1e4 : 0) + (s.nota || 0) * 100 - (s.km || 0);
  list.sort((a, b) => pri(b) - pri(a));
  const boxes = [], keep = new Map();
  { // não deixa balão embaixo dos botões de zoom nem cortado na borda
    const ms = $("#mapSide").getBoundingClientRect(), mm = $("#main").getBoundingClientRect();
    boxes.push({ x: ms.left - mm.left - 6, y: ms.top - mm.top - 6, w: ms.width + 12, h: ms.height + 12 });
  }
  const W = $("#main").clientWidth;
  const hit = (r) => boxes.some((o) => r.x < o.x + o.w && r.x + r.w > o.x && r.y < o.y + o.h && r.y + r.h > o.y);
  let full = 0;
  const topLim = topGap(), botLim = $("#main").clientHeight - (S.exp ? 0 : peekH());
  for (const s of list) {
    if (keep.size >= 160) break;
    const p = map.project([s.lng, s.lat]);
    if (p.y > botLim + 30) continue;
    const fr = { x: p.x - 60, y: p.y - 52, w: 120, h: 46 };
    const temPreco = s.price != null || s.id === S.sel || (best && s.id === best.id);
    if (temPreco && full < 45 && z >= 11 && fr.x > 4 && fr.x + fr.w < W - 4 && fr.y > topLim && fr.y + fr.h < botLim && !hit(fr)) { boxes.push(fr); keep.set(s.id, "full"); full++; continue; }
    const mr = { x: p.x - 18, y: p.y - 44, w: 36, h: 40 };
    if (!hit(mr)) { boxes.push(mr); keep.set(s.id, "mini"); }
  }
  for (const [id, pin] of PINS) if (!keep.has(id)) { pin.m.remove(); PINS.delete(id); }
  for (const s of list) {
    const mode = keep.get(s.id); if (!mode) continue;
    const isBest = best && s.id === best.id, isSel = s.id === S.sel;
    const key = [mode, s.price, s.nota, isBest, isSel, (s.al || []).length].join("|");
    let pin = PINS.get(s.id);
    if (!pin) {
      const el = document.createElement("div"); el.className = "mk";
      el.addEventListener("click", (e) => { e.stopPropagation(); selectStation(s.id); });
      pin = { el, m: new maplibregl.Marker({ element: el, anchor: "bottom" }).setLngLat([s.lng, s.lat]).addTo(map), k: "" };
      PINS.set(s.id, pin);
    }
    if (pin.k !== key) {
      pin.k = key;
      const cls = ["wp", mode === "mini" ? "mini" : "", isBest ? "best" : "", isSel ? "sel" : "", low(s.nota) ? "low" : ""].join(" ");
      const label = s.price != null ? `R$ ${brl(s.price)}` : short(s.n);
      pin.el.innerHTML = `<button class="${cls}" aria-label="${esc(s.n)}, ${s.price != null ? "R$ " + brl(s.price) : "sem preço"}, nota ${one(s.nota)}">${logo(s.b)}<span class="tx"><span class="pr num">${esc(label)}</span><span class="rt num">${one(s.nota)}</span></span>${(s.al || []).length ? '<span class="warn">!</span>' : ""}</button>`;
    }
    pin.el.style.zIndex = isSel ? 30 : isBest ? 20 : mode === "full" ? 10 : 1;
  }
}
const short = (n) => String(n || "Posto").replace(/^(Auto\s+)?Posto\s+/i, "").split(" ").slice(0, 2).join(" ");

/* ---------------- Listas ---------------- */
let best = null;
function refresh() {
  if (!map) return;
  const b = map.getBounds();
  const arr = [];
  if (map.getZoom() >= 9) for (const s of S.all.values()) if (b.contains([s.lng, s.lat])) arr.push(enrich(s));
  S.view = arr;
  const good = arr.filter((s) => s.price != null && (s.nota || 0) >= 7.5 && !s.int);
  good.sort((a, b) => a.price - b.price || (a.km || 0) - (b.km || 0));
  best = good[0] || null;
  drawPins();
  renderHome();
  if ($("#v-rank").classList.contains("on")) renderRank();
}
function avgPrice() {
  const ps = S.view.filter((s) => s.price != null).map((s) => s.price);
  return ps.length >= 3 ? ps.reduce((a, b) => a + b, 0) / ps.length : null;
}
function card(s, o = {}) {
  const isB = best && s.id === best.id;
  const avg = avgPrice();
  const save = o.save && isB && avg && avg - s.price >= 0.03 ? `<span class="save">Economia de <b class="num">R$ ${brl((avg - s.price) * S.tank[S.veh])}</b> no tanque cheio</span>` : "";
  const tag = (s.al || []).length ? `<span class="pill warn">${ic("i-alert")}Alerta ANP</span>`
    : isB ? '<span class="pill best">Melhor opção</span>' : s.rod && S.veh === "truck" ? `<span class="pill road">${ic("i-road")}Rodovia</span>` : "";
  return `<button class="card ${o.rank ? "rank" : ""}" data-open="${s.id}">
    ${o.rank ? `<span class="rank-n num">${o.rank}</span>` : ""}${logo(s.b, "lg")}
    <span class="c-main"><span class="c-name">${esc(s.n)}</span>
      <span class="c-meta">${[kmTxt(s.kmShow), s.b].filter(Boolean).map(esc).join(" · ")}</span>
      <span class="c-row"><span class="rate ${low(s.nota) ? "low" : ""} num">${one(s.nota)}</span>${tag}</span></span>
    <span class="c-price">${s.price != null ? `<b class="num">${brl(s.price)}</b><small>R$/${S.fuel === "gnv" ? "m³" : "L"}</small>` : '<small>sem preço</small>'}</span>${save}
  </button>`;
}
function sorted() {
  const a = [...S.view];
  const k = S.sort;
  if (k === "price") a.sort((x, y) => (x.price ?? 99) - (y.price ?? 99));
  else if (k === "dist") a.sort((x, y) => (x.km ?? 0) - (y.km ?? 0));
  else if (k === "score") a.sort((x, y) => (y.nota ?? 0) - (x.nota ?? 0));
  else a.sort((x, y) => grp(x) - grp(y) || (x.price ?? 99) - (y.price ?? 99) || (x.km ?? 0) - (y.km ?? 0));
  return a;
  function grp(s) { return s.price == null ? 3 : (s.nota || 0) >= 7.5 && !s.int ? 0 : low(s.nota) ? 2 : 1; }
}
function renderHome() {
  const f = S.sel ? S.view.find((s) => s.id === S.sel) : best;
  $("#hsTitle").textContent = S.exp ? `${S.view.length} postos nesta área` : S.sel ? "Posto selecionado" : best ? "Melhor opção perto" : "Postos nesta área";
  $("#hsFeat").innerHTML = f ? card(f, { save: true })
    : `<div class="empty" style="padding:6px 4px 10px;text-align:left">${S.view.length ? "Toque em um posto no mapa para ver preço e nota." : map && map.getZoom() < 9 ? "Aproxime o mapa para ver os postos." : "Nenhum posto encontrado nesta área."}</div>`;
  if (S.exp) {
    const a = sorted().slice(0, 120);
    $("#list").innerHTML = a.length ? a.map((s) => card(s)).join("") : '<div class="empty">Nenhum posto nesta área.</div>';
    const n = S.view.filter((s) => s.price != null).length;
    $("#hint").innerHTML = `<b>${n}</b> com preço de ${FUELS[S.fuel].toLowerCase()}`;
  }
  layoutSheet();
}
function renderRank() {
  let a = S.view.filter((s) => s.nota != null);
  $("#rankWhere").textContent = `${a.length} postos na área que aparece no mapa`;
  if (S.rank === "best") a.sort((x, y) => y.nota - x.nota || (x.price ?? 99) - (y.price ?? 99));
  else if (S.rank === "cheap") a = a.filter((s) => s.price != null && s.nota >= 5.5).sort((x, y) => x.price - y.price);
  else a = a.filter((s) => low(s.nota) || (s.al || []).length).sort((x, y) => x.nota - y.nota);
  a = a.slice(0, 50);
  $("#rankList").innerHTML = a.length ? a.map((s, i) => card(s, { rank: i + 1 })).join("")
    : `<div class="empty">${S.rank === "avoid" ? "Nenhum posto com alerta nesta área. 👍" : "Nenhum posto aqui. Mova o mapa para outra região."}</div>`;
}
function renderFav() {
  const a = Object.values(S.favs).map((s) => enrich(S.all.get(s.id) || s));
  $("#favList").innerHTML = a.length ? a.map((s) => card(s)).join("")
    : `<div class="empty">${ic("i-star")}<br>Salve os postos onde você abastece.<br>Toque na estrela dentro da ficha do posto.</div>`;
}
function renderFuels() {
  const set = S.veh === "truck" ? TRUCK : CAR;
  if (!set.some(([k]) => k === S.fuel)) S.fuel = set[0][0];
  $$("[data-fuels]").forEach((el) => (el.innerHTML = set.map(([k, l]) => `<button class="fuel" data-fuel="${k}" aria-pressed="${k === S.fuel}">${l}</button>`).join("")));
}
function setVeh(v) {
  S.veh = v; store.set("veh", v);
  $("#vCar").setAttribute("aria-pressed", v === "car"); $("#vTruck").setAttribute("aria-pressed", v === "truck");
  $("#swTruck").setAttribute("aria-checked", v === "truck"); $("#tank").value = S.tank[v];
  if (v === "truck" && setVeh.ready) S.fuel = "s10";
  if (v === "car" && S.fuel === "s500") S.fuel = "gas";
  store.set("fuel", S.fuel);
  setVeh.ready = true;
  renderFuels(); refresh();
}

/* ---------------- Gaveta ---------------- */
function peekH() { return $("#hsGrab").offsetHeight + $("#hsFeat").offsetHeight; }
function layoutSheet() {
  const hs = $("#hs"), H = $("#main").clientHeight;
  const h = S.exp ? H - topGap() : peekH();
  hs.style.height = h + "px"; hs.classList.toggle("exp", S.exp);
  $("#hsToggleTx").textContent = S.exp ? "Ver mapa" : "Ver lista";
  $("#hsToggle").setAttribute("aria-expanded", S.exp);
  $("#hsToggle svg").style.transform = S.exp ? "rotate(180deg)" : "";
  $("#mapSide").style.bottom = (S.exp ? peekH() : h) + 14 + "px";
}
function topGap() { // a lista aberta para logo abaixo da busca + combustíveis
  const ft = $(".float-top"), m = $("#main");
  return ft ? Math.round(ft.getBoundingClientRect().bottom - m.getBoundingClientRect().top + 10) : 84;
}
function setExp(v) { S.exp = v; renderHome(); }
(function drag() {
  const g = $("#hsGrab"); let y0 = null, h0 = 0, moved = false;
  g.addEventListener("pointerdown", (e) => { if (e.target.closest("button")) return; y0 = e.clientY; h0 = $("#hs").offsetHeight; moved = false; g.setPointerCapture(e.pointerId); $("#hs").style.transition = "none"; });
  g.addEventListener("pointermove", (e) => { if (y0 == null) return; const d = y0 - e.clientY; if (Math.abs(d) > 4) moved = true; $("#hs").style.height = Math.max(peekH(), Math.min($("#main").clientHeight - topGap(), h0 + d)) + "px"; });
  g.addEventListener("pointerup", (e) => {
    if (y0 == null) return; $("#hs").style.transition = ""; const d = y0 - e.clientY; y0 = null;
    if (!moved) { setExp(!S.exp); return; }
    setExp(d > 0 ? d > 40 || S.exp : !(d < -40) && S.exp);
  });
})();

/* ---------------- Ficha do posto ---------------- */
function selectStation(id) {
  S.sel = id;
  const s = S.all.get(id);
  if (s && map) map.easeTo({ center: [s.lng, s.lat], duration: 350, padding: { bottom: 220 } });
  if (S.exp) S.exp = false;
  refresh();
}
const isUnlocked = (id) => (S.unlocked[id] || 0) > Date.now();
function openSheet(id, keepScroll) {
  const raw = S.all.get(id) || S.favs[id]; if (!raw) return;
  const s = enrich(raw); S.open = id;
  const com = S.coms[id];
  const fav = !!S.favs[id];
  $("#favBtn").classList.toggle("on", fav); $("#favBtn").setAttribute("aria-pressed", fav);
  const n = s.nota, open = isUnlocked(id);
  const filled = n == null ? 0 : Math.max(1, Math.min(5, Math.round(n / 2)));
  const fuels = Object.keys(FUELS).map((f) => [f, priceOf(s, f)]).filter(([, p]) => p);
  const g = priceOf(s, "gas"), e = priceOf(s, "eta");
  const tip = g && e && S.veh === "car" ? (e.v / g.v <= 0.7 ? `Aqui o etanol compensa: custa ${Math.round(e.v / g.v * 100)}% da gasolina.` : `Aqui a gasolina compensa: o etanol custa ${Math.round(e.v / g.v * 100)}% dela.`) : "";
  const stars = com && com.rating_n ? `<span class="stars">★</span> ${one(Number(com.rating_avg))} · ${com.rating_n} ${com.rating_n === 1 ? "avaliação" : "avaliações"}` : "Nota com dados da ANP";
  let h = `
  <div class="id">${logo(s.b, "xl")}<div><h2>${esc(s.n)}</h2><div class="sub">${[s.b, s.c && s.c + (s.uf ? " - " + s.uf : ""), kmTxt(s.kmShow)].filter(Boolean).map(esc).join(" · ")}</div></div></div>
  ${(s.al || []).map((a) => `<div class="alert">${ic("i-alert")}<div><b>Alerta.</b> ${esc(a)}</div></div>`).join("")}
  <div class="panel">
    <div class="score-line"><div class="score-big num">${one(n)}<small> /10</small></div>
      <div class="score-side"><b>${word(n)}</b><span>${stars}</span></div></div>
    <div class="meter ${low(n) ? "low" : ""}" aria-hidden="true">${[1, 2, 3, 4, 5].map((k) => `<i class="${k <= filled ? "on" : ""}"></i>`).join("")}</div>
  </div>
  <div class="panel">
    ${fuels.length ? fuels.map(([f, p]) => `<div class="prow ${f === S.fuel ? "sel" : ""}"><span>${FUELS[f]}<br><small class="updated" style="margin:0">${p.src === "ANP" ? "ANP" : "Motorista"} · ${when(p.d)}</small></span><b class="num">R$ ${brl(p.v)}</b></div>`).join("")
      : '<p style="margin:0;color:var(--ink-2)">Ainda sem preço neste posto. Seja o primeiro a informar.</p>'}
  </div>
  ${tip ? `<div class="tip">${ic("i-tag")}${tip}</div>` : ""}
  <div class="routes">
    <a class="go" href="https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}" target="_blank" rel="noopener">${ic("i-nav")}Ir até lá</a>
    <a class="go waze" href="https://waze.com/ul?ll=${s.lat},${s.lng}&navigate=yes" target="_blank" rel="noopener" aria-label="Abrir no Waze">Waze</a>
  </div>
  <div class="two">
    <button class="btn2" data-act="price">${ic("i-edit")}Atualizar preço</button>
    <button class="btn2" data-act="review">${ic("i-star")}Avaliar</button>
  </div>
  ${s.e ? `<div class="panel"><h3>Endereço</h3><p style="margin:0">${esc(s.e)}${s.c ? ", " + esc(s.c) : ""}</p></div>` : ""}`;
  if (!open) {
    h += `<div class="panel lock"><span class="ic">${ic("i-lock")}</span><h3>Histórico e opiniões</h3>
      <p>Fiscalizações da ANP, nota detalhada e o que os motoristas dizem.</p>
      <button class="play" id="watch">${ic("i-play")}Liberar com um patrocinador</button></div>`;
  } else {
    const c = s.comp || {};
    const u = com && com.rating_n >= 3 ? Number(com.rating_avg) * 2 : null;
    const r = com && com.problems_90d ? Math.max(0, 10 - 2 * com.problems_90d) : null;
    const src = [["Qualidade do combustível", c.q], ["Fiscalizações", c.f], ["Bombas", c.b], ["Motoristas", u], ["Relatos de problema", r]];
    h += `<div class="panel"><h3>Nota detalhada</h3>
      ${src.map(([l, v]) => v == null ? `<div class="src-row"><span>${l}</span><b class="num" style="color:var(--ink-2);font-weight:400">sem dados</b><div class="bar"><i style="width:0"></i></div></div>`
        : `<div class="src-row"><span>${l}</span><b class="num ${low(v) ? "low" : ""}">${one(v)}</b><div class="bar"><i class="${low(v) ? "low" : ""}" style="width:${v * 10}%"></i></div></div>`).join("")}</div>
    <div class="panel"><h3>Fiscalizações da ANP</h3>
      ${(s.fh || []).length ? s.fh.map((x) => `<div class="ev"><span class="m ${/Sem Registro|Coleta de amostra/i.test(x.r) ? "" : "b"}"></span><div>${esc(x.t)}: <b>${esc(x.r)}</b><small>${new Date(x.d + "T12:00").toLocaleDateString("pt-BR")}</small></div></div>`).join("")
        : '<p style="margin:0;color:var(--ink-2)">Nenhuma fiscalização registrada nos últimos 2 anos.</p>'}</div>
    <div class="panel"><h3>Opiniões</h3><div id="ops"><p style="margin:0;color:var(--ink-2)">${sb ? "Carregando…" : "As opiniões serão ativadas em breve."}</p></div></div>`;
  }
  h += `<button class="report-link" data-act="report">${ic("i-flag")}Relatar um problema neste posto</button>
    <p class="foot" style="padding:0">Dados oficiais: ANP${s.gp && s.gp !== "anp" ? " · localização aproximada pelo endereço" : ""}</p>`;
  const body = $("#sBody"), top = body.scrollTop;
  body.innerHTML = h;
  body.scrollTop = keepScroll ? top : 0;
  if (!keepScroll) { $("#sheet").classList.add("open"); history.replaceState(null, "", "#p=" + id + "@" + s.lat.toFixed(5) + "," + s.lng.toFixed(5)); }
  if (open && sb) loadReviews(id);
  fetchComs([id]);
}
function closeSheet() { $("#sheet").classList.remove("open"); S.open = null; history.replaceState(null, "", location.pathname + location.search); }

async function loadReviews(id) {
  const { data } = await sb.from("reviews").select("id,stars,texto,caminhoneiro,created_at").eq("station_id", id).eq("status", "publicado").order("created_at", { ascending: false }).limit(30);
  const el = $("#ops"); if (!el || S.open !== id) return;
  el.innerHTML = data && data.length ? data.map((r) => `<div class="op">
      <div class="op-h"><span class="stars" aria-label="${r.stars} estrelas">${"★".repeat(r.stars)}<span style="color:var(--line)">${"★".repeat(5 - r.stars)}</span></span><span class="who">${r.caminhoneiro ? "🚚 caminhoneiro · " : ""}${when(r.created_at)}</span></div>
      ${r.texto ? `<p>${esc(r.texto)}</p>` : ""}<button class="flag" data-flag="${r.id}">Denunciar</button></div>`).join("")
    : '<p style="margin:0;color:var(--ink-2)">Ninguém opinou ainda. Seja o primeiro a avaliar.</p>';
}

/* ---------------- Patrocinado (libera detalhes por 24 h) ---------------- */
let adT = null;
function playAd() {
  const ad = $("#ad"), bar = $("#adBar"), SEC = 6;
  $("#adBody").innerHTML = CFG.anuncieUrl
    ? `<small>Anuncie aqui</small><h3>Sua marca para quem está abastecendo agora</h3><p>Postos, oficinas, borracharias, restaurantes de estrada.</p><a class="ad-cta" href="${esc(CFG.anuncieUrl)}" target="_blank" rel="noopener">Quero anunciar</a>`
    : `<small>PostoCheck</small><h3>Ajude outros motoristas</h3><p>Informe o preço quando abastecer. Leva 5 segundos e deixa o mapa sempre atualizado.</p>`;
  ad.classList.remove("reward"); ad.classList.add("on");
  let left = SEC; bar.style.width = "0%"; $("#adLeft").textContent = `Liberando em ${left} s`;
  clearInterval(adT);
  adT = setInterval(() => {
    left--; bar.style.width = ((SEC - left) / SEC * 100) + "%"; $("#adLeft").textContent = `Liberando em ${left} s`;
    if (left <= 0) {
      clearInterval(adT);
      S.unlocked[S.open] = Date.now() + 24 * 3600e3; store.set("unlocked", S.unlocked);
      ad.classList.add("reward"); $("#adOk").focus();
    }
  }, 1000);
}
function stopAd() { clearInterval(adT); $("#ad").classList.remove("on", "reward"); }

/* ---------------- Formulários ---------------- */
function openModal(id) { $(id).classList.add("on"); }
function closeModals() { $$(".modal").forEach((m) => m.classList.remove("on")); }
const RT = [["bomba", "Bomba marcando errado"], ["qualidade", "Combustível ruim"], ["preco", "Preço diferente"], ["atendimento", "Atendimento"], ["fechado", "Posto fechado"], ["outro", "Outro"]];
let rtype = null, pFuel = "gas", vStars = 0;
function openReport() {
  const s = S.all.get(S.open) || S.favs[S.open]; rtype = null;
  $("#rWhere").textContent = s ? s.n : ""; $("#rText").value = ""; $("#rErr").textContent = "";
  $("#rTypes").innerHTML = RT.map(([k, l]) => `<button type="button" class="chip" data-rt="${k}" aria-pressed="false">${l}</button>`).join("");
  openModal("#mReport");
}
function openPrice() {
  const s = enrich(S.all.get(S.open) || S.favs[S.open]); pFuel = S.fuel;
  $("#pWhere").textContent = s.n; $("#pVal").value = ""; $("#pErr").textContent = ""; $("#pWarn").textContent = "";
  $("#pFuels").innerHTML = Object.entries(FUELS).map(([k, l]) => `<button type="button" class="chip" data-pf="${k}" aria-pressed="${k === pFuel}">${l}</button>`).join("");
  openModal("#mPrice"); setTimeout(() => $("#pVal").focus(), 50);
}
function openReview() {
  const s = S.all.get(S.open) || S.favs[S.open]; vStars = 0;
  $("#vWhere").textContent = s.n; $("#vText").value = ""; $("#vErr").textContent = ""; $("#vCam").checked = S.veh === "truck";
  drawStars(); openModal("#mReview");
}
function drawStars() { $("#vStars").innerHTML = [1, 2, 3, 4, 5].map((i) => `<button type="button" role="radio" aria-checked="${i === vStars}" aria-label="${i} estrela${i > 1 ? "s" : ""}" data-star="${i}" class="${i <= vStars ? "on" : ""}">★</button>`).join(""); }
async function submitWith(btn, errEl, fn, ok) {
  errEl.textContent = ""; btn.disabled = true;
  try { await fn(); closeModals(); toast(ok); refreshOne(S.open); }
  catch (e) { errEl.textContent = nice(e); }
  finally { btn.disabled = false; }
}

/* ---------------- Compartilhar ---------------- */
async function share(title, text, url) {
  if (navigator.share) { try { await navigator.share({ title, text, url }); return; } catch (e) { if (e.name === "AbortError") return; } }
  window.open("https://wa.me/?text=" + encodeURIComponent(text + " " + url), "_blank", "noopener");
}
const baseUrl = () => location.origin + location.pathname;

/* ---------------- Busca ---------------- */
let qT = null, suggs = [];
function norm(t) { return String(t).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase(); }
async function search(q) {
  q = q.trim(); if (q.length < 3) { $("#sugg").hidden = true; return; }
  const nq = norm(q);
  const local = [...S.all.values()].filter((s) => norm(s.n + " " + (s.e || "") + " " + (s.c || "")).includes(nq)).slice(0, 3)
    .map((s) => ({ kind: "posto", s, title: s.n, sub: [s.e, s.c].filter(Boolean).join(", ") }));
  let geo = [];
  try {
    const c = map ? map.getCenter() : { lat: -15, lng: -50 };
    const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=5&bbox=-74,-34,-34,6&lat=${c.lat}&lon=${c.lng}`);
    const j = await r.json();
    geo = j.features.filter((f) => f.properties.countrycode === "BR").map((f) => {
      const p = f.properties;
      const title = p.name || [p.street, p.housenumber].filter(Boolean).join(", ");
      const sub = [p.street && p.name ? p.street : "", p.city || p.county, p.state].filter(Boolean).join(", ");
      return { kind: "lugar", title, sub, c: f.geometry.coordinates, ext: p.extent, type: p.type };
    });
  } catch {}
  if ($("#q").value.trim() !== q) return;
  suggs = [...geo.slice(0, 4), ...local];
  $("#sugg").innerHTML = suggs.length ? suggs.map((x, i) => `<button data-sg="${i}">${x.kind === "posto" ? logo(x.s.b) : ic("i-pin")}<span>${esc(x.title)}<small>${esc(x.sub)}</small></span></button>`).join("")
    : '<button disabled><span>Nada encontrado</span></button>';
  $("#sugg").hidden = false;
}
function pick(i) {
  const x = suggs[i]; if (!x) return;
  $("#sugg").hidden = true; $("#q").blur();
  if (x.kind === "posto") { map.flyTo({ center: [x.s.lng, x.s.lat], zoom: 15 }); S.sel = x.s.id; setTimeout(() => openSheet(x.s.id), 600); return; }
  if (x.ext) map.fitBounds([[x.ext[0], x.ext[3]], [x.ext[2], x.ext[1]]], { padding: 40, maxZoom: 15 });
  else map.flyTo({ center: x.c, zoom: ["city", "district", "county"].includes(x.type) ? 12.5 : 15 });
}

/* ---------------- Abas ---------------- */
function setTab(t) {
  $$(".view").forEach((v) => v.classList.remove("on"));
  $("#v-" + t).classList.add("on");
  $$(".tabbar button").forEach((b) => { if (b.dataset.tab === t) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
  if (t === "rank") renderRank();
  if (t === "fav") renderFav();
  if (t === "home" && map) setTimeout(() => { map.resize(); layoutSheet(); }, 0);
}

/* ---------------- Instalar ---------------- */
let installEvt = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e; });
function install() {
  if (installEvt) { installEvt.prompt(); installEvt = null; return; }
  if (/iphone|ipad/i.test(navigator.userAgent)) toast("No iPhone: toque em Compartilhar e depois em “Adicionar à Tela de Início”.");
  else if (matchMedia("(display-mode: standalone)").matches) toast("O PostoCheck já está instalado.");
  else toast("No menu do navegador (⋮), toque em “Instalar app” ou “Adicionar à tela inicial”.");
}

/* ---------------- Eventos ---------------- */
document.addEventListener("click", (e) => {
  const t = e.target;
  const op = t.closest("[data-open]"); if (op) { openSheet(op.dataset.open); return; }
  const fu = t.closest("[data-fuel]"); if (fu) { S.fuel = fu.dataset.fuel; store.set("fuel", S.fuel); renderFuels(); refresh(); return; }
  const tb = t.closest(".tabbar button"); if (tb) { setTab(tb.dataset.tab); return; }
  const rk = t.closest("[data-rank]"); if (rk) { S.rank = rk.dataset.rank; $$("[data-rank]").forEach((b) => b.setAttribute("aria-pressed", b === rk)); renderRank(); return; }
  const sg = t.closest("[data-sg]"); if (sg) { pick(+sg.dataset.sg); return; }
  const rt = t.closest("[data-rt]"); if (rt) { rtype = rt.dataset.rt; $$("[data-rt]").forEach((b) => b.setAttribute("aria-pressed", b === rt)); return; }
  const pf = t.closest("[data-pf]"); if (pf) { pFuel = pf.dataset.pf; $$("[data-pf]").forEach((b) => b.setAttribute("aria-pressed", b === pf)); checkPrice(); return; }
  const st = t.closest("[data-star]"); if (st) { vStars = +st.dataset.star; drawStars(); return; }
  const fl = t.closest("[data-flag]"); if (fl) {
    ensureUser().then(() => sb.from("flags").insert({ review_id: fl.dataset.flag, motivo: "falso" }))
      .then(() => { fl.textContent = "Denúncia enviada"; fl.disabled = true; }).catch((er) => toast(nice(er))); return;
  }
  const act = t.closest("[data-act]"); if (act) { ({ price: openPrice, review: openReview, report: openReport })[act.dataset.act](); return; }
  if (t.closest("#watch")) { playAd(); return; }
  if (t.closest("[data-close]") || t.classList.contains("modal")) { closeModals(); return; }
  if (!t.closest(".searchwrap")) $("#sugg").hidden = true;
});
$("#hsToggle").onclick = () => setExp(!S.exp);
$("#sort").onchange = (e) => { S.sort = e.target.value; renderHome(); };
$("#vCar").onclick = () => setVeh("car");
$("#vTruck").onclick = () => setVeh("truck");
$("#swTruck").onclick = () => setVeh(S.veh === "truck" ? "car" : "truck");
$("#tank").onchange = (e) => { const v = Math.max(10, Math.min(2000, +e.target.value || 50)); S.tank[S.veh] = v; store.set("tank", S.tank); renderHome(); };
$("#locBtn").onclick = () => (S.me && map ? map.flyTo({ center: [S.me.lng, S.me.lat], zoom: 14 }) : locate());
$("#back").onclick = closeSheet;
$("#favBtn").onclick = () => {
  const id = S.open, s = S.all.get(id) || S.favs[id]; if (!s) return;
  if (S.favs[id]) delete S.favs[id]; else S.favs[id] = s;
  store.set("favs", S.favs); openSheet(id, true);
  toast(S.favs[id] ? "Salvo em Meus postos" : "Removido de Meus postos");
};
$("#shareBtn").onclick = () => {
  const s = enrich(S.all.get(S.open) || S.favs[S.open]);
  share(s.n, `${s.n}${s.c ? " (" + s.c + ")" : ""}: nota ${one(s.nota)}${s.price != null ? ", " + FUELS[S.fuel].toLowerCase() + " R$ " + brl(s.price) : ""} no PostoCheck.`,
    baseUrl() + "#p=" + s.id + "@" + s.lat.toFixed(5) + "," + s.lng.toFixed(5));
};
$("#adX").onclick = stopAd;
$("#adOk").onclick = () => { stopAd(); openSheet(S.open, true); };
$("#meHow").onclick = () => openModal("#mHow");
$("#meAbout").onclick = () => openModal("#mAbout");
$("#meShare").onclick = () => share("PostoCheck", "Olha esse app que mostra preço e a nota dos postos de combustível, com dados da ANP:", baseUrl());
$("#installBtn").onclick = install;
// Dentro do app da Play Store não faz sentido mostrar "Instalar"
const IN_APP = (() => {
  try {
    if (/[?&]app=android/.test(location.search) || document.referrer.startsWith("android-app://")) sessionStorage.setItem("inApp", "1");
    return sessionStorage.getItem("inApp") === "1";
  } catch { return /[?&]app=android/.test(location.search); }
})();
if (IN_APP) { document.documentElement.classList.add("in-app"); const ic = $("#installCard"); if (ic) ic.hidden = true; }
$("#meDelete").onclick = async () => {
  if (!confirm("Apagar suas avaliações, preços e relatos enviados?")) return;
  try {
    if (sb) { const { data } = await sb.auth.getSession(); if (data.session) { await sb.rpc("delete_my_data"); await sb.auth.signOut(); } }
    toast("Seus dados foram apagados.");
  } catch { toast("Não deu para apagar agora. Tente de novo."); }
};
$("#q").addEventListener("focus", () => { if (S.exp) setExp(false); });
$("#q").addEventListener("input", (e) => { clearTimeout(qT); qT = setTimeout(() => search(e.target.value), 300); });
$("#q").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); if (suggs.length && !$("#sugg").hidden) pick(0); else search(e.target.value); } if (e.key === "Escape") $("#sugg").hidden = true; });

$("#reportForm").onsubmit = (e) => {
  e.preventDefault();
  if (!rtype) { $("#rErr").textContent = "Escolha o tipo de problema."; return; }
  submitWith(e.submitter || $("#reportForm .primary"), $("#rErr"), async () => {
    await ensureUser();
    const { error } = await sb.from("problem_reports").insert({ station_id: S.open, tipo: rtype, descricao: $("#rText").value.trim() || null });
    if (error) throw error;
  }, "Recebemos seu relato. Obrigado!");
};
function parsePrice() { return Number($("#pVal").value.replace(",", ".")); }
function checkPrice() {
  const v = parsePrice(), s = S.all.get(S.open), ref = s && priceOf(s, pFuel);
  $("#pWarn").textContent = ref && v > 0 && Math.abs(v - ref.v) / ref.v > 0.25 ? `Esse valor está bem diferente do último (R$ ${brl(ref.v)}). Confira antes de enviar.` : "";
}
$("#pVal").addEventListener("input", (e) => { e.target.value = e.target.value.replace(/[^\d,.]/g, ""); checkPrice(); });
$("#priceForm").onsubmit = (e) => {
  e.preventDefault();
  const v = parsePrice();
  if (!(v >= 1 && v <= 20)) { $("#pErr").textContent = "Digite o preço por litro, por exemplo 5,89."; return; }
  submitWith(e.submitter || $("#priceForm .primary"), $("#pErr"), async () => {
    await ensureUser();
    const { error } = await sb.from("price_reports").insert({ station_id: S.open, fuel: pFuel, price: Math.round(v * 100) / 100 });
    if (error) throw error;
  }, "Preço enviado. Você ajudou outros motoristas!");
};
$("#reviewForm").onsubmit = (e) => {
  e.preventDefault();
  if (!vStars) { $("#vErr").textContent = "Escolha de 1 a 5 estrelas."; return; }
  submitWith(e.submitter || $("#reviewForm .primary"), $("#vErr"), async () => {
    const u = await ensureUser();
    const { error } = await sb.from("reviews").upsert({ station_id: S.open, user_id: u.id, stars: vStars, texto: $("#vText").value.trim() || null, caminhoneiro: $("#vCam").checked, updated_at: new Date().toISOString() }, { onConflict: "station_id,user_id" });
    if (error) throw error;
    if (isUnlocked(S.open)) setTimeout(() => loadReviews(S.open), 300);
  }, "Avaliação publicada. Obrigado!");
};
window.addEventListener("keydown", (e) => { if (e.key === "Escape") { if ($("#ad").classList.contains("on")) return; closeModals(); if (S.open) closeSheet(); } });
window.addEventListener("resize", () => layoutSheet());

/* ---------------- Início ---------------- */
function boot() {
  $("#aContact").innerHTML = CFG.contato ? `Contato e pedidos de remoção: <a href="mailto:${esc(CFG.contato)}">${esc(CFG.contato)}</a>` : "";
  setVeh(S.veh);
  loadIndex().then((i) => { $("#dataDate").textContent = `Dados da ANP atualizados em ${new Date(i.gerado + "T12:00").toLocaleDateString("pt-BR")} · ${(i.stats.postos || 0).toLocaleString("pt-BR")} postos`; }).catch(() => {});

  const m = location.hash.match(/p=(\d{14})@(-?[\d.]+),(-?[\d.]+)/);
  const last = store.get("lastPos", null);
  const start = m ? { lat: +m[2], lng: +m[3] } : last || { lat: -23.5505, lng: -46.6333 };
  initMap(start, m ? 15 : last ? 13.5 : 12);
  if (m) {
    S.sel = m[1];
    const tryOpen = () => (S.all.has(m[1]) ? openSheet(m[1]) : setTimeout(tryOpen, 300));
    setTimeout(tryOpen, 300);
  }

  // Localização: pede na primeira visita com uma explicação; depois, automática.
  const welcomed = store.get("welcomed", false);
  if (!welcomed && !m) {
    $("#welcome").hidden = false;
    $("#wLoc").onclick = () => { $("#welcome").hidden = true; store.set("welcomed", true); locate(true); };
    $("#wSkip").onclick = () => { $("#welcome").hidden = true; store.set("welcomed", true); $("#q").focus(); };
  } else if (navigator.permissions) {
    navigator.permissions.query({ name: "geolocation" }).then((p) => { if (p.state === "granted") locate(!m); }).catch(() => {});
  }

  // QR code na vitrine do computador
  const qrTry = () => {
    if (!window.qrcode) return setTimeout(qrTry, 300);
    const q = qrcode(0, "M"); q.addData(baseUrl()); q.make();
    $("#qr").innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  };
  if (matchMedia("(min-width: 901px)").matches) qrTry();

  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
}
boot();
})();
