#!/usr/bin/env python3
"""Build the amd64 .deb on Linux with Node-API 8, without installing any packages."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import tarfile
import tempfile
from urllib.request import urlopen
import zipfile

PROJECT = Path(__file__).resolve().parents[2]
# The package ID, /opt directory, executable and .desktop path identify upgrades.
PRODUCT = "firebird-console"
DISPLAY_NAME = "Tuim Firebird Studio"
APP_FILES = {"package.json", "main.cjs", "preload.cjs", "window-size.cjs", "icon.png"}
NODE = "24.18.0"
ELECTRON = "45.7.0"
NODE_BASE = f"https://nodejs.org/dist/v{NODE}"
ELECTRON_BASE = f"https://github.com/electron/electron/releases/download/v{ELECTRON}"
IMG_BASE = "https://registry.npmjs.org/@img"
# Release hashes for Node and Electron; npm dist.integrity also checked when updating sharp.
ARTIFACTS = {
    "node": (f"{NODE_BASE}/node-v{NODE}-linux-x64.tar.xz", "55aa7153f9d88f28d765fcdad5ae6945b5c0f98a36881703817e4c450fa76742"),
    "headers": (f"{NODE_BASE}/node-v{NODE}-headers.tar.xz", "694c4868c187d4a435a86d617346e2c81676c30a9bbf6fc65cce8eb50038dcaf"),
    "electron": (f"{ELECTRON_BASE}/electron-v{ELECTRON}-linux-x64.zip", "12d485d751fd7b301898d7186704f8826e639d9d246be12edc7f3bb0090e768d"),
    "sharp-linux-x64": (f"{IMG_BASE}/sharp-linux-x64/-/sharp-linux-x64-0.35.6.tgz", "30e90ad87be175bfa95d0b4ad0fc787967d0636724a8fec12d99254fadf3ccd5"),
    "sharp-libvips-linux-x64": (f"{IMG_BASE}/sharp-libvips-linux-x64/-/sharp-libvips-linux-x64-1.3.5.tgz", "608d489355053a22215a3f6cf0f5741f907c3b5ff38b7fb5c9f4e84e8298e008"),
}


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def fetch(cache, name):
    url, checksum = ARTIFACTS[name]
    target = cache / url.rsplit("/", 1)[-1]
    if not target.exists():
        with urlopen(url, timeout=180) as download, target.open("xb") as output:
            shutil.copyfileobj(download, output)
    if target.is_symlink() or digest(target) != checksum:
        raise ValueError(f"SHA-256 inválido para {name}")
    return target


def copy_stream(stream, path, mode=0o644):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as output:
        shutil.copyfileobj(stream, output)
    path.chmod(mode)


def unpack(cache, name, target, pattern):
    with tarfile.open(fetch(cache, name), "r:*") as archive:
        for entry in archive:
            match = re.fullmatch(pattern, entry.name)
            if entry.isfile() and match:
                output = target / match[1]
                output.resolve().relative_to(target.resolve())
                with archive.extractfile(entry) as stream:
                    copy_stream(stream, output)


def install_electron(cache, root):
    with zipfile.ZipFile(fetch(cache, "electron")) as archive:
        for entry in archive.infolist():
            if entry.is_dir() or entry.filename == "resources/default_app.asar":
                continue
            name = PRODUCT if entry.filename == "electron" else entry.filename
            dest = root / name
            dest.resolve().relative_to(root.resolve())
            with archive.open(entry) as stream:
                copy_stream(stream, dest, 0o755 if (entry.external_attr >> 16) & 0o111 else 0o644)


def compile_addon(cache, scratch):
    # Keep the translation unit and all headers on the native filesystem, including under WSL.
    unpack(cache, "headers", scratch, rf"node-v{re.escape(NODE)}/(include/node/.+)")
    native_api = PROJECT / "node_modules/node-firebird-native-api"
    if json.loads((native_api / "package.json").read_text())["version"] != "3.3.0":
        raise ValueError("Reveja binding.gyp para a nova versão do adaptador")
    shutil.copytree(native_api / "src/native", scratch / "native")
    for header in (PROJECT / "node_modules/node-addon-api").glob("*.h"):
        shutil.copyfile(header, scratch / header.name)
    # Cache only our own reproducible native build, keyed to its source and compiler.
    key = hashlib.sha256(subprocess.check_output(["g++", "--version"]))
    key.update(Path(__file__).read_bytes())
    for source in sorted(scratch.glob("*.h")) + sorted((scratch / "native").rglob("*")):
        if source.is_file():
            key.update(source.read_bytes())
    entry = cache / f"{key.hexdigest()}.node"
    if entry.is_file() and not entry.is_symlink():
        return entry
    output = scratch / "addon.node"
    subprocess.run([
        "g++", "-std=c++17", "-O2", "-shared", "-fPIC", "-fvisibility=hidden",
        "-DNAPI_VERSION=8", "-DNDEBUG", "-DNODE_GYP_MODULE_NAME=addon",
        "-Iinclude/node", "-I.", "native/fb-native.cpp", "-ldl", "-o", "addon.node", "-Wl,-s",
    ], cwd=scratch, check=True)
    with output.open("rb") as compiled:
        copy_stream(compiled, entry)
    return output


def install_native(cache, scratch, resources):
    node = resources / "runtime/node"
    unpack(cache, "node", node.parent, rf"node-v{re.escape(NODE)}-linux-x64/(?:bin/)?(node|LICENSE)")
    node.chmod(0o755)
    modules = resources / "web/node_modules"
    addon = modules / "node-firebird-native-api/build/Release/addon.node"
    addon.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(compile_addon(cache, scratch), addon)
    if (modules / "sharp").exists():
        for name in ("sharp-linux-x64", "sharp-libvips-linux-x64"):
            unpack(cache, name, modules / "@img" / name, r"package/(.+)")
    subprocess.run([node, "-e", """
      const assert = require('node:assert/strict');
      const native = require('./node_modules/node-firebird-native-api/build/Release/addon.node');
      assert.equal(typeof native.getMaster, 'function');
      require('node-firebird-driver-native');
      if (require('fs').existsSync('node_modules/sharp')) require('sharp');
      console.log('Linux', process.arch, process.versions.node, 'Node-API', process.versions.napi);
    """], cwd=resources / "web", check=True)

def include(relative):
    parts = relative.parts
    if relative == Path("app/icon.ico"):
        return False
    if relative.name.lower().endswith((".exe", ".dll", ".pdb", ".ico.map", ".js.nft.json")):
        return False
    if relative == Path("web/node_modules/node-firebird-native-api/build/Release/addon.node"):
        return False
    if any(token.startswith(("sharp-win", "sharp-libvips-win", "swc-win")) for token in parts):
        return False
    if (any(token in {"data", ".git", ".test-data", "backups", "test-results", ".local-releases"}
            or token.startswith(".env") for token in parts if "node_modules" not in parts)
        or relative.name.startswith(".env") or relative.name.lower().endswith(
            (".node", ".sqlite", ".key", ".sqlite-wal", ".sqlite-shm", ".fdb", ".ib", ".gdb", ".bak", ".log", ".pem", ".pfx")
        )):
        raise ValueError(f"Entrada fora do escopo: {relative}")
    if parts[0] == "app":
        if len(parts) != 2 or parts[1] not in APP_FILES:
            raise ValueError(f"Componente desktop inesperado: {relative}")
    elif parts[0] != "web" or parts[1] not in {
        "server.js", "provider.cjs", "desktop-bridge.mjs", "package.json", "node_modules", ".next", "public", "scripts"
    }:
        raise ValueError(f"Componente web inesperado: {relative}")
    return True


def copy_payload(source, dest):
    # Only copy the curated application trees. Never copy the Windows runtime.
    for section in ("app", "web"):
        for item in sorted((source / section).rglob("*")):
            if item.is_symlink():
                raise ValueError("O payload não deve conter links")
            rel = item.relative_to(source)
            if not item.is_file() or not include(rel):
                continue
            output = dest / rel
            output.parent.mkdir(parents=True, exist_ok=True)
            if rel.as_posix() == "web/.next/required-server-files.json":
                manifest = json.loads(item.read_text())
                manifest["files"] = [name.replace("\\", "/") for name in manifest.get("files", [])]
                manifest["appDir"] = "."
                manifest["relativeAppDir"] = ""
                for name in ("outputFileTracingRoot", "distDir", "distDirRoot"):
                    value = manifest["config"].get(name)
                    if isinstance(value, str):
                        manifest["config"][name] = "." if ":" in value else value.replace("\\", "/")
                output.write_text(json.dumps(manifest, separators=(",", ":")))
            else:
                shutil.copyfile(item, output)
            output.chmod(0o644)
    required = {"web/.next/BUILD_ID", "web/server.js", "web/desktop-bridge.mjs", "web/provider.cjs"}
    for path in required.union(f"app/{name}" for name in APP_FILES):
        if not (dest / path).is_file():
            raise ValueError(f"Componente ausente: {path}")


def app_version(resources):
    app = json.loads((resources / "app/package.json").read_text())
    version = json.loads((PROJECT / "package.json").read_text())["version"]
    if app.get("name") != PRODUCT or app.get("productName") != DISPLAY_NAME:
        raise ValueError("Confira a identidade do aplicativo Electron antes de empacotar.")
    if app.get("version") != version or not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("Confira a versão do aplicativo e do projeto antes de empacotar.")
    return version


def write_metadata(root, install, version):
    launcher = root / "usr/bin" / PRODUCT
    launcher.parent.mkdir(parents=True)
    launcher.write_text(f'#!/bin/sh\ncd /opt/{PRODUCT} || exit 1\nexec ./{PRODUCT} "$@"\n')
    launcher.chmod(0o755)
    desktop = root / "usr/share/applications/br.com.firebirdconsole.desktop"
    desktop.parent.mkdir(parents=True)
    desktop.write_text(f"""[Desktop Entry]
