import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import time


FRAME = struct.Struct("<IBI")
DATA, CREDIT, CLOSE = 0, 1, 2
KEYBOARD_MODE = re.compile(rb"\x1b\[=(\d+);1u")
END_OF_PAINT = re.compile(rb"\x1b\[\?9001([hl])")


def terminal_info(core, target):
    info = subprocess.check_output([core, "get", "--json", target], timeout=10)
    return json.loads(info)


def check_target(original, current):
    foreground = (original.get("foreground") or {}).get("pid")
    if (
        current["state"] != "live"
        or current["pid"] != original["pid"]
        or current["identity"] != original["identity"]
        or (foreground and (current.get("foreground") or {}).get("pid") != foreground)
    ):
        raise RuntimeError("The original pane's program has changed.")


def frame(channel, kind, payload=b""):
    return FRAME.pack(channel, kind, len(payload)) + payload


def send(connection, data):
    connection.stdin.write(data)
    connection.stdin.flush()


def read_frame(connection):
    header = connection.stdout.read(FRAME.size)
    if len(header) != FRAME.size:
        raise RuntimeError("Lost connection to Herdr Core.")
    channel, kind, length = FRAME.unpack(header)
    payload = connection.stdout.read(length)
    if len(payload) != length:
        raise RuntimeError("Herdr Core sent an incomplete frame.")
    return channel, kind, payload


def request(request_id, method, **params):
    return json.dumps({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params}).encode()


def response(data):
    reply = json.loads(data)
    if "error" in reply:
        raise RuntimeError(reply["error"]["message"])
    return reply["result"]


def keyboard_flags(connection, channel):
    # Core's initial terminal paint restores keyboard modes and ends with the Win32 mode flag.
    paint = bytearray()
    while True:
        incoming, kind, payload = read_frame(connection)
        if incoming != channel:
            continue
        if kind == CLOSE:
            raise RuntimeError("The original terminal closed before the draft was entered.")
        if kind != DATA:
            continue
        paint.extend(payload)
        end = END_OF_PAINT.search(paint)
        if end:
            if end[1] == b"h":
                raise RuntimeError("The original terminal uses Win32 key events.")
            modes = KEYBOARD_MODE.findall(paint, 0, end.start())
            return int(modes[-1]) if modes else 0
        send(connection, frame(channel, CREDIT, struct.pack("<I", len(payload))))


def type_input(core, target, original, encode):
    current = terminal_info(core, target)
    check_target(original, current)
    with subprocess.Popen(
        ["timeout", "15s", core, "connect"], stdin=subprocess.PIPE, stdout=subprocess.PIPE
    ) as connection:
        try:
            send(connection, request(1, "hello", framed=True) + b"\n")
            response(connection.stdout.readline())
            attach = request(2, "terminal.attach", terminal=target, rows=current["rows"], cols=current["cols"], resumed=True)
            send(connection, frame(0, DATA, attach))
            _, _, reply = read_frame(connection)
            attached = response(reply)
            check_target(original, attached["terminal"])
            channel = attached["channel"]
            flags = keyboard_flags(connection, channel)

            payload = encode(flags)
            send(connection, frame(channel, DATA, payload) + frame(channel, CLOSE))
            while True:
                incoming, kind, reason = read_frame(connection)
                if incoming == channel and kind == CLOSE:
                    if reason:
                        raise RuntimeError("The original terminal closed while entering the draft.")
                    return
        finally:
            if connection.poll() is None:
                connection.terminate()


def type_draft(core, target, original, text):
    def encode(flags):
        # Ctrl+J is LF in legacy terminals and a distinct key in Kitty mode.
        newline = b"\x1b[106;5u" if flags & 9 else b"\n"
        payload = newline.join(line.encode() for line in text.split("\n"))
        if len(payload) > 16 * 1024 * 1024:
            raise RuntimeError("The draft is too large to enter in one operation.")
        return payload

    type_input(core, target, original, encode)


def type_keys(core, target, text):
    def encode(flags):
        if flags & 8:  # Kitty's report-all-keys mode also encodes printable keys.
            return "".join(f"\x1b[{ord(char)}u" for char in text).encode()
        return text.encode()

    type_input(core, target, terminal_info(core, target), encode)


def main(core, target):
    if not os.access(core, os.X_OK):
        core = shutil.which("herdr-core") or shutil.which("hc")
    if not core:
        raise RuntimeError("Herdr Core was not found.")

    original = terminal_info(core, target)
    if original["state"] != "live":
        raise RuntimeError("The original terminal is no longer running.")

    path = Path(f"/tmp/{time.time_ns()}_herdr_edit.md")
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)
    remove = True
    try:
        exit_code = subprocess.run([
            "nvim", "-n",
            '+lua vim.keymap.set({"n", "i", "x"}, "<C-CR>", "<Cmd>wq<CR>")',
            "+startinsert", str(path),
        ]).returncode
        if exit_code == 1:  # Neovim's :cq cancels the draft.
            return
        if exit_code != 0:
            raise RuntimeError(f"Neovim exited with code {exit_code}.")
        # A normal Neovim write terminates the last line. An extra blank line is intentional.
        text = path.read_text(encoding="utf-8").removesuffix("\n")
        if not text:
            return
        if any((ord(char) < 32 and char not in "\t\n") or char == "\x7f" for char in text):
            raise RuntimeError("The draft contains unsupported control characters.")
        type_draft(core, target, original, text)
    except BaseException:
        if path.is_file() and path.stat().st_size:
            remove = False
            print(f"\nDraft kept at {path}", file=sys.stderr)
        raise
    finally:
        if remove:
            path.unlink(missing_ok=True)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--type-keys"]:
        try:
            type_keys(*sys.argv[2:])
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
            print(str(error), file=sys.stderr)
            sys.exit(1)
        sys.exit(0)
    try:
        main(*sys.argv[1:])
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
        print(f"\nQuick edit: {error}", file=sys.stderr)
        input("Press Enter to close this editor. ")
