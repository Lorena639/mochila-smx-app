// =============================================================
//  sb-linux.js — Linux DE VERDAD dentro de la app
//  Un PC virtual (v86) arranca Alpine Linux (kernel 6.18, x86).
//  Con un relay configurado tiene internet de verdad: ping,
//  curl, apk add, ssh, git... (ver relay/README.md)
//  La primera vez descarga ~12 MB; luego queda guardado.
// =============================================================
import { cargarScript, cargarXterm, crearTerminal } from "./sb-terminal.js";

const V86 = "https://cdn.jsdelivr.net/npm/v86@0.5.462/build/";
const IMG = "https://cdn.jsdelivr.net/npm/@capytale/os-emulator@0.1.6/lib/images/";
const ARCHIVOS = {
  bios: [IMG + "seabios/image.bin"],
  vga: [IMG + "vgabios/image.bin"],
  linux: [new URL("../sandbox/alpine/vmlinuz?v=3.24.4-1", import.meta.url).href],
  initrd: [new URL("../sandbox/alpine/initrd.gz?v=3.24.4-1", import.meta.url).href],
};
const CACHE = "mochila-sandbox-v2";
const CLAVE_RELAY = "mochila-relay";
const ROUTER = "192.168.86.1"; // puerta de enlace virtual de v86

// ---- ping real a través del relay ----
// v86 contesta él mismo a cualquier ping (falso). Aquí se cazan los
// paquetes ICMP "echo request" que salen del Linux, el relay hace el
// ping de verdad y solo si hay respuesta se le devuelve al Linux.
function suma(b, i, n) { let s = 0; for (let k = 0; k < n; k += 2) s += (b[i + k] << 8) | (k + 1 < n ? b[i + k + 1] : 0); while (s >> 16) s = (s & 0xffff) + (s >> 16); return ~s & 0xffff; }
function respuestaPing(f, ttl) {
  const r = new Uint8Array(f); // copia de la trama
  r.set(f.subarray(6, 12), 0); r.set(f.subarray(0, 6), 6); // MAC: intercambiar
  const ip = 14, ihl = (f[ip] & 15) * 4, len = (f[ip + 2] << 8) | f[ip + 3];
  r.set(f.subarray(ip + 16, ip + 20), ip + 12); r.set(f.subarray(ip + 12, ip + 16), ip + 16); // IP: intercambiar
  r[ip + 8] = Math.min(255, Math.max(1, ttl)); r[ip + 10] = r[ip + 11] = 0;
  const c = suma(r, ip, ihl); r[ip + 10] = c >> 8; r[ip + 11] = c & 255;
  const ic = ip + ihl; r[ic] = 0; r[ic + 2] = r[ic + 3] = 0; // tipo 0 = echo reply
  const c2 = suma(r, ic, len - ihl); r[ic + 2] = c2 >> 8; r[ic + 3] = c2 & 255;
  return r;
}
function engancharPing(emu, relay, intentos = 100) {
  const ad = emu.network_adapter;
  if (!ad) { if (intentos) setTimeout(() => engancharPing(emu, relay, intentos - 1), 100); return; } // aún no está creada
  let ws = null, n = 0; const esperando = new Map();
  const abrir = () => {
    ws = new WebSocket(`${relay.url}/ping?k=${encodeURIComponent(relay.clave)}`);
    ws.onmessage = (e) => { const m = JSON.parse(e.data), x = esperando.get(m.id); esperando.delete(m.id); if (x && m.ok) emu.bus.send("net0-receive", respuestaPing(x, m.ttl)); };
    ws.onclose = () => { ws = null; };
  };
  const original = ad.send.bind(ad);
  ad.send = (f) => {
    const esPing = f.length > 34 && f[12] === 8 && f[13] === 0 && f[14 + 9] === 1 && f[14 + (f[14] & 15) * 4] === 8;
    const dest = esPing ? Array.from(f.subarray(30, 34)).join(".") : "";
    if (!esPing || dest === ROUTER) return original(f);
    if (!ws) abrir();
    const id = ++n; esperando.set(id, new Uint8Array(f));
    setTimeout(() => esperando.delete(id), 5000);
    const manda = () => ws.send(JSON.stringify({ id, ip: dest }));
    if (ws.readyState === 1) manda(); else ws.addEventListener("open", manda, { once: true });
  };
}

// Descarga con progreso y lo guarda para la próxima vez
async function traer(urls, alProgreso) {
  let cache = null;
  try { cache = await caches.open(CACHE); } catch { /* sin Cache Storage */ }
  for (const url of urls) {
    try {
      const guardada = await cache?.match(url);
      if (guardada) { const b = await guardada.arrayBuffer(); alProgreso?.(b.byteLength, b.byteLength); return b; }
      const r = await fetch(url);
      if (!r.ok) throw new Error(r.status);
      const total = Number(r.headers.get("content-length")) || 0;
      const lector = r.body?.getReader();
      let buf;
      if (lector) {
        const trozos = []; let n = 0;
        for (;;) { const { done, value } = await lector.read(); if (done) break; trozos.push(value); n += value.length; alProgreso?.(n, total); }
        const u = new Uint8Array(n); let o = 0; for (const t of trozos) { u.set(t, o); o += t.length; }
        buf = u.buffer;
      } else buf = await r.arrayBuffer();
      try { await cache?.put(url, new Response(buf.slice(0))); } catch { /* lleno */ }
      return buf;
    } catch { /* se prueba la siguiente dirección */ }
  }
  throw new Error("No se ha podido descargar Linux. Revisa tu conexión y vuelve a intentarlo.");
}