Type=Application
Name={DISPLAY_NAME}
Comment=Administração de bancos Firebird
Exec=/usr/bin/{PRODUCT}
Icon={PRODUCT}
Terminal=false
Categories=Development;Database;
StartupNotify=true
""")
    icon = root / "usr/share/pixmaps/firebird-console.png"
    icon.parent.mkdir(parents=True)
    shutil.copyfile(install / "resources/app/icon.png", icon)
    installed = sum((file.stat().st_size + 1023) // 1024 for file in root.rglob("*") if file.is_file())
    control = root / "DEBIAN/control"
    control.parent.mkdir()
    control.write_text(f"""Package: {PRODUCT}
Version: {version}
Architecture: amd64
Section: database
Priority: optional
Maintainer: {DISPLAY_NAME} <maintainer@localhost.invalid>
Installed-Size: {installed}
Depends: libc6 (>= 2.35), libstdc++6 (>= 13.2), libgtk-3-0 | libgtk-3-0t64, libnss3, libasound2 | libasound2t64, libgbm1, libxss1, libx11-6, libxkbcommon0, libdrm2, libatk-bridge2.0-0 | libatk-bridge2.0-0t64
Suggests: libfbclient2
Description: {DISPLAY_NAME} para administração de bancos Firebird
 Aplicação local com um perfil exclusivo de Administrator e seleção
 de bancos por arquivos ou por endereço do servidor Firebird.
