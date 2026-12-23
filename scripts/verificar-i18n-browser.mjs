// Gate de navegador sobre la exportación estática: todas las rutas × todos los
// locales, idioma declarado, h1 única, overflow horizontal, excepciones y
// console.error. Termina abriendo el selector valenciano y navegando a inglés.
//
// Uso: npm run build:static && npm run verificar:browser
// Sin dependencias nuevas: Node 22, un servidor HTTP efímero y Chrome por CDP.
// CHROME_BIN permite indicar otro Chrome/Chromium; en macOS se usa la app instalada.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";

const ROOT = process.cwd();
const OUT = resolve(ROOT, process.argv[2] ?? "out");
const PORT_HOST = "127.0.0.1";
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

const localesSource = await readFile(join(ROOT, "content", "locales.ts"), "utf8");
const locales = [...localesSource.matchAll(
  /\{\s*id:\s*"([^"]+)",\s*prefix:\s*"([^"]*)",\s*hreflang:\s*"([^"]+)",[^}]*?source:\s*"([^"]+)"\s*\}/g,
)].map(([, id, prefix, hreflang, source]) => ({ id, prefix, hreflang, source }));
if (locales.length < 17 || locales[0].prefix !== "") {
  throw new Error("No se pudieron leer los locales de content/locales.ts");
}

const localeDirs = new Set(locales.map((locale) => locale.prefix).filter(Boolean));
const routeFiles = [];
for (const entry of await readdir(OUT, { withFileTypes: true, recursive: true })) {
  if (!entry.isFile() || entry.name !== "index.html") continue;
  const rel = relative(OUT, join(entry.parentPath ?? entry.path, entry.name));
  const unix = rel.split(sep).join("/");
  if (localeDirs.has(unix.split("/")[0]) || unix === "404/index.html") continue;
  routeFiles.push(unix);
}
routeFiles.sort();
if (routeFiles.length < 13) throw new Error(`Solo ${routeFiles.length} rutas canónicas en ${OUT}`);

const MIME = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
};

function contentType(path) {
  const extension = Object.keys(MIME).find((suffix) => path.endsWith(suffix));
  return extension ? MIME[extension] : "application/octet-stream";
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", "http://localhost");
    const pathname = decodeURIComponent(url.pathname);
    let file = resolve(OUT, pathname.replace(/^\/+/, ""));
    if (file !== OUT && !file.startsWith(`${OUT}${sep}`)) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    if (pathname.endsWith("/")) file = join(file, "index.html");
    else if ((await stat(file)).isDirectory()) file = join(file, "index.html");
    const body = await readFile(file);
    response.writeHead(200, {
      "Cache-Control": "no-store",
      "Content-Type": contentType(file),
    });
    response.end(body);
  } catch {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
  }
});
await new Promise((resolveListen, rejectListen) => {
  server.once("error", rejectListen);
  server.listen(0, PORT_HOST, resolveListen);
});
const address = server.address();
if (!address || typeof address === "string") throw new Error("El servidor temporal no tiene puerto");
const origin = `http://${PORT_HOST}:${address.port}`;

const profile = await mkdtemp(join(tmpdir(), "lqdia-i18n-chrome-"));
const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const chromeBin = process.env.CHROME_BIN ?? (existsSync(macChrome) ? macChrome : "google-chrome");
const chrome = spawn(chromeBin, [
  "--headless=new",
  "--disable-gpu",
  "--disable-dev-shm-usage",
  "--no-first-run",
  "--no-sandbox",
  "--remote-debugging-address=127.0.0.1",
  "--remote-debugging-port=0",
  `--user-data-dir=${profile}`,
  "--window-size=1440,1200",
  "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });
let chromeError = null;
let chromeStderr = "";
chrome.once("error", (error) => { chromeError = error; });
chrome.stderr.on("data", (chunk) => { chromeStderr = (chromeStderr + chunk).slice(-8000); });

let ws = null;
let nextId = 0;
const pending = new Map();
let pageErrors = [];

function send(method, params = {}) {
  return new Promise((resolveSend, rejectSend) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      rejectSend(new Error(`CDP no está abierto para ${method}`));
      return;
    }
    const id = ++nextId;
    const timeout = setTimeout(() => {
      pending.delete(id);
      rejectSend(new Error(`CDP agotó el tiempo de espera en ${method}`));
    }, 15000);
    pending.set(id, { resolveSend, rejectSend, timeout, method });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  }
  return result.result.value;
}

async function waitForPage(expectedPath) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const ready = await evaluate(`location.pathname === ${JSON.stringify(expectedPath)} && document.readyState === "complete" && document.querySelectorAll("h1").length > 0`);
      if (ready) {
        await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
        return;
      }
    } catch {
      // La navegación puede destruir el contexto JS entre dos evaluaciones.
    }
    await sleep(50);
  }
  throw new Error(`La página ${expectedPath} no terminó de cargar`);
}

async function navigate(path) {
  pageErrors = [];
  await send("Page.navigate", { url: `${origin}${path}` });
  await waitForPage(path);
}

async function stopChrome() {
  if (chrome.exitCode === null && chrome.signalCode === null && !chromeError) {
    const exited = new Promise((resolveExit) => chrome.once("exit", resolveExit));
    chrome.kill("SIGTERM");
    await Promise.race([exited, sleep(3000)]);
  }
  if (chrome.exitCode === null && chrome.signalCode === null && !chromeError) {
    chrome.kill("SIGKILL");
  }
}

