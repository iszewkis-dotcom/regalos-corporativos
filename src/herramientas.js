// =====================================================================
//  HERRAMIENTAS del agente.
//  1) DEFINICIONES: lo que Claude "ve" (nombre, descripción, parámetros).
//  2) EJECUCIÓN: lo que nuestro servidor hace de verdad cuando Claude
//     pide usar una herramienta. Claude nunca toca la base de datos:
//     solo pide, y este código decide.
// =====================================================================
import crypto from "node:crypto";
import {
  CATALOGO,
  REGLAS,
  buscarProductoPorId,
  calcularCotizacion,
  motivoDerivacionObligatoria,
  validarRut,
  validarCorreo,
  formatoCLP,
} from "./guardrails.js";
import * as db from "./db.js";
import { COLORES, MARCA_POR_DEFECTO, resolverColor, limpiarTextoLogo } from "./prototipos.js";

const IDS_PRODUCTOS = CATALOGO.productos.map((p) => p.id);

// ---------------------------------------------------------------------
// 1) DEFINICIONES (formato de la API de Claude)
//    strict: true => Claude está obligado a respetar exactamente estos
//    esquemas (tipos, campos obligatorios, valores permitidos).
// ---------------------------------------------------------------------
export const DEFINICIONES = [
  {
    name: "buscar_productos",
    description:
      "Busca productos en el catálogo oficial. Úsala SIEMPRE antes de hablar de un producto. " +
      "Con consulta vacía devuelve el catálogo completo. Devuelve id, nombre, medida, precio unitario y personalización.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        consulta: {
          type: "string",
          description: "Texto a buscar (ej: 'camión', 'llavero'). Cadena vacía para ver todo.",
        },
      },
      required: ["consulta"],
      additionalProperties: false,
    },
  },
  {
    name: "cotizar",
    description:
      "Calcula el precio de una cotización. Es la ÚNICA forma válida de obtener montos: subtotal, descuento, total y plazo. " +
      "Aplica automáticamente las reglas de descuento por volumen y plazos de entrega. " +
      "Devuelve un cotizacion_id que se necesita para crear el pedido.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          description: "Productos a cotizar (uno o más).",
          items: {
            type: "object",
            properties: {
              producto_id: { type: "string", enum: IDS_PRODUCTOS },
              cantidad: { type: "integer", description: "Unidades (entero mayor que 0)." },
              personalizacion: {
                type: "string",
                description: "Qué se personaliza: logo, colores, textos, nombre y año, etc.",
              },
            },
            required: ["producto_id", "cantidad", "personalizacion"],
            additionalProperties: false,
          },
        },
        es_diseno_a_medida: {
          type: "boolean",
          description:
            "true si el cliente pide un diseño 100% a medida o un producto que no está en el catálogo.",
        },
      },
      required: ["items", "es_diseno_a_medida"],
      additionalProperties: false,
    },
  },
  {
    name: "crear_pedido",
    description:
      "Crea un pedido a partir de una cotización ya hecha. Pide antes al cliente TODOS estos datos: " +
      "nombre de contacto, empresa, RUT de la empresa, correo y dirección de despacho. " +
      "Confirma con el cliente el resumen antes de llamarla.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        cotizacion_id: { type: "string" },
        nombre: { type: "string" },
        empresa: { type: "string" },
        rut_empresa: { type: "string", description: "Ej: 76.123.456-0" },
        correo: { type: "string" },
        direccion: { type: "string", description: "Dirección de despacho completa con comuna." },
      },
      required: ["cotizacion_id", "nombre", "empresa", "rut_empresa", "correo", "direccion"],
      additionalProperties: false,
    },
  },
  {
    name: "generar_link_pago",
    description:
      "Genera el link de pago (SIMULADO, de prueba) para un pedido pendiente de pago. " +
      "Entrega el link tal cual al cliente.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { pedido_id: { type: "string" } },
      required: ["pedido_id"],
      additionalProperties: false,
    },
  },
  {
    name: "mostrar_prototipo",
    description:
      "Muestra en el chat una IMAGEN de vista previa del producto con el color elegido y el nombre de la empresa " +
      "del cliente como logo. Úsala ANTES del pago, idealmente justo después de cotizar, y siempre que el cliente " +
      "quiera ver cómo quedaría su pedido. La imagen aparece sola en el chat (no pegues ningún link). " +
      "Es una vista previa referencial: el diseño final se confirma antes de imprimir.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        producto: { type: "string", enum: IDS_PRODUCTOS, description: "id del producto del catálogo." },
        color: {
          type: "string",
          description:
            `Color principal en español (${Object.keys(COLORES).join(", ")}) o código hex como #1E5AA8. ` +
            "Cadena vacía para usar el color por defecto del producto.",
        },
        texto_logo: {
          type: "string",
          description: `Nombre de la empresa del cliente para el logo. Cadena vacía si no lo ha dado (se usa "${MARCA_POR_DEFECTO}").`,
        },
      },
      required: ["producto", "color", "texto_logo"],
      additionalProperties: false,
    },
  },
  {
    name: "derivar_a_humano",
    description:
      "Deriva la conversación a una persona del equipo. Úsala si: el pedido supera 500 unidades, " +
      "piden un diseño 100% a medida, piden un descuento o condición fuera de la regla, hay un reclamo, " +
      "o el cliente pide hablar con una persona.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        motivo: { type: "string", description: "Motivo breve." },
        resumen: { type: "string", description: "Resumen de lo que necesita el cliente." },
        contacto: {
          type: "string",
          description: "Nombre, empresa y correo/teléfono si el cliente los dio; vacío si no.",
        },
      },
      required: ["motivo", "resumen", "contacto"],
      additionalProperties: false,
    },
  },
];