""")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--resources", required=True, type=Path, help="Sanitized application resources")
    parser.add_argument("--cache", required=True, type=Path, help="Private, writable build cache")
    parser.add_argument("--out", required=True, type=Path, help="Output directory")
    args = parser.parse_args()
    if platform.system() != "Linux" or platform.machine() != "x86_64" or os.getuid() == 0:
        raise SystemExit("Compile em uma sessão Linux amd64 sem elevação.")
    args.cache.mkdir(parents=True, exist_ok=True)
    args.out.mkdir(parents=True, exist_ok=True)
    version = app_version(args.resources)
    name = f"{DISPLAY_NAME.replace(' ', '-')}-{version}-linux-amd64.deb"
    with tempfile.TemporaryDirectory(prefix="firebird-deb-") as tmp:
        scratch = Path(tmp)
        root = scratch / "package"
        install = root / "opt" / PRODUCT
        resources = install / "resources"
        install_electron(args.cache, install)
        copy_payload(args.resources, resources)
        install_native(args.cache, scratch, resources)
        write_metadata(root, install, version)
        deb = scratch / name
        subprocess.run(["dpkg-deb", "--root-owner-group", "-Zxz", "-z2", "--threads-max=2", "--build", root, deb], check=True)
        subprocess.run(["dpkg-deb", "-I", deb], check=True)
        with deb.open("rb") as src:
            copy_stream(src, args.out / name)
        print(name, deb.stat().st_size, digest(deb), flush=True)


if __name__ == "__main__":
    main()
