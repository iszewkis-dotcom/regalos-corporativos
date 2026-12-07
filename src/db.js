// Base de datos SQLite (un solo archivo: data/tienda.db).
// Usamos el módulo "node:sqlite" que ya viene dentro de Node.js 22+,
// así no hay que instalar ni compilar nada extra.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const carpetaDatos = path.join(aqui, "..", "data");
fs.mkdirSync(carpetaDatos, { recursive: true });

const rutaDb = process.env.DB_PATH || path.join(carpetaDatos, "tienda.db");
export const db = new DatabaseSync(rutaDb);

db.exec(`
  CREATE TABLE IF NOT EXISTS conversaciones (
    sesion_id      TEXT PRIMARY KEY,
    mensajes_json  TEXT NOT NULL,
    actualizado_en TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cotizaciones (
    id             TEXT PRIMARY KEY,
    sesion_id      TEXT,
    items_json     TEXT NOT NULL,
    unidades       INTEGER NOT NULL,
    subtotal       INTEGER NOT NULL,
    descuento_pct  INTEGER NOT NULL,
    descuento      INTEGER NOT NULL,
    total          INTEGER NOT NULL,
    plazo_dias     INTEGER NOT NULL,
    creado_en      TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pedidos (
    id             TEXT PRIMARY KEY,
    sesion_id      TEXT,
    cotizacion_id  TEXT NOT NULL REFERENCES cotizaciones(id),
    nombre         TEXT NOT NULL,
    empresa        TEXT NOT NULL,
    rut_empresa    TEXT NOT NULL,
    correo         TEXT NOT NULL,
    direccion      TEXT NOT NULL,
    total          INTEGER NOT NULL,
    plazo_dias     INTEGER NOT NULL,
    estado         TEXT NOT NULL,
    token_pago     TEXT,
    creado_en      TEXT NOT NULL,
    pagado_en      TEXT
  );

  CREATE TABLE IF NOT EXISTS derivaciones (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    sesion_id      TEXT,
    motivo         TEXT NOT NULL,
    resumen        TEXT NOT NULL,
    contacto       TEXT,
    origen         TEXT NOT NULL,
    estado         TEXT NOT NULL DEFAULT 'pendiente',
    creado_en      TEXT NOT NULL
  );
`);

export const ahora = () => new Date().toISOString();

// ---------- Conversaciones (historial del chat por sesión) ----------
export function cargarConversacion(sesionId) {
  const fila = db
    .prepare("SELECT mensajes_json FROM conversaciones WHERE sesion_id = ?")
    .get(sesionId);
  return fila ? JSON.parse(fila.mensajes_json) : [];
}

export function guardarConversacion(sesionId, mensajes) {
  db.prepare(
    `INSERT INTO conversaciones (sesion_id, mensajes_json, actualizado_en)
     VALUES (?, ?, ?)
     ON CONFLICT(sesion_id) DO UPDATE SET mensajes_json = excluded.mensajes_json,
                                          actualizado_en = excluded.actualizado_en`
  ).run(sesionId, JSON.stringify(mensajes), ahora());
}

// ---------- Cotizaciones ----------
export function guardarCotizacion(c) {
  db.prepare(
    `INSERT INTO cotizaciones (id, sesion_id, items_json, unidades, subtotal, descuento_pct,
                               descuento, total, plazo_dias, creado_en)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    c.id, c.sesion_id, JSON.stringify(c.items), c.unidades, c.subtotal,
    c.descuento_pct, c.descuento, c.total, c.plazo_dias, ahora()
  );
}

export function obtenerCotizacion(id) {
  const f = db.prepare("SELECT * FROM cotizaciones WHERE id = ?").get(id);
  return f ? { ...f, items: JSON.parse(f.items_json) } : null;
}

// ---------- Pedidos ----------
export function guardarPedido(p) {
  db.prepare(
    `INSERT INTO pedidos (id, sesion_id, cotizacion_id, nombre, empresa, rut_empresa, correo,
                          direccion, total, plazo_dias, estado, creado_en)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    p.id, p.sesion_id, p.cotizacion_id, p.nombre, p.empresa, p.rut_empresa, p.correo,
    p.direccion, p.total, p.plazo_dias, p.estado, ahora()
  );
}

export function obtenerPedido(id) {
  return db.prepare("SELECT * FROM pedidos WHERE id = ?").get(id) ?? null;
}

export function obtenerPedidoPorToken(token) {
  return db.prepare("SELECT * FROM pedidos WHERE token_pago = ?").get(token) ?? null;
}

export function asignarTokenPago(pedidoId, token) {
  db.prepare("UPDATE pedidos SET token_pago = ? WHERE id = ?").run(token, pedidoId);
}

export function marcarPagado(pedidoId) {
  db.prepare(
    "UPDATE pedidos SET estado = 'pagado', pagado_en = ? WHERE id = ? AND estado = 'pendiente_pago'"
  ).run(ahora(), pedidoId);
}

export function cambiarEstadoPedido(pedidoId, estado) {
  return db.prepare("UPDATE pedidos SET estado = ? WHERE id = ?").run(estado, pedidoId).changes;
}

export function listarPedidos() {
  const pedidos = db.prepare("SELECT * FROM pedidos ORDER BY creado_en DESC").all();
  return pedidos.map((p) => {
    const c = obtenerCotizacion(p.cotizacion_id);
    return { ...p, items: c ? c.items : [], descuento_pct: c?.descuento_pct ?? 0 };
  });
}

// ---------- Derivaciones a humano ----------
export function guardarDerivacion(d) {
  const r = db.prepare(
    `INSERT INTO derivaciones (sesion_id, motivo, resumen, contacto, origen, creado_en)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(d.sesion_id, d.motivo, d.resumen, d.contacto ?? "", d.origen, ahora());
  return Number(r.lastInsertRowid);
}

export function listarDerivaciones() {
  return db.prepare("SELECT * FROM derivaciones ORDER BY creado_en DESC").all();
}

export function cambiarEstadoDerivacion(id, estado) {
  return db.prepare("UPDATE derivaciones SET estado = ? WHERE id = ?").run(estado, id).changes;
}
