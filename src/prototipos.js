// =====================================================================
//  PROTOTIPOS: dibuja en SVG una vista previa de cada producto, con el
//  color elegido y el nombre de la empresa como "logo".
//  Es solo una ilustración referencial (estilo objeto impreso en 3D);
//  el diseño final se confirma con el cliente antes de imprimir.
// =====================================================================
import { buscarProductoPorId } from "./guardrails.js";

export const MARCA_POR_DEFECTO = "Energía Andina"; // empresa ficticia de la demo
const MAX_LARGO_LOGO = 28;

// Colores que entiende la herramienta (nombre en español -> código).
// También se acepta un código hex tipo #1E5AA8.
export const COLORES = Object.freeze({
  rojo: "#d32f2f",
  burdeo: "#7b1e2e",
  naranjo: "#f57c00",
  naranja: "#f57c00",
  amarillo: "#f5c400",
  dorado: "#c9a227",
  verde: "#2e8b57",
  "verde limon": "#8bc34a",
  turquesa: "#1aa39a",
  celeste: "#4fb3e8",
  azul: "#1e5aa8",
  "azul marino": "#0b3d5c",
  morado: "#7b3fa0",
  rosado: "#e86fa5",
  cafe: "#7a4e2d",
  negro: "#2b2b2b",
  gris: "#8c8c8c",
  plateado: "#b8bec4",
  blanco: "#f4f4f4",
});

// Color de cada producto cuando el cliente no elige uno (colores de Energía Andina).
const COLOR_POR_DEFECTO = {
  "estacion-servicio-15": "#1fa2d6",
  "totem-precios-12": "#0b3d5c",
  "camion-cisterna-18": "#1fa2d6",
  "llavero-surtidor": "#ffc627",
  "trofeo-reconocimiento": "#c9a227",
  "portalapices-logo": "#0b3d5c",
};

const sinTildes = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");

