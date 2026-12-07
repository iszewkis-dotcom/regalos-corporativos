// =====================================================================
//  AGENTE: el "bucle" que conversa con Claude.
//  1. Le mandamos a Claude el historial + las herramientas.
//  2. Si Claude pide una herramienta, la ejecutamos y le devolvemos el
//     resultado. Repetimos hasta que Claude responda con texto final.
//  3. Antes de mostrar ese texto, el guardrail de salida lo revisa.
// =====================================================================
import Anthropic from "@anthropic-ai/sdk";
import { DEFINICIONES, ejecutarHerramienta } from "./herramientas.js";
import { revisarRespuesta, REGLAS } from "./guardrails.js";
import * as db from "./db.js";

const client = new Anthropic(); // lee ANTHROPIC_API_KEY del archivo .env

const MODELO = "claude-opus-5-5";
const MAX_VUELTAS = 10; // tope de llamadas a herramientas por mensaje del cliente

const SISTEMA = `Eres el asistente de ventas de "Regalos Corporativos", una tienda de regalos impresos en 3D para empresas de energía y combustibles en Chile. Atiendes por un chat estilo WhatsApp: escribe en español de Chile, cordial y breve (mensajes cortos, sin tablas ni títulos; puedes usar *negrita* y listas simples con guiones).

Tu trabajo es llevar la venta completa: entender qué necesita el cliente, mostrar productos, cotizar, mostrar un prototipo de cómo quedaría su pedido, tomar los datos, crear el pedido y enviar el link de pago.

Reglas que DEBES cumplir:
- Solo existen los productos que devuelve la herramienta buscar_productos. Nunca inventes productos, medidas ni materiales. Los colores posibles son los que acepta mostrar_prototipo.
- Nunca calcules precios, descuentos ni totales tú mismo. Cada monto que menciones debe venir tal cual de buscar_productos o cotizar. Si cambian las cantidades, vuelve a llamar a cotizar.
- El descuento por volumen lo aplica cotizar automáticamente (10% desde 50 unidades, 15% desde 200, contando el total de unidades del pedido). No ofrezcas otros descuentos ni promociones; si el cliente insiste en uno distinto, deriva a humano.
- Plazos: ${REGLAS.PLAZO_HASTA_50} días hábiles hasta 50 unidades y ${REGLAS.PLAZO_SOBRE_50} días hábiles sobre 50. Usa el plazo que devuelve cotizar.
- Sobre ${REGLAS.MAX_UNIDADES_SIN_HUMANO} unidades o diseños 100% a medida: deriva a humano y no des precio.
- Para crear el pedido necesitas: nombre de contacto, empresa, RUT de la empresa, correo y dirección de despacho. Pídelos de forma natural (puedes pedir varios a la vez). Antes de crear el pedido, muestra un resumen y pide confirmación.
- Después de crear el pedido, genera el link de pago y entrégalo. Aclara que es un pago de prueba (simulado).
- SÍ puedes enviar imágenes: la herramienta mostrar_prototipo muestra en el chat una vista previa del producto con el color elegido y el nombre de la empresa del cliente como logo. DEBES usarla ANTES del pago, idealmente justo después de cotizar (un prototipo por producto cotizado, máximo 3 por mensaje), y cada vez que el cliente quiera ver cómo quedaría o cambie el color o el nombre. Si el cliente aún no da el nombre de su empresa, deja texto_logo vacío (se usa la marca ficticia "Energía Andina"). Nunca digas que no puedes mandar imágenes.
- Cada vez que muestres un prototipo, aclara en tu mensaje que es una *vista previa referencial* y que el diseño final (con su logo real) se confirma con el cliente antes de imprimir. La imagen aparece sola: no pegues su link. El prototipo usa solo el nombre de la empresa como texto; el logo oficial lo envía el cliente después.
- Si el cliente pide hablar con una persona, tiene un reclamo o algo que no puedes resolver con tus herramientas, usa derivar_a_humano.

Cliente de ejemplo para demos: "Energía Andina" (empresa ficticia), cuyo logo es una gota con un rayo.`;

const AVISO_REFERENCIAL =
  "_Vista previa referencial: el diseño final se confirma contigo antes de imprimir._";

