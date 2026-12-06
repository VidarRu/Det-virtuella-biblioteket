// Adminlaget: personalen flyttar och vrider mobler och hyllor och sparar
// kartan pa GitHub. Oppnas med ?admin i adressen, pa en dator med mus.
//
// Kameran tittar snett uppifran pa en vaning i taget. Man klickar pa en
// mobel eller hylla for att lyfta den, vrider den med piltangenterna
// eller mushjulet och klickar igen for att stalla ner den. Innan den far
// sta kontrolleras att den inte krockar med nagot, och efterat att
// vagvisningen fortfarande hittar fram till alla platser.
//
// Allt som ar sarskilt for ett bibliotek (texter, repo, farger) kommer ur
// ADMIN och TEMA i content.js. Vaggar, dorrar, trappor, hiss, pelare och
// nodutgangar gar inte att flytta: de ska stamma med verkligheten.

import * as THREE from "three";
import { byggMobel } from "./mobler.js";
import { byggHyllor } from "./bocker.js";
import { paGolv } from "./kollision.js";
import { hittaVag } from "./vagvisning.js";
import { RADIE as INFO_RADIE } from "./infopunkter.js";
import { VAGGHOJD } from "./varld.js";
import { ersatt } from "./panel.js";
import { sparaKartfil } from "./github.js";

// Inredning som hor till sjalva huset och inte flyttas.
const BYGGNAD = new Set(["trappa", "hiss", "pelare", "nodutgang", "pentry", "sittrappa", "scen", "tavla"]);
// Det som sparas for varje mobel och hylla.
const FALT = ["x", "z", "bredd", "djup", "riktning", "rygg"];
const MEDURS = { norr: "ost", ost: "syd", syd: "vast", vast: "norr" };
const MOTURS = { norr: "vast", vast: "syd", syd: "ost", ost: "norr" };

const RUTSTEG = 0.05;                 // mobler hamnar pa hela fem centimeter
const LYFTHOJD = 0.12;                // sa hogt det man bar svavar over golvet
const VINKEL = THREE.MathUtils.degToRad(56);   // kamerans lutning
const NARMAST = 6, LANGST = 48;       // kamerans avstand i meter
const NYCKEL = "bibliotek-admin-nyckel";

const runda = v => Math.round(v * 100) / 100;
const pafemcm = v => runda(Math.round(v / RUTSTEG) * RUTSTEG);
const falt = o => Object.fromEntries(FALT.map(k => [k, o[k]]));
function sattFalt(o, f) {
  for (const k of FALT) {
    if (f[k] === undefined) delete o[k];
    else o[k] = f[k];
  }
}
const krockar = (a, b, e = 0.01) =>
  a.x + e < b.x + b.bredd && b.x + e < a.x + a.bredd &&
  a.z + e < b.z + b.djup && b.z + e < a.z + a.djup;

// Pallarna i studiebasen star inuti basets rektangel, och far gora det.
const horIhop = (a, b) =>
  (a.typ === "pall" && b.typ === "studiebas") || (a.typ === "studiebas" && b.typ === "pall");

/** Vrider en mobel ett kvarts varv runt sin mitt. */
function vrid(o, medurs, arHylla) {
  const cx = o.x + o.bredd / 2, cz = o.z + o.djup / 2;
  [o.bredd, o.djup] = [o.djup, o.bredd];
  o.x = runda(cx - o.bredd / 2);
  o.z = runda(cz - o.djup / 2);
  if (arHylla) return;
  const steg = medurs ? MEDURS : MOTURS;
  o.riktning = steg[o.riktning || "norr"];
  if (o.rygg || o.typ === "stol") o.rygg = steg[o.rygg || "syd"];
}

/** Tar bort ett 3D-objekt och lamnar tillbaka dess former. Materialen delas och behalls. */
function slapp(obj) {
  if (!obj) return;
  obj.removeFromParent();
  obj.traverse(n => n.geometry?.dispose());
}