// ---------------------------------------------------------------------
// 2) EJECUCIÓN
//    Cada función recibe lo que Claude pidió y devuelve un objeto.
//    Si algo no cumple las reglas, devolvemos { error: ... } y Claude
//    se lo explica al cliente. Nunca confiamos ciegamente en Claude.
// ---------------------------------------------------------------------
class ErrorHerramienta extends Error {}

function buscar_productos({ consulta }) {
  const q = String(consulta ?? "").toLowerCase().trim();
  const sinTildes = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");
  const palabras = sinTildes(q).split(/\s+/).filter((w) => w.length > 2);
  let resultados = CATALOGO.productos;
  if (palabras.length) {
    resultados = CATALOGO.productos.filter((p) => {
      const texto = sinTildes(`${p.nombre} ${p.categoria} ${p.personalizacion}`.toLowerCase());
      return palabras.some((w) => texto.includes(w.replace(/s$/, "")));
    });
  }
  return {
    moneda: "CLP",
    encontrados: resultados.length,
    productos: resultados.map((p) => ({
      id: p.id,
      nombre: p.nombre,
      medida: p.medida ?? "sin medida especificada",
      precio_unitario: p.precio_unitario,
      precio_unitario_texto: formatoCLP(p.precio_unitario),
      personalizacion: p.personalizacion,
    })),
    nota:
      resultados.length === 0
        ? "No existe ese producto en el catálogo. No lo ofrezcas; muestra las alternativas del catálogo o deriva a humano si quiere un diseño a medida."
        : undefined,
  };
}

function cotizar({ items, es_diseno_a_medida }, ctx) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ErrorHerramienta("Debes indicar al menos un producto.");
  }
  for (const it of items) {
    if (!buscarProductoPorId(it.producto_id)) {
      throw new ErrorHerramienta(`El producto "${it.producto_id}" no existe en el catálogo.`);
    }
    if (!Number.isInteger(it.cantidad) || it.cantidad < 1 || it.cantidad > REGLAS.MAX_UNIDADES_POR_LINEA) {
      throw new ErrorHerramienta(`Cantidad inválida para ${it.producto_id}: ${it.cantidad}.`);
    }
  }

  const calculo = calcularCotizacion(items);

  // Guardrail: sobre 500 unidades o diseño a medida => humano, lo decida o no Claude.
  const motivo = motivoDerivacionObligatoria({
    unidades: calculo.unidades,
    esDisenoAMedida: es_diseno_a_medida,
    textos: items.map((i) => i.personalizacion),
  });
  if (motivo) {
    const id = db.guardarDerivacion({
      sesion_id: ctx.sesionId,
      motivo,
      resumen: items.map((i) => `${i.cantidad} x ${i.producto_id} (${i.personalizacion})`).join("; "),
      contacto: "",
      origen: "automatica (regla en código)",
    });
    return {
      requiere_humano: true,
      caso_id: id,
      motivo,
      instruccion:
        "NO entregues precios ni plazos para este caso. Explica que un ejecutivo lo contactará y pide nombre, empresa y correo si aún no los tienes.",
    };
  }

  const cotizacion = { id: "COT-" + crypto.randomBytes(3).toString("hex").toUpperCase(), sesion_id: ctx.sesionId, ...calculo };
  db.guardarCotizacion(cotizacion);

  return {
    cotizacion_id: cotizacion.id,
    moneda: "CLP",
    items: calculo.items.map((i) => ({
      ...i,
      precio_unitario_texto: formatoCLP(i.precio_unitario),
      subtotal_texto: formatoCLP(i.subtotal),
    })),
    unidades_totales: calculo.unidades,
    subtotal: calculo.subtotal,
    subtotal_texto: formatoCLP(calculo.subtotal),
    descuento_pct: calculo.descuento_pct,
    descuento: calculo.descuento,
    descuento_texto: formatoCLP(calculo.descuento),
    total: calculo.total,
    total_texto: formatoCLP(calculo.total),
    plazo_dias_habiles: calculo.plazo_dias,
    regla_aplicada:
      calculo.descuento_pct > 0
        ? `${calculo.descuento_pct}% de descuento por ${calculo.unidades} unidades.`
        : "Sin descuento (el descuento parte en 50 unidades).",
  };
}

