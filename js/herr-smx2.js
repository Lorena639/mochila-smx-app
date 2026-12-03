// =============================================================
//  herr-smx2.js — Herramientas para las materias de 2º SMX
//   · Serveis de xarxa: DHCP, zona DNS (BIND), Apache, FTP/SSH
//   · Seguretat: SPF/DKIM/DMARC, César y Vigenère
//   · Forense: magic bytes, timestamps, JWT, EXIF
//   · Aplicacions web: códigos HTTP, .htaccess y WordPress
//   · Sistemes operatius: usuarios y grupos en lote
// =============================================================
import { esc, normalizar } from "./comun.js";
import { icono } from "./iconos.js";

const copiable = (id, texto, filas = 8) => `<div class="copiable"><textarea id="${id}" class="mono codigo" readonly rows="${filas}">${esc(texto)}</textarea>
  <button type="button" class="boton peque" data-accion="herr-copiar" data-de="${id}">Copiar</button></div>`;
const fila = (k, v) => `<div class="res-fila"><span>${esc(k)}</span><b class="mono">${esc(String(v))}</b></div>`;
const est = (e) => ((e.herr ||= {}).s2 ||= {});
const campo = (s, k, label, ph = "", ancho = false, area = false) => `<div class="campo ${ancho ? "ancho" : ""}"><label for="s2_${k}">${label}</label>${area
  ? `<textarea id="s2_${k}" class="mono" data-herr="s2.${k}" rows="4" placeholder="${esc(ph)}" spellcheck="false">${esc(s[k] ?? "")}</textarea>`
  : `<input id="s2_${k}" class="mono" data-herr="s2.${k}" value="${esc(s[k] ?? "")}" placeholder="${esc(ph)}" autocomplete="off" spellcheck="false">`}</div>`;
const check = (s, k, label) => `<label class="check"><input type="checkbox" data-herr="s2.${k}" ${s[k] ? "checked" : ""}> ${label}</label>`;
const elegir = (s, k, opciones, def) => `<div class="fila-botones">${opciones.map(([v, l]) => `<button type="button" class="chip" aria-pressed="${(s[k] || def) === v}" data-accion="s2-elegir" data-k="${k}" data-v="${v}">${l}</button>`).join("")}</div>`;
const v = (s, k, def) => (s[k] ?? "").toString().trim() || def;
const panel = (ic, titulo, cuerpo) => `<section class="panel"><div class="panel-titulo"><h2>${icono(ic)} ${titulo}</h2></div>${cuerpo}</section>`;

// ---------- Utilidades de red ----------
const ipNum = (ip) => ip.split(".").reduce((a, b) => a * 256 + Number(b), 0);
const numIp = (n) => [24, 16, 8, 0].map((d) => Math.floor(n / 2 ** d) % 256).join(".");
function redDe(cidr) {
  const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/.exec(cidr.trim());
  if (!m) return null;
  const p = Number(m[2]); const mask = p ? (2 ** 32 - 2 ** (32 - p)) : 0;
  const red = ipNum(m[1]) - (ipNum(m[1]) % 2 ** (32 - p));
  return { red: numIp(red), mascara: numIp(mask), broadcast: numIp(red + 2 ** (32 - p) - 1), primera: numIp(red + 1), ultima: numIp(red + 2 ** (32 - p) - 2) };
}

// ---------- DHCP (isc-dhcp-server) ----------
function htmlDhcp(e) {
  const s = est(e);
  const r = redDe(v(s, "dhRed", "192.168.10.0/24"));
  let salida = "Escribe la red como 192.168.10.0/24";
  if (r) {
    const desde = v(s, "dhDesde", r.primera.replace(/\d+$/, "100")), hasta = v(s, "dhHasta", r.ultima.replace(/\d+$/, "200"));
    const fijos = v(s, "dhFijos", "").split("\n").map((l) => l.trim().split(/\s+/)).filter((x) => x.length >= 3);
    salida = `# /etc/dhcp/dhcpd.conf
option domain-name "${v(s, "dhDominio", "smx.local")}";
option domain-name-servers ${v(s, "dhDns", "8.8.8.8, 1.1.1.1")};
default-lease-time ${v(s, "dhLease", "3600")};
max-lease-time ${Number(v(s, "dhLease", "3600")) * 2};
authoritative;

subnet ${r.red} netmask ${r.mascara} {
  range ${desde} ${hasta};
  option routers ${v(s, "dhGw", r.primera)};
  option broadcast-address ${r.broadcast};
}
${fijos.map(([n, mac, ip]) => `
host ${n} {
  hardware ethernet ${mac};
  fixed-address ${ip};
}`).join("")}

# /etc/default/isc-dhcp-server
INTERFACESv4="${v(s, "dhIface", "enp0s8")}"

# Aplicar y comprobar
sudo systemctl restart isc-dhcp-server
sudo systemctl status isc-dhcp-server
sudo journalctl -u isc-dhcp-server -n 20
cat /var/lib/dhcp/dhcpd.leases      # concesiones dadas`;
  }
  return panel("red", "Servidor DHCP (Ubuntu / isc-dhcp-server)", `<div class="rejilla-form">
    ${campo(s, "dhRed", "Red (CIDR)", "192.168.10.0/24")}${campo(s, "dhIface", "Interfaz que da DHCP", "enp0s8")}
    ${campo(s, "dhDesde", "Rango desde", r ? r.primera.replace(/\d+$/, "100") : "")}${campo(s, "dhHasta", "Rango hasta", r ? r.ultima.replace(/\d+$/, "200") : "")}
    ${campo(s, "dhGw", "Puerta de enlace", r ? r.primera : "")}${campo(s, "dhDns", "Servidores DNS", "8.8.8.8, 1.1.1.1")}
    ${campo(s, "dhDominio", "Dominio", "smx.local")}${campo(s, "dhLease", "Concesión (segundos)", "3600")}
    ${campo(s, "dhFijos", "Reservas (nombre MAC IP, una por línea)", "impresora 08:00:27:aa:bb:cc 192.168.10.10", true, true)}
  </div>${copiable("s2dhcp", salida, 18)}
  <p class="texto-suave">Instalar: <code>sudo apt install isc-dhcp-server</code>. La interfaz necesita IP fija en esa red (netplan).</p>`);
}

