"""Exercise a local NSIS installer with /TESTISOLADO, using the real Windows UI.

Run with a regular Windows account. Only windows belonging to the subprocess are
queried or clicked. The isolated installation remains available for inspection.
"""
import argparse
import ctypes as c
from ctypes import wintypes as w
import hashlib
import json
import os
from pathlib import Path
import stat
import struct
import subprocess
import tempfile
import time
import zlib


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


user = c.WinDLL("user32", use_last_error=True)
gdi = c.WinDLL("gdi32", use_last_error=True)
enumerator = c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)


def api(dll, name, result, *args):
    fn = getattr(dll, name)
    fn.restype = result
    fn.argtypes = args
    return fn


enum_windows = api(user, "EnumWindows", w.BOOL, enumerator, w.LPARAM)
enum_children = api(user, "EnumChildWindows", w.BOOL, w.HWND, enumerator, w.LPARAM)
get_pid = api(user, "GetWindowThreadProcessId", w.DWORD, w.HWND, c.POINTER(w.DWORD))
get_gui_info = api(user, "GetGUIThreadInfo", w.BOOL, w.DWORD, c.c_void_p)
get_class = api(user, "GetClassNameW", c.c_int, w.HWND, w.LPWSTR, c.c_int)
visible = api(user, "IsWindowVisible", w.BOOL, w.HWND)
enabled = api(user, "IsWindowEnabled", w.BOOL, w.HWND)
item_id = api(user, "GetDlgCtrlID", c.c_int, w.HWND)
get_parent = api(user, "GetParent", w.HWND, w.HWND)
send = api(user, "SendMessageTimeoutW", c.c_ssize_t, w.HWND, w.UINT, w.WPARAM,
           w.LPARAM, w.UINT, w.UINT, c.POINTER(c.c_size_t))
post = api(user, "PostMessageW", w.BOOL, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
get_rect = api(user, "GetWindowRect", w.BOOL, w.HWND, c.POINTER(w.RECT))
print_window = api(user, "PrintWindow", w.BOOL, w.HWND, w.HDC, w.UINT)
get_dc = api(user, "GetWindowDC", w.HDC, w.HWND)
release_dc = api(user, "ReleaseDC", c.c_int, w.HWND, w.HDC)
compatible_dc = api(gdi, "CreateCompatibleDC", w.HDC, w.HDC)
bitmap = api(gdi, "CreateCompatibleBitmap", w.HBITMAP, w.HDC, c.c_int, c.c_int)
select = api(gdi, "SelectObject", w.HGDIOBJ, w.HDC, w.HGDIOBJ)
delete_dc = api(gdi, "DeleteDC", w.BOOL, w.HDC)
delete_object = api(gdi, "DeleteObject", w.BOOL, w.HGDIOBJ)
get_bits = api(gdi, "GetDIBits", c.c_int, w.HDC, w.HBITMAP, w.UINT, w.UINT,
               w.LPVOID, w.LPVOID, w.UINT)
WM_GETTEXT, WM_SETTEXT, BM_CLICK = 13, 12, 0xF5


def pid(hwnd):
    value = w.DWORD()
    get_pid(hwnd, c.byref(value))
    return value.value


def kind(hwnd):
    result = c.create_unicode_buffer(96)
    get_class(hwnd, result, len(result))
    return result.value.lower()


def get_text(hwnd):
    result = c.create_unicode_buffer(1024)
    size = c.c_size_t()
    if send(hwnd, WM_GETTEXT, len(result), c.addressof(result), 2, 600, c.byref(size)):
        return result.value
    return ""


def label(hwnd):
    return get_text(hwnd).replace("&", "").strip(" <>").lower()


def save_png(file, hwnd):
    # Print exactly one window into an offscreen bitmap. No desktop screenshot.
    rect = w.RECT()
    require(get_rect(hwnd, c.byref(rect)), "Janela indisponível.")
    width, height = rect.right - rect.left, rect.bottom - rect.top
    require(0 < width <= 4096 and 0 < height <= 4096, "Dimensões inesperadas.")
    dc = get_dc(hwnd)
    canvas = compatible_dc(dc)
    img = bitmap(dc, width, height)
    try:
        old = select(canvas, img)
        try:
            require(print_window(hwnd, canvas, 2), "PrintWindow indisponível.")
        finally:
            select(canvas, old)
        stride = (width * 3 + 3) & ~3
        pixels = c.create_string_buffer(stride * height)
        header = c.create_string_buffer(struct.pack("<IiiHHIIiiII", 40, width, -height, 1,
                                                  24, 0, stride * height, 0, 0, 0, 0))
        require(get_bits(canvas, img, 0, height, pixels, header, 0) == height,
                "Não foi possível ler o bitmap da janela.")
        rows = bytearray()
        for i in range(height):
            row = pixels[i * stride:i * stride + width * 3]
            rgb = bytearray(len(row))
            rgb[0::3], rgb[1::3], rgb[2::3] = row[2::3], row[1::3], row[0::3]
            rows += b"\0" + rgb

        def chunk(tag, data):
            return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))

        ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
        file.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr)
                         + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))
    finally:
        delete_object(img)
        delete_dc(canvas)
        release_dc(hwnd, dc)