/**
 * Startar adminlaget. api kommer fran main.js:
 *   scen, kamera, duk, dialog, meddela, TEMA, TEXT (ADMIN), V (vaningen som syns),
 *   vaningFor(plan), planer, visaVaning(plan), byggOm(plan), kartfil(plan)
 */
export function startaAdmin(api) {
  const { scen, kamera, duk, dialog, meddela, TEMA, TEXT: T } = api;
  document.body.classList.add("admin");

  // bounds ar byggnadens yttermatt, fran origo i nordvastra hornet.
  const b0 = api.V.layout.bounds;
  const S = {
    mx: b0.bredd / 2, mz: b0.djup / 2,
    avstand: Math.min(LANGST, Math.max(b0.bredd, b0.djup) * 1.15),
    lyft: null,           // det man bar just nu
    upptagen: false,      // medan varlden byggs om
    drag: null,           // musknapp nere: { x, y, knapp, punkt, panorerar }
    historik: [],         // for Angra
    tangenter: new Set(),
    vridenSenast: 0
  };

  // Hur allt sag ut nar det senast sparades, for att veta vad som ar andrat.
  const sparat = new Map();
  const nyckelFor = (plan, id) => `${plan}|${id}`;
  function kommIhag() {
    for (const plan of api.planer) {
      for (const s of flyttbara(api.vaningFor(plan))) sparat.set(nyckelFor(plan, s.o.id), JSON.stringify(falt(s.o)));
    }
  }

  // ------------------------------------------------------------ vad finns

  function flyttbara(v) {
    const l = v.layout;
    return [
      ...l.shelves.map(o => ({ lista: "shelves", o })),
      ...l.fixtures.filter(f => !BYGGNAD.has(f.typ) && !f.ner).map(o => ({ lista: "fixtures", o }))
    ];
  }

  function namnPa(v, lista, o) {
    if (lista === "fixtures") return o.namn || o.typ;
    const zon = v.platser.find(p => p.id === o.zon)?.namn || v.layout.zones.find(z => z.id === o.zon)?.namn;
    if (!zon) return T.hylla;
    return ersatt(o.typ === "trag" ? T.tragI : T.hyllaI, { zon });
  }

  /** Platserna som vagvisningen hittar fram till fran vaningens start. */
  function nasbara(v) {
    const l = v.layout;
    const start = l.start || l.forbindelser?.[0]?.ankomst;
    const ut = new Map();
    if (!start) return ut;
    for (const p of [...v.platser, ...v.infoPlatser]) {
      if (hittaVag(v.rutnat, start.x, start.z, p)) ut.set(p.id, p.namn);
    }
    return ut;
  }

  /** Varfor saken inte far sta dar den ar, eller null om den far det. */
  function hinderFor(v, sak) {
    const l = v.layout;
    const E = 0.02;
    const horn = [[sak.x + E, sak.z + E], [sak.x + sak.bredd - E, sak.z + E],
                  [sak.x + E, sak.z + sak.djup - E], [sak.x + sak.bredd - E, sak.z + sak.djup - E]];
    if (!horn.every(([x, z]) => paGolv(l, x, z))) return T.hinderUtanfor;
    for (const w of l.walls) if (krockar(sak, w)) return T.hinderVagg;
    for (const b of l.blocks) if (!b.gangbar && krockar(sak, b)) return T.hinderVagg;
    for (const h of l.shelves) {
      if (krockar(sak, h)) return ersatt(T.hinderSak, { namn: namnPa(v, "shelves", h).toLowerCase() });
    }
    for (const f of l.fixtures) {
      if (f.typ === "tavla" || horIhop(sak, f)) continue;
      if (krockar(sak, f)) return ersatt(T.hinderSak, { namn: namnPa(v, "fixtures", f).toLowerCase() });
    }
    for (const fb of l.forbindelser || []) if (fb.platta && krockar(sak, fb.platta)) return T.hinderPlatta;
    for (const p of l.infopunkter || []) {
      const r = INFO_RADIE;
      if (krockar(sak, { x: p.x - r, z: p.z - r, bredd: 2 * r, djup: 2 * r })) return T.hinderInfo;
    }
    return null;
  }

  // ------------------------------------------------------------- kameran

  function placeraKamera(k = kamera) {
    k.position.set(S.mx, S.avstand * Math.sin(VINKEL), S.mz + S.avstand * Math.cos(VINKEL));
    k.lookAt(S.mx, 0, S.mz);
    k.updateMatrixWorld();
  }

  function hallInom() {
    const b = api.V.layout.bounds;
    S.mx = Math.min(b.bredd + 4, Math.max(-4, S.mx));
    S.mz = Math.min(b.djup + 6, Math.max(-4, S.mz));
    S.avstand = Math.min(LANGST, Math.max(NARMAST, S.avstand));
  }

  function stega(dt) {
    if (S.lyft || !S.tangenter.size) return;
    const fart = S.avstand * 0.7 * dt;
    const t = S.tangenter;
    if (t.has("ArrowLeft") || t.has("KeyA")) S.mx -= fart;
    if (t.has("ArrowRight") || t.has("KeyD")) S.mx += fart;
    if (t.has("ArrowUp") || t.has("KeyW")) S.mz -= fart;
    if (t.has("ArrowDown") || t.has("KeyS")) S.mz += fart;
    hallInom();
  }

  // --------------------------------------------------------- muspekaren

  const strale = new THREE.Raycaster();
  const golvplan = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  function sikta(e) {
    const r = duk.getBoundingClientRect();
    strale.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1,
                                           -((e.clientY - r.top) / r.height) * 2 + 1), kamera);
  }

  function golvpunkt(e) {
    placeraKamera();
    sikta(e);
    return strale.ray.intersectPlane(golvplan, new THREE.Vector3());
  }

  /** Mobeln eller hyllan under muspekaren. En vagg framfor skymmer. */
  function sakUnder(e) {
    placeraKamera();
    sikta(e);
    const v = api.V, ruta = new THREE.Box3(), p = new THREE.Vector3();
    let bast = null, bastAvstand = Infinity;
    const prova = (o, hojd, s) => {
      ruta.min.set(o.x, 0, o.z);
      ruta.max.set(o.x + o.bredd, hojd, o.z + o.djup);
      if (!strale.ray.intersectBox(ruta, p)) return;
      const d = p.distanceTo(strale.ray.origin);
      if (d < bastAvstand) { bastAvstand = d; bast = s; }
    };
    for (const s of flyttbara(v)) prova(s.o, Math.max(0.35, s.o.hojd || 0.8), s);
    for (const w of v.layout.walls) prova(w, VAGGHOJD, null);
    for (const b of v.layout.blocks) if (!b.gangbar) prova(b, b.hojd ?? VAGGHOJD, null);
    return bast;
  }

  // ------------------------------------------------- markering och sken

  const markering = new THREE.Group();
  {
    const lada = new THREE.BoxGeometry(1, 1, 1);
    markering.add(new THREE.Mesh(lada, new THREE.MeshBasicMaterial({
      color: TEMA.adminMarkering, transparent: true, opacity: 0.18, depthWrite: false })));
    markering.add(new THREE.LineSegments(new THREE.EdgesGeometry(lada),
      new THREE.LineBasicMaterial({ color: TEMA.adminMarkering })));
    // Ritas efter golvet, som ocksa ar genomskinligt, sa att golvet inte tacker over.
    markering.traverse(n => { n.renderOrder = 5; });
    markering.visible = false;
    scen.add(markering);
  }
  function markera(o) {
    markering.visible = !!o;
    if (!o) return;
    const h = Math.max(0.35, o.hojd || 0.8) + 0.06;
    markering.scale.set(o.bredd + 0.08, h, o.djup + 0.08);
    markering.position.set(o.x + o.bredd / 2, h / 2, o.z + o.djup / 2);
  }

  // Plattan under det man bar: gron dar den far sta, rod dar den inte far
  // det. En ljus yta med en tydlig kant, lite storre an saken sjalv.
  const KANT = 0.15, RAM = 0.07;
  const fotMaterial = new THREE.MeshBasicMaterial({ color: TEMA.adminLedig, transparent: true,
                                                    opacity: 0.4, depthWrite: false });
  const ramMaterial = new THREE.MeshBasicMaterial({ color: TEMA.adminLedig, transparent: true,
                                                    opacity: 0.95, depthWrite: false });
  const fotavtryck = new THREE.Group();
  const fyllning = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), fotMaterial);
  const ram = new THREE.Mesh(new THREE.BufferGeometry(), ramMaterial);
  for (const n of [fyllning, ram]) {
    n.rotation.x = -Math.PI / 2;
    n.renderOrder = 5;
    fotavtryck.add(n);
  }
  fotavtryck.visible = false;
  scen.add(fotavtryck);
  let ramStorlek = "";

  function formaFotavtryck(bredd, djup) {
    const b = bredd + 2 * KANT, d = djup + 2 * KANT;
    fyllning.scale.set(b, d, 1);
    if (ramStorlek === `${b}x${d}`) return;
    ramStorlek = `${b}x${d}`;
    const yttre = new THREE.Shape();
    yttre.moveTo(-b / 2, -d / 2); yttre.lineTo(b / 2, -d / 2); yttre.lineTo(b / 2, d / 2); yttre.lineTo(-b / 2, d / 2);
    const hal = new THREE.Path();
    const hb = b / 2 - RAM, hd = d / 2 - RAM;
    hal.moveTo(-hb, -hd); hal.lineTo(-hb, hd); hal.lineTo(hb, hd); hal.lineTo(hb, -hd);
    yttre.holes.push(hal);
    ram.geometry.dispose();
    ram.geometry = new THREE.ShapeGeometry(yttre);
  }

  const etikett = document.getElementById("admin-etikett");
  function visaEtikett(e, text) {
    if (!text) { etikett.hidden = true; return; }
    etikett.textContent = text;
    etikett.hidden = false;
    etikett.style.left = `${e.clientX + 16}px`;
    etikett.style.top = `${e.clientY + 18}px`;
  }

  // ------------------------------------------------- lyfta och stalla ner

  function byggSpoke(L) {
    slapp(L.spoke);
    const kopia = { ...L.sak, x: -L.sak.bredd / 2, z: -L.sak.djup / 2 };
    const inre = L.lista === "shelves"
      ? byggHyllor({ shelves: [kopia] }, TEMA).grupp
      : byggMobel(kopia, TEMA, [kopia]);
    L.spoke = new THREE.Group();
    L.spoke.add(inre);
    scen.add(L.spoke);
    flyttaSpoke(L);
  }

  function flyttaSpoke(L) {
    const s = L.sak;
    L.spoke.position.set(s.x + s.bredd / 2, LYFTHOJD, s.z + s.djup / 2);
    fotavtryck.visible = true;
    formaFotavtryck(s.bredd, s.djup);
    fotavtryck.position.set(s.x + s.bredd / 2, 0.03, s.z + s.djup / 2);
    L.hinder = hinderFor(api.vaningFor(L.plan), s);
    const farg = L.hinder ? TEMA.adminUpptagen : TEMA.adminLedig;
    fotMaterial.color.set(farg);
    ramMaterial.color.set(farg);
  }

  async function lyft(s, punkt) {
    const v = api.V;
    const lista = v.layout[s.lista];
    const L = {
      plan: v.plan, lista: s.lista, obj: s.o, index: lista.indexOf(s.o),
      fore: falt(s.o), sak: { ...s.o }, namn: namnPa(v, s.lista, s.o),
      franNasbara: nasbara(v), spoke: null, hinder: null,
      // Saken haller sig lika langt fran muspekaren som dar man tog tag i den.
      dx: s.o.x + s.o.bredd / 2 - (punkt?.x ?? s.o.x + s.o.bredd / 2),
      dz: s.o.z + s.o.djup / 2 - (punkt?.z ?? s.o.z + s.o.djup / 2)
    };
    S.lyft = L;
    markera(null);
    lista.splice(L.index, 1);
    byggSpoke(L);
    S.upptagen = true;
    visaLage();
    await api.byggOm(L.plan);
    S.upptagen = false;
    visaLage();
  }

  function barTill(punkt) {
    const L = S.lyft;
    if (!L || !punkt) return;
    L.sak.x = pafemcm(punkt.x + L.dx - L.sak.bredd / 2);
    L.sak.z = pafemcm(punkt.z + L.dz - L.sak.djup / 2);
    flyttaSpoke(L);
  }

  function vridLyft(medurs) {
    const L = S.lyft;
    if (!L) return;
    vrid(L.sak, medurs, L.lista === "shelves");
    L.sak.x = pafemcm(L.sak.x);
    L.sak.z = pafemcm(L.sak.z);
    byggSpoke(L);
  }

  /** Lagger tillbaka det man bar och bygger om vaningen. */
  async function lagg(L, varden) {
    slapp(L.spoke);
    fotavtryck.visible = false;
    S.lyft = null;
    sattFalt(L.obj, varden);
    const lista = api.vaningFor(L.plan).layout[L.lista];
    lista.splice(Math.min(L.index, lista.length), 0, L.obj);
    S.upptagen = true;
    visaLage();
    const ny = await api.byggOm(L.plan);
    S.upptagen = false;
    visaLage();
    return ny;
  }

  async function stallNer() {
    const L = S.lyft;
    if (!L || S.upptagen) return;
    if (L.hinder) { meddela(L.hinder, 3.5); return; }
    const ny = await lagg(L, falt(L.sak));
    if (JSON.stringify(falt(L.obj)) === JSON.stringify(L.fore)) return;

    // Hittar vagvisningen fortfarande fram till allt den hittade till forut?
    const nu = nasbara(ny);
    const borta = [...L.franNasbara].filter(([id]) => !nu.has(id)).map(([, namn]) => namn);
    if (borta.length) {
      const svar = await dialog.fraga({
        rubrik: T.vagStoppRubrik,
        under: ersatt(T.vagStoppUnder, { platser: borta.length > 4
          ? uppraknat([...borta.slice(0, 3), ersatt(T.flerPlatser, { antal: borta.length - 3 })])
          : uppraknat(borta) }),
        stoppar: true,
        knappar: [
          { text: T.flyttaTillbaka, tangenter: ["Escape"], varde: false, huvudval: true },
          { text: T.stallAnda, tangenter: ["Space"], varde: true }
        ]
      }).svar;
      if (!svar) {
        sattFalt(L.obj, L.fore);
        S.upptagen = true;
        visaLage();
        await api.byggOm(L.plan);
        S.upptagen = false;
        visaLage();
        return;
      }
    }
    S.historik.push({ plan: L.plan, lista: L.lista, id: L.obj.id, fore: L.fore, efter: falt(L.obj) });
    visaLage();
  }

  async function avbrytLyft() {
    const L = S.lyft;
    if (!L || S.upptagen) return;
    await lagg(L, L.fore);
  }

  async function angra() {
    if (S.lyft || S.upptagen) return;
    const h = S.historik.pop();
    if (!h) return;
    const v = api.vaningFor(h.plan);
    const obj = v.layout[h.lista].find(o => o.id === h.id);
    if (!obj) return;
    sattFalt(obj, h.fore);
    if (api.V.plan !== h.plan) bytPlan(h.plan);
    S.upptagen = true;
    visaLage();
    await api.byggOm(h.plan);
    S.upptagen = false;
    visaLage();
  }

  const uppraknat = namn => namn.length <= 1 ? (namn[0] || "")
    : `${namn.slice(0, -1).join(", ")} och ${namn.at(-1)}`;

  // --------------------------------------------------------------- spara

  function osparade() {
    const ut = [];
    for (const plan of api.planer) {
      const v = api.vaningFor(plan);
      for (const s of flyttbara(v)) {
        if (sparat.get(nyckelFor(plan, s.o.id)) !== JSON.stringify(falt(s.o))) ut.push({ plan, v, ...s });
      }
    }
    return ut;
  }

  const nyckelRuta = document.getElementById("admin-nyckel");
  let nyckelOppen = false;

  /** Fragar efter nyckeln. Ger tillbaka den, eller null om man avbryter. */
  function fragaOmNyckel() {
    return new Promise(klar => {
      nyckelOppen = true;
      const el = (tagg, attr = {}, ...barn) => {
        const e = document.createElement(tagg);
        for (const [k, v] of Object.entries(attr)) k === "text" ? (e.textContent = v) : e.setAttribute(k, v);
        e.append(...barn);
        return e;
      };
      const inmatning = el("input", { type: "password", id: "admin-nyckel-falt", autocomplete: "off",
                                 spellcheck: "false", required: "" });
      const avbryt = el("button", { type: "button", class: "dialogknapp" }, el("span", { text: T.avbryt }),
                        " ", el("kbd", { text: "Esc" }));
      const formular = el("form", {},
        el("h2", { id: "admin-nyckel-rubrik", text: T.nyckelRubrik }),
        ...T.nyckelRader.map(r => el("p", { text: r })),
        el("p", {}, el("a", { href: T.nyckelUrl, target: "_blank", rel: "noopener", text: T.nyckelLank })),
        el("label", { for: "admin-nyckel-falt", text: T.nyckelEtikett }), inmatning,
        el("div", { class: "knappar" },
          el("button", { type: "submit", class: "dialogknapp huvudval" }, el("span", { text: T.nyckelSpara }),
             " ", el("kbd", { text: "Enter" })),
          avbryt));
      const stang = varde => {
        nyckelOppen = false;
        nyckelRuta.classList.remove("syns");
        nyckelRuta.replaceChildren();
        nyckelRuta.removeEventListener("keydown", esc);
        duk.focus({ preventScroll: true });
        klar(varde);
      };
      const esc = e => { if (e.key === "Escape") { e.preventDefault(); stang(null); } };
      formular.addEventListener("submit", e => {
        e.preventDefault();
        const v = inmatning.value.trim();
        if (v) stang(v);
      });
      avbryt.addEventListener("click", () => stang(null));
      nyckelRuta.addEventListener("keydown", esc);
      nyckelRuta.replaceChildren(formular);
      nyckelRuta.classList.add("syns");
      inmatning.focus();
    });
  }

  let sparar = false;
  async function spara() {
    if (S.lyft || S.upptagen || sparar) return;
    const andrade = osparade();
    if (!andrade.length) { meddela(T.ingetAttSpara, 3); return; }
    let nyckel = null;
    try { nyckel = localStorage.getItem(NYCKEL); } catch { /* fragar varje gang */ }
    if (!nyckel) nyckel = await fragaOmNyckel();
    if (!nyckel) return;

    sparar = true;
    visaLage();
    meddela(T.sparar, 0);
    try {
      for (const plan of [...new Set(andrade.map(a => a.plan))]) {
        const har = andrade.filter(a => a.plan === plan);
        const namn = har.map(a => namnPa(a.v, a.lista, a.o).toLowerCase());
        const saker = namn.length > 3 ? ersatt(T.commitFler, { antal: namn.length }) : uppraknat(namn);
        await sparaKartfil(nyckel, T, api.kartfil(plan),
                           har.map(a => ({ id: a.o.id, ...falt(a.o) })),
                           ersatt(T.commit, { saker, plan }));
        for (const a of har) sparat.set(nyckelFor(plan, a.o.id), JSON.stringify(falt(a.o)));
      }
      try { localStorage.setItem(NYCKEL, nyckel); } catch { /* fragar igen nasta gang */ }
      meddela(T.sparat, 6);
    } catch (fel) {
      const status = fel.status;
      if ([401, 403, 404].includes(status)) {
        try { localStorage.removeItem(NYCKEL); } catch { /* inget sparat */ }
      }
      const text = status === 401 || status === 403 ? T.felNyckel
        : status === 404 ? T.felHittas
        : status === 409 || status === 422 ? T.felKrock
        : status === 0 ? T.felNat
        : ersatt(T.felAnnat, { fel: fel.message });
      meddela(text, 8);
    } finally {
      sparar = false;
      visaLage();
    }
  }

  // ------------------------------------------------------- lilla rutan

  const ruta = document.getElementById("admin");
  const knapp = (text, klick, klass = "") => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "dialogknapp " + klass;
    b.textContent = text;
    b.addEventListener("click", () => { klick(); duk.focus({ preventScroll: true }); });
    return b;
  };
  const rubrik = document.createElement("h2");
  rubrik.textContent = T.rubrik;
  const planKnappar = api.planer.map(plan => {
    const b = knapp(ersatt(T.plan, { plan }), () => bytPlan(plan), "plan");
    b.dataset.plan = plan;
    return b;
  });
  const angraKnapp = knapp(T.angra, angra);
  const sparaKnapp = knapp(T.spara, spara, "huvudval");
  const avslutaKnapp = knapp(T.avsluta, avsluta);
  const hjalp = document.createElement("p");
  const rad = (...barn) => { const d = document.createElement("div"); d.className = "rad"; d.append(...barn); return d; };
  ruta.replaceChildren(rubrik, rad(...planKnappar), rad(angraKnapp, sparaKnapp, avslutaKnapp), hjalp);
  ruta.hidden = false;

  function visaLage() {
    const lugnt = !S.lyft && !S.upptagen && !sparar;
    const antal = lugnt ? osparade().length : 0;
    for (const b of planKnappar) {
      b.classList.toggle("vald", Number(b.dataset.plan) === api.V.plan);
      b.disabled = !lugnt;
    }
    angraKnapp.disabled = !lugnt || !S.historik.length;
    sparaKnapp.disabled = !lugnt;
    sparaKnapp.textContent = antal ? ersatt(T.sparaAntal, { antal }) : T.spara;
    avslutaKnapp.disabled = !lugnt;
    hjalp.textContent = S.lyft ? T.hjalpLyft : T.hjalp;
    duk.style.cursor = S.lyft ? "grabbing" : S.drag?.panorerar ? "move" : "";
  }

  function bytPlan(plan) {
    if (S.lyft || S.upptagen || plan === api.V.plan) return;
    api.visaVaning(plan);
    hallInom();
    visaLage();
  }

  async function avsluta() {
    if (S.lyft || S.upptagen) return;
    if (osparade().length) {
      const svar = await dialog.fraga({
        rubrik: T.osparatRubrik, under: T.osparatUnder, stoppar: true,
        knappar: [
          { text: T.fortsatt, tangenter: ["Escape"], varde: false, huvudval: true },
          { text: T.slutaAnda, tangenter: ["Space"], varde: true }
        ]
      }).svar;
      if (!svar) return;
      sparat.clear();
      kommIhag();
    }
    const adress = new URL(location.href);
    adress.searchParams.delete("admin");
    location.href = adress.href;
  }

  // ------------------------------------------------------------ handelser

  duk.addEventListener("contextmenu", e => e.preventDefault());

  duk.addEventListener("pointerdown", e => {
    if (dialog.oppen || nyckelOppen) return;
    duk.setPointerCapture(e.pointerId);
    S.drag = { x: e.clientX, y: e.clientY, knapp: e.button, punkt: golvpunkt(e), panorerar: false };
  });

  duk.addEventListener("pointermove", e => {
    if (S.drag) {
      const langt = Math.hypot(e.clientX - S.drag.x, e.clientY - S.drag.y) > 6;
      // Vanster knapp drar kartan bara nar man inte bar nagot. Hoger och
      // mitten drar den alltid.
      if (!S.drag.panorerar && langt && (S.drag.knapp !== 0 || !S.lyft)) S.drag.panorerar = true;
      if (S.drag.panorerar && S.drag.punkt) {
        const p = golvpunkt(e);
        if (p) {
          S.mx += S.drag.punkt.x - p.x;
          S.mz += S.drag.punkt.z - p.z;
          hallInom();
        }
        visaEtikett(e, null);
        visaLage();
        return;
      }
    }
    if (S.lyft) {
      barTill(golvpunkt(e));
      visaEtikett(e, null);
      return;
    }
    if (S.upptagen || dialog.oppen || nyckelOppen) return;
    const s = sakUnder(e);
    markera(s?.o);
    duk.style.cursor = s ? "grab" : "";
    visaEtikett(e, s ? `${namnPa(api.V, s.lista, s.o)} · ${T.klickaFlytta}` : null);
  });

  duk.addEventListener("pointerup", e => {
    const d = S.drag;
    S.drag = null;
    visaLage();
    if (!d || d.panorerar || d.knapp !== 0 || S.upptagen) return;
    if (S.lyft) { stallNer(); return; }
    const s = sakUnder(e);
    if (s) { visaEtikett(e, null); lyft(s, golvpunkt(e)); }
  });

  duk.addEventListener("pointerleave", () => { if (!S.lyft) markera(null); etikett.hidden = true; });

  duk.addEventListener("wheel", e => {
    e.preventDefault();
    if (S.lyft) {
      // Ett hack i hjulet vrider ett kvarts varv. En styrplatta skickar
      // manga sma steg, sa det blir hogst ett varv per en femtedels sekund.
      const nu = performance.now();
      if (nu - S.vridenSenast < 200 || Math.abs(e.deltaY) < 2) return;
      S.vridenSenast = nu;
      vridLyft(e.deltaY > 0);
      return;
    }
    S.avstand *= Math.exp(e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015));
    hallInom();
  }, { passive: false });

  window.addEventListener("keydown", e => {
    if (dialog.oppen || nyckelOppen) return;
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyZ") { e.preventDefault(); angra(); return; }
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyS") { e.preventDefault(); spara(); return; }
    if (S.lyft) {
      if (e.code === "ArrowLeft") { e.preventDefault(); if (!e.repeat) vridLyft(false); }
      else if (e.code === "ArrowRight" || e.code === "KeyR") { e.preventDefault(); if (!e.repeat) vridLyft(true); }
      else if (e.code === "Escape") { e.preventDefault(); avbrytLyft(); }
      else if (e.code === "Space" || e.code === "Enter") { e.preventDefault(); stallNer(); }
      return;
    }
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "KeyA", "KeyD", "KeyW", "KeyS"].includes(e.code)) {
      e.preventDefault();
      S.tangenter.add(e.code);
    } else if (e.key === "+") { S.avstand *= 0.85; hallInom(); }
    else if (e.key === "-") { S.avstand /= 0.85; hallInom(); }
  });
  window.addEventListener("keyup", e => S.tangenter.delete(e.code));
  window.addEventListener("blur", () => S.tangenter.clear());

  // Varnar om man stanger fliken med andringar som inte ar sparade.
  window.addEventListener("beforeunload", e => {
    if (osparade().length) e.preventDefault();
  });

  kommIhag();
  visaLage();

  return {
    placeraKamera,
    stega,
    // For granskningen, se window.spel.admin i main.js
    get lyft() { return S.lyft ? { id: S.lyft.obj.id, ...falt(S.lyft.sak), hinder: S.lyft.hinder } : null; },
    get upptagen() { return S.upptagen; },
    get osparade() { return osparade().map(a => ({ plan: a.plan, id: a.o.id, ...falt(a.o) })); },
    get historik() { return S.historik.slice(); },
    get kamera() { return { mx: S.mx, mz: S.mz, avstand: S.avstand }; },
    stallKamera(mx, mz, avstand) { S.mx = mx; S.mz = mz; if (avstand) S.avstand = avstand; hallInom(); },
    lyftId: async id => {
      const s = flyttbara(api.V).find(f => f.o.id === id);
      if (s) await lyft(s, null);
    },
    flyttaTill(x, z) {
      const L = S.lyft;
      // x och z ar hornet i nordvast, som i kartfilen.
      if (L) barTill({ x: x + L.sak.bredd / 2 - L.dx, z: z + L.sak.djup / 2 - L.dz });
    },
    vrid: vridLyft,
    stallNer,
    avbryt: avbrytLyft,
    angra,
    bytPlan,
    andraRaderFor: plan => osparade().filter(a => a.plan === plan).map(a => ({ id: a.o.id, ...falt(a.o) }))
  };
}