/** Convierte "Rojo", "azul marino" o "#1e5aa8" en un código hex. Devuelve null si no lo entiende. */
export function resolverColor(color) {
  const c = sinTildes(String(color ?? "").trim().toLowerCase()).replace(/\s+/g, " ");
  if (/^#[0-9a-f]{6}$/.test(c)) return c;
  if (/^#[0-9a-f]{3}$/.test(c)) return "#" + [...c.slice(1)].map((x) => x + x).join("");
  return COLORES[c] ?? null;
}

/** Limpia el texto del logo: sin saltos de línea, largo máximo, y marca por defecto si viene vacío. */
export function limpiarTextoLogo(texto) {
  const t = String(texto ?? "").replace(/\s+/g, " ").trim();
  if (!t) return MARCA_POR_DEFECTO;
  return t.length > MAX_LARGO_LOGO ? t.slice(0, MAX_LARGO_LOGO - 1).trimEnd() + "…" : t;
}

const xml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);

// Aclara u oscurece un color (f entre -1 y 1).
function tono(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const canal = (v) => Math.round(f < 0 ? v * (1 + f) : v + (255 - v) * f);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(canal);
  return "#" + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
}

// ---------- Logo: placa con un ícono simple + el nombre de la empresa ----------
function iconoLogo(cx, cy, r, texto) {
  if (texto === MARCA_POR_DEFECTO) {
    // Gota con rayo (marca ficticia Energía Andina)
    const s = r / 58;
    return `<g transform="translate(${cx - 60 * s} ${cy - 60 * s}) scale(${s})">
      <circle cx="60" cy="60" r="58" fill="#0b3d5c"/>
      <path d="M60 14 C60 14 28 52 28 74 a32 32 0 0 0 64 0 C92 52 60 14 60 14 Z" fill="#1fa2d6"/>
      <path d="M66 42 L46 78 H59 L53 100 L76 62 H62 Z" fill="#ffc627" stroke="#0b3d5c" stroke-width="2" stroke-linejoin="round"/>
    </g>`;
  }
  // Para otras empresas: un círculo con la inicial (forma genérica, no su logo real).
  const inicial = [...texto.replace(/[^\p{L}\p{N}]/gu, "")][0]?.toUpperCase() ?? "★";
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#263238"/>
    <text x="${cx}" y="${cy + r * 0.36}" font-size="${r * 1.05}" font-weight="700" fill="#fff" text-anchor="middle">${xml(inicial)}</text>`;
}

/** Placa blanca centrada en (cx, cy) con ícono + nombre, que cabe en el ancho dado. */
function placaLogo(cx, cy, ancho, alto, texto) {
  const r = alto * 0.34;
  const espacioTexto = ancho - alto * 0.95;
  const tam = Math.min(alto * 0.36, espacioTexto / Math.max(4, [...texto].length * 0.58));
  const xTexto = cx - ancho / 2 + alto * 0.8;
  return `<g>
    <rect x="${cx - ancho / 2}" y="${cy - alto / 2}" width="${ancho}" height="${alto}" rx="${alto * 0.22}" fill="#ffffff" stroke="#00000022"/>
    ${iconoLogo(cx - ancho / 2 + alto * 0.45, cy, r, texto)}
    <text x="${xTexto}" y="${cy + tam * 0.35}" font-size="${tam.toFixed(1)}" font-weight="700" fill="#263238">${xml(texto)}</text>
  </g>`;
}

// ---------- Dibujos de cada producto (c = color principal) ----------
const DIBUJOS = {
  "estacion-servicio-15": (c, logo) => `
    <rect x="70" y="250" width="260" height="22" rx="4" fill="#9e9e9e"/>
    <rect x="215" y="170" width="105" height="82" rx="4" fill="#eceff1" stroke="#b0bec5"/>
    <rect x="232" y="190" width="34" height="28" fill="#90caf9"/><rect x="276" y="190" width="30" height="62" fill="${tono(c, -0.2)}"/>
    <rect x="95" y="118" width="16" height="134" fill="#cfd8dc"/><rect x="200" y="118" width="16" height="134" fill="#cfd8dc"/>
    <rect x="125" y="196" width="22" height="56" rx="3" fill="${c}"/><rect x="129" y="203" width="14" height="10" fill="#e3f2fd"/>
    <rect x="164" y="196" width="22" height="56" rx="3" fill="${c}"/><rect x="168" y="203" width="14" height="10" fill="#e3f2fd"/>
    <path d="M70 96 H240 L250 110 H60 Z" fill="${tono(c, 0.25)}"/>
    <rect x="60" y="110" width="190" height="36" rx="3" fill="${c}"/>
    ${placaLogo(155, 128, 160, 26, logo)}`,

  "totem-precios-12": (c, logo) => {
    const fila = (y, tipo) => `
      <rect x="150" y="${y}" width="100" height="34" rx="4" fill="#1b1b1b"/>
      <text x="158" y="${y + 23}" font-size="13" font-weight="700" fill="#fff">${tipo}</text>
      <text x="243" y="${y + 24}" font-size="16" font-family="monospace" fill="#ff9100" text-anchor="end">8.888</text>`;
    return `
      <rect x="130" y="290" width="140" height="18" rx="4" fill="#9e9e9e"/>
      <rect x="140" y="60" width="120" height="232" rx="14" fill="${c}" stroke="${tono(c, -0.3)}" stroke-width="2"/>
      <rect x="140" y="60" width="14" height="232" rx="7" fill="${tono(c, 0.2)}"/>
      ${placaLogo(200, 92, 104, 36, logo)}
      ${fila(124, "93")}${fila(164, "95")}${fila(204, "97")}${fila(244, "DSL")}`;
  },

  "camion-cisterna-18": (c, logo) => `
    <rect x="40" y="226" width="320" height="16" rx="4" fill="#616161"/>
    <rect x="270" y="150" width="78" height="80" rx="10" fill="${tono(c, -0.15)}"/>
    <path d="M300 160 H336 Q342 160 342 168 V196 H300 Z" fill="#b3e5fc"/>
    <rect x="44" y="132" width="220" height="92" rx="44" fill="${c}" stroke="${tono(c, -0.3)}" stroke-width="2"/>
    <rect x="60" y="140" width="190" height="14" rx="7" fill="${tono(c, 0.3)}" opacity=".7"/>
    ${placaLogo(154, 184, 168, 34, logo)}
    ${[90, 140, 210, 300].map((x) => `<circle cx="${x}" cy="246" r="22" fill="#263238"/><circle cx="${x}" cy="246" r="9" fill="#9e9e9e"/>`).join("")}`,

  "llavero-surtidor": (c, logo) => `
    <circle cx="200" cy="66" r="30" fill="none" stroke="#b0bec5" stroke-width="8"/>
    <rect x="193" y="92" width="14" height="30" rx="5" fill="#90a4ae"/>
    <rect x="140" y="120" width="120" height="170" rx="18" fill="${c}" stroke="${tono(c, -0.3)}" stroke-width="2"/>
    <rect x="158" y="136" width="84" height="40" rx="6" fill="#e3f2fd"/>
    <text x="200" y="163" font-size="18" font-family="monospace" fill="#455a64" text-anchor="middle">0.000</text>
    <path d="M260 170 Q300 170 296 220 L290 270" fill="none" stroke="#37474f" stroke-width="7" stroke-linecap="round"/>
    ${placaLogo(200, 222, 112, 46, logo)}
    <rect x="150" y="256" width="100" height="18" rx="5" fill="${tono(c, -0.2)}"/>`,

  "trofeo-reconocimiento": (c, logo) => {
    const anio = new Date().getFullYear();
    return `
      <path d="M200 52 L222 98 L272 104 L235 138 L245 188 L200 163 L155 188 L165 138 L128 104 L178 98 Z" fill="${c}" stroke="${tono(c, -0.3)}" stroke-width="3" stroke-linejoin="round"/>
      <path d="M200 52 L222 98 L272 104 L235 138 L200 120 Z" fill="${tono(c, 0.25)}" opacity=".6"/>
      <rect x="188" y="176" width="24" height="44" fill="${tono(c, -0.15)}"/>
      <path d="M140 220 H260 L272 300 H128 Z" fill="#37474f"/>
      ${placaLogo(200, 250, 124, 30, logo)}
      <text x="200" y="285" font-size="12" fill="#eceff1" text-anchor="middle">Reconocimiento ${anio}</text>`;
  },

  "portalapices-logo": (c, logo) => `
    <rect x="182" y="54" width="14" height="110" fill="#ffca28" transform="rotate(-10 189 164)"/>
    <path d="M176 56 l8 -18 l8 18 z" fill="#f5d6a3" transform="rotate(-10 189 164)"/>
    <rect x="210" y="70" width="14" height="96" fill="#42a5f5" transform="rotate(8 217 166)"/>
    <rect x="236" y="62" width="10" height="104" fill="#ef5350" transform="rotate(16 241 166)"/>
    <rect x="160" y="78" width="12" height="90" fill="#66bb6a" transform="rotate(-18 166 168)"/>
    <path d="M128 150 H272 V284 Q272 300 256 300 H144 Q128 300 128 284 Z" fill="${c}" stroke="${tono(c, -0.3)}" stroke-width="2"/>
    <ellipse cx="200" cy="150" rx="72" ry="14" fill="${tono(c, -0.35)}"/>
    <rect x="136" y="164" width="16" height="128" rx="8" fill="${tono(c, 0.25)}" opacity=".7"/>
    ${placaLogo(204, 226, 124, 40, logo)}`,
};

/**
 * Genera el SVG de un prototipo.
 * @returns {string} documento SVG
 */
export function generarPrototipoSVG({ producto_id, color = "", texto_logo = "" }) {
  const producto = buscarProductoPorId(producto_id);
  if (!producto || !DIBUJOS[producto_id]) throw new Error(`Producto desconocido: ${producto_id}`);
  const hex = String(color).trim() ? resolverColor(color) : COLOR_POR_DEFECTO[producto_id];
  if (!hex) throw new Error(`Color no reconocido: ${color}`);
  const logo = limpiarTextoLogo(texto_logo);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400" role="img" aria-label="${xml(
    `Vista previa: ${producto.nombre} con logo ${logo}`
  )}" font-family="Segoe UI, Helvetica, Arial, sans-serif">
  <defs>
    <!-- Líneas de capa: el "rayado" típico de una impresión 3D -->
    <pattern id="capas" width="400" height="3" patternUnits="userSpaceOnUse">
      <rect width="400" height="1" fill="#000" opacity=".07"/>
    </pattern>
    <radialGradient id="fondo" cx="50%" cy="40%" r="70%">
      <stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#dfe5ea"/>
    </radialGradient>
  </defs>
  <rect width="400" height="400" fill="url(#fondo)"/>
  <ellipse cx="200" cy="318" rx="150" ry="16" fill="#000" opacity=".12"/>
  <g>${DIBUJOS[producto_id](hex, logo)}</g>
  <rect y="40" width="400" height="290" fill="url(#capas)" pointer-events="none"/>
  <rect x="12" y="12" width="${Math.min(376, 22 + producto.nombre.length * 7.2)}" height="24" rx="12" fill="#ffffffcc"/>
  <text x="24" y="29" font-size="12.5" font-weight="600" fill="#37474f">${xml(producto.nombre)}${producto.medida ? " · " + xml(producto.medida) : ""}</text>
  <rect x="0" y="352" width="400" height="48" fill="#263238"/>
  <text x="200" y="372" font-size="13" font-weight="700" fill="#ffc627" text-anchor="middle">VISTA PREVIA REFERENCIAL</text>
  <text x="200" y="390" font-size="11" fill="#eceff1" text-anchor="middle">El diseño final se confirma antes de imprimir</text>
</svg>`;
}

export const PRODUCTOS_CON_PROTOTIPO = Object.keys(DIBUJOS);
