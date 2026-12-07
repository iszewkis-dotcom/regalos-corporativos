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
import { generarPrototipoSVG } from "./prototipos.js";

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
const { responder, imagenDePrototipo } = await import("./agente.js");

const app = express();
app.set("trust proxy", 1); // en la nube (Render) hay un proxy delante: así vemos la IP real del visitante
app.use(express.json({ limit: "20kb" }));

// ---------- Protecciones para cuando la app está en internet ----------
// 1) Contraseña para el Panel del dueño (solo si se configura PANEL_PASSWORD).
//    Usa "HTTP Basic Auth": el navegador muestra una ventanita de usuario y contraseña.
const PANEL_PASSWORD = process.env.PANEL_PASSWORD || "";
const esRutaDelPanel = (p) => p === "/panel.html" || p === "/api/panel" || /^\/api\/(pedidos|derivaciones)\//.test(p);
function claveCorrecta(recibida) {
  const a = Buffer.from(recibida);
  const b = Buffer.from(PANEL_PASSWORD);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
app.use((req, res, next) => {
  if (!PANEL_PASSWORD || !esRutaDelPanel(req.path)) return next();
  const [tipo, datos] = (req.headers.authorization ?? "").split(" ");
  const clave = tipo === "Basic" && datos ? Buffer.from(datos, "base64").toString().split(":").slice(1).join(":") : "";
  if (claveCorrecta(clave)) return next();
  res.set("WWW-Authenticate", 'Basic realm="Panel del dueño", charset="UTF-8"').status(401).send("Necesitas la contraseña del panel.");
});

// 2) Límite de mensajes al chat, para que nadie gaste tu API key sin control.
const LIMITE_POR_IP = Number(process.env.MAX_MENSAJES_POR_IP) || 30; // por hora y por visitante
const LIMITE_POR_DIA = Number(process.env.MAX_MENSAJES_POR_DIA) || 300; // en total, para toda la app
const usoPorIp = new Map(); // ip -> { desde, cuenta }
const usoDiario = { dia: "", cuenta: 0 };
function superaLimite(ip) {
  const ahora = Date.now();
  const hoy = new Date().toISOString().slice(0, 10);
  if (usoDiario.dia !== hoy) Object.assign(usoDiario, { dia: hoy, cuenta: 0 });
  if (usoDiario.cuenta >= LIMITE_POR_DIA) return "La demo alcanzó su límite de mensajes por hoy. Vuelve a intentarlo mañana.";
  const uso = usoPorIp.get(ip);
  if (!uso || ahora - uso.desde > 60 * 60 * 1000) usoPorIp.set(ip, { desde: ahora, cuenta: 0 });
  const actual = usoPorIp.get(ip);
  if (actual.cuenta >= LIMITE_POR_IP) return "Enviaste muchos mensajes seguidos. Espera un rato y vuelve a intentarlo.";
  actual.cuenta++;
  usoDiario.cuenta++;
  return null;
}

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
  const limite = superaLimite(req.ip);
  if (limite) return res.status(429).json({ error: limite });
  ocupadas.add(sesionId);
  try {
    const { texto, imagenes } = await responder(sesionId, mensaje.trim(), { baseUrl: BASE_URL });
    res.json({ respuesta: texto, imagenes });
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
  // Devuelve solo lo que el cliente vio: sus textos, las imágenes de prototipos y los textos finales del asistente.
  const mensajes = db.cargarConversacion(req.params.sesionId);
  const visibles = [];
  const usosPorId = new Map(); // tool_use_id -> bloque tool_use
  for (const m of mensajes) {
    if (m.role === "user" && typeof m.content === "string" && !m.content.startsWith("[Mensaje automático")) {
      visibles.push({ de: "cliente", texto: m.content });
    }
    if (m.role === "user" && Array.isArray(m.content)) {
      for (const b of m.content) {
        const uso = b.type === "tool_result" ? usosPorId.get(b.tool_use_id) : null;
        const imagen = uso ? imagenDePrototipo(uso, b) : null;
        if (imagen) visibles.push({ de: "agente", imagen });
      }
    }
    if (m.role === "assistant" && Array.isArray(m.content)) {
      for (const b of m.content) if (b.type === "tool_use") usosPorId.set(b.id, b);
      const usaHerramienta = m.content.some((b) => b.type === "tool_use");
      const texto = m.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
      if (texto && !usaHerramienta) visibles.push({ de: "agente", texto });
    }
  }
  // Si un guardrail reemplazó una respuesta, solo mostramos la última de cada turno.
  const limpio = visibles.filter((v, i) => !(v.texto && v.de === "agente" && visibles[i + 1]?.texto && visibles[i + 1].de === "agente"));
  res.json({ mensajes: limpio });
});

// ---------- Prototipos (imágenes de vista previa) ----------
// Dibuja al vuelo el SVG con el color y el nombre pedidos. El texto va escapado dentro del SVG,
// y la cabecera CSP impide que un SVG ejecute scripts aunque alguien lo abra directo.
app.get("/api/prototipo", (req, res) => {
  const { producto = "", color = "", texto = "" } = req.query;
  if (![producto, color, texto].every((v) => typeof v === "string" && v.length <= 100)) {
    return res.status(400).send("Parámetros inválidos.");
  }
  try {
    const svg = generarPrototipoSVG({ producto_id: producto, color, texto_logo: texto });
    res
      .type("image/svg+xml")
      .set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
      .set("Cache-Control", "public, max-age=86400")
      .send(svg);
  } catch {
    res.status(404).send("Prototipo no disponible.");
  }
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