// Lo que se hace nada más arrancar (no se ve en pantalla)
const PREPARAR = [
  "mkdir -p /root/Documentos /root/Descargas /root/Escritorio",
  "printf 'Pepe\\nAna\\nLorena\\nMarc\\nAna\\n' > /root/Documentos/alumnos.txt",
  "cd /root",
];

export const linux = {
  estado: "apagado", // apagado · descargando · arrancando · listo · error
  progreso: "",
  error: "",
  t: null, emu: null, pendiente: "", alCambiar: null,
  get activo() { return this.estado === "listo"; },
  relay() { try { return JSON.parse(localStorage.getItem(CLAVE_RELAY) || "null"); } catch { return null; } },
  guardarRelay(r) { try { r ? localStorage.setItem(CLAVE_RELAY, JSON.stringify(r)) : localStorage.removeItem(CLAVE_RELAY); } catch { /* nada */ } },

  async encender(alCambiar) {
    if (this.estado === "descargando" || this.estado === "arrancando" || this.estado === "listo") return;
    this.alCambiar = alCambiar;
    const aviso = () => this.alCambiar?.();
    try {
      this.estado = "descargando"; this.error = ""; this.progreso = "Preparando…"; aviso();
      const partes = { bios: 0, vga: 0, linux: 0, initrd: 0 }; const totales = { bios: 131072, vga: 36352, linux: 8114688, initrd: 3583808 };
      const pinta = () => {
        const n = Object.values(partes).reduce((a, b) => a + b, 0), tot = Object.values(totales).reduce((a, b) => a + b, 0);
        this.progreso = `Descargando Linux… ${(n / 1048576).toFixed(1)} de ${(tot / 1048576).toFixed(1)} MB`;
        const el = document.getElementById("sbProgreso"); if (el) el.textContent = this.progreso;
      };
      await Promise.all([cargarScript(V86 + "libv86.js"), cargarXterm()]);
      const [bios, vga, img, initrd] = await Promise.all(Object.entries(ARCHIVOS).map(([k, urls]) =>
        traer(urls, (n, tot) => { partes[k] = n; if (tot) totales[k] = tot; pinta(); })));
      this.estado = "arrancando"; this.progreso = "Arrancando Linux…"; aviso();
      if (!this.t) this.t = crearTerminal("linux");
      const term = this.t.term;
      let salida = "", preparado = false, visible = false;
      const relay = this.relay();
      const emu = new window.V86({
        wasm_path: V86 + "v86.wasm", memory_size: 256 * 1024 * 1024, vga_memory_size: 2 * 1024 * 1024,
        bios: { buffer: bios }, vga_bios: { buffer: vga }, bzimage: { buffer: img }, initrd: { buffer: initrd },
        cmdline: "console=ttyS0 quiet tsc=reliable mitigations=off random.trust_cpu=on", autostart: true,
        disable_keyboard: true, disable_mouse: true, disable_speaker: true,
        ...(relay ? { net_device: { type: "ne2k", relay_url: `${relay.url.replace(/^ws/, "wisp")}/wisp?k=${encodeURIComponent(relay.clave)}` } } : {}),
      });
      this.emu = emu;
      if (relay) engancharPing(emu, relay);
      emu.add_listener("serial0-output-byte", (b) => {
        const c = String.fromCharCode(b);
        if (visible) { term.write(c); return; }
        salida += c;
        // Cuando sale el primer prompt, se prepara todo sin que se vea
        if (!preparado && /pc-lorena[^\n]*# (\x1b\[6n)?$/.test(salida)) {
          preparado = true;
          const { cols, rows } = term;
          emu.serial0_send([`stty rows ${rows} cols ${cols}`, ...PREPARAR, "clear", "printf '\\137_LISTO__\\n'"].join("; ") + "\n");
        }
        const i = salida.indexOf("__LISTO__");
        if (preparado && i >= 0) {
          visible = true;
          term.reset();
          const resto = salida.slice(i + 9).replace(/^\r?\n/, "");
          term.write(`\x1b[2mAlpine Linux 3.24 · kernel 6.18 (x86) · ${relay ? "con internet a través de tu relay" : "sin red (configura un relay para tener internet)"}\x1b[0m\r\n`);
          term.write(resto);
          this.estado = "listo"; this.progreso = ""; aviso();
          if (this.pendiente) { emu.serial0_send(this.pendiente); this.pendiente = ""; }
        }
      });
      term.onData((d) => { if (this.estado === "listo") emu.serial0_send(d); });
    } catch (e) {
      this.estado = "error"; this.error = e.message || String(e); aviso();
    }
  },
  enviar(d) { if (this.estado === "listo") this.emu.serial0_send(d); else this.pendiente += d; },
  // Para que no gaste batería cuando no se ve
  pausar() { if (this.emu && this.estado === "listo" && this.emu.is_running()) this.emu.stop(); },
  seguir() { if (this.emu && this.estado === "listo" && !this.emu.is_running()) this.emu.run(); },
  async apagar() {
    try { await this.emu?.destroy(); } catch { /* ya estaba */ }
    this.emu = null; this.estado = "apagado"; this.pendiente = "";
    if (this.t) { this.t.term.dispose(); this.t.host.remove(); this.t = null; }
  },
};