// ---------- Zona DNS (BIND9) ----------
function htmlBind(e) {
  const s = est(e);
  const dom = v(s, "bnDominio", "smx.local").replace(/\.$/, "");
  const ip = v(s, "bnIp", "192.168.10.1");
  const regs = v(s, "bnRegs", "www A 192.168.10.20\nftp CNAME www\n@ MX 10 correo\ncorreo A 192.168.10.25").split("\n").map((l) => l.trim()).filter(Boolean);
  const serie = new Date().toISOString().slice(0, 10).replace(/-/g, "") + "01";
  const inv = ip.split(".").slice(0, 3).reverse().join(".");
  const ptr = regs.map((l) => l.split(/\s+/)).filter((x) => x[1]?.toUpperCase() === "A" && x[2]?.startsWith(ip.split(".").slice(0, 3).join(".") + "."));
  const salida = `# /etc/bind/named.conf.local
zone "${dom}" {
    type master;
    file "/etc/bind/db.${dom}";
};
zone "${inv}.in-addr.arpa" {
    type master;
    file "/etc/bind/db.${ip.split(".").slice(0, 3).join(".")}";
};

; /etc/bind/db.${dom}
$TTL 86400
@   IN  SOA ns1.${dom}. admin.${dom}. (
        ${serie} ; serie (súbelo en cada cambio)
        3600       ; refresh
        1800       ; retry
        604800     ; expire
        86400 )    ; TTL negativo
@     IN  NS   ns1.${dom}.
ns1   IN  A    ${ip}
${regs.map((l) => { const [n, ...r] = l.split(/\s+/); return `${n.padEnd(5)} IN  ${r.join(" ")}${r[0]?.toUpperCase() === "CNAME" || r[0]?.toUpperCase() === "MX" ? "" : ""}`; }).join("\n")}

; /etc/bind/db.${ip.split(".").slice(0, 3).join(".")}  (zona inversa)
$TTL 86400
@   IN  SOA ns1.${dom}. admin.${dom}. ( ${serie} 3600 1800 604800 86400 )
@   IN  NS  ns1.${dom}.
${ip.split(".")[3]}  IN  PTR ns1.${dom}.
${ptr.map((x) => `${x[2].split(".")[3]}  IN  PTR ${x[0] === "@" ? dom : `${x[0]}.${dom}`}.`).join("\n")}

# Comprobar y aplicar
sudo named-checkconf
sudo named-checkzone ${dom} /etc/bind/db.${dom}
sudo systemctl restart bind9
dig @${ip} www.${dom}
dig @${ip} -x ${ip}`;
  return panel("web", "Zona DNS (BIND9)", `<div class="rejilla-form">
    ${campo(s, "bnDominio", "Dominio", "smx.local")}${campo(s, "bnIp", "IP del servidor DNS", "192.168.10.1")}
    ${campo(s, "bnRegs", "Registros (nombre TIPO valor, uno por línea)", "www A 192.168.10.20", true, true)}
  </div>${copiable("s2bind", salida, 22)}
  <p class="texto-suave">Recuerda el punto final en los nombres completos (<code>ns1.${esc(dom)}.</code>). Sin él, BIND le añade el dominio otra vez.</p>`);
}

// ---------- Apache VirtualHost ----------
function htmlApache(e) {
  const s = est(e);
  const dom = v(s, "apDominio", "web.smx.local"), raiz = v(s, "apRaiz", `/var/www/${dom}`);
  const https = s.apHttps;
  const vh = `<VirtualHost *:80>
    ServerName ${dom}
    ServerAlias www.${dom}
    DocumentRoot ${raiz}
${https ? `    Redirect permanent / https://${dom}/\n` : ""}    <Directory ${raiz}>
        Options -Indexes +FollowSymLinks
        AllowOverride All
        Require all granted
    </Directory>
    ErrorLog \${APACHE_LOG_DIR}/${dom}-error.log
    CustomLog \${APACHE_LOG_DIR}/${dom}-access.log combined
</VirtualHost>${https ? `

<VirtualHost *:443>
    ServerName ${dom}
    DocumentRoot ${raiz}
    SSLEngine on
    SSLCertificateFile /etc/ssl/certs/${dom}.crt
    SSLCertificateKeyFile /etc/ssl/private/${dom}.key
</VirtualHost>` : ""}`;
  const cmds = `sudo mkdir -p ${raiz}
echo "<h1>${dom} funciona</h1>" | sudo tee ${raiz}/index.html
sudo chown -R www-data:www-data ${raiz}
sudo nano /etc/apache2/sites-available/${dom}.conf   # pega el VirtualHost
${https ? `sudo openssl req -x509 -nodes -days 365 -newkey rsa:2048 \\
  -keyout /etc/ssl/private/${dom}.key -out /etc/ssl/certs/${dom}.crt -subj "/CN=${dom}"
sudo a2enmod ssl
` : ""}sudo a2enmod rewrite
sudo a2ensite ${dom}.conf
sudo apache2ctl configtest
sudo systemctl reload apache2
# En el cliente, si no hay DNS: añade "IP_DEL_SERVIDOR ${dom}" a /etc/hosts`;
  return panel("web", "Apache: sitio virtual", `<div class="rejilla-form">
    ${campo(s, "apDominio", "Dominio", "web.smx.local")}${campo(s, "apRaiz", "Carpeta de la web", `/var/www/${dom}`)}
    <div class="campo ancho">${check(s, "apHttps", "HTTPS con certificado autofirmado")}</div>
  </div><h3>VirtualHost</h3>${copiable("s2apvh", vh, 14)}<h3>Comandos</h3>${copiable("s2apcmd", cmds, 12)}`);
}

