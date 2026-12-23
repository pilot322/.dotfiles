import ctypes as c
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
ALT_SCREEN_PAINT = b"\x1b[?1049h\x1b[!p"

# GhosttyKey values from ghostty/vt/key/event.h, also used by Core's named keys.
PRINTABLE_KEYS = {
    **{char: code for code, char in enumerate("`\\[],0123456789=", start=1)},
    **{char: code for code, char in enumerate("abcdefghijklmnopqrstuvwxyz", start=20)},
    **{char: code for code, char in enumerate("-.';/", start=46)},
    " ": 63,
}
NAMED_KEYS = {
    "backspace": 53, "enter": 58, "tab": 64, "delete": 68, "end": 69,
    "home": 71, "insert": 72, "pagedown": 73, "pageup": 74,
    "down": 75, "left": 76, "right": 77, "up": 78, "escape": 120,
    **{f"f{number}": 120 + number for number in range(1, 13)},
}
KEY_ALIASES = {
    "backslash": "\\", "space": " ", "return": "enter", "esc": "escape",
    "del": "delete", "pgdn": "pagedown", "pgup": "pageup",
}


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


def initial_paint(connection, channel):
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
            return bytes(paint[:end.start()])
        send(connection, frame(channel, CREDIT, struct.pack("<I", len(payload))))


def keyboard_flags(paint):
    # Kitty flags are per screen; Core paints the hidden primary first.
    modes = KEYBOARD_MODE.findall(paint.rpartition(ALT_SCREEN_PAINT)[2])
    return int(modes[-1]) if modes else 0


def type_input(core, target, original, encode):
    current = terminal_info(core, target)
    if original is None:
        original = current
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
            payload = encode(initial_paint(connection, channel))
            send(connection, (frame(channel, DATA, payload) if payload else b"") + frame(channel, CLOSE))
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
    def encode(paint):
        # Ctrl+J is LF in legacy terminals and a distinct key in Kitty mode.
        newline = b"\x1b[106;5u" if keyboard_flags(paint) & 9 else b"\n"
        payload = newline.join(line.encode() for line in text.split("\n"))
        if len(payload) > 16 * 1024 * 1024:
            raise RuntimeError("The draft is too large to enter in one operation.")
        return payload

    type_input(core, target, original, encode)


def encode_keys(paint, keys):
    # Use the same key encoder as Core, with the modes restored by terminal.attach.
    try:
        lib = c.CDLL("libghostty-vt.so.0")
    except OSError as error:
        raise RuntimeError("Forwarding keys requires libghostty-vt.so.0.") from error
    pointer = c.c_void_p
    for name, result, arguments in [
        ("ghostty_key_encoder_new", c.c_int, (pointer, c.POINTER(pointer))),
        ("ghostty_key_encoder_free", None, (pointer,)),
        ("ghostty_key_encoder_setopt", None, (pointer, c.c_int, pointer)),
        ("ghostty_key_event_new", c.c_int, (pointer, c.POINTER(pointer))),
        ("ghostty_key_event_free", None, (pointer,)),
        ("ghostty_key_event_set_action", None, (pointer, c.c_int)),
        ("ghostty_key_event_set_key", None, (pointer, c.c_int)),
        ("ghostty_key_event_set_mods", None, (pointer, c.c_uint16)),
        ("ghostty_key_event_set_consumed_mods", None, (pointer, c.c_uint16)),
        ("ghostty_key_event_set_utf8", None, (pointer, c.c_char_p, c.c_size_t)),
        ("ghostty_key_event_set_unshifted_codepoint", None, (pointer, c.c_uint32)),
        ("ghostty_key_encoder_encode", c.c_int, (pointer, pointer, pointer, c.c_size_t, c.POINTER(c.c_size_t))),
    ]:
        function = getattr(lib, name)
        function.restype = result
        function.argtypes = arguments

    dec_modes = {}
    for numbers, state in re.findall(rb"\x1b\[\?([0-9;]+)([hl])", paint):
        dec_modes.update((number, state == b"h") for number in numbers.split(b";"))
    modify_keys = re.findall(rb"\x1b\[>4(?:;([0-2]))?m", paint)
    flags = keyboard_flags(paint)
    encoder, event = pointer(), pointer()
    try:
        if lib.ghostty_key_encoder_new(None, c.byref(encoder)) or lib.ghostty_key_event_new(None, c.byref(event)):
            raise RuntimeError("Could not initialize the terminal key encoder.")
        # GhosttyKeyEncoderOption values from ghostty/vt/key/encoder.h.
        options = {
            0: c.c_bool(dec_modes.get(b"1", False)),        # application cursor keys
            3: c.c_bool(dec_modes.get(b"1036", True)),      # Alt sends Escape
            4: c.c_bool(modify_keys[-1:] == [b"2"]),        # xterm modifyOtherKeys
            5: c.c_uint8(flags),                           # Kitty keyboard flags
            6: c.c_int(1),                                 # treat Alt as Alt
        }
        for option, value in options.items():
            lib.ghostty_key_encoder_setopt(encoder, option, c.byref(value))
        lib.ghostty_key_event_set_action(event, 1)  # press
        output = bytearray()
        buffer = c.create_string_buffer(128)
        size = c.c_size_t()
        for item in keys:
            name = KEY_ALIASES.get(item["key"], item["key"])
            mods = item["modifiers"]
            unshifted = name if name in PRINTABLE_KEYS else ""
            code = PRINTABLE_KEYS.get(name) or NAMED_KEYS.get(name)
            text = item.get("text") or (unshifted.upper() if mods & 1 else unshifted)
            if code is None:
                # The overlay also sees keys with no terminal representation.
                if text and not mods & 14:
                    output.extend("".join(f"\x1b[{ord(char)}u" for char in text).encode() if flags & 8 else text.encode())
                continue
            text = text.encode() if not mods & 6 else b""
            lib.ghostty_key_event_set_key(event, code)
            lib.ghostty_key_event_set_mods(event, mods)
            lib.ghostty_key_event_set_consumed_mods(event, mods & 1)
            lib.ghostty_key_event_set_utf8(event, text, len(text))
            lib.ghostty_key_event_set_unshifted_codepoint(event, ord(unshifted) if unshifted else 0)
            if lib.ghostty_key_encoder_encode(encoder, event, buffer, len(buffer), c.byref(size)):
                raise RuntimeError(f"Could not encode terminal key {name!r}.")
            output.extend(buffer.raw[:size.value])
        return bytes(output)
    finally:
        lib.ghostty_key_event_free(event)
        lib.ghostty_key_encoder_free(encoder)


def type_keys(core, target, inputs):
    keys = json.loads(inputs)
    type_input(core, target, None, lambda paint: encode_keys(paint, keys))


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