class GuiThreadInfo(c.Structure):
    _fields_ = [("size", w.DWORD), ("flags", w.DWORD),
                ("active", w.HWND), ("focus", w.HWND), ("others", w.HWND * 4),
                ("caret", w.RECT)]


def focused(hwnd):
    info = GuiThreadInfo()
    info.size = c.sizeof(info)
    thread = get_pid(hwnd, None)
    return thread and get_gui_info(thread, c.byref(info)) and info.focus == hwnd


class Wizard:
    def __init__(self, exe, folder, evidence):
        self.folder = folder
        self.evidence = evidence
        self.proc = subprocess.Popen([str(exe), "/TESTISOLADO"], cwd=folder,
                                     env=dict(os.environ, TEMP=str(folder), TMP=str(folder)))
        self.steps = []

    def passed(self, step):
        self.steps.append(step)
        print("OK - " + step, flush=True)

    def ours(self, hwnd):
        return self.proc.poll() is None and pid(hwnd) == self.proc.pid and visible(hwnd)

    def controls(self, root=None):
        found = []

        @enumerator
        def visit(hwnd, _):
            if self.ours(hwnd):
                found.append(hwnd)
            return True

        if root is None:
            enum_windows(visit, 0)
        else:
            enum_children(root, visit, 0)
        return found

    def button(self, root, labels):
        return next((hwnd for hwnd in self.controls(root)
                     if kind(hwnd) == "button" and enabled(hwnd) and label(hwnd) in labels), None)

    def wait(self, description, check, timeout=30):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            require(self.proc.poll() is None, f"O instalador encerrou em {description}.")
            result = check()
            if result:
                return result
            time.sleep(.15)
        # Labels of pushbuttons and numeric control IDs are enough for diagnostics.
        for root in self.controls():
            safe = [(kind(h), item_id(h), bool(enabled(h))) for h in self.controls(root)]
            print("Controles visíveis da janela sintética:", safe, flush=True)
        raise TimeoutError("Tempo esgotado em " + description)

    def capture(self, root, name):
        time.sleep(.25)
        require(self.ours(root), "A janela de captura não pertence ao instalador.")
        texts = "\n".join(get_text(h) for h in self.controls(root) if kind(h) in ("static", "edit"))
        if ":\\users\\" in texts.lower() or str(Path.home()).lower() in texts.lower():
            return
        save_png(self.evidence / (name + ".png"), root)

    def click(self, hwnd):
        require(hwnd and self.ours(hwnd) and enabled(hwnd) and kind(hwnd) == "button",
                "Botão inesperado.")
        require(post(hwnd, BM_CLICK, 0, 0), "Não foi possível acionar o botão.")

    def input_directory(self, hwnd, path):
        require(self.ours(hwnd) and enabled(hwnd) and kind(hwnd) == "edit",
                "O campo da pasta de destino não está editável.")
        string = c.create_unicode_buffer(str(path))
        result = c.c_size_t()
        require(send(hwnd, WM_SETTEXT, 0, c.addressof(string), 2, 2000, c.byref(result)),
                "Não foi possível preencher a pasta.")
        self.wait("confirmar a edição da pasta", lambda: get_text(hwnd) == str(path))

    def run(self, limit, standard):
        main = self.wait("boas-vindas", lambda: next((h for h in self.controls()
                         if "tuim firebird studio" in label(h)
                         and self.button(h, ["próximo", "avançar"])), None), 150)
        self.capture(main, "01-inicio")
        self.click(self.button(main, ["próximo", "avançar"]))
        edit = self.wait("destino", lambda: next((h for h in self.controls(main)
                         if kind(h) == "edit" and enabled(h)), None))
        default = Path(get_text(edit))
        require(default.is_absolute() and default.resolve() == (self.folder / "FBC").resolve()
                and not default.exists() and len(str(default)) <= limit,
                "O destino padrão não é a pasta de teste vazia esperada.")
        self.passed("Pasta padrão isolada válida com " + str(len(str(default))) + " caracteres")
        self.capture(main, "02-destino")
        if not standard:
            parent = get_parent(edit)
            size = max(146, limit + 1)
            long = self.folder / ("x" * (size - len(str(self.folder)) - 1))
            require(len(str(long)) == size and not long.exists(), "Caso longo inválido.")
            self.input_directory(edit, long)
            self.click(self.wait("instalar com pasta longa", lambda: self.button(main, ["instalar"])))

            def warning():
                for hwnd in self.controls():
                    if hwnd == main or not self.button(hwnd, ["ok"]):
                        continue
                    if any(str(limit) in get_text(h) for h in self.controls(hwnd) if kind(h) == "static"):
                        return hwnd

            alert = self.wait("aviso de comprimento", warning, 15)
            require(self.ours(edit) and get_parent(edit) == parent and not long.exists()
                    and not default.exists(), "A instalação começou antes do aviso.")
            self.capture(alert, "03-aviso")
            self.passed(f"Destino de {size} caracteres recusado antes do início da instalação")
            self.click(self.button(alert, ["ok"]))
            self.wait("retorno ao campo", lambda: not visible(alert) and enabled(main))
            self.wait("foco no destino", lambda: focused(edit), 5)
            self.passed("Foco retornou ao campo da pasta após o aviso")
            self.input_directory(edit, default)
            require(get_parent(edit) == parent, "A página de destino mudou.")
            self.passed("Pasta corrigida no mesmo campo e na mesma página")
            self.capture(main, "04-corrigida")
        require(Path(get_text(edit)).resolve() == (self.folder / "FBC").resolve(),
                "Destino fora da instalação de teste.")
        self.click(self.wait("instalar", lambda: self.button(main, ["instalar"])))
        def completion():
            for dialog in self.controls():
                if dialog != main and self.button(dialog, ["ok"]):
                    self.capture(dialog, "05-falha")
                    raise RuntimeError("O instalador exibiu outro aviso ao aceitar a pasta válida.")
            return self.button(main, ["concluir", "finalizar"])

        finish = self.wait("conclusão", completion, 300)
        require((default / ".test-isolated").is_file() and (default / "Firebird Console.exe").is_file()
                and not (default / ".firebird-console-install").exists(),
                "Instalação de teste incompleta.")
        require(not self.button(main, ["abrir o tuim firebird studio", "abrir o firebird console"]),
                "A abertura automática deveria estar indisponível em modo isolado.")
        self.capture(main, "05-conclusao")
        self.click(finish)
        require(self.proc.wait(timeout=60) == 0, "O instalador retornou uma falha.")
        self.passed("Instalação concluída com o executável e o marcador de teste")


