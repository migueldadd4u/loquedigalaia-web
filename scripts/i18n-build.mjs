// Genera las variantes de idioma del sitio estático a partir del HTML español ya construido.
// Portado del mecanismo de add4u-web (misma filosofía, ver su scripts/i18n-build.mjs):
//  - El español es la fuente y la canónica; se queda en la raíz (solo se le inyectan
//    hreflang y canónica). Cada locale se emite en out/<prefijo>/ como copia del HTML
//    español con los textos sustituidos por su traducción (si hay diccionario en
//    content/i18n/<idioma>.json; si no, queda en español pero la URL, <html lang>,
//    canónica y hreflang existen — nada da 404) y los enlaces internos prefijados.
//  - Los assets no se duplican (rutas absolutas a la raíz).
//  - La marca va en .brand-lqdia y el selector en .lang-switcher: nunca se traducen.
//  - El texto vive DOS veces en cada HTML (nodos visibles + payload RSC): la sustitución
//    actúa sobre todo el fichero de una vez; las cadenas con " < > & \ se saltan.
//
// Uso: node scripts/i18n-build.mjs [directorio]   (por defecto out). Corre tras next build.
// Sin i18n-client: este sitio no tiene componentes cliente que pinten texto.

import { readdir, readFile, writeFile, mkdir, readFile as rf } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { parse } from "node-html-parser";

const OUT = process.argv[2] ?? "out";
const BASE = "https://loquedigalaia.com";
const DICT_DIR = "content/i18n";

// Los locales salen de content/locales.ts — fuente ÚNICA compartida con el selector.
// Antes había aquí una copia a mano y en add4u eso ya provocó divergencias: se lee el
// TS con una expresión regular para no necesitar transpilador en el script.
const localesSource = await readFile(new URL("../content/locales.ts", import.meta.url), "utf8");
const locales = [...localesSource.matchAll(
  /\{\s*id:\s*"([^"]+)",\s*prefix:\s*"([^"]*)",\s*hreflang:\s*"([^"]+)",[^}]*?source:\s*"([^"]+)"\s*\}/g,
)].map(([, id, prefix, hreflang, source]) => ({ id, prefix, hreflang, source }));
if (locales.length < 17 || locales[0].prefix !== "") {
  throw new Error(`i18n-build: se leyeron ${locales.length} locales de content/locales.ts; el formato ha cambiado`);
}

// Los segmentos con prefijo de idioma salen de la fuente única de navegación
// (content/es/site.ts) — lección de add4u: una lista a mano diverge en cuanto
// nace una sección y sus enlaces devuelven al castellano.
const navSource = await readFile(new URL("../content/es/site.ts", import.meta.url), "utf8");
const navSegments = [...navSource.matchAll(/href: "\/([a-z-]+)\/"/g)].map(([, s]) => s);
if (navSegments.length < 6) throw new Error(`i18n-build: solo ${navSegments.length} secciones leídas de content/es/site.ts; el formato cambió y los enlaces saldrían sin prefijo`);
const APP_SEGMENTS = new Set(navSegments);

