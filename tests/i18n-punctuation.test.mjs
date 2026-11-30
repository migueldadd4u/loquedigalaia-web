// Asturianu, català, galego y valencià conservan en estos diccionarios los signos
// españoles de apertura. No se impone esa regla a idiomas que no los utilizan.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const IDS = ["ast", "ca", "gl", "va"];

for (const id of IDS) {
  test(`${id}: las aperturas ¿ y ¡ coinciden con la clave española`, async () => {
    const dictionary = JSON.parse(
      await readFile(new URL(`../content/i18n/${id}.json`, import.meta.url), "utf8"),
    );
    const bad = [];
    for (const [source, translated] of Object.entries(dictionary)) {
      for (const mark of ["¿", "¡"]) {
        const expected = source.split(mark).length - 1;
        const actual = translated.split(mark).length - 1;
        if (expected !== actual) {
          bad.push(`${source}: ${mark} ${actual}/${expected}`);
        }
      }
    }
    assert.deepEqual(bad, [], `aperturas desiguales:\n${bad.join("\n")}`);
  });
}
