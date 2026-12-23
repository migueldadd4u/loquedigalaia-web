// Claves de diccionario que también aparecen dentro de un identificador del payload.
//
// i18n-build.mjs aplica las claves de menos de 15 caracteres como palabra suelta en todo
// el HTML, payload RSC incluido. «tareas»→«tasks» reescribió la clave React
// `tareas-despachadas-7d` y dejó el despliegue en rojo del 17 al 24/11/2026 (#38). Desde
// entonces las claves React van blindadas; esto avisa de dónde volvería a doler si
// apareciera un sitio del payload sin blindar.

const LARGO_CORTA = 15; // el mismo corte que i18n-build.mjs
const IDENTIFICADOR = /^[\p{Ll}\p{N}]+(?:-[\p{Ll}\p{N}]+)+$/u;

/** Claves React con forma de identificador (`tareas-despachadas-7d`) del payload RSC de un HTML. */
export function identificadoresDe(html) {
  const claves = [...html.matchAll(/\[\\?"\$\\?",\\?"[^"\\]+\\?",\\?"([^"\\]+)\\?"/g)].map((m) => m[1]);
  return new Set(claves.filter((c) => IDENTIFICADOR.test(c)));
}

/** [{ clave, identificador }] por cada clave corta que el reemplazo encontraría dentro de un identificador. */
export function clavesCortasEnIdentificadores(dict, identificadores) {
  const out = [];
  for (const [clave, valor] of Object.entries(dict)) {
    if (clave.length >= LARGO_CORTA || clave === valor) continue;
    const suelta = new RegExp(`(?<![\\p{L}\\p{N}])${clave.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u");
    for (const identificador of identificadores) if (suelta.test(identificador)) out.push({ clave, identificador });
  }
  return out;
}
