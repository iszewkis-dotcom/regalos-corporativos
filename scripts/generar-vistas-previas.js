// Genera public/productos/<id>.svg: una vista previa por producto del catálogo,
// con los colores y el logo de la marca ficticia Energía Andina.
// Corre con: npm run vistas-previas
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOGO } from "../src/guardrails.js";
import { generarPrototipoSVG } from "../src/prototipos.js";

const carpeta = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "productos");
fs.mkdirSync(carpeta, { recursive: true });
for (const p of CATALOGO.productos) {
  fs.writeFileSync(path.join(carpeta, `${p.id}.svg`), generarPrototipoSVG({ producto_id: p.id }) + "\n");
  console.log(`✔ public/productos/${p.id}.svg`);
}
