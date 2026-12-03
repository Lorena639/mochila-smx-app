"""
Construye la imagen Alpine del Sandbox (kernel + initrd) para v86.

Uso:
  1. Descarga de https://dl-cdn.alpinelinux.org/alpine/latest-stable/ :
       releases/x86/alpine-minirootfs-<ver>-x86.tar.gz
       main/x86/linux-virt-<ver>.apk
  2. python -I tools/alpine/build.py <minirootfs.tar.gz> <linux-virt.apk> sandbox/alpine

Genera:
  vmlinuz   -> el kernel de Alpine (linux-virt, 32 bits)
  initrd.gz -> todo el sistema de Alpine en RAM + /init propio + drivers de red

No hace falta Docker ni Linux: solo Python.
"""
import gzip, io, sys, tarfile, time
from pathlib import Path

INIT = r"""#!/bin/sh
# /init del Sandbox de Mochila SMX: arranca Alpine sin OpenRC
mount -t proc proc /proc
mount -t sysfs sys /sys
mount -t devtmpfs dev /dev 2>/dev/null
mkdir -p /dev/pts /dev/shm
mount -t devpts devpts /dev/pts
mount -t tmpfs tmpfs /tmp
mount -t tmpfs tmpfs /run
for m in af_packet 8390 ne2k-pci; do insmod /lib/modules/extra/$m.ko 2>/dev/null; done
hostname pc-lorena
ip link set lo up
if ip link set eth0 up 2>/dev/null; then
  udhcpc -i eth0 -q -n -t 5 >/dev/null 2>&1 || echo "Sin red: no hay relay configurado"
fi
exec setsid sh -c 'exec /bin/sh -l </dev/ttyS0 >/dev/ttyS0 2>&1'
"""

PROFILE = r"""export TERM=xterm-256color HOME=/root
cd /root
export PS1='\[\e[1;32m\]\u@\h\[\e[0m\]:\[\e[1;34m\]\w\[\e[0m\]\$ '
alias ll='ls -l'
"""

MOTD = """Alpine Linux en tu navegador (Mochila SMX).
  apk add curl       -> instala programas
  ping -c 3 8.8.8.8  -> prueba la red
"""


class Cpio:
    def __init__(self):
        self.buf = io.BytesIO()
        self.ino = 1

    def add(self, name, mode, data=b"", mtime=None):
        name = name.lstrip("./").encode() or b"."
        nb = name + b"\0"
        hdr = "070701" + "".join(f"{v:08X}" for v in (
            self.ino, mode, 0, 0, 1, int(mtime or time.time()), len(data), 0, 0, 0, 0, len(nb), 0))
        self.ino += 1
        self.buf.write(hdr.encode() + nb)
        self.buf.write(b"\0" * (-(110 + len(nb)) % 4))
        self.buf.write(data)
        self.buf.write(b"\0" * (-len(data) % 4))

    def end(self):
        self.add("TRAILER!!!", 0)
        return self.buf.getvalue()


def main(rootfs, apk, out):
    out = Path(out); out.mkdir(parents=True, exist_ok=True)
    c = Cpio()
    with tarfile.open(rootfs) as t:
        for m in t:
            perm = m.mode & 0o7777
            if m.isdir():
                c.add(m.name, 0o040000 | perm, mtime=m.mtime)
            elif m.issym():
                c.add(m.name, 0o120000 | 0o777, m.linkname.encode(), m.mtime)
            elif m.islnk():  # enlace duro: se guarda como copia
                c.add(m.name, 0o100000 | perm, t.extractfile(m.linkname).read(), m.mtime)
            elif m.isfile():
                c.add(m.name, 0o100000 | perm, t.extractfile(m).read(), m.mtime)
    c.add("lib/modules", 0o040755)
    c.add("lib/modules/extra", 0o040755)
    want = {"af_packet": "net/packet/af_packet.ko.gz", "8390": "8390/8390.ko.gz", "ne2k-pci": "8390/ne2k-pci.ko.gz"}
    with tarfile.open(apk) as t:
        for m in t:
            if m.name.endswith("boot/vmlinuz-virt"):
                (out / "vmlinuz").write_bytes(t.extractfile(m).read())
            for k, suf in want.items():
                if m.name.endswith(suf):
                    c.add(f"lib/modules/extra/{k}.ko", 0o100644, gzip.decompress(t.extractfile(m).read()))
    c.add("init", 0o100755, INIT.encode())
    c.add("etc/profile.d/mochila.sh", 0o100644, PROFILE.encode())
    c.add("etc/motd", 0o100644, MOTD.encode())
    c.add("etc/hostname", 0o100644, b"pc-lorena\n")
    c.add("etc/hosts", 0o100644, b"127.0.0.1 localhost pc-lorena\n")
    c.add("root/Documentos", 0o040755)
    c.add("root/Documentos/leeme.txt", 0o100644,
          b"Esto es Alpine Linux de verdad, con red.\nInstala programas con: apk add <programa>\n")
    (out / "initrd.gz").write_bytes(gzip.compress(c.end(), 9))
    for f in ("vmlinuz", "initrd.gz"):
        print(f, (out / f).stat().st_size)


if __name__ == "__main__":
    main(*sys.argv[1:4])