// ---------- FTP (vsftpd) y SSH ----------
function htmlFtpSsh(e) {
  const s = est(e);
  const modo = s.fsModo || "ftp";
  let out;
  if (modo === "ftp") {
    out = `# /etc/vsftpd.conf  (sudo apt install vsftpd)
listen=YES
listen_ipv6=NO
anonymous_enable=${s.fsAnon ? "YES" : "NO"}
${s.fsAnon ? "anon_root=/srv/ftp\nanon_upload_enable=NO\n" : ""}local_enable=YES
write_enable=YES
local_umask=022
chroot_local_user=${s.fsChroot === false ? "NO" : "YES"}
allow_writeable_chroot=YES
pasv_enable=YES
pasv_min_port=${v(s, "fsPasvMin", "40000")}
pasv_max_port=${v(s, "fsPasvMax", "40100")}
${s.fsTls ? `ssl_enable=YES
rsa_cert_file=/etc/ssl/certs/ssl-cert-snakeoil.pem
rsa_private_key_file=/etc/ssl/private/ssl-cert-snakeoil.key
force_local_logins_ssl=YES
force_local_data_ssl=YES
` : ""}
# Aplicar
sudo systemctl restart vsftpd
sudo ufw allow 20:21/tcp
sudo ufw allow ${v(s, "fsPasvMin", "40000")}:${v(s, "fsPasvMax", "40100")}/tcp
ftp localhost      # o FileZilla: ${s.fsTls ? "FTP explícito sobre TLS" : "FTP"}, puerto 21`;
  } else {
    const p = v(s, "fsPuerto", "22");
    out = `# /etc/ssh/sshd_config  (sudo apt install openssh-server)
Port ${p}
PermitRootLogin no
PasswordAuthentication ${s.fsSoloClave ? "no" : "yes"}
PubkeyAuthentication yes
MaxAuthTries 3
${v(s, "fsUsuarios", "") ? `AllowUsers ${v(s, "fsUsuarios", "")}\n` : ""}
# Aplicar
sudo sshd -t                      # comprueba la sintaxis
sudo systemctl restart ssh
sudo ufw allow ${p}/tcp

# En el cliente: clave y conexión
ssh-keygen -t ed25519
ssh-copy-id ${p !== "22" ? `-p ${p} ` : ""}usuario@IP_SERVIDOR
ssh ${p !== "22" ? `-p ${p} ` : ""}usuario@IP_SERVIDOR
scp ${p !== "22" ? `-P ${p} ` : ""}archivo.txt usuario@IP_SERVIDOR:/home/usuario/`;
  }
  return panel("terminal", "FTP (vsftpd) y SSH", `${elegir(s, "fsModo", [["ftp", "FTP · vsftpd"], ["ssh", "SSH · OpenSSH"]], "ftp")}
    <div class="rejilla-form">${modo === "ftp"
      ? `<div class="campo ancho">${check(s, "fsAnon", "Permitir usuario anónimo (solo lectura)")} ${check(s, "fsTls", "Cifrar con TLS (FTPS)")}</div>
         ${campo(s, "fsPasvMin", "Puerto pasivo mínimo", "40000")}${campo(s, "fsPasvMax", "Puerto pasivo máximo", "40100")}`
      : `${campo(s, "fsPuerto", "Puerto", "22")}${campo(s, "fsUsuarios", "Usuarios permitidos (separados por espacio)", "lorena admin")}
         <div class="campo ancho">${check(s, "fsSoloClave", "Solo con clave pública (sin contraseña)")}</div>`}</div>
    ${copiable("s2fs", out, 20)}`);
}