function crear_pedido(datos, ctx) {
  const cot = db.obtenerCotizacion(datos.cotizacion_id);
  if (!cot) throw new ErrorHerramienta("Esa cotización no existe. Primero usa la herramienta cotizar.");

  const faltan = ["nombre", "empresa", "rut_empresa", "correo", "direccion"].filter(
    (k) => !String(datos[k] ?? "").trim()
  );
  if (faltan.length) throw new ErrorHerramienta(`Faltan datos del cliente: ${faltan.join(", ")}.`);

  const rut = validarRut(datos.rut_empresa);
  if (!rut) throw new ErrorHerramienta("El RUT de la empresa no es válido (revisa el dígito verificador).");
  if (!validarCorreo(datos.correo)) throw new ErrorHerramienta("El correo no tiene un formato válido.");

  const pedido = {
    id: "PED-" + crypto.randomBytes(3).toString("hex").toUpperCase(),
    sesion_id: ctx.sesionId,
    cotizacion_id: cot.id,
    nombre: datos.nombre.trim(),
    empresa: datos.empresa.trim(),
    rut_empresa: rut,
    correo: datos.correo.trim(),
    direccion: datos.direccion.trim(),
    // El total se copia de la cotización guardada: Claude no puede cambiarlo.
    total: cot.total,
    plazo_dias: cot.plazo_dias,
    estado: "pendiente_pago",
  };
  db.guardarPedido(pedido);
  return {
    pedido_id: pedido.id,
    estado: pedido.estado,
    total: pedido.total,
    total_texto: formatoCLP(pedido.total),
    plazo_dias_habiles: pedido.plazo_dias,
    siguiente_paso: "Genera el link de pago con generar_link_pago.",
  };
}

function generar_link_pago({ pedido_id }, ctx) {
  const pedido = db.obtenerPedido(pedido_id);
  if (!pedido) throw new ErrorHerramienta("Ese pedido no existe.");
  if (pedido.sesion_id !== ctx.sesionId) throw new ErrorHerramienta("Ese pedido no pertenece a esta conversación.");
  if (pedido.estado !== "pendiente_pago") {
    throw new ErrorHerramienta(`El pedido está en estado "${pedido.estado}"; no necesita pago.`);
  }
  const token = pedido.token_pago ?? crypto.randomBytes(12).toString("hex");
  db.asignarTokenPago(pedido.id, token);
  return {
    pedido_id: pedido.id,
    link_pago: `${ctx.baseUrl}/pago/${token}`,
    total_texto: formatoCLP(pedido.total),
    aviso: "Es un pago SIMULADO de prueba: al abrir el link el pedido queda pagado. No se cobra dinero real.",
  };
}

function mostrar_prototipo({ producto, color, texto_logo }) {
  const p = buscarProductoPorId(producto);
  if (!p) throw new ErrorHerramienta(`El producto "${producto}" no existe en el catálogo.`);
  const colorTexto = String(color ?? "").trim();
  if (colorTexto && !resolverColor(colorTexto)) {
    throw new ErrorHerramienta(
      `No reconozco el color "${colorTexto}". Usa uno de estos: ${Object.keys(COLORES).join(", ")}, o un código hex (#RRGGBB).`
    );
  }
  const logo = limpiarTextoLogo(texto_logo);
  const porDefecto = !colorTexto && logo === MARCA_POR_DEFECTO;
  // Sin personalización usamos la imagen fija del catálogo; si no, el servidor la dibuja al vuelo.
  const imagen_url = porDefecto
    ? `/productos/${p.id}.svg`
    : "/api/prototipo?" + new URLSearchParams({ producto: p.id, color: colorTexto, texto: logo });
  return {
    mostrado_al_cliente: true,
    imagen_url,
    producto: p.nombre,
    color: colorTexto || "color por defecto",
    texto_logo: logo,
    aviso:
      "La imagen ya se mostró en el chat. Dile al cliente que es una vista previa REFERENCIAL y que el diseño final " +
      "(con su logo real) se confirma con él antes de imprimir. No pegues el link de la imagen.",
  };
}

function derivar_a_humano({ motivo, resumen, contacto }, ctx) {
  const id = db.guardarDerivacion({ sesion_id: ctx.sesionId, motivo, resumen, contacto, origen: "agente" });
  return { caso_id: id, estado: "pendiente", mensaje: "Un ejecutivo revisará el caso en horario hábil." };
}

const EJECUTORES = { buscar_productos, cotizar, crear_pedido, generar_link_pago, mostrar_prototipo, derivar_a_humano };

// Punto único de entrada: devuelve el bloque tool_result que se le envía a Claude.
export function ejecutarHerramienta(bloque, ctx) {
  const fn = EJECUTORES[bloque.name];
  try {
    if (!fn) throw new ErrorHerramienta(`Herramienta desconocida: ${bloque.name}`);
    const resultado = fn(bloque.input ?? {}, ctx);
    return { type: "tool_result", tool_use_id: bloque.id, content: JSON.stringify(resultado) };
  } catch (e) {
    const mensaje = e instanceof ErrorHerramienta ? e.message : "Error interno al ejecutar la herramienta.";
    if (!(e instanceof ErrorHerramienta)) console.error(`[herramienta ${bloque.name}]`, e);
    return {
      type: "tool_result",
      tool_use_id: bloque.id,
      content: JSON.stringify({ error: mensaje }),
      is_error: true,
    };
  }
}
