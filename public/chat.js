// Lógica del chat en el navegador: envía mensajes al servidor y dibuja las burbujas.
const conversacion = document.getElementById("conversacion");
const formulario = document.getElementById("formulario");
const entrada = document.getElementById("entrada");
const botonEnviar = document.getElementById("enviar");
const estado = document.getElementById("estado");
const sugerencias = document.getElementById("sugerencias");

// Cada navegador tiene su propia conversación (como un número de teléfono en WhatsApp).
let sesionId = localStorage.getItem("sesionId");
if (!sesionId) {
  sesionId = crypto.randomUUID();
  localStorage.setItem("sesionId", sesionId);
}

const hora = () => new Date().toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit" });

// Formato tipo WhatsApp: *negrita*, _cursiva_ y links clicables. Primero escapamos el HTML.
function formatear(texto) {
  const seguro = texto.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  return seguro
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/\*(?!\s)(.+?)\*/g, "<b>$1</b>")
    .replace(/(^|\s)_(?!\s)(.+?)_(?=\s|$)/g, "$1<i>$2</i>")
    .replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
}

function agregarBurbuja(texto, de, horaTexto = hora()) {
  const div = document.createElement("div");
  div.className = `burbuja ${de}`;
  div.innerHTML = formatear(texto) + `<span class="hora">${horaTexto}</span>`;
  conversacion.appendChild(div);
  conversacion.scrollTop = conversacion.scrollHeight;
  return div;
}

// Burbuja de imagen tipo WhatsApp: la foto con un pie de texto y la hora encima de la imagen.
// Al hacer clic se abre en grande en otra pestaña.
function agregarImagen({ url, alt }, horaTexto = hora()) {
  if (typeof url !== "string" || !url.startsWith("/")) return; // solo imágenes de nuestro propio servidor
  const div = document.createElement("div");
  div.className = "burbuja agente imagen";
  const enlace = document.createElement("a");
  enlace.href = url;
  enlace.target = "_blank";
  enlace.rel = "noopener";
  const img = document.createElement("img");
  img.src = url;
  img.alt = alt || "Vista previa del producto";
  img.loading = "lazy";
  img.addEventListener("load", () => (conversacion.scrollTop = conversacion.scrollHeight));
  enlace.appendChild(img);
  const pie = document.createElement("div");
  pie.className = "pie";
  pie.textContent = "Vista previa referencial · el diseño final se confirma antes de imprimir";
  const h = document.createElement("span");
  h.className = "hora";
  h.textContent = horaTexto;
  div.append(enlace, pie, h);
  conversacion.appendChild(div);
  conversacion.scrollTop = conversacion.scrollHeight;
}

function mostrarEscribiendo(si) {
  estado.textContent = si ? "escribiendo..." : "en línea";
  let ind = document.getElementById("indicador");
  if (si && !ind) {
    ind = document.createElement("div");
    ind.id = "indicador";
    ind.className = "burbuja agente escribiendo";
    ind.innerHTML = "<span></span><span></span><span></span>";
    conversacion.appendChild(ind);
    conversacion.scrollTop = conversacion.scrollHeight;
  } else if (!si && ind) {
    ind.remove();
  }
}

async function enviar(texto) {
  texto = texto.trim();
  if (!texto) return;
  agregarBurbuja(texto, "cliente");
  entrada.value = "";
  botonEnviar.disabled = true;
  sugerencias.style.display = "none";
  mostrarEscribiendo(true);
  try {
    const r = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sesionId, mensaje: texto }),
    });
    const datos = await r.json();
    mostrarEscribiendo(false);
    (datos.imagenes ?? []).forEach((im) => agregarImagen(im));
    if (datos.respuesta) agregarBurbuja(datos.respuesta, "agente");
    else agregarBurbuja(datos.error || "Ocurrió un error.", "error");
  } catch {
    mostrarEscribiendo(false);
    agregarBurbuja("No me pude conectar con el servidor. ¿Está corriendo?", "error");
  } finally {
    botonEnviar.disabled = false;
    entrada.focus();
  }
}

formulario.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!botonEnviar.disabled) enviar(entrada.value);
});
sugerencias.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => enviar(b.textContent)));

document.getElementById("nueva").addEventListener("click", () => {
  localStorage.removeItem("sesionId");
  location.reload();
});

// Al abrir la página, recupera la conversación guardada.
(async () => {
  try {
    const r = await fetch(`/api/chat/${sesionId}`);
    const { mensajes } = await r.json();
    if (mensajes.length) {
      sugerencias.style.display = "none";
      mensajes.forEach((m) => (m.imagen ? agregarImagen(m.imagen, "") : agregarBurbuja(m.texto, m.de, "")));
    } else {
      agregarBurbuja(
        "¡Hola! 👋 Soy el asistente de *Regalos Corporativos*. Hacemos regalos impresos en 3D para empresas de energía y combustibles. ¿Qué estás buscando?",
        "agente"
      );
    }
  } catch {}
  entrada.focus();
})();