def main():
    args = argparse.ArgumentParser()
    args.add_argument("installer", type=Path)
    args.add_argument("evidence", type=Path)
    args.add_argument("--default-only", action="store_true")
    args.add_argument("--limit", type=int, default=137)
    args.add_argument("--scratch", type=Path, default=Path(tempfile.gettempdir()))
    options = args.parse_args()
    user.SetProcessDPIAware()
    require(not c.windll.shell32.IsUserAnAdmin(), "Use conta sem elevação.")
    exe = options.installer.resolve(strict=True)
    require(exe.is_file() and exe.suffix.lower() == ".exe", "Informe o instalador de teste.")
    evidence = options.evidence.resolve()
    evidence.mkdir(parents=True, exist_ok=False)
    scratch = options.scratch.resolve(strict=True)
    require(scratch.is_dir() and not str(scratch).startswith("\\\\"), "Use temporário local.")
    temp = Path(tempfile.mkdtemp(prefix="fbcw-", dir=scratch))
    for directory in [temp, *temp.parents]:
        require(not directory.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT,
                "O diretório temporário não deve conter links.")
    require(len(str(temp)) + 4 <= options.limit, "Use --scratch com uma pasta local curta.")
    with exe.open("rb") as stream:
        sha = hashlib.file_digest(stream, "sha256").hexdigest()
    print("Instalador SHA-256", sha, "pasta temporária", temp.name, flush=True)
    wizard = Wizard(exe, temp, evidence)
    try:
        wizard.run(options.limit, options.default_only)
    finally:
        if wizard.proc.poll() is None:
            # Only the /TESTISOLADO child created by this script is ever stopped.
            wizard.proc.terminate()
            wizard.proc.wait(timeout=30)
    report = {"sha256": sha, "scratch": temp.name, "limit": options.limit, "steps": wizard.steps}
    (evidence / "wizard.json").write_text(json.dumps(report, indent=2, ensure_ascii=False),
                                           encoding="utf-8")


if __name__ == "__main__":
    main()