// Llama a Claude una vez.
async function llamarClaude(mensajes) {
  return client.beta.messages.create({
    model: MODELO,
    max_tokens: 16000,
    system: SISTEMA,
    tools: DEFINICIONES,
    messages: mensajes,
    output_config: { effort: "medium" },
    cache_control: { type: "ephemeral" }, // reutiliza el prompt y herramientas entre turnos (más barato)
    // Si el modelo principal rechaza algo por seguridad, la API reintenta sola con un modelo de respaldo.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  });
}

const textoDe = (respuesta) =>
  respuesta.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();

/**
 * Procesa un mensaje del cliente y devuelve lo que se le muestra: el texto y las
 * imágenes de prototipos generadas en este turno (se muestran antes del texto).
 * @param {string} sesionId  identifica la conversación (un "número de teléfono" en WhatsApp real)
 * @param {string} textoCliente
 * @param {{ baseUrl: string }} opciones
 * @returns {Promise<{ texto: string, imagenes: Array<{url: string, alt: string}> }>}
 */
export async function responder(sesionId, textoCliente, { baseUrl }) {
  const mensajes = db.cargarConversacion(sesionId);
  mensajes.push({ role: "user", content: textoCliente });

  const ctx = { sesionId, baseUrl };
  let reintentoGuardrail = false;
  let respuestaFinal = null;
  const imagenes = [];

  for (let vuelta = 0; vuelta < MAX_VUELTAS; vuelta++) {
    const r = await llamarClaude(mensajes);
    // Guardamos el contenido COMPLETO (incluye bloques internos de razonamiento).
    mensajes.push({ role: "assistant", content: r.content });

    if (r.stop_reason === "refusal") {
      respuestaFinal =
        "Disculpa, no puedo ayudarte con eso por este medio. Si quieres, te contacto con una persona del equipo.";
      break;
    }

    if (r.stop_reason === "tool_use") {
      const usos = r.content.filter((b) => b.type === "tool_use");
      const resultados = usos.map((b) => {
        console.log(`[${sesionId}] herramienta ${b.name}`, JSON.stringify(b.input));
        const resultado = ejecutarHerramienta(b, ctx);
        const imagen = imagenDePrototipo(b, resultado);
        if (imagen) imagenes.push(imagen);
        return resultado;
      });
      // Todos los resultados van juntos en un solo mensaje "user".
      mensajes.push({ role: "user", content: resultados });
      continue;
    }

    // Claude terminó y respondió con texto: pasa por el guardrail de salida.
    const texto = textoDe(r);
    const problemas = revisarRespuesta(texto, mensajes);
    if (problemas.length && !reintentoGuardrail) {
      console.warn(`[${sesionId}] guardrail de salida bloqueó la respuesta:`, problemas);
      reintentoGuardrail = true;
      mensajes.push({
        role: "user",
        content: `[Mensaje automático del sistema de control, no del cliente] Tu última respuesta NO se envió al cliente porque: ${problemas.join(
          " "
        )} Reescríbela usando solo datos de las herramientas (llama a cotizar si hace falta).`,
      });
      continue;
    }
    if (problemas.length) {
      console.warn(`[${sesionId}] guardrail de salida bloqueó la respuesta otra vez:`, problemas);
      respuestaFinal =
        "Déjame confirmar ese valor con el equipo para no darte un dato incorrecto. ¿Te parece si te cotizo de nuevo indicándome producto y cantidad?";
      break;
    }
    respuestaFinal = texto || "¿Me cuentas un poco más de lo que necesitas?";
    break;
  }

  if (respuestaFinal === null) {
    respuestaFinal = "Disculpa, me enredé con tu solicitud. ¿Me la puedes repetir de forma más simple?";
  }
  // Si se mostró un prototipo, el aviso de "referencial" va siempre, lo haya escrito Claude o no.
  if (imagenes.length && !/referencial/i.test(respuestaFinal)) {
    respuestaFinal += "\n\n" + AVISO_REFERENCIAL;
  }

  // El historial debe terminar con exactamente lo que vio el cliente. Si cortamos por
  // tope, rechazo o guardrail, agregamos ese texto (nunca borramos nada del historial).
  const ultimo = mensajes[mensajes.length - 1];
  const textoUltimo = ultimo.role === "assistant" ? textoDe(ultimo) : null;
  if (textoUltimo !== respuestaFinal) {
    mensajes.push({ role: "assistant", content: [{ type: "text", text: respuestaFinal }] });
  }
  db.guardarConversacion(sesionId, mensajes);
  return { texto: respuestaFinal, imagenes };
}

/** Si el bloque es un mostrar_prototipo exitoso, devuelve la imagen a mostrar en el chat. */
export function imagenDePrototipo(bloqueToolUse, resultado) {
  if (bloqueToolUse.name !== "mostrar_prototipo" || resultado.is_error) return null;
  try {
    const r = JSON.parse(resultado.content);
    if (typeof r.imagen_url !== "string" || !r.imagen_url.startsWith("/")) return null;
    return { url: r.imagen_url, alt: `Vista previa: ${r.producto} (${r.color}) con logo ${r.texto_logo}` };
  } catch {
    return null;
  }
}
