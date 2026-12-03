// =============================================================
//  Relay de red del Sandbox de Mochila SMX
//  - /wisp  : conexiones TCP del Linux virtual (protocolo Wisp v1, el que usa v86)
//  - /ping  : ping real (ICMP) hecho por este servidor
//  Protegido con clave, lista de orígenes y filtros: NO es un proxy abierto.
// =============================================================
import { WebSocketServer } from "ws";
import http from "node:http";
import net from "node:net";
import dns from "node:dns/promises";
import { execFile } from "node:child_process";
import { timingSafeEqual } from "node:crypto";

const CFG = {
  puerto: Number(process.env.PORT || 8090),
  clave: process.env.RELAY_KEY || "",
  origenes: (process.env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean),
  maxPorIp: Number(process.env.MAX_PER_IP || 4), // conexiones a la vez por IP (cada Linux usa 2: red + ping)
  maxTotal: Number(process.env.MAX_TOTAL || 20),
  maxStreams: 64, // conexiones TCP abiertas por sesión
  maxBytes: Number(process.env.MAX_MB || 500) * 1048576, // tráfico por sesión
  maxMinutos: Number(process.env.MAX_MIN || 120),
  puertosBloqueados: new Set([25, 135, 137, 138, 139, 445]), // spam y SMB/NetBIOS
};
if (CFG.clave.length < 16) { console.error("Falta RELAY_KEY (mínimo 16 caracteres)."); process.exit(1); }

// Redes a las que NUNCA se deja ir (evita atacar la red interna del servidor: SSRF)
const prohibidas = new net.BlockList();
for (const [r, p] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]]) prohibidas.addSubnet(r, p, "ipv4");
// (::ffff:x.x.x.x no se pone aquí: BlockList ya lo trata como la IPv4 x.x.x.x)
for (const [r, p] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96]]) prohibidas.addSubnet(r, p, "ipv6");
const ipPermitida = (ip) => net.isIP(ip) && !prohibidas.check(ip, net.isIP(ip) === 6 ? "ipv6" : "ipv4");

async function resolver(host) {
  if (net.isIP(host)) return ipPermitida(host) ? host : null;
  if (!/^[a-z0-9.-]{1,253}$/i.test(host)) return null;
  const r = await dns.lookup(host, { all: true }).catch(() => []);
  const ok = r.map((x) => x.address).filter(ipPermitida);
  return ok.length === r.length && ok.length ? ok[0] : null; // si algún resultado es privado, nada
}

const claveOk = (k) => {
  const a = Buffer.from(String(k || "")), b = Buffer.from(CFG.clave);
  return a.length === b.length && timingSafeEqual(a, b);
};

const porIp = new Map();
let total = 0;
const log = (...a) => console.log(new Date().toISOString(), ...a);

const servidor = http.createServer((req, res) => { res.writeHead(200, { "content-type": "text/plain" }); res.end("Relay Mochila SMX\n"); });
const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

servidor.on("upgrade", (req, sock, head) => {
  const url = new URL(req.url, "http://x");
  const ip = (process.env.TRUST_PROXY ? String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() : "") || req.socket.remoteAddress;
  const origen = req.headers.origin || "";
  const negar = (cod, motivo) => { log("RECHAZO", ip, motivo); sock.end(`HTTP/1.1 ${cod}\r\n\r\n`); };
  if (CFG.origenes.length && !CFG.origenes.includes(origen)) return negar("403 Forbidden", "origen " + origen);
  if (!claveOk(url.searchParams.get("k"))) return negar("401 Unauthorized", "clave incorrecta");
  if (!["/wisp", "/ping"].includes(url.pathname)) return negar("404 Not Found", url.pathname);
  if ((porIp.get(ip) || 0) >= CFG.maxPorIp || total >= CFG.maxTotal) return negar("429 Too Many Requests", "límite de sesiones");
  wss.handleUpgrade(req, sock, head, (ws) => {
    porIp.set(ip, (porIp.get(ip) || 0) + 1); total++;
    const fin = setTimeout(() => ws.close(1000, "tiempo máximo"), CFG.maxMinutos * 60000);
    ws.on("close", () => { clearTimeout(fin); total--; const n = porIp.get(ip) - 1; n ? porIp.set(ip, n) : porIp.delete(ip); log("FIN", ip, url.pathname); });
    log("INICIO", ip, url.pathname);
    (url.pathname === "/wisp" ? sesionWisp : sesionPing)(ws, ip);
  });
});

// ---------- Wisp v1 ----------
const T = { CONNECT: 1, DATA: 2, CONTINUE: 3, CLOSE: 4 };
const BUFFER = 128;
const trama = (tipo, id, cuerpo = Buffer.alloc(0)) => { const h = Buffer.alloc(5); h[0] = tipo; h.writeUInt32LE(id, 1); return Buffer.concat([h, cuerpo]); };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