try {
  let debugPort = null;
  // 60 s: en el CI, con la máquina cargada, 15 no bastaron (22/12/2026). Si Chrome muere, se sabe al momento.
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline && !debugPort) {
    if (chromeError) throw chromeError;
    if (chrome.exitCode !== null) {
      throw new Error(`Chrome terminó al arrancar (${chrome.exitCode}): ${chromeStderr}`);
    }
    try {
      const firstLine = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0];
      if (firstLine) debugPort = Number(firstLine);
    } catch {
      // Chrome crea DevToolsActivePort cuando ya está listo.
    }
    if (!debugPort) await sleep(50);
  }
  if (!debugPort) throw new Error(`Chrome no expuso CDP: ${chromeStderr}`);

  const targets = await (await fetch(`http://${PORT_HOST}:${debugPort}/json/list`)).json();
  const page = targets.find((target) => target.type === "page");
  if (!page) throw new Error("Chrome no creó una pestaña inspeccionable");
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    ws.onopen = resolveOpen;
    ws.onerror = rejectOpen;
  });
  ws.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id && pending.has(message.id)) {
      const call = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(call.timeout);
      if (message.error) call.rejectSend(new Error(`${call.method}: ${message.error.message}`));
      else call.resolveSend(message.result);
    } else if (message.method === "Runtime.exceptionThrown") {
      pageErrors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    } else if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
      pageErrors.push(message.params.args.map((arg) => arg.value ?? arg.description ?? "").join(" "));
    }
  };
  ws.onclose = () => {
    for (const call of pending.values()) {
      clearTimeout(call.timeout);
      call.rejectSend(new Error(`Chrome cerró CDP durante ${call.method}`));
    }
    pending.clear();
  };
  await send("Page.enable");
  await send("Runtime.enable");

  const failures = [];
  let passed = 0;
  let total = 0;
  for (const locale of locales) {
    let localePassed = 0;
    for (const rel of routeFiles) {
      const logicalPath = `/${rel.replace(/index\.html$/, "")}`;
      const path = locale.prefix ? `/${locale.prefix}${logicalPath}` : logicalPath;
      await navigate(path);
      const state = await evaluate(`({
        path: location.pathname,
        lang: document.documentElement.lang,
        h1: document.querySelectorAll("h1").length,
        overflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) > window.innerWidth
      })`);
      const errors = [...pageErrors];
      const ok = state.path === path && state.lang === locale.hreflang && state.h1 === 1 && !state.overflow && errors.length === 0;
      total += 1;
      if (ok) {
        passed += 1;
        localePassed += 1;
      } else {
        failures.push(`${locale.id}${logicalPath} · path=${state.path} lang=${state.lang} h1=${state.h1} overflow=${state.overflow} errores=${errors.join(" | ")}`);
      }
    }
    console.log(`${localePassed === routeFiles.length ? "✓" : "✗"} ${locale.id}: ${localePassed}/${routeFiles.length} rutas · lang=${locale.hreflang}`);
  }

  await navigate("/va/");
  const opened = await evaluate(`(() => {
    const button = document.querySelector(".lang-switcher .lang-button");
    if (!(button instanceof HTMLButtonElement)) return false;
    button.click();
    return true;
  })()`);
  if (!opened) throw new Error("No se encontró el botón del selector valenciano");
  await sleep(100);
  const selectorState = await evaluate(`(() => {
    const button = document.querySelector(".lang-switcher .lang-button");
    const link = document.querySelector('.lang-switcher a[href="/en/"]');
    if (!(link instanceof HTMLAnchorElement)) return { expanded: false, english: false };
    const expanded = button?.getAttribute("aria-expanded") === "true";
    link.click();
    return { expanded, english: true };
  })()`);
  await waitForPage("/en/");
  const switched = await evaluate(`({ lang: document.documentElement.lang, path: location.pathname })`);
  const selectorErrors = [...pageErrors];
  const selectorOk = selectorState.expanded && selectorState.english && switched.lang === "en" && switched.path === "/en/" && selectorErrors.length === 0;
  console.log(`${selectorOk ? "✓" : "✗"} selector Valencià → English · /en/ · errores=${selectorErrors.length}`);
  if (!selectorOk) failures.push(`selector Valencià → English: ${JSON.stringify({ selectorState, switched, selectorErrors })}`);

  console.log(`Navegador: ${passed}/${total} rutas · ${locales.length} locales · ${failures.length} fallos`);
  if (failures.length) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error.stack ?? error);
  if (chromeStderr) console.error(`Chrome stderr:\n${chromeStderr}`);
  process.exitCode = 1;
} finally {
  if (ws) ws.close();
  await stopChrome();
  server.closeAllConnections();
  await new Promise((resolveClose) => server.close(resolveClose));
  // Los hijos de Chrome pueden seguir escribiendo un momento tras cerrarlo (ENOTEMPTY, 22/12/2026). Se reintenta, y si
  // aun así queda algo en la carpeta temporal, se dice: el veredicto es el de las páginas.
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch((error) => {
    console.warn(`⚠ queda el perfil temporal de Chrome (${error.code}): ${profile}`);
  });
}
