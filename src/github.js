// Sparar kartfilerna direkt i bibliotekets repo pa GitHub.
//
// Webblasaren hamtar den senaste kartfilen fran GitHub, andrar bara de
// rader som hor till de flyttade mobler och hyllor, och skickar tillbaka
// filen som en ny version (en commit). Resten av filen, med sin prydliga
// uppstallning, rors inte. Sidan pa GitHub Pages byggs sedan om av sig
// sjalv, och efter en liten stund ser besokarna andringen.
//
// Nyckeln (en "fine-grained token" med ratt att andra innehallet i
// repot) klistras in av personalen och sparas bara i deras webblasare.

const API = "https://api.github.com";

/** Text till base64 och tillbaka, med svenska bokstaver i behall. */
function tillBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binar = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binar += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binar);
}
function franBase64(b64) {
  const binar = atob(b64.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(binar, c => c.charCodeAt(0)));
}

const TAL = ["x", "z", "bredd", "djup"];
const ORD = ["riktning", "rygg"];

/**
 * Andrar raderna for de givna sakerna i kartfilens text. Varje sak ar
 * { id, x, z, bredd, djup, riktning?, rygg? } och star pa en egen rad i
 * filen. Talen skrivs med tva decimaler och samma bredd som forut, sa att
 * kolumnerna fortfarande star rakt under varandra.
 */
export function andraRader(text, saker) {
  const rader = text.split("\n");
  for (const sak of saker) {
    const monster = new RegExp(`"id":\\s*"${sak.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`);
    const i = rader.findIndex(r => monster.test(r));
    if (i < 0) throw new Error(`hittar inte ${sak.id} i kartfilen`);
    let rad = rader[i];
    if (!/\}\s*,?\s*$/.test(rad)) throw new Error(`${sak.id} star inte pa en egen rad`);

    for (const nyckel of TAL) {
      const tal = new RegExp(`("${nyckel}":)(\\s*)(-?\\d+(?:\\.\\d+)?)`);
      const m = rad.match(tal);
      if (!m) throw new Error(`${sak.id} saknar ${nyckel}`);
      const bredd = m[2].length + m[3].length;
      const nytt = sak[nyckel].toFixed(2);
      rad = rad.replace(tal, `$1${(" " + nytt).padStart(Math.max(bredd, nytt.length + 1))}`);
    }
    for (const nyckel of ORD) {
      const ord = new RegExp(`("${nyckel}":\\s*)"[^"]*"`);
      if (sak[nyckel] === undefined) continue;
      if (ord.test(rad)) rad = rad.replace(ord, `$1"${sak[nyckel]}"`);
      else rad = rad.replace(/\s*\}(\s*,?\s*)$/, `, "${nyckel}": "${sak[nyckel]}" }$1`);
    }
    rader[i] = rad;
  }
  const ut = rader.join("\n");

  // Kontrollera att filen fortfarande ar giltig och sager det vi menade.
  const data = JSON.parse(ut);
  const alla = [...(data.shelves || []), ...(data.fixtures || [])];
  for (const sak of saker) {
    const o = alla.find(a => a.id === sak.id);
    for (const nyckel of TAL) {
      if (Math.abs(o[nyckel] - sak[nyckel]) > 0.006) throw new Error(`${sak.id} blev fel`);
    }
    for (const nyckel of ORD) {
      if (sak[nyckel] !== undefined && o[nyckel] !== sak[nyckel]) throw new Error(`${sak.id} blev fel`);
    }
  }
  return ut;
}

/** Ett fel fran GitHub, med statuskoden, sa att ratt text kan visas. */
export class GithubFel extends Error {
  constructor(status, meddelande) {
    super(meddelande);
    this.status = status;
  }
}

async function anrop(nyckel, metod, sokvag, kropp) {
  let svar;
  try {
    svar = await fetch(API + sokvag, {
      method: metod,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${nyckel}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(kropp ? { "Content-Type": "application/json" } : {})
      },
      body: kropp ? JSON.stringify(kropp) : undefined,
      cache: "no-store"
    });
  } catch (e) {
    throw new GithubFel(0, e.message);
  }
  const data = await svar.json().catch(() => ({}));
  if (!svar.ok) throw new GithubFel(svar.status, data.message || svar.statusText);
  return data;
}

/**
 * Sparar andringarna i en kartfil som en ny version pa GitHub.
 *   installning: { repo: "agare/namn", gren, mapp }
 *   fil:         kartfilens namn, t.ex. "layout.json"
 *   saker:       se andraRader
 *   meddelande:  vad som andrats, syns i historiken pa GitHub
 */
export async function sparaKartfil(nyckel, installning, fil, saker, meddelande) {
  const { repo, gren, mapp } = installning;
  const sokvag = `/repos/${repo}/contents/${mapp ? mapp + "/" : ""}${fil}`;
  const nu = await anrop(nyckel, "GET", `${sokvag}?ref=${encodeURIComponent(gren)}`);
  const text = andraRader(franBase64(nu.content), saker);
  const svar = await anrop(nyckel, "PUT", sokvag, {
    message: meddelande, content: tillBase64(text), sha: nu.sha, branch: gren
  });
  return { commit: svar.commit?.html_url, text };
}