function sesionWisp(ws, ip) {
  const streams = new Map();
  let bytes = 0;
  const enviar = (b) => { if (ws.readyState === 1) ws.send(b); };
  const cerrar = (id, motivo) => { const s = streams.get(id); if (!s) return; streams.delete(id); s.sock?.destroy(); enviar(trama(T.CLOSE, id, Buffer.from([motivo]))); };
  const cuenta = (n) => { bytes += n; if (bytes > CFG.maxBytes) { log("LÍMITE DE TRÁFICO", ip); ws.close(1008, "límite de tráfico"); } };
  enviar(trama(T.CONTINUE, 0, u32(BUFFER)));

  ws.on("message", async (d) => {
    const b = Buffer.from(d);
    if (b.length < 5) return;
    const tipo = b[0], id = b.readUInt32LE(1), cuerpo = b.subarray(5);
    if (tipo === T.CONNECT) {
      if (streams.size >= CFG.maxStreams || cuerpo.length < 3 || cuerpo[0] !== 1) return enviar(trama(T.CLOSE, id, Buffer.from([0x41])));
      const puerto = cuerpo.readUInt16LE(1), host = cuerpo.subarray(3).toString();
      const s = { recibidos: 0, cola: [], sock: null };
      streams.set(id, s);
      if (CFG.puertosBloqueados.has(puerto)) { log("BLOQUEADO puerto", ip, host, puerto); return cerrar(id, 0x48); }
      const destino = await resolver(host);
      if (!destino) { log("BLOQUEADO destino", ip, host); return cerrar(id, 0x48); }
      if (!streams.has(id)) return;
      const sock = net.connect({ host: destino, port: puerto });
      s.sock = sock;
      sock.setTimeout(10 * 60000, () => cerrar(id, 0x03));
      sock.on("connect", () => { for (const x of s.cola) sock.write(x); s.cola = []; });
      sock.on("data", (x) => {
        cuenta(x.length);
        enviar(trama(T.DATA, id, x));
        if (ws.bufferedAmount > 1048576) { sock.pause(); const t = setInterval(() => { if (ws.bufferedAmount < 262144 || ws.readyState !== 1) { clearInterval(t); sock.resume(); } }, 50); }
      });
      sock.on("error", (e) => cerrar(id, e.code === "ECONNREFUSED" ? 0x44 : 0x42));
      sock.on("close", () => cerrar(id, 0x02));
    } else if (tipo === T.DATA) {
      const s = streams.get(id); if (!s) return;
      cuenta(cuerpo.length);
      if (s.sock?.readyState === "open") s.sock.write(cuerpo); else s.cola.push(Buffer.from(cuerpo));
      if (++s.recibidos % (BUFFER / 2) === 0) {
        const avisa = () => enviar(trama(T.CONTINUE, id, u32(BUFFER)));
        if (s.sock?.writableNeedDrain) s.sock.once("drain", avisa); else avisa();
      }
    } else if (tipo === T.CLOSE) {
      const s = streams.get(id); streams.delete(id); s?.sock?.end();
    }
  });
  ws.on("close", () => { for (const s of streams.values()) s.sock?.destroy(); streams.clear(); });
}

// ---------- Ping real ----------
const WIN = process.platform === "win32";
function hacerPing(ip) {
  const args = WIN ? ["-n", "1", "-w", "2000", ip] : ["-c", "1", "-W", "2", ip];
  return new Promise((ok) => execFile("ping", args, { timeout: 4000 }, (err, out) => {
    const ms = /(?:time|tiempo)[=<]\s*([\d.,]+)\s*ms/i.exec(out || ""), ttl = /ttl=(\d+)/i.exec(out || "");
    ok(!err && ms ? { ms: parseFloat(ms[1].replace(",", ".")), ttl: ttl ? Number(ttl[1]) : 64 } : null);
  }));
}

function sesionPing(ws, ip) {
  let ultimo = 0;
  ws.on("message", async (d) => {
    let m; try { m = JSON.parse(d); } catch { return; }
    const ahora = Date.now();
    if (ahora - ultimo < 200) return; // máx. 5 pings por segundo
    ultimo = ahora;
    if (net.isIP(m.ip) !== 4 || !ipPermitida(m.ip)) return ws.send(JSON.stringify({ id: m.id, ok: false }));
    const r = await hacerPing(m.ip);
    if (ws.readyState === 1) ws.send(JSON.stringify({ id: m.id, ok: !!r, ...r }));
  });
}

servidor.listen(CFG.puerto, () => log(`Relay escuchando en :${CFG.puerto}`, CFG.origenes.length ? "orígenes: " + CFG.origenes.join(" ") : "(cualquier origen: solo para pruebas)"));