// Enlace externo del pie con versión por idioma: el portal de la denuncia contra
// esPublico (content/es/site.ts → portalDenuncia). El HTML español lleva la URL
// /es/; aquí se cambia por la /en/ en los locales cuyo `source` está en `enIngles`.
// Misma longitud en bytes, así que las filas T del payload RSC no se descuadran.
const portalMatch = navSource.match(
  /export const portalDenuncia = \{\s*es: "(https:\/\/[^"]+)",\s*en: "(https:\/\/[^"]+)",\s*enIngles: \[([^\]]*)\],?\s*\}/,
);
if (!portalMatch) throw new Error("i18n-build: no se lee portalDenuncia de content/es/site.ts; el formato cambió y el enlace a la denuncia saldría en castellano en todos los idiomas");
const PORTAL_DENUNCIA = {
  es: portalMatch[1],
  en: portalMatch[2],
  enIngles: new Set([...portalMatch[3].matchAll(/"([^"]+)"/g)].map(([, s]) => s)),
};
for (const s of PORTAL_DENUNCIA.enIngles) {
  if (!locales.some((l) => l.source === s)) throw new Error(`i18n-build: portalDenuncia.enIngles nombra «${s}», que no es el source de ningún locale`);
}
const TRANSLATABLE_ATTRS = ["alt", "title", "aria-label"];
const META_KEYS = new Set(["description"]);
const OG_TW = /^(og:(title|description|image:alt)|twitter:(title|description|image:alt))$/;

function translatable(core) {
  if (!core || core.length < 2) return false;
  if (/^[\d\s.,%·|/–—-]+$/.test(core)) return false;
  if (/^(https?:|mailto:|tel:|\/)/.test(core)) return false;
  return /\p{L}/u.test(core);
}

const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT"]);
function skipSubtree(el) {
  if (SKIP_TAGS.has(el.tagName)) return true;
  const cls = el.getAttribute?.("class") ?? "";
  return /\bbrand-lqdia\b|\blang-switcher\b/.test(cls);
}

function walk(node, onText, onAttr) {
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      const core = child.rawText.trim();
      if (translatable(core)) onText(core);
      continue;
    }
    if (child.nodeType !== 1) continue;
    if (onAttr) {
      for (const a of TRANSLATABLE_ATTRS) {
        const v = child.getAttribute(a);
        if (v && translatable(v.trim())) onAttr(v.trim());
      }
      if (child.tagName === "META") {
        const name = child.getAttribute("name"), prop = child.getAttribute("property");
        const content = child.getAttribute("content");
        if (content && translatable(content.trim()) && ((name && META_KEYS.has(name)) || (prop && OG_TW.test(prop)) || (name && OG_TW.test(name))))
          onAttr(content.trim());
      }
    }
    if (!skipSubtree(child)) walk(child, onText, onAttr);
  }
}

const localeDirs = new Set(locales.map((l) => l.prefix).filter(Boolean));
async function sourceHtml() {
  const files = [];
  for (const e of await readdir(OUT, { withFileTypes: true, recursive: true })) {
    if (!e.isFile() || !e.name.endsWith(".html")) continue;
    const rel = relative(OUT, join(e.parentPath ?? e.path, e.name));
    if (localeDirs.has(rel.split("/")[0])) continue;
    if (rel === "404.html" || rel === "404/index.html") continue; // la página de error no es una ruta: sin copias ni sitemap
    files.push(rel);
  }
  return files;
}
const routeOf = (rel) => "/" + rel.replace(/\.html$/, "").replace(/(^|\/)index$/, "$1").replace(/\/$/, "");
const localeUrl = (l, route) => { const b = l.prefix ? `/${l.prefix}` : ""; return route === "/" ? BASE + (b || "/") : BASE + b + route + "/"; };
const OG_LOCALE_DEFAULTS = {
  es: "es_ES", en: "en_US", ca: "ca_ES", gl: "gl_ES", eu: "eu_ES",
  oc: "oc_ES", ast: "ast_ES", pt: "pt_PT", ko: "ko_KR", ja: "ja_JP",
  "zh-Hans": "zh_CN", "zh-Hant": "zh_TW",
};
function openGraphLocale(hreflang) {
  if (OG_LOCALE_DEFAULTS[hreflang]) return OG_LOCALE_DEFAULTS[hreflang];
  const [language, ...rest] = hreflang.split("-");
  const territory = rest.find((part) => /^[A-Z]{2}$/.test(part));
  return territory ? `${language}_${territory}` : hreflang.replaceAll("-", "_");
}

function alternatesBlock(route) {
  const links = locales.map((l) => `<link rel="alternate" hreflang="${l.hreflang}" href="${localeUrl(l, route)}"/>`);
  links.push(`<link rel="alternate" hreflang="x-default" href="${localeUrl(locales[0], route)}"/>`);
  return links.join("");
}
const canonicalTag = (l, route) => `<link rel="canonical" href="${localeUrl(l, route)}"/>`;

