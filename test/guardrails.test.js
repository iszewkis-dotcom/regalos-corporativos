// Pruebas de las reglas de negocio. Corre con: npm test  (no usa la API de Claude)
import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

// Base de datos temporal para no ensuciar la real
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "regalos-"));
process.env.DB_PATH = path.join(tmp, "test.db");

const g = await import("../src/guardrails.js");
const { ejecutarHerramienta } = await import("../src/herramientas.js");
const db = await import("../src/db.js");

const ctx = { sesionId: "sesion-de-prueba", baseUrl: "http://localhost:3000" };
const usar = (name, input) => {
  const r = ejecutarHerramienta({ id: "t1", name, input }, ctx);
  return { ...JSON.parse(r.content), _error: r.is_error === true };
};

test("descuentos: 0% bajo 50, 10% desde 50, 15% desde 200", () => {
  assert.equal(g.descuentoPorCantidad(49), 0);
  assert.equal(g.descuentoPorCantidad(50), 10);
  assert.equal(g.descuentoPorCantidad(199), 10);
  assert.equal(g.descuentoPorCantidad(200), 15);
});

test("plazos: 7 días hasta 50, 15 sobre 50", () => {
  assert.equal(g.plazoPorCantidad(50), 7);
  assert.equal(g.plazoPorCantidad(51), 15);
});

test("cotizar calcula con precios del catálogo", () => {
  const r = usar("cotizar", {
    items: [{ producto_id: "camion-cisterna-18", cantidad: 80, personalizacion: "logo Energía Andina" }],
    es_diseno_a_medida: false,
  });
  assert.equal(r.subtotal, 29990 * 80);
  assert.equal(r.descuento_pct, 10);
  assert.equal(r.total, 2159280);
  assert.equal(r.plazo_dias_habiles, 15);
});

test("cotizar rechaza productos que no existen", () => {
  const r = usar("cotizar", { items: [{ producto_id: "taza-magica", cantidad: 10, personalizacion: "" }], es_diseno_a_medida: false });
  assert.ok(r._error);
});

test("sobre 500 unidades deriva a humano y NO entrega precio", () => {
  const r = usar("cotizar", { items: [{ producto_id: "llavero-surtidor", cantidad: 501, personalizacion: "logo" }], es_diseno_a_medida: false });
  assert.equal(r.requiere_humano, true);
  assert.equal(r.total, undefined);
  assert.ok(db.listarDerivaciones().some((d) => d.motivo.includes("501")));
});

test("diseño a medida deriva aunque Claude no marque el flag", () => {
  const r = usar("cotizar", { items: [{ producto_id: "trofeo-reconocimiento", cantidad: 5, personalizacion: "una réplica de nuestra refinería" }], es_diseno_a_medida: false });
  assert.equal(r.requiere_humano, true);
});

test("flujo completo: cotizar → crear pedido → link de pago", () => {
  const c = usar("cotizar", { items: [{ producto_id: "llavero-surtidor", cantidad: 250, personalizacion: "logo" }], es_diseno_a_medida: false });
  assert.equal(c.descuento_pct, 15);
  const malo = usar("crear_pedido", { cotizacion_id: c.cotizacion_id, nombre: "Ana", empresa: "Energía Andina", rut_empresa: "76.123.456-1", correo: "ana@ejemplo.cl", direccion: "Av. Siempre Viva 123, Santiago" });
  assert.ok(malo._error, "RUT con dígito verificador incorrecto debe fallar");
  const p = usar("crear_pedido", { cotizacion_id: c.cotizacion_id, nombre: "Ana", empresa: "Energía Andina", rut_empresa: "76.123.456-0", correo: "ana@ejemplo.cl", direccion: "Av. Siempre Viva 123, Santiago" });
  assert.equal(p.total, c.total);
  const l = usar("generar_link_pago", { pedido_id: p.pedido_id });
  assert.match(l.link_pago, /^http:\/\/localhost:3000\/pago\/[a-f0-9]{24}$/);
});

test("validarRut", () => {
  assert.equal(g.validarRut("761234560"), "76.123.456-0");
  assert.equal(g.validarRut("76.123.456-1"), null);
});

test("guardrail de salida detecta precios, plazos y descuentos inventados", () => {
  const msgs = [{ role: "user", content: [{ type: "tool_result", tool_use_id: "x", content: '{"total":2159280}' }] }];
  assert.deepEqual(g.revisarRespuesta("El total es $2.159.280, en 15 días hábiles, con 10% de descuento.", msgs), []);
  assert.equal(g.revisarRespuesta("Te lo dejo en $1.999.000", msgs).length, 1);
  assert.equal(g.revisarRespuesta("Llega en 3 días hábiles", msgs).length, 1);
  assert.equal(g.revisarRespuesta("Te hago un 20% de descuento", msgs).length, 1);
  assert.deepEqual(g.revisarRespuesta("El llavero vale $3.490", []), []);
});
