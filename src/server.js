// =====================================================================
//  SERVIDOR (Express): recibe los mensajes del chat, se los pasa al
//  agente y devuelve la respuesta. También sirve el panel del dueño y
//  la página de pago simulado.
// =====================================================================
import "dotenv/config"; // carga las variables del archivo .env
import express from "express";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import * as db from "./db.js";
import { formatoCLP } from "./guardrails.js";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, "");

const claveOk = process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_API_KEY.startsWith("pega-aqui");
if (!claveOk) {
  console.warn(
    "\n⚠️  No encontré tu API key. Copia .env.example como .env y pega tu clave en ANTHROPIC_API_KEY.\n" +
      "   La app abre igual, pero el chat responderá con un aviso hasta que la configures.\n"
  );
}

// Importamos el agente después de cargar .env (el cliente de Claude lee la clave al crearse).
const { responder } = await import("./agente.js");

const app = express();
app.use(express.json({ limit: "20kb" }));
app.use(express.static(path.join(aqui, "..", "public")));

// ---------- Chat ----------
const ocupadas = new Set(); // evita que una misma sesión procese dos mensajes a la vez

app.post("/api/chat", async (req, res) => {
  const { sesionId, mensaje } = req.body ?? {};
  if (typeof sesionId !== "string" || !/^[\w-]{8,64}$/.test(sesionId)) {
    return res.status(400).json({ error: "Sesión inválida." });
  }
  if (typeof mensaje !== "string" || !mensaje.trim() || mensaje.length > 2000) {
    return res.status(400).json({ error: "Escribe un mensaje (máximo 2000 caracteres)." });
  }
  if (!claveOk) {
    return res.json({
      respuesta: "⚠️ Falta configurar la API key de Claude en el archivo .env del servidor.",
    });
  }
  if (ocupadas.has(sesionId)) {
    return res.status(429).json({ error: "Espera la respuesta anterior." });
  }
  ocupadas.add(sesionId);
  try {
    const respuesta = await responder(sesionId, mensaje.trim(), { baseUrl: BASE_URL });
    res.json({ respuesta });
  } catch (e) {
    console.error("[chat]", e);
    let texto = "Tuve un problema técnico. ¿Puedes intentarlo de nuevo en un momento?";
    if (e instanceof Anthropic.AuthenticationError) texto = "⚠️ La API key de Claude no es válida. Revisa el archivo .env.";
    else if (e instanceof Anthropic.RateLimitError) texto = "Estoy recibiendo muchos mensajes. Intenta de nuevo en unos segundos.";
    else if (e instanceof Anthropic.APIError) texto = `Error de la API de Claude (${e.status}). Intenta de nuevo.`;
    res.status(500).json({ error: texto });
  } finally {
    ocupadas.delete(sesionId);
  }
});

app.get("/api/chat/:sesionId", (req, res) => {
  // Devuelve solo lo que el cliente vio: sus textos y los textos finales del asistente.
  const mensajes = db.cargarConversacion(req.params.sesionId);
  const visibles = [];
  for (const m of mensajes) {
    if (m.role === "user" && typeof m.content === "string" && !m.content.startsWith("[Mensaje automático")) {
      visibles.push({ de: "cliente", texto: m.content });
    }
    if (m.role === "assistant" && Array.isArray(m.content)) {
      const usaHerramienta = m.content.some((b) => b.type === "tool_use");
      const texto = m.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
      if (texto && !usaHerramienta) visibles.push({ de: "agente", texto });
    }
  }
  // Si un guardrail reemplazó una respuesta, solo mostramos la última de cada turno.
  const limpio = visibles.filter((v, i) => !(v.de === "agente" && visibles[i + 1]?.de === "agente"));
  res.json({ mensajes: limpio });
});

// ---------- Panel del dueño ----------
// Nota: en producción esto debe ir protegido con login.
const ESTADOS_PEDIDO = ["pendiente_pago", "pagado", "en_produccion", "despachado", "entregado", "cancelado"];

app.get("/api/panel", (_req, res) => {
  res.json({ pedidos: db.listarPedidos(), derivaciones: db.listarDerivaciones(), estados: ESTADOS_PEDIDO });
});

app.post("/api/pedidos/:id/estado", (req, res) => {
  const { estado } = req.body ?? {};
  if (!ESTADOS_PEDIDO.includes(estado)) return res.status(400).json({ error: "Estado inválido." });
  if (!db.cambiarEstadoPedido(req.params.id, estado)) return res.status(404).json({ error: "No existe." });
  res.json({ ok: true });
});

app.post("/api/derivaciones/:id/estado", (req, res) => {
  const { estado } = req.body ?? {};
  if (!["pendiente", "en_atencion", "resuelto"].includes(estado)) {
    return res.status(400).json({ error: "Estado inválido." });
  }
  if (!db.cambiarEstadoDerivacion(Number(req.params.id), estado)) {
    return res.status(404).json({ error: "No existe." });
  }
  res.json({ ok: true });
});

// ---------- Pago SIMULADO ----------
// Abrir el link marca el pedido como pagado. No hay dinero real involucrado.
const escapar = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

app.get("/pago/:token", (req, res) => {
  const pedido = /^[a-f0-9]{24}$/.test(req.params.token) ? db.obtenerPedidoPorToken(req.params.token) : null;
  if (!pedido) return res.status(404).send(paginaPago("Link no válido", "<p>Este link de pago no existe.</p>"));
  const yaEstaba = pedido.estado !== "pendiente_pago";
  db.marcarPagado(pedido.id);
  const actualizado = db.obtenerPedido(pedido.id);
  res.send(
    paginaPago(
      yaEstaba ? "Este pedido ya estaba pagado" : "¡Pago recibido!",
      `<p class="aviso">PAGO SIMULADO — entorno de prueba, no se cobró dinero real.</p>
       <p><b>Pedido:</b> ${escapar(actualizado.id)}</p>
       <p><b>Empresa:</b> ${escapar(actualizado.empresa)}</p>
       <p><b>Total:</b> ${formatoCLP(actualizado.total)}</p>
       <p><b>Estado:</b> ${escapar(actualizado.estado)}</p>
       <p><b>Plazo de producción:</b> ${actualizado.plazo_dias} días hábiles</p>
       <p><a href="/">Volver al chat</a></p>`
    )
  );
});

function paginaPago(titulo, cuerpo) {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1"><title>${titulo}</title>
  <style>body{font-family:system-ui,sans-serif;background:#f0f2f5;display:grid;place-items:center;min-height:100vh;margin:0}
  .caja{background:#fff;padding:28px 32px;border-radius:12px;box-shadow:0 2px 12px #0002;max-width:420px}
  h1{color:#008069;font-size:1.4rem}.aviso{background:#fff3cd;padding:8px 10px;border-radius:6px;font-size:.9rem}
  a{color:#008069}</style></head>
  <body><div class="caja"><h1>${titulo}</h1>${cuerpo}</div></body></html>`;
}

// Útil para enlazar el id del chat desde el navegador.
app.get("/api/nueva-sesion", (_req, res) => res.json({ sesionId: crypto.randomUUID() }));

app.listen(PORT, () => {
  console.log(`\n🟢 Regalos Corporativos corriendo en ${BASE_URL}`);
  console.log(`   Chat:            ${BASE_URL}/`);
  console.log(`   Panel del dueño: ${BASE_URL}/panel.html\n`);
});
