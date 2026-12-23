import assert from "node:assert/strict";
import { test } from "node:test";
import { clavesCortasEnIdentificadores, identificadoresDe } from "../scripts/lib/claves-cortas.mjs";

const HTML = String.raw`<script>self.__next_f.push([1,"a:[\"$\",\"li\",\"tareas-despachadas-7d\",{\"children\":\"Tareas\"}]\n[\"$\",\"a\",\"Respaldo\",{}]"])</script>`;

test("el caso del 17/11/2026: «tareas» en en.json nombra tareas-despachadas-7d", () => {
  const ids = identificadoresDe(HTML);
  assert.deepEqual([...ids], ["tareas-despachadas-7d"]);
  assert.deepEqual(clavesCortasEnIdentificadores({ tareas: "tasks" }, ids), [
    { clave: "tareas", identificador: "tareas-despachadas-7d" },
  ]);
});

test("no avisa de claves largas, idénticas ni que solo coinciden a medias", () => {
  const ids = new Set(["tareas-despachadas-7d"]);
  assert.deepEqual(clavesCortasEnIdentificadores({ tarea: "task", tareas: "tareas", "tareas-despachadas-7d": "x" }, ids), []);
});