// ---------- SPF, DKIM y DMARC ----------
function htmlCorreo(e) {
  const s = est(e);
  const dom = v(s, "mlDominio", "midominio.com");
  const inc = v(s, "mlIncludes", "_spf.google.com").split(/[\s,]+/).filter(Boolean);
  const pol = s.mlPol || "quarantine";
  const spf = `v=spf1 ${v(s, "mlIps", "").split(/[\s,]+/).filter(Boolean).map((x) => (x.includes(":") ? "ip6:" : "ip4:") + x).join(" ")} ${inc.map((x) => "include:" + x).join(" ")} ${s.mlDuro ? "-all" : "~all"}`.replace(/\s+/g, " ");
  const dmarc = `v=DMARC1; p=${pol}; pct=100; ${v(s, "mlRua", "") ? `rua=mailto:${v(s, "mlRua", "")}; ` : ""}adkim=r; aspf=r`;
  const res = s.mlRes;
  return panel("candado", "SPF, DKIM y DMARC", `<div class="rejilla-form">
      ${campo(s, "mlDominio", "Dominio", "midominio.com")}${campo(s, "mlIncludes", "Servicios que envían por ti (include)", "_spf.google.com")}
      ${campo(s, "mlIps", "IPs propias que envían correo", "203.0.113.5")}${campo(s, "mlRua", "Correo para informes DMARC", "dmarc@midominio.com")}
      <div class="campo ancho">${check(s, "mlDuro", "SPF estricto (-all: rechazar lo que no esté en la lista)")}</div>
    </div>
    ${elegir(s, "mlPol", [["none", "p=none · solo vigilar"], ["quarantine", "p=quarantine · a spam"], ["reject", "p=reject · rechazar"]], "quarantine")}
    <h3>Registros TXT para tu DNS</h3>
    <div class="res">${fila("Nombre", "@  →  SPF")}</div>${copiable("s2spf", spf, 2)}
    <div class="res">${fila("Nombre", "_dmarc  →  DMARC")}</div>${copiable("s2dmarc", dmarc, 2)}
    <div class="res">${fila("Nombre", "google._domainkey  →  DKIM")}</div>
    <p class="texto-suave">La clave DKIM la genera tu proveedor (Google Workspace: Admin → Gmail → Autenticar correo). Pega el TXT que te dé tal cual.</p>
    <h3>Comprobar un dominio real</h3>
    <div class="fila-botones">${campo(s, "mlComprobar", "Dominio a comprobar", "gmail.com")}
      <button type="button" class="boton principal" data-accion="s2-correo">${icono("buscar")} Comprobar</button></div>
    ${res ? `<div class="res">${res.error ? `<p class="error">${esc(res.error)}</p>` : `${fila("SPF", res.spf || "— no tiene")}${fila("DMARC", res.dmarc || "— no tiene")}`}</div>` : ""}
    <p class="texto-suave">En Gmail, abre un correo → ⋮ → «Mostrar original» para ver si pasó SPF, DKIM y DMARC.</p>`);
}
async function comprobarCorreo(api) {
  const s = api.estado().herr.s2;
  const dom = v(s, "mlComprobar", "gmail.com");
  const txt = async (n) => {
    const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(n)}&type=TXT`, { headers: { Accept: "application/dns-json" } });
    const j = await r.json();
    return (j.Answer || []).map((a) => a.data.replace(/^"|"$/g, "").replace(/"\s*"/g, ""));
  };
  try {
    const [a, b] = await Promise.all([txt(dom), txt("_dmarc." + dom)]);
    s.mlRes = { spf: a.find((x) => x.startsWith("v=spf1")), dmarc: b.find((x) => x.startsWith("v=DMARC1")) };
  } catch { s.mlRes = { error: "No se ha podido consultar el DNS (¿sin internet?)." }; }
  api.pintar();
}

// ---------- César y Vigenère ----------
const ABC = "ABCDEFGHIJKLMNÑOPQRSTUVWXYZ";
function desplazar(txt, claves, signo) {
  let i = 0;
  return [...txt].map((c) => {
    const may = c.toUpperCase(); const p = ABC.indexOf(may);
    if (p < 0) return c;
    const k = claves[i++ % claves.length];
    const n = ABC[(p + signo * k + ABC.length * 10) % ABC.length];
    return c === may ? n : n.toLowerCase();
  }).join("");
}
function htmlCifrados(e) {
  const s = est(e);
  const tipo = s.cfTipo || "cesar", dir = s.cfDir === "descifrar" ? -1 : 1;
  const txt = s.cfTexto ?? "Hola SMX, esto es un mensaje secreto";
  let salida = "", extra = "";
  if (tipo === "cesar") {
    const k = Number(v(s, "cfDesp", "3")) || 0;
    salida = desplazar(txt, [k], dir);
    extra = `<details><summary>Fuerza bruta: probar los ${ABC.length} desplazamientos</summary><div class="res">${ABC.split("").map((_, i) => fila(`−${i}`, desplazar(txt, [i], -1).slice(0, 60))).join("")}</div></details>`;
  } else {
    const clave = [...v(s, "cfClave", "CLAVE").toUpperCase()].map((c) => ABC.indexOf(c)).filter((x) => x >= 0);
    salida = clave.length ? desplazar(txt, clave, dir) : "Escribe una clave con letras";
  }
  return panel("candado", "Cifrados clásicos", `${elegir(s, "cfTipo", [["cesar", "César"], ["vigenere", "Vigenère"]], "cesar")}
    ${elegir(s, "cfDir", [["cifrar", "Cifrar"], ["descifrar", "Descifrar"]], "cifrar")}
    <div class="rejilla-form">${campo(s, "cfTexto", "Texto", "", true, true)}
      ${tipo === "cesar" ? campo(s, "cfDesp", "Desplazamiento", "3") : campo(s, "cfClave", "Palabra clave", "CLAVE")}</div>
    ${copiable("s2cf", salida, 3)}${extra}
    <p class="texto-suave">Usa el alfabeto español de 27 letras (con Ñ). Son cifrados históricos: se rompen en segundos, sirven para entender la idea de clave.</p>`);
}

// ---------- Forense: magic bytes ----------
const FIRMAS = [
  ["25504446", "PDF", "pdf"], ["504B0304", "ZIP (también DOCX, XLSX, PPTX, JAR, APK)", "zip"], ["89504E47", "PNG", "png"], ["FFD8FF", "JPEG", "jpg"],
  ["47494638", "GIF", "gif"], ["4D5A", "Ejecutable de Windows (EXE/DLL)", "exe"], ["7F454C46", "Ejecutable de Linux (ELF)", "elf"],
  ["52617221", "RAR", "rar"], ["377ABCAF271C", "7-Zip", "7z"], ["1F8B", "GZIP", "gz"], ["D0CF11E0A1B11AE1", "Office antiguo (DOC, XLS, PPT, MSI)", "doc"],
  ["49443303", "MP3 (ID3)", "mp3"], ["000000", "MP4/MOV (mira «ftyp» en el byte 4)", "mp4"], ["52494646", "RIFF (WAV, AVI, WEBP)", "wav"],
  ["53514C69746520666F726D6174", "Base de datos SQLite", "sqlite"], ["4C0000000114020000", "Acceso directo de Windows (LNK)", "lnk"],
  ["7B5C727466", "RTF", "rtf"], ["3C3F786D6C", "XML", "xml"], ["3C21444F43", "HTML", "html"], ["EFBBBF", "Texto UTF-8 con BOM", "txt"],
  ["CAFEBABE", "Clase Java", "class"], ["4F676753", "OGG", "ogg"], ["664C6143", "FLAC", "flac"], ["4B444D", "Disco VMDK", "vmdk"],
  ["3C3C3C204F7261636C6520564D", "Disco VirtualBox (VDI)", "vdi"], ["EB3C90", "Sector de arranque FAT", "img"], ["EB5290", "Sector de arranque NTFS", "img"],
];
function htmlMagic(e) {
  const s = est(e);
  const hex = (s.mgHex || "").replace(/[^0-9a-f]/gi, "").toUpperCase();
  const ext = (s.mgNombre || "").split(".").pop()?.toLowerCase();
  const encontrada = hex ? FIRMAS.filter(([f]) => hex.startsWith(f)).sort((a, b) => b[0].length - a[0].length)[0] : null;
  const disfrazado = encontrada && ext && s.mgNombre?.includes(".") && !encontrada[1].toLowerCase().includes(ext) && encontrada[2] !== ext;
  return panel("buscar", "¿Qué archivo es de verdad? (magic bytes)", `
    <div class="fila-botones"><label class="boton">${icono("subir")} Elegir archivo<input type="file" hidden data-herr-archivo="magic"></label>
      <span class="texto-suave">o pega los primeros bytes en hexadecimal:</span></div>
    <div class="rejilla-form">${campo(s, "mgHex", "Bytes (hex)", "25 50 44 46 2D 31 2E 37", true)}</div>
    ${hex ? `<div class="res">${s.mgNombre ? fila("Archivo", s.mgNombre) : ""}${fila("Primeros bytes", hex.match(/.{1,2}/g).slice(0, 16).join(" "))}
      ${fila("ASCII", hex.match(/.{1,2}/g).slice(0, 16).map((b) => { const n = parseInt(b, 16); return n >= 32 && n < 127 ? String.fromCharCode(n) : "."; }).join(""))}
      ${fila("Tipo real", encontrada ? encontrada[1] : "Desconocido (prueba con «file» en Linux)")}</div>
      ${disfrazado ? `<p class="error">⚠ La extensión es .${esc(ext)} pero el contenido es ${esc(encontrada[1])}. Puede ser un archivo disfrazado.</p>` : ""}` : ""}
    <details><summary>Tabla de firmas conocidas</summary><div class="res">${FIRMAS.map(([f, n]) => fila(n, f.match(/.{1,2}/g).join(" "))).join("")}</div></details>
    <p class="texto-suave">En Linux: <code>file archivo</code> y <code>xxd archivo | head</code>. El archivo no sale de tu ordenador.</p>`);
}

// ---------- Forense: timestamps ----------
function htmlTiempo(e) {
  const s = est(e);
  const entrada = v(s, "tsValor", String(Math.floor(Date.now() / 1000)));
  const n = Number(entrada);
  const filas = [];
  const f = (d) => isNaN(d) ? "—" : `${d.toISOString().replace("T", " ").slice(0, 19)} UTC · ${d.toLocaleString("es-ES", { timeZone: "Europe/Madrid" })} (Madrid)`;
  if (!isNaN(n) && entrada !== "") {
    filas.push(fila("Unix (segundos)", f(new Date(n * 1000))));
    filas.push(fila("Unix (milisegundos)", f(new Date(n))));
    filas.push(fila("Windows FILETIME", f(new Date(n / 10000 - 11644473600000))));
    filas.push(fila("Mac / Cocoa (desde 2001)", f(new Date((n + 978307200) * 1000))));
    filas.push(fila("Chrome / WebKit (µs desde 1601)", f(new Date(n / 1000 - 11644473600000))));
  } else {
    const d = new Date(entrada);
    filas.push(isNaN(d) ? fila("Error", "Escribe un número o una fecha (2026-12-03 10:30)") : fila("Unix (segundos)", Math.floor(d / 1000)), isNaN(d) ? "" : fila("Unix (ms)", +d));
  }
  return panel("reloj", "Convertir timestamps", `<div class="rejilla-form">${campo(s, "tsValor", "Número o fecha", "1764756000", true)}</div>
    <div class="res">${filas.join("")}</div>
    <p class="texto-suave">Unix cuenta segundos desde el 1-1-1970. Windows (FILETIME, NTFS, registro) cuenta intervalos de 100 ns desde 1601. Chrome guarda el historial en µs desde 1601. Fíjate en cuál da una fecha que tenga sentido.</p>`);
}

// ---------- Forense: JWT ----------
function b64url(txt) {
  const b = txt.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b + "===".slice((b.length + 3) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
function htmlJwt(e) {
  const s = est(e);
  const tok = v(s, "jwToken", "");
  let cuerpo = "";
  if (tok) {
    try {
      const [h, p, firma] = tok.split(".");
      const cab = JSON.parse(b64url(h)), dat = JSON.parse(b64url(p));
      const fecha = (x) => x ? new Date(x * 1000).toLocaleString("es-ES") : "—";
      const caducado = dat.exp && dat.exp * 1000 < Date.now();
      cuerpo = `<h3>Cabecera</h3>${copiable("s2jwh", JSON.stringify(cab, null, 2), 4)}<h3>Datos</h3>${copiable("s2jwp", JSON.stringify(dat, null, 2), 8)}
        <div class="res">${fila("Algoritmo", cab.alg || "—")}${fila("Emitido (iat)", fecha(dat.iat))}${fila("Caduca (exp)", fecha(dat.exp) + (caducado ? " · CADUCADO" : ""))}${fila("Firma", firma ? `${firma.length} caracteres (no se comprueba)` : "SIN FIRMA")}</div>
        ${cab.alg === "none" || !firma ? `<p class="error">⚠ Token sin firma: cualquiera podría modificarlo.</p>` : ""}`;
    } catch { cuerpo = `<p class="error">No parece un JWT válido (tres partes separadas por puntos).</p>`; }
  }
  return panel("candado", "Leer un token JWT", `<div class="rejilla-form">${campo(s, "jwToken", "Token", "eyJhbGciOiJIUzI1NiIs…", true, true)}</div>${cuerpo}
    <p class="texto-suave">Un JWT no está cifrado, solo codificado en Base64: cualquiera puede leer lo que lleva. Se decodifica aquí, no se envía a ningún sitio.</p>`);
}

// ---------- Forense: EXIF de fotos JPEG ----------
const ETIQ = { 0x010f: "Marca", 0x0110: "Modelo", 0x0131: "Programa", 0x0132: "Fecha de modificación", 0x013b: "Autor", 0x8298: "Copyright",
  0x9003: "Fecha original", 0x9004: "Fecha digitalizada", 0xa434: "Objetivo", 0x8827: "ISO", 0x829a: "Exposición", 0x829d: "Número f", 0xa002: "Ancho", 0xa003: "Alto" };
function leerExif(buf) {
  const d = new DataView(buf);
  if (d.getUint16(0) !== 0xffd8) throw new Error("No es un JPEG");
  let o = 2;
  while (o < d.byteLength - 4) {
    const marca = d.getUint16(o), largo = d.getUint16(o + 2);
    if (marca === 0xffe1 && d.getUint32(o + 4) === 0x45786966) return tiff(d, o + 10);
    if ((marca & 0xff00) !== 0xff00) break;
    o += 2 + largo;
  }
  return null;
}
function tiff(d, base) {
  const le = d.getUint16(base) === 0x4949;
  const u16 = (p) => d.getUint16(p, le), u32 = (p) => d.getUint32(p, le);
  const res = {}; let gps = null, exif = null;
  const valor = (p) => {
    const tipo = u16(p + 2), n = u32(p + 4), tam = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 }[tipo] || 1;
    const dir = n * tam > 4 ? base + u32(p + 8) : p + 8;
    if (tipo === 2) { let t = ""; for (let i = 0; i < n - 1; i++) t += String.fromCharCode(d.getUint8(dir + i)); return t.trim(); }
    if (tipo === 3) return u16(dir);
    if (tipo === 4) return u32(dir);
    if (tipo === 5 || tipo === 10) { const r = []; for (let i = 0; i < n; i++) r.push(u32(dir + i * 8) / (u32(dir + i * 8 + 4) || 1)); return n === 1 ? r[0] : r; }
    return null;
  };
  const ifd = (p, mapa) => {
    const n = u16(p);
    for (let i = 0; i < n; i++) {
      const e = p + 2 + i * 12, tag = u16(e);
      if (tag === 0x8769) exif = base + u32(e + 8);
      else if (tag === 0x8825) gps = base + u32(e + 8);
      else if (mapa[tag]) res[mapa[tag]] = valor(e);
    }
  };
  ifd(base + u32(base + 4), ETIQ);
  if (exif) ifd(exif, ETIQ);
  if (gps) {
    const g = {}; const n = u16(gps);
    for (let i = 0; i < n; i++) { const e = gps + 2 + i * 12; g[u16(e)] = valor(e); }
    const grados = (x) => Array.isArray(x) ? x[0] + x[1] / 60 + x[2] / 3600 : null;
    const lat = grados(g[2]), lon = grados(g[4]);
    if (lat != null && lon != null) res.GPS = `${(g[1] === "S" ? -lat : lat).toFixed(6)}, ${(g[3] === "W" ? -lon : lon).toFixed(6)}`;
  }
  return res;
}
function htmlExif(e) {
  const s = est(e);
  const r = s.exRes;
  return panel("ojo", "Metadatos EXIF de una foto", `
    <div class="fila-botones"><label class="boton">${icono("subir")} Elegir foto JPEG<input type="file" hidden accept="image/jpeg" data-herr-archivo="exif"></label></div>
    ${r ? r.error ? `<p class="error">${esc(r.error)}</p>` : `<div class="res">${fila("Archivo", r.nombre)}${Object.entries(r.datos).map(([k, x]) => fila(k, Array.isArray(x) ? x.map((n) => +n.toFixed(4)).join(", ") : typeof x === "number" ? +x.toFixed(4) : x)).join("") || fila("EXIF", "La foto no tiene metadatos")}</div>
      ${r.datos.GPS ? `<p>${icono("ubicacion")} <a href="https://www.openstreetmap.org/?mlat=${r.datos.GPS.split(", ")[0]}&mlon=${r.datos.GPS.split(", ")[1]}#map=16/${r.datos.GPS.replace(", ", "/")}" target="_blank" rel="noopener">Ver la ubicación en el mapa</a></p>
        <p class="error">⚠ Esta foto dice dónde se hizo. Quita los metadatos antes de publicarla.</p>` : ""}` : ""}
    <p class="texto-suave">La foto se lee en tu navegador, no se sube a ningún sitio. En Linux: <code>exiftool foto.jpg</code>; para borrar: <code>exiftool -all= foto.jpg</code>.</p>`);
}

// ---------- Aplicacions web: HTTP, .htaccess y WordPress ----------
const WEB = [
  ["HTTP", "200 OK", "Todo bien"], ["HTTP", "201 Created", "Se ha creado el recurso (POST)"], ["HTTP", "204 No Content", "Bien, sin nada que devolver"],
  ["HTTP", "301 Moved Permanently", "Redirección permanente (cuenta para SEO)"], ["HTTP", "302 Found", "Redirección temporal"], ["HTTP", "304 Not Modified", "Usa tu copia en caché"],
  ["HTTP", "400 Bad Request", "Petición mal formada"], ["HTTP", "401 Unauthorized", "Falta iniciar sesión"], ["HTTP", "403 Forbidden", "Sin permiso (mira permisos y Require)"],
  ["HTTP", "404 Not Found", "No existe esa ruta"], ["HTTP", "405 Method Not Allowed", "Método (GET/POST) no permitido"], ["HTTP", "413 Payload Too Large", "Archivo demasiado grande (upload_max_filesize)"],
  ["HTTP", "429 Too Many Requests", "Demasiadas peticiones"], ["HTTP", "500 Internal Server Error", "Error del servidor: mira el error.log"], ["HTTP", "502 Bad Gateway", "El proxy no recibe respuesta del backend (PHP-FPM caído)"],
  ["HTTP", "503 Service Unavailable", "Servidor saturado o en mantenimiento"], ["HTTP", "504 Gateway Timeout", "El backend tarda demasiado"],
  [".htaccess", "RewriteEngine On\nRewriteCond %{HTTPS} off\nRewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]", "Forzar HTTPS"],
  [".htaccess", "Options -Indexes", "No listar el contenido de las carpetas"], [".htaccess", "ErrorDocument 404 /404.html", "Página de error propia"],
  [".htaccess", "Redirect 301 /antigua.html /nueva.html", "Redirigir una página"],
  [".htaccess", "AuthType Basic\nAuthName \"Zona privada\"\nAuthUserFile /etc/apache2/.htpasswd\nRequire valid-user", "Proteger con contraseña (crea el archivo con htpasswd -c)"],
  [".htaccess", "<Files wp-config.php>\n  Require all denied\n</Files>", "Bloquear un archivo"],
  ["WordPress", "wp-config.php", "Datos de la base de datos (DB_NAME, DB_USER, DB_PASSWORD, DB_HOST)"],
  ["WordPress", "define('WP_DEBUG', true);", "Ver errores PHP (quítalo en producción)"], ["WordPress", "define('DISALLOW_FILE_EDIT', true);", "Quitar el editor de temas y plugins del panel"],
  ["WordPress", "Ajustes → Enlaces permanentes → Nombre de la entrada", "URLs bonitas (necesita mod_rewrite y AllowOverride All)"],
  ["WordPress", "wp-content/themes · wp-content/plugins · wp-content/uploads", "Dónde van temas, plugins y archivos subidos"],
  ["WordPress", "sudo chown -R www-data:www-data /var/www/html/wordpress", "Permisos para que WordPress pueda instalar plugins"],
  ["WordPress", "CREATE DATABASE wordpress;\nCREATE USER 'wp'@'localhost' IDENTIFIED BY 'clave';\nGRANT ALL ON wordpress.* TO 'wp'@'localhost';", "Base de datos para WordPress en MySQL/MariaDB"],
  ["PHP", "upload_max_filesize = 64M\npost_max_size = 64M", "Subir archivos más grandes (php.ini) y reinicia Apache"],
];
function htmlWeb(e) {
  const s = est(e);
  const cat = s.wbCat || "HTTP", q = normalizar(s.wbQ || "");
  const items = WEB.filter((x) => q ? normalizar(x.join(" ")).includes(q) : x[0] === cat);
  return panel("web", "HTTP, .htaccess y WordPress", `<div class="filtros"><label class="buscador">${icono("buscar")}<input type="search" id="s2_wbQ" data-herr="s2.wbQ" value="${esc(s.wbQ || "")}" placeholder="Busca: 403, https, permisos…" aria-label="Buscar"></label>
    ${["HTTP", ".htaccess", "WordPress", "PHP"].map((c) => `<button type="button" class="chip" aria-pressed="${!q && cat === c}" data-accion="s2-elegir" data-k="wbCat" data-v="${c}">${c}</button>`).join("")}</div>
    <div class="chuletas">${items.map((x) => `<div class="chuleta"><code>${esc(x[1]).replace(/\n/g, "<br>")}</code><span>${esc(x[2])}${q ? ` <small class="texto-suave">· ${esc(x[0])}</small>` : ""}</span></div>`).join("") || `<p class="texto-suave">Nada coincide.</p>`}</div>`);
}

// ---------- Sistemes operatius: usuarios y grupos en lote ----------
function htmlUsuarios(e) {
  const s = est(e);
  const so = s.usSo || "linux";
  const lineas = v(s, "usLista", "ana alumnos\nmarc alumnos\nprofe1 profes").split("\n").map((l) => l.trim().split(/\s+/)).filter((x) => x[0]);
  const grupos = [...new Set(lineas.map((x) => x[1]).filter(Boolean))];
  const clave = v(s, "usClave", "Cambiar.123");
  let out;
  if (so === "linux") {
    out = `# Ejecuta como root o con sudo
${grupos.map((g) => `groupadd ${g}`).join("\n")}
${lineas.map(([u, g]) => `useradd -m -s /bin/bash ${g ? `-g ${g} ` : ""}${u}
echo "${u}:${clave}" | chpasswd
chage -d 0 ${u}          # obliga a cambiar la contraseña al entrar`).join("\n")}
${s.usCarpetas ? `\n# Carpetas compartidas por grupo\n${grupos.map((g) => `mkdir -p /srv/${g} && chgrp ${g} /srv/${g} && chmod 2770 /srv/${g}`).join("\n")}` : ""}

# Comprobar
getent passwd ${lineas.map((x) => x[0]).join(" ")}
getent group ${grupos.join(" ")}`;
  } else if (so === "ps") {
    out = `# PowerShell como administrador (usuarios locales)
$clave = ConvertTo-SecureString "${clave}" -AsPlainText -Force
${grupos.map((g) => `New-LocalGroup -Name "${g}"`).join("\n")}
${lineas.map(([u, g]) => `New-LocalUser -Name "${u}" -Password $clave -PasswordNeverExpires:$false
${g ? `Add-LocalGroupMember -Group "${g}" -Member "${u}"` : ""}`).join("\n")}
${s.usCarpetas ? `\n# Carpetas compartidas por grupo\n${grupos.map((g) => `New-Item -ItemType Directory C:\\Compartido\\${g}\nNew-SmbShare -Name "${g}" -Path C:\\Compartido\\${g} -ChangeAccess "${g}"`).join("\n")}` : ""}

Get-LocalUser; Get-LocalGroup`;
  } else {
    const dom = v(s, "usDominio", "smx.local").split(".").map((x) => `DC=${x}`).join(",");
    out = `# Active Directory (en el controlador de dominio)
Import-Module ActiveDirectory
$clave = ConvertTo-SecureString "${clave}" -AsPlainText -Force
New-ADOrganizationalUnit -Name "${v(s, "usOu", "SMX")}" -Path "${dom}"
${grupos.map((g) => `New-ADGroup -Name "${g}" -GroupScope Global -Path "OU=${v(s, "usOu", "SMX")},${dom}"`).join("\n")}
${lineas.map(([u, g]) => `New-ADUser -Name "${u}" -SamAccountName "${u}" -AccountPassword $clave -Enabled $true -ChangePasswordAtLogon $true -Path "OU=${v(s, "usOu", "SMX")},${dom}"
${g ? `Add-ADGroupMember -Identity "${g}" -Members "${u}"` : ""}`).join("\n")}

Get-ADUser -Filter * -SearchBase "OU=${v(s, "usOu", "SMX")},${dom}" | Select Name`;
  }
  return panel("grupos", "Usuarios y grupos en lote", `${elegir(s, "usSo", [["linux", "Linux"], ["ps", "Windows local"], ["ad", "Active Directory"]], "linux")}
    <div class="rejilla-form">${campo(s, "usLista", "Usuarios (usuario grupo, uno por línea)", "ana alumnos", true, true)}
      ${campo(s, "usClave", "Contraseña inicial", "Cambiar.123")}
      ${so === "ad" ? `${campo(s, "usDominio", "Dominio", "smx.local")}${campo(s, "usOu", "Unidad organizativa", "SMX")}` : ""}
      <div class="campo ancho">${check(s, "usCarpetas", "Crear una carpeta compartida por grupo")}</div></div>
    ${copiable("s2us", out, 18)}`);
}

// ---------- Registro ----------
export const HERRAMIENTAS = [
  { id: "dhcp", t: "Servidor DHCP", grupo: "Servicios de red", desc: "dhcpd.conf con rango y reservas", html: htmlDhcp },
  { id: "bind", t: "Zona DNS (BIND)", grupo: "Servicios de red", desc: "Zona directa e inversa listas", html: htmlBind },
  { id: "apache", t: "Apache VirtualHost", grupo: "Servicios de red", desc: "Sitio virtual, HTTPS y comandos", html: htmlApache },
  { id: "ftpssh", t: "FTP y SSH", grupo: "Servicios de red", desc: "vsftpd y sshd_config seguros", html: htmlFtpSsh },
  { id: "correo", t: "SPF, DKIM y DMARC", grupo: "Seguridad", desc: "Generar y comprobar registros de correo", html: htmlCorreo, internet: true },
  { id: "cifrados", t: "César y Vigenère", grupo: "Seguridad", desc: "Cifrados clásicos y fuerza bruta", html: htmlCifrados },
  { id: "magic", t: "Magic bytes", grupo: "Forense", desc: "Qué tipo de archivo es de verdad", html: htmlMagic },
  { id: "tiempo", t: "Timestamps", grupo: "Forense", desc: "Unix, Windows, Chrome… a fecha", html: htmlTiempo },
  { id: "jwt", t: "JWT", grupo: "Forense", desc: "Leer un token y ver si caduca", html: htmlJwt },
  { id: "exif", t: "EXIF de fotos", grupo: "Forense", desc: "Cámara, fecha y GPS de una foto", html: htmlExif },
  { id: "web", t: "HTTP, .htaccess y WordPress", grupo: "Aplicaciones web", desc: "Códigos de estado y trucos", html: htmlWeb },
  { id: "usuarios", t: "Usuarios en lote", grupo: "Sistemas", desc: "Linux, Windows y Active Directory", html: htmlUsuarios },
];
export const ICONOS = { dhcp: "red", bind: "web", apache: "web", ftpssh: "terminal", correo: "buzon", cifrados: "candado", magic: "buscar", tiempo: "reloj", jwt: "candado", exif: "ojo", web: "web", usuarios: "grupos" };

export function alEscribir(t, k, val) {
  if (!k.startsWith("s2.")) return false;
  (t.s2 ||= {})[k.slice(3)] = val;
  return true;
}
export async function alArchivo(input, api) {
  const f = input.files?.[0];
  const tipo = input.dataset.herrArchivo;
  if (!f || !["magic", "exif"].includes(tipo)) return false;
  const s = ((api.estado().herr ||= {}).s2 ||= {});
  try {
    if (tipo === "magic") {
      const b = new Uint8Array(await f.slice(0, 32).arrayBuffer());
      s.mgNombre = f.name; s.mgHex = [...b].map((x) => x.toString(16).padStart(2, "0")).join(" ").toUpperCase();
    } else {
      s.exRes = { nombre: f.name, datos: leerExif(await f.arrayBuffer()) || {} };
    }
  } catch (err) { if (tipo === "exif") s.exRes = { error: err.message === "No es un JPEG" ? "Esa imagen no es un JPEG." : "No se han podido leer los metadatos." }; }
  api.pintar();
  return true;
}
export const acciones = {
  "s2-elegir"(b, api) { ((api.estado().herr ||= {}).s2 ||= {})[b.dataset.k] = b.dataset.v; api.pintar(); },
  "s2-correo"(b, api) { comprobarCorreo(api); },
};
