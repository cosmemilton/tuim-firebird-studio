#!/usr/bin/env python3
"""Validate a trusted local package on Linux without registering or installing it."""
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import sys
from configparser import ConfigParser
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def audit_upgrade(package, root, app):
    # A rebrand must still update the installed application and its launcher.
    def field(name):
        return subprocess.check_output(["dpkg-deb", "-f", package, name], text=True).strip()

    name = "Tuim Firebird Studio"
    version = field("Version")
    require(field("Package") == "firebird-console" and field("Architecture") == "amd64", "Identidade Debian incorreta")
    subprocess.run(["dpkg", "--compare-versions", version, "gt", "0.1.0"], check=True)
    require(field("Description").startswith(name) and field("Maintainer").startswith(name), "Marca Debian incorreta")
    metadata = json.loads((app / "resources/app/package.json").read_text())
    require(metadata["productName"] == name and metadata["version"] == version, "Marca ou versão Electron divergente")
    require(metadata["name"] == "firebird-console" and (app / "resources/app/window-size.cjs").is_file(),
            "Pacote Electron incompatível")
    entry = ConfigParser(interpolation=None)
    entry.read(root / "usr/share/applications/br.com.firebirdconsole.desktop")
    desktop = entry["Desktop Entry"]
    require(desktop["Name"] == name and desktop["Exec"] == "/usr/bin/firebird-console", "Atalho Linux incorreto")
    require(os.access(root / "usr/bin/firebird-console", os.X_OK), "Lançador sem permissão de execução")
    require((root / "usr/share/pixmaps" / (desktop["Icon"] + ".png")).is_file(), "Ícone ausente")
    print("OK — identidade Debian, versão, atalho e marca", name, version, flush=True)


def audit(app):
    pattern = re.compile(r"^(?:\.env.*|\.git|\.test-data|backups|.*\.(?:sqlite(?:-.*)?|exe|dll|bak|key|pfx|pem|fdb|ib|gdb|log))$", re.I)
    # Next's vendor comments use C:\Users\foo and C:\Users\myusername examples.
    windows = re.compile(rb"[A-Za-z]:[\\/]+(?:Users|MeusProjetos)[\\/]+(?![\\/]|foo[\\/]|myusername[\\/])", re.I)
    for item in app.rglob("*"):
        require(not item.is_symlink() and not pattern.fullmatch(item.name), "Arquivo fora do escopo")
        require(not item.stat().st_mode & 0o6000, "Arquivo com bit de elevação")
        if item.is_file() and item.suffix in {".node", ".so"}:
            with item.open("rb") as binary:
                require(binary.read(5) == b"\x7fELF\x02", "Módulo incompatível")
        if item.suffix in {".js", ".json", ".mjs", ".cjs", ".html"} and item.is_file():
            require(not windows.search(item.read_bytes()), "Caminho local encontrado")
    next_dir = app / "resources/web/.next"
    manifest = json.loads((next_dir / "required-server-files.json").read_text())
    require(not manifest["config"].get("env"), "Ambiente embutido")
    refs = json.loads((next_dir / "server/server-reference-manifest.json").read_text())
    require(refs.get("encryptionKey") in (None, "disabled-in-desktop"), "Chave de build embutida")
    preview = json.loads((next_dir / "prerender-manifest.json").read_text())
    require(all(v == "disabled-in-desktop" for v in preview["preview"].values()), "Chave de prévia embutida")
    for binary in (app / "firebird-console", app / "resources/runtime/node",
                   app / "resources/web/node_modules/node-firebird-native-api/build/Release/addon.node"):
        linked = subprocess.check_output(["ldd", binary], text=True, env={**os.environ, "LC_ALL": "C"})
        require("not found" not in linked, "Dependência Linux ausente")
    return (next_dir / "BUILD_ID").read_text().strip()


def main():
    require(platform.system() == "Linux" and platform.machine() == "x86_64" and os.getuid() != 0, "Use Linux amd64 sem elevação")
    package = Path(sys.argv[1]).resolve()
    evidence = Path(sys.argv[2]).resolve()
    evidence.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="fbconsole-qa-") as tmp:
        work = Path(tmp)
        root = work / "payload"
        subprocess.run(["dpkg-deb", "--extract", package, root], check=True)
        app = root / "opt/firebird-console"
        audit_upgrade(package, root, app)
        build = audit(app)
        print("OK — dpkg-deb, permissões, dependências e conteúdo, build", build, flush=True)
        node = app / "resources/runtime/node"
        for variable in ("HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "TMPDIR"):
            scratch = work / variable
            scratch.mkdir()
            os.environ[variable] = str(scratch)
        subprocess.run([node, HERE / "verify_provider.mjs", app / "resources/web/provider.cjs"], cwd=work, check=True)
        subprocess.run([node, HERE.parents[1] / "tests/electron-flow.mjs",
                        app / "firebird-console", evidence], cwd=work, check=True)


if __name__ == "__main__":
    main()
