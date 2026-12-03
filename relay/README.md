# Relay de red del Sandbox (Mochila SMX)

El Linux del Sandbox (Alpine dentro de v86) no puede salir a internet él solo: el navegador no deja que una página abra conexiones TCP ni envíe pings. El **relay** es un pequeño servidor que hace de puente:

```
Alpine (v86, en tu navegador) ──WebSocket──► relay (Node) ──► internet
          TCP: curl, apk, ssh, git  →  /wisp   (protocolo Wisp)
          ping (ICMP)               →  /ping   (el relay hace el ping de verdad)
```

DNS: v86 lo resuelve con DNS-over-HTTPS (Cloudflare) desde el navegador.

## Seguridad: por qué no es un proxy abierto

| Protección | Qué evita |
|---|---|
| `RELAY_KEY` obligatoria (comparación en tiempo constante) | Que lo use cualquiera que encuentre la URL |
| `ALLOWED_ORIGINS` | Que otras webs lo usen desde el navegador de alguien |
| Bloqueo de redes privadas/reservadas (10/8, 172.16/12, 192.168/16, 127/8, 169.254/16, 100.64/10, IPv6 locales…) también tras resolver DNS | SSRF: atacar la red interna o los metadatos del VPS (169.254.169.254) |
| Puertos 25, 135-139 y 445 bloqueados | Enviar spam y escanear SMB/NetBIOS |
| Máx. 4 conexiones por IP y 20 en total, 64 TCP por sesión, 500 MB y 2 h por sesión | Abusos y gastar tu ancho de banda |
| Ping: solo IPv4 pública, máx. 5/s, se ejecuta con `execFile` (sin shell) | Inyección de comandos y floods |
| Registro (fecha, IP, rechazos) en la salida estándar | Poder ver quién lo usa (`journalctl -u mochila-relay`) |

> La clave **no está en el código** (el repo es público). Cada persona la escribe una vez en el Sandbox (**Configurar red**) y se guarda solo en su navegador. Si se filtra, cámbiala en el servidor y reinícialo.
>
> El Origin lo puede falsificar un programa que no sea un navegador; por eso la protección principal es la clave.

## Probar en tu PC

```powershell
cd relay
npm install
$env:RELAY_KEY = "pon-aqui-una-clave-larga-y-aleatoria"; $env:ALLOWED_ORIGINS = "http://localhost:8765"; node server.js
```

En otra terminal, sirve la app: `python -m http.server 8765` (desde la raíz del repo). Abre `http://localhost:8765`, ve al Sandbox → Linux → **Configurar red**: dirección `ws://localhost:8090` y tu clave. Enciende Linux y prueba:

```sh
ping -c 3 8.8.8.8
apk add curl openssh-client git
curl -I https://example.com
```

## Desplegar en un VPS (gratis)

Opción gratis recomendada: **Oracle Cloud Always Free** (VM Ubuntu ARM o AMD; pide tarjeta solo para verificar, no cobra en la capa gratuita). Vale cualquier VPS con Ubuntu/Debian.

1. **Prepara la VM** (Ubuntu 24.04):
   ```sh
   sudo apt update && sudo apt install -y nodejs npm iputils-ping git
   sudo useradd -r -m -d /opt/mochila-relay relay
   sudo -u relay git clone https://github.com/Lorena639/mochila-smx-app /opt/mochila-relay/app
   cd /opt/mochila-relay/app/relay && sudo -u relay npm ci --omit=dev
   ```
2. **Clave** (solo en el servidor, nunca en el repo):
   ```sh
   echo "RELAY_KEY=$(openssl rand -base64 24)" | sudo tee /etc/mochila-relay.env
   echo "ALLOWED_ORIGINS=https://lorena639.github.io" | sudo tee -a /etc/mochila-relay.env
   echo "TRUST_PROXY=1" | sudo tee -a /etc/mochila-relay.env
   sudo chmod 600 /etc/mochila-relay.env && sudo cat /etc/mochila-relay.env   # apunta la clave
   ```
3. **Servicio** `/etc/systemd/system/mochila-relay.service`:
   ```ini
   [Unit]
   Description=Relay de red Mochila SMX
   After=network-online.target
   [Service]
   User=relay
   EnvironmentFile=/etc/mochila-relay.env
   WorkingDirectory=/opt/mochila-relay/app/relay
   ExecStart=/usr/bin/node server.js
   Restart=always
   NoNewPrivileges=true
   ProtectSystem=strict
   ProtectHome=true
   PrivateTmp=true
   [Install]
   WantedBy=multi-user.target
   ```
   ```sh
   sudo systemctl daemon-reload && sudo systemctl enable --now mochila-relay
   ```
4. **HTTPS (wss://)**: GitHub Pages es HTTPS, así que el relay también tiene que serlo. Lo más fácil:
   - Un nombre gratis en [duckdns.org](https://www.duckdns.org) que apunte a la IP del VPS.
   - **Caddy** como proxy con certificado automático:
     ```sh
     sudo apt install -y caddy
     echo 'tu-relay.duckdns.org {
       reverse_proxy 127.0.0.1:8090
     }' | sudo tee /etc/caddy/Caddyfile && sudo systemctl reload caddy
     ```
   - Abre solo los puertos **80 y 443** (en el firewall de Oracle y con `ufw`). El 8090 **no** se abre: solo lo usa Caddy por dentro.
5. En el Sandbox → **Configurar red**: `wss://tu-relay.duckdns.org` y la clave.

Alternativa sin abrir puertos: **Cloudflare Tunnel** (`cloudflared`), gratis, apuntando a `http://localhost:8090`.

## Guardar archivos en la nube desde el Linux

La forma más sencilla y segura: **git + un repositorio privado + un token "fine-grained" de GitHub**.

1. Crea un repo **privado** solo para esto (por ejemplo `sandbox-archivos`).
2. GitHub → Settings → Developer settings → **Fine-grained tokens** → *Only select repositories*: ese repo; permiso **Contents: Read and write**; caducidad 30 días.
3. En el Linux del Sandbox:
   ```sh
   apk add git
   git clone https://github.com/<tu-usuario>/sandbox-archivos && cd sandbox-archivos
   git config user.name "Tu nombre"; git config user.email "tu-usuario@users.noreply.github.com"
   cp ~/Documentos/*.txt . && git add . && git commit -m "Desde el Sandbox"
   git push    # Usuario: tu usuario · Contraseña: pega el token
   ```
   El token solo vive en la memoria de esa VM: al apagar o reiniciar Linux desaparece. No lo guardes en ningún archivo del repo.

Si el token se filtra, solo afecta a ese repo y caduca solo. Puedes revocarlo en cualquier momento.

## Límites

- Funciona TCP (HTTP/S, SSH, git, apk…) y ping. **No** hay UDP (salvo DNS, que hace v86) ni servidores que escuchen desde fuera.
- El Linux funciona en RAM: al reiniciar se pierde todo (por eso lo de git).
- Velocidad: la de un PC emulado (lento con TLS; `apk add git` tarda unos segundos).
- `traceroute` no funciona (necesita ICMP con TTL, que el relay no reenvía).
