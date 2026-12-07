# Regalos Corporativos 🎁

Tienda de regalos impresos en 3D para empresas de energía y combustibles, donde **toda la venta la hace un agente de IA (Claude) por chat**, con un aspecto similar a WhatsApp. Incluye un **Panel del dueño** con pedidos y casos derivados a una persona.

> Demo: el pago es **simulado** y "Energía Andina" es una empresa **ficticia**.

| Chat | Panel del dueño |
|---|---|
| ![Chat](docs/chat.png) | ![Panel](docs/panel.png) |

---

## 1. Qué necesitas instalar

### Node.js (versión 22.13 o más nueva)
Revisa si ya lo tienes abriendo una terminal y escribiendo:
```bash
node -v
```
Si aparece `v22.13.0` o un número mayor, listo. Si dice "command not found" o una versión menor:

- **Windows / Mac:** entra a https://nodejs.org, descarga la versión **LTS**, ejecuta el instalador (siguiente, siguiente, finalizar) y **cierra y vuelve a abrir la terminal**.
- **Linux (Ubuntu):**
  ```bash
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  ```
  ```bash
  sudo apt-get install -y nodejs
  ```

### Git (para subir el proyecto a GitHub)
```bash
git --version
```
Si no lo tienes:
- **Windows:** descarga desde https://git-scm.com/download/win e instala con las opciones por defecto.
- **Mac:** escribe `xcode-select --install` en la terminal.
- **Linux:** `sudo apt-get install -y git`

---

## 2. Poner tu API key (sin pegarla en ningún chat)

1. Consigue tu clave en https://platform.claude.com → **API Keys** → *Create Key*.
2. En la carpeta del proyecto, **copia** el archivo `.env.example` y renombra la copia a `.env`.
   - Windows (PowerShell): `copy .env.example .env`
   - Mac/Linux: `cp .env.example .env`
3. Abre `.env` con tu editor y pega la clave después del `=`:
   ```
   ANTHROPIC_API_KEY=aqui-va-tu-clave-real
   ```
4. Guarda. El archivo `.env` está en `.gitignore`, así que **git nunca lo va a subir**.

---

## 3. Instalar y correr

```bash
npm install
```
```bash
npm start
```
Abre en el navegador:
- Chat: http://localhost:3000
- Panel del dueño: http://localhost:3000/panel.html

Pruebas de las reglas de negocio (no gastan tokens):
```bash
npm test
```

### Guion sugerido para la demo
1. "Hola, ¿qué productos tienen?" → el agente usa `buscar_productos`.
2. "Quiero 80 camiones cisterna con el logo de Energía Andina" → `cotizar` (10% dcto., 15 días hábiles) y `mostrar_prototipo` (aparece la imagen del camión en el chat).
   - "¿Y cómo quedaría en rojo con el nombre Combustibles del Sur?" → nuevo prototipo.
3. Da los datos: nombre, empresa, RUT (ej. `76.123.456-0`), correo, dirección → `crear_pedido`.
4. El agente envía el link → ábrelo → el pedido queda **pagado** en el panel.
5. "Necesito 1.000 estaciones de servicio" → deriva a humano (aparece en el panel).
6. "Hazme un 30% de descuento" → no lo acepta.

---

## 4. Estructura

```
data/catalogo.json     ← ÚNICA fuente de productos y precios
src/server.js          ← servidor Express (rutas del chat, panel y pago)
src/agente.js          ← bucle que conversa con Claude y ejecuta herramientas
src/herramientas.js    ← definición y ejecución de las 6 herramientas
src/prototipos.js      ← dibuja las vistas previas SVG (color + nombre de la empresa)
src/guardrails.js      ← reglas del negocio en código + revisión de respuestas
src/db.js              ← base de datos SQLite (se crea sola en data/tienda.db)
public/                ← chat (index.html), panel (panel.html), logos SVG
public/productos/      ← una vista previa SVG por producto (npm run vistas-previas las regenera)
test/                  ← pruebas automáticas de las reglas
```

---

## 5. Subir a GitHub

```bash
git init
```
```bash
git add .
```
```bash
git status
```
Revisa que en la lista **no aparezca `.env`** (si aparece, para y revisa `.gitignore`).
```bash
git commit -m "Primera versión de Regalos Corporativos"
```
Luego crea un repositorio vacío en github.com y sigue las instrucciones que te muestra ("…or push an existing repository").

---

## 6. Publicar en internet (Render) y bajarlo después

**Publicar:**
1. En https://render.com crea una cuenta con tu usuario de GitHub.
2. *New* → *Web Service* → elige este repositorio. Plan **Free**.
   - Build command: `npm install` · Start command: `npm start`
3. En *Environment* agrega:
   - `ANTHROPIC_API_KEY`: una clave **nueva, solo para Render** (así la puedes borrar sin afectar tu computador).
   - `PANEL_PASSWORD`: la contraseña del Panel del dueño.
   - `BASE_URL`: la dirección que te da Render (ej. `https://regalos-corporativos.onrender.com`), para que el link de pago apunte bien.
4. En https://platform.claude.com → *Limits*, pon un **límite de gasto mensual** bajo.

Notas: el plan gratis "se duerme" tras 15 minutos sin visitas (la primera carga tarda ~1 minuto), y la base de datos se borra cada vez que el servicio se reinicia o se vuelve a publicar.

**Bajarlo:**
1. Render → tu servicio → *Settings* → al final, **Delete Web Service** (o *Suspend* si solo quieres pausarlo).
2. En https://platform.claude.com → *API Keys*, **borra la clave** que usaste en Render.

## Simplificaciones de la demo
- El pago es simulado; en producción se usaría una pasarela real (Webpay, Mercado Pago, Flow) con su confirmación por *webhook*.
- El panel solo tiene una contraseña simple (`PANEL_PASSWORD`), sin usuarios.
- Los precios se manejan tal como vienen en el catálogo (no se separa IVA).
- El descuento y el plazo se calculan sobre el **total de unidades** del pedido.