function prefixLinks(html, prefix) {
  if (!prefix) return html;
  const segAlt = [...APP_SEGMENTS].join("|");
  html = html.replace(/(href|action)="(\/[^"]*)"/g, (m, attr, url) => {
    if (url === "/") return `${attr}="/${prefix}/"`;
    return APP_SEGMENTS.has(url.split("/")[1]) ? `${attr}="/${prefix}${url}"` : m;
  });
  html = html.replace(new RegExp(`\\\\"(/(?:${segAlt})(?:/[^"\\\\]*)?)\\\\"`, "g"), (m, url) => `\\"/${prefix}${url}\\"`);
  html = html.replace(/\\"href\\":\\"\/\\"/g, `\\"href\\":\\"/${prefix}/\\"`);
  return html;
}

const SPECIAL = /["<>&\\]/;
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function buildReplacer(dict) {
  if (!dict) return null;
  const entries = Object.entries(dict)
    .filter(([k, v]) => v !== k && !SPECIAL.test(k) && !SPECIAL.test(v))
    .sort((a, b) => b[0].length - a[0].length);
  const longs = entries.filter(([k]) => k.length >= 15);
  const shorts = entries.filter(([k]) => k.length < 15);
  let re = null; const map = new Map(shorts);
  if (shorts.length) re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${shorts.map(([k]) => escRe(k)).join("|")})(?![\\p{L}\\p{N}])`, "gu");
  return { longs, re, map };
}
// Nombres propios que NUNCA se traducen. Sin esto, la clave corta «la IA»→«AI»
// convertía la marca en «Lo que diga AI» (pasó en la primera pasada): se blindan
// con un centinela sin letras antes de traducir y se restauran al final.
const PROTECTED = ["Lo que diga la IA", "ClonMADv3", "Jarvis", "Add4u", "Alastria", "ISBE", "GestDocAI"];
const sentinel = (i) => `\u0001N${i}\u0001`;
// Se protege el HTML y TAMBIEN las claves/valores del diccionario, para que las cadenas
// largas que contienen la marca sigan casando (ambos lados llevan centinela).
function protectNames(s) {
  PROTECTED.forEach((name, i) => { s = s.split(name).join(sentinel(i)); });
  return s;
}
function restoreNames(s) {
  PROTECTED.forEach((name, i) => { s = s.split(sentinel(i)).join(name); });
  return s;
}

// El reemplazo global también recorre el payload RSC, pero nunca debe traducir
// URLs, rutas ni el Dataset canónico: son identificadores de máquina. Se blindan
// con centinelas y se restauran antes de prefijar los enlaces del locale.
function shieldMachineValues(html) {
  const values = [];
  const stash = (value) => {
    const token = `\u0002P${values.length}\u0003`;
    values.push(value);
    return token;
  };

  const jsonLd = [...html.matchAll(
    /<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi,
  )];
  for (const match of jsonLd) {
    let parsed;
    try { parsed = JSON.parse(match[1]); } catch { continue; }
    if (parsed?.["@type"] !== "Dataset") continue;
    // La misma cadena aparece una segunda vez escapada en el payload RSC.
    const escaped = JSON.stringify(match[1]).slice(1, -1);
    if (html.includes(escaped)) html = html.split(escaped).join(stash(escaped));
    html = html.split(match[0]).join(stash(match[0]));
  }

  // Los segmentos de ruta del árbol del router (fila 0 del payload RSC) van sin barra,
  // así que la regla de rutas de abajo no los ve. La clave corta «manifiesto»→«宣言» de
  // zh.json convertía `"children":["manifiesto",{…` en `["宣言",{…` y el router de Next
  // lanzaba `InvalidCharacterError` en btoa (createSegmentRequestKeyPart) al abrir
  // /zh/manifiesto/ (producción, 26/09/2026); en los alfabetos latinos no había
  // excepción, pero el árbol nombraba una ruta que no existe. Dos posiciones:
  //  - el árbol: `"<hueco>":["<segmento>",{…` — un hijo React nunca es `"texto",{`;
  //  - las partes de la URL canónica: `"c":["","<segmento>",…,""]`, entera.
  const segAlt = [...APP_SEGMENTS].map(escRe).join("|");
  html = html.replace(
    new RegExp(`(\\\\"[^"\\\\]+\\\\":\\[\\\\")(${segAlt})(?=\\\\",\\{)`, "g"),
    (m, head, segment) => head + stash(segment),
  );
  html = html.replace(/\\"c\\":\[\\"\\"(?:,\\"[^"\\]*\\")*\]/g, (value) => stash(value));

  // Las claves de los elementos React del payload (`["$","<tipo>","<clave>",{…`) son
  // identificadores, no texto. La clave corta «tareas»→«tasks» de en.json convertía
  // `"tareas-despachadas-7d"` en `"tasks-despachadas-7d"`; esa clave abre la fila que
  // sigue a la fila T del gráfico de /pulso, fixFlightTextRows ya no encontraba el
  // cierre de la fila T y la build abortaba: Deploy producción en rojo del 17/11 al
  // 24/11/2026. Se blindan todas: la clave del idioma debe ser la del español.
  html = html.replace(
    /(\\"\$\\",\\"[^"\\]+\\",\\")([^"\\]+)(?=\\",)/g,
    (m, head, key) => head + stash(key),
  );

  html = html.replace(
    // La barra suelta solo abre una ruta si NO viene pegada a letra o cifra. Sin
    // ese matiz se blindaban trozos de prosa —«ISO/IEC 42001», «Ley 34/2002»— y
    // la cadena dejaba de casar con su clave del diccionario: la frase entera se
    // quedaba en español, en los 13 idiomas y sin avisar. Lo cazó
    // scripts/verificar-i18n.mjs, que compara contra el HTML ya generado.
    /(?<!<)(?:https?:\/\/|mailto:|tel:|(?<![\p{L}\p{N}])\/(?![/*])|#[\p{L}\p{N}_-])[^\s"'<>\\]+/gu,
    (value) => stash(value),
  );
  return {
    html,
    restore(value) {
      values.forEach((original, index) => {
        value = value.split(`\u0002P${index}\u0003`).join(original);
      });
      return value;
    },
  };
}

// Un literal del payload puede quedar partido entre dos <script> push. Se traduce
// también ahí, conservando el cierre/apertura para no tocar el formato del stream.
const FLIGHT_SEAM = "\"])</script><script>self.__next_f.push([1,\"";
function translateAcrossFlightSeams(html, from, to) {
  let seamAt = html.indexOf(FLIGHT_SEAM);
  while (seamAt !== -1) {
    let matched = false;
    for (let left = 1; left < from.length; left++) {
      if (!html.startsWith(from.slice(0, left), seamAt - left)) continue;
      if (!html.startsWith(from.slice(left), seamAt + FLIGHT_SEAM.length)) continue;
      let cut = Math.round((left / from.length) * to.length);
      if (cut > 0 && cut < to.length && /[\uD800-\uDBFF]/.test(to[cut - 1]) && /[\uDC00-\uDFFF]/.test(to[cut])) cut--;
      const start = seamAt - left;
      const end = seamAt + FLIGHT_SEAM.length + from.length - left;
      html = html.slice(0, start) + to.slice(0, cut) + FLIGHT_SEAM + to.slice(cut) + html.slice(end);
      seamAt = html.indexOf(FLIGHT_SEAM, start + cut + FLIGHT_SEAM.length);
      matched = true;
      break;
    }
    if (!matched) seamAt = html.indexOf(FLIGHT_SEAM, seamAt + FLIGHT_SEAM.length);
  }
  return html;
}

function translate(html, r) {
  if (!r) return html;
  const flight = flightStream(html);
  const shield = shieldMachineValues(html);
  html = protectNames(shield.html);
  for (const [from, to] of r.longs) {
    html = html.split(from).join(to);
    if (flight.includes(restoreNames(from))) html = translateAcrossFlightSeams(html, from, to);
  }
  if (r.re) html = html.replace(r.re, (m) => r.map.get(m) ?? m);
  return shield.restore(restoreNames(html));
}

// Las filas de texto largo del payload RSC (`<id>:T<lenHex>,<contenido>`) declaran la
// longitud de su contenido en BYTES UTF-8. La sustitución cambia el contenido pero no
// ese prefijo: el lector RSC del navegador lee los bytes declarados, pisa la fila
// siguiente y la página entera cae con «Connection closed» (pasó en producción:
// /en/manifiesto y /en/faq devolvían la página de error de Next; lo cazó la revisión
// visual del gauntlet i18n — el verificador solo mira texto visible y lo daba por bueno).
// Ojo con el reparto: el stream flight llega troceado entre varios <script> push, y una
// fila T puede cruzar el corte — hay que recomponer el stream entero antes de medir.
// Estrategia: el español está íntegro por construcción, así que de él se aprende cómo
// sigue cada fila T (los caracteres estructurales de la fila siguiente); tras traducir
// se localiza ese cierre en el stream recomponido y se reescribe SOLO el prefijo hex,
// que vive en el mismo <script> donde arranca la fila.
const FLIGHT_RE = /<script>self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)<\/script>/g;

function flightStream(html) {
  const parts = [];
  for (const m of html.matchAll(FLIGHT_RE)) {
    try { parts.push(JSON.parse(`"${m[1]}"`)); } catch { /* literal ajeno: fuera */ }
  }
  return parts.join("");
}

function flightTextRowTails(esHtml) {
  const stream = flightStream(esHtml);
  const buf = Buffer.from(stream, "utf8");
  const tails = new Map();
  for (const row of stream.matchAll(/\n([0-9a-f]{1,2}):T([0-9a-f]+),/g)) {
    const byteStart = Buffer.byteLength(stream.slice(0, row.index + row[0].length), "utf8");
    const endByte = byteStart + parseInt(row[2], 16);
    const endChar = buf.subarray(0, endByte).toString("utf8").length;
    const tail = stream.slice(endChar, endChar + 24);
    if (!/^[0-9a-f]{1,2}:/.test(tail)) {
      throw new Error(`i18n-build: la fila T «${row[1]}» del español no cierra donde declara; el formato RSC ha cambiado y este ajuste hay que revisarlo`);
    }
    tails.set(row[1], tail);
  }
  return tails;
}

function fixFlightTextRows(html, tails) {
  if (!tails.size) return html;
  const stream = flightStream(html);
  for (const [id, tail] of tails) {
    const m = new RegExp(`\\n${id}:T([0-9a-f]+),`).exec(stream);
    if (!m) continue;
    const contentStart = m.index + m[0].length;
    const end = stream.indexOf(tail, contentStart);
    if (end === -1) {
      throw new Error(`i18n-build: no se encuentra el cierre de la fila T «${id}» tras traducir; no se escribe HTML con el payload RSC corrupto`);
    }
    const hex = Buffer.byteLength(stream.slice(contentStart, end), "utf8").toString(16);
    if (hex === m[1]) continue;
    // El prefijo vive, escapado como literal JS («\n» son dos caracteres), en el <script>
    // donde arranca la fila; el contenido puede seguir en scripts posteriores y no se toca.
    const rawMarker = new RegExp(`(\\\\n${id}:T)${m[1]},`, "g");
    const hits = html.match(rawMarker);
    if (!hits || hits.length !== 1) {
      throw new Error(`i18n-build: el prefijo de la fila T «${id}» aparece ${hits ? hits.length : 0} veces; se esperaba exactamente 1`);
    }
    html = html.replace(rawMarker, `$1${hex},`);
  }
  return html;
}

function localize(html, l, route, entries) {
  html = translate(html, entries);
  html = prefixLinks(html, l.prefix);
  if (PORTAL_DENUNCIA.enIngles.has(l.source)) html = html.split(PORTAL_DENUNCIA.es).join(PORTAL_DENUNCIA.en);
  html = html.replace(/<html lang="es">/, `<html lang="${l.hreflang}">`);
  html = html.replace(/\\"lang\\":\\"es\\"/g, `\\"lang\\":\\"${l.hreflang}\\"`);
  html = html.replace(
    /(<meta property="og:url" content=")[^"]*(")/,
    `$1${localeUrl(l, route)}$2`,
  );
  html = html.replace(
    /(<meta property="og:locale" content=")[^"]*(")/,
    `$1${openGraphLocale(l.hreflang)}$2`,
  );
  if (html.includes('rel="canonical"')) {
    html = html.replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${localeUrl(l, route)}$2`);
  } else {
    html = html.replace("</head>", `${canonicalTag(l, route)}</head>`);
  }
  if (!html.includes('hreflang="x-default"')) html = html.replace("</head>", `${alternatesBlock(route)}</head>`);
  return html;
}

// Diccionarios: comillas rectas → « » para que el reemplazo sea seguro en HTML y RSC.
const sanitize = (v) => v.replace(/"([^"]*)"/g, "«$1»").replace(/"/g, "'");
const entriesBySource = {};
for (const l of locales) {
  const p = join(DICT_DIR, `${l.source}.json`);
  if (l.source !== "es" && !(l.source in entriesBySource) && existsSync(p)) {
    const raw = JSON.parse(await rf(p, "utf8"));
    const clean = Object.fromEntries(
      Object.entries(raw).map(([k, v]) => [protectNames(k), protectNames(sanitize(v))]),
    );
    entriesBySource[l.source] = buildReplacer(clean);
  }
}

// Inventario para traductores (strings únicos, ordenados).
const sources = await sourceHtml();
const inventory = new Set();
for (const rel of sources) {
  const root = parse(await readFile(join(OUT, rel), "utf8"), { comment: true });
  walk(root, (core) => inventory.add(core), (core) => inventory.add(core));
}
await mkdir(DICT_DIR, { recursive: true });
await writeFile(join(DICT_DIR, "_inventory.json"), JSON.stringify([...inventory].sort(), null, 2));

// Generación.
let written = 0;
for (const rel of sources) {
  const es = await readFile(join(OUT, rel), "utf8");
  const route = routeOf(rel);
  let esOut = es;
  if (!esOut.includes('rel="canonical"')) esOut = esOut.replace("</head>", `${canonicalTag(locales[0], route)}</head>`);
  if (!esOut.includes('hreflang="x-default"')) esOut = esOut.replace("</head>", `${alternatesBlock(route)}</head>`);
  if (esOut !== es) await writeFile(join(OUT, rel), esOut);
  const flightTails = flightTextRowTails(esOut);
  for (const l of locales) {
    if (!l.prefix) continue;
    const out = join(OUT, l.prefix, rel);
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, fixFlightTextRows(localize(esOut, l, route, entriesBySource[l.source]), flightTails));
    written++;
  }
}

// Sitemap con alternativas hreflang.
const routes = sources.map(routeOf).sort();
const lastmod = new Date().toISOString();
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${routes.map((r) => locales.map((l) => `  <url>
    <loc>${localeUrl(l, r)}</loc>
${locales.map((a) => `    <xhtml:link rel="alternate" hreflang="${a.hreflang}" href="${localeUrl(a, r)}"/>`).join("\n")}
    <xhtml:link rel="alternate" hreflang="x-default" href="${localeUrl(locales[0], r)}"/>
    <lastmod>${lastmod}</lastmod>
  </url>`).join("\n")).join("\n")}
</urlset>
`;
await writeFile(join(OUT, "sitemap.xml"), sitemap);

const withDict = locales.filter((l) => entriesBySource[l.source]).map((l) => l.id);
console.log(`i18n-build · ${locales.length} locales · ${written} HTML generados · ${inventory.size} strings en inventario · con traducción: ${withDict.length ? withDict.join(", ") : "ninguno aún"}`);
