// =====================================================================
//  GUARDRAILS: las reglas del negocio viven AQUÍ, en código.
//  El prompt le explica las reglas a Claude, pero aunque Claude se
//  equivocara, estas funciones son las que deciden de verdad.
// =====================================================================
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
export const CATALOGO = JSON.parse(
  fs.readFileSync(path.join(aqui, "..", "data", "catalogo.json"), "utf8")
);

// ---- Reglas fijas del negocio (un solo lugar para cambiarlas) ----
export const REGLAS = Object.freeze({
  DESCUENTOS: [
    { desde: 200, pct: 15 },
    { desde: 50, pct: 10 },
  ],
  PLAZO_HASTA_50: 7, // días hábiles, hasta 50 unidades
  PLAZO_SOBRE_50: 15, // días hábiles, sobre 50 unidades
  MAX_UNIDADES_SIN_HUMANO: 500, // sobre esto, deriva a humano
  MAX_UNIDADES_POR_LINEA: 100000, // tope de cordura contra números absurdos
});

// Guardrail 1: solo existen los productos del catálogo.
export function buscarProductoPorId(id) {
  return CATALOGO.productos.find((p) => p.id === id) ?? null;
}

// Guardrail 2: el descuento sale SOLO de esta regla.
export function descuentoPorCantidad(unidades) {
  const regla = REGLAS.DESCUENTOS.find((r) => unidades >= r.desde);
  return regla ? regla.pct : 0;
}

// Guardrail 3: plazo de entrega fijo según cantidad.
export function plazoPorCantidad(unidades) {
  return unidades <= 50 ? REGLAS.PLAZO_HASTA_50 : REGLAS.PLAZO_SOBRE_50;
}

// Guardrail 4: cuándo es obligatorio derivar a un humano.
const PALABRAS_A_MEDIDA =
  /(100\s?%\s?a\s?medida|totalmente a medida|completamente a medida|diseño (propio|nuevo|desde cero)|desde cero|modelo (nuevo|distinto)|otra forma|forma (especial|personalizada)|producto (nuevo|especial)|r[ée]plica de)/i;

export function motivoDerivacionObligatoria({ unidades, esDisenoAMedida, textos = [] }) {
  if (unidades > REGLAS.MAX_UNIDADES_SIN_HUMANO) {
    return `Pedido de ${unidades} unidades (sobre ${REGLAS.MAX_UNIDADES_SIN_HUMANO}): requiere cotización especial con un ejecutivo.`;
  }
  if (esDisenoAMedida || textos.some((t) => PALABRAS_A_MEDIDA.test(t ?? ""))) {
    return "El cliente pide un diseño 100% a medida, fuera de los productos del catálogo.";
  }
  return null;
}

// Cálculo de precios: la ÚNICA función que produce montos.
export function calcularCotizacion(lineas) {
  const items = lineas.map((l) => {
    const p = buscarProductoPorId(l.producto_id);
    return {
      producto_id: p.id,
      nombre: p.nombre,
      cantidad: l.cantidad,
      precio_unitario: p.precio_unitario,
      personalizacion: l.personalizacion ?? "",
      subtotal: p.precio_unitario * l.cantidad,
    };
  });
  const unidades = items.reduce((s, i) => s + i.cantidad, 0);
  const subtotal = items.reduce((s, i) => s + i.subtotal, 0);
  const descuento_pct = descuentoPorCantidad(unidades);
  const descuento = Math.round((subtotal * descuento_pct) / 100);
  return {
    items,
    unidades,
    subtotal,
    descuento_pct,
    descuento,
    total: subtotal - descuento,
    plazo_dias: plazoPorCantidad(unidades),
  };
}

// ---- Validaciones de datos del cliente ----
export function validarRut(rut) {
  const limpio = String(rut).replace(/[.\s-]/g, "").toUpperCase();
  if (!/^\d{7,8}[0-9K]$/.test(limpio)) return null;
  const cuerpo = limpio.slice(0, -1);
  const dv = limpio.slice(-1);
  let suma = 0;
  let mult = 2;
  for (let i = cuerpo.length - 1; i >= 0; i--) {
    suma += Number(cuerpo[i]) * mult;
    mult = mult === 7 ? 2 : mult + 1;
  }
  const resto = 11 - (suma % 11);
  const esperado = resto === 11 ? "0" : resto === 10 ? "K" : String(resto);
  if (dv !== esperado) return null;
  // Formato estándar: 76.123.456-7
  return cuerpo.replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "-" + dv;
}

export function validarCorreo(correo) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(correo).trim());
}

export const formatoCLP = (n) => "$" + Number(n).toLocaleString("es-CL");

// =====================================================================
//  Guardrail de SALIDA: antes de mostrar la respuesta de Claude al
//  cliente, revisamos que no mencione montos ni plazos inventados.
// =====================================================================

// Todos los montos "legítimos": precios del catálogo y cualquier número
// que hayan devuelto nuestras herramientas en esta conversación.
export function montosPermitidos(mensajes) {
  const permitidos = new Set(CATALOGO.productos.map((p) => p.precio_unitario));
  for (const m of mensajes) {
    if (m.role !== "user" || !Array.isArray(m.content)) continue;
    for (const b of m.content) {
      if (b.type !== "tool_result") continue;
      const texto = typeof b.content === "string" ? b.content : JSON.stringify(b.content);
      for (const n of texto.match(/\d+/g) ?? []) permitidos.add(Number(n));
    }
  }
  return permitidos;
}

// Encuentra "$24.990", "$ 1.234.567", "24990 pesos", "CLP 3.490", etc.
function extraerMontos(texto) {
  const montos = [];
  const patrones = [
    /\$\s?(\d{1,3}(?:\.\d{3})+|\d+)/g,
    /(\d{1,3}(?:\.\d{3})+|\d{4,})\s?(?:pesos|clp)/gi,
    /clp\s?(\d{1,3}(?:\.\d{3})+|\d+)/gi,
  ];
  for (const re of patrones) {
    for (const m of texto.matchAll(re)) montos.push(Number(m[1].replace(/\./g, "")));
  }
  return montos;
}

export function revisarRespuesta(texto, mensajes) {
  const problemas = [];

  const permitidos = montosPermitidos(mensajes);
  const inventados = extraerMontos(texto).filter((n) => !permitidos.has(n));
  if (inventados.length) {
    problemas.push(
      `Mencionaste montos que no vienen del catálogo ni de la herramienta cotizar: ${inventados
        .map(formatoCLP)
        .join(", ")}.`
    );
  }

  for (const m of texto.matchAll(/(\d+)\s*d[ií]as\s*h[áa]biles/gi)) {
    const dias = Number(m[1]);
    if (dias !== REGLAS.PLAZO_HASTA_50 && dias !== REGLAS.PLAZO_SOBRE_50) {
      problemas.push(`Mencionaste un plazo de ${dias} días hábiles, que no existe.`);
    }
  }

  for (const m of texto.matchAll(/(\d{1,2})\s?%\s*(?:de\s*)?(?:descuento|dcto)/gi)) {
    const pct = Number(m[1]);
    if (!REGLAS.DESCUENTOS.some((r) => r.pct === pct)) {
      problemas.push(`Ofreciste un ${pct}% de descuento, que no está en la regla.`);
    }
  }

  return problemas;
}
