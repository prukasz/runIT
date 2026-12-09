"""Host side of the runIT protocol over the console: one client session (SYS_SESSION.MD) on a binary line.

Works with a real board (COM port) and with QEMU (socket://localhost:5555).
Line:    00 cobs([frame][crc16 LE]) 00   (PROVIDER_CONSOLE.MD "The line"); bytes that are no frame are text (the ROM,
         a panic, a mirrored log), kept as console and log lines
Frame:   [type][src][key][seq u16][body]   (cmd_hdr_t, CMD.MD "The header")
Request: kind REQUEST, the router's flags; key = the module, body [dir][op...][args]
Answer:  kind ANSWER, the status bit; body = the data, or the error record (ERROR)
Push:    kind PUSH; key = the stream (the module that sends it: LOG lines, ERRORS records, ...), body = its payload
Control: kind CONTROL, key SESSION; body [op][data]: HELLO [boot_id u32][build u32], PING, NO_SESSION

Every number here (kinds, flags, ids, module keys, the commands' ops and sides, error tags and severities, the layout
of an answer) comes from the firmware's descriptors through runit_defs (runit-esp/tools), which regenerates
runit-app/generated/ from the sources at its first use: nothing is typed in, so a renumbering never breaks a tool.

The link opens the session (its own client id as src, the board answers with its HELLO), says hello again when the
board restarts (a new boot_id) or answers NO_SESSION, and sends a PING when it has been quiet a second (a dead-man set
by a test stays fed). Streams need no subscription: the board's links send them to every session.
"""

from __future__ import annotations

import re
import struct
import sys
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

import serial  # pyserial (in the ESP-IDF python env)

ROOT = Path(__file__).resolve().parents[4]  # _SOFTWARE
sys.path.insert(0, str(ROOT / "runit-esp" / "tools"))
import runit_defs as defs  # noqa: E402

ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")

KEY = defs.modules()  # module name (without MODULE_ID_) -> its number: router keys and PUSH streams
KIND_REQUEST, KIND_ANSWER = defs.sym("CMD_REQUEST"), defs.sym("CMD_ANSWER")
KIND_PUSH, KIND_CONTROL = defs.sym("CMD_PUSH"), defs.sym("CMD_CONTROL")
TYPE_FLAGS, TYPE_STATUS = defs.sym("CMD_TYPE_FLAGS"), defs.sym("CMD_TYPE_STATUS")
FLAG_URGENT, FLAG_NOREPLY = defs.sym("ROUTER_FLAG_URGENT"), defs.sym("ROUTER_FLAG_NOREPLY")
CTRL_HELLO, CTRL_PING = defs.sym("SYS_SESSION_HELLO"), defs.sym("SYS_SESSION_PING")
CTRL_NO_SESSION = defs.sym("SYS_SESSION_NO_SESSION")
CLIENT_ID = defs.sym("CMD_SRC_CLIENT_FIRST")
READ, WRITE = defs.sym("CMD_DIR_READ"), defs.sym("CMD_DIR_WRITE")
STREAM_LOGS, STREAM_ERRORS = KEY["LOG"], KEY["ERRORS"]
HDR = struct.Struct("<BBBH")
assert HDR.size == defs.sym("CMD_HEAD")
KEEPALIVE_S = 1.0

TAGS = defs.error_tags()
SEV_NAMES = defs.severity_names()

# ---- commands by name and the direction byte (ROUTER.MD) ----


def _sides(cmd: dict | None) -> tuple[bool, bool]:
    return (bool(cmd) and "read" in cmd, bool(cmd) and "write" in cmd)


def command(keys: bytes) -> dict | None:
    """The descriptor of the command `keys` names ([key][op...] without the direction byte; the device router's and a
    service with a contract_id (PROVIDER): [key][id u8][op u16], op = contract_id << 8 | the command's op)."""
    if keys[0] == KEY["SYS_DEVICE"]:
        return defs.device_command(struct.unpack_from("<H", keys, 2)[0]) if len(keys) >= 4 else None
    svc = defs.service_by_key(keys[0])
    if not svc or len(keys) < 2:
        return None
    if "contract_id" in svc:
        if len(keys) < 4:
            return None
        op16 = struct.unpack_from("<H", keys, 2)[0]
        if op16 >> 8 != int(svc["contract_id"]):
            return None
        return next((c for c in svc["commands"] if int(c["op"]) == op16 & 0xFF), None)
    return next((c for c in svc["commands"] if int(c["op"]) == keys[1]), None)


def frame(keys: bytes, dir: int | None = None) -> bytes:
    """`keys` as the router takes them: the direction byte after the key. Without `dir` it is the side the command
    has; a command with both sides needs `dir` (READ or WRITE). A command no descriptor names (a test of the router's
    errors) goes as a write."""
    if dir is None:
        r, w = _sides(command(keys))
        if r and w:
            raise ValueError(f"{keys.hex(' ')}: the command has a read and a write side, pass dir=READ or dir=WRITE")
        dir = READ if r else WRITE
    return keys[:1] + bytes([dir]) + keys[1:]


def by_name(service: str, cmd: str, id: int = 0xFF) -> bytes:
    """[key][op] of a module's command by its names (`by_name("SYS", "TASKS")`), from the descriptors; a service with
    a contract_id (PROVIDER) takes [key][id u8][op u16], `id` the one it addresses (0xFF: none, as LIST takes)."""
    svc = defs.service(service)
    op = defs.service_op(service, cmd)
    if "contract_id" in svc:
        return bytes([int(svc["router_key"]), id]) + struct.pack("<H", (int(svc["contract_id"]) << 8) | op)
    return bytes([int(svc["router_key"]), op])


def returns_of(keys: bytes, dir: int) -> dict | None:
    """The `returns` layout of the side `dir` of the command `keys` names."""
    c = command(keys)
    side = (c or {}).get("read" if dir == READ else "write") or {}
    return side.get("returns")


# ---- the line: COBS + CRC16 ----


def crc16(data: bytes) -> int:
    """CRC16-CCITT: poly 0x1021, init 0xFFFF, no reflection (sys_uart_codec.h)."""
    crc = 0xFFFF
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def cobs_encode(data: bytes) -> bytes:
    out, block = bytearray(), bytearray()
    for b in data:
        if b == 0:
            out += bytes([len(block) + 1]) + block
            block = bytearray()
        else:
            block.append(b)
            if len(block) == 254:
                out += b"\xff" + block
                block = bytearray()
    return bytes(out + bytes([len(block) + 1]) + block)


def cobs_decode(data: bytes) -> bytes | None:
    out, i = bytearray(), 0
    while i < len(data):
        code = data[i]
        if code == 0 or i + code > len(data):
            return None
        out += data[i + 1 : i + code]
        i += code
        if code != 0xFF and i < len(data):
            out.append(0)
    return bytes(out)


def encode_line(frame_bytes: bytes) -> bytes:
    crc = crc16(frame_bytes)
    return b"\x00" + cobs_encode(frame_bytes + bytes([crc & 0xFF, crc >> 8])) + b"\x00"


def decode_candidate(data: bytes) -> bytes | None:
    """One candidate (the bytes between two 0x00): the frame, or None when it is no frame."""
    raw = cobs_decode(data)
    if raw is None or len(raw) < HDR.size + 2:
        return None
    if crc16(raw[:-2]) != raw[-2] | (raw[-1] << 8):
        return None
    return raw[:-2]


# ---- error records (ERRORS.MD "Error record") ----


@dataclass
class Node:
    tag: int
    data: bytes

    @property
    def name(self) -> str:
        return TAGS[self.tag][0] if self.tag in TAGS else f"0x{self.tag:08x}"

    @property
    def sev(self) -> int:
        """The tag's severity (errors.json); NONE for an unknown tag."""
        return TAGS[self.tag][1] if self.tag in TAGS else 0

    def __str__(self) -> str:
        return f"{self.name} {SEV_NAMES[self.sev]} {self.data.hex(' ')}".rstrip()


@dataclass
class Record:
    """err_record_cmd(): the command (if any) and the error chain."""

    src: int
    time_ms: int = 0  # the board's clock when it reported (UTC; before 2020: since the start)
    sender: int = 0  # err_record_cmd_t.from: who sent the command (CMD_SRC_SELF: the board itself)
    seq: int = 0
    flags: int = 0
    request: bytes = b""
    request_cut: bool = False
    nodes: list[Node] = field(default_factory=list)
    chain_cut: bool = False

    @property
    def cause(self) -> Node | None:
        return self.nodes[-1] if self.nodes else None

    def names(self) -> list[str]:
        return [n.name for n in self.nodes]

    def __str__(self) -> str:
        head = (
            f"cmd from {self.sender:02x} seq {self.seq} flags {self.flags:02x} req {self.request.hex(' ')}"
            + (" ..." if self.request_cut else "")
            if self.src == defs.sym("ERR_RECORD_SRC_COMMAND")
            else "internal"
        )
        return head + "".join(f"\n    [{i}] {n}" for i, n in enumerate(self.nodes)) + (" (cut)" if self.chain_cut else "")


def decode_chain(b: bytes) -> tuple[list[Node], bool]:
    if not b:
        return [], False
    count, cut = b[0] & 0x7F, bool(b[0] & 0x80)
    nodes, pos = [], 1
    for _ in range(count):
        if pos + 5 > len(b):
            return nodes, True
        tag, ln = struct.unpack_from("<IB", b, pos)
        pos += 5
        nodes.append(Node(tag, b[pos : pos + ln]))
        pos += ln
    return nodes, cut


RECORD_CMD = struct.Struct("<BHBB")  # err_record_cmd_t: from, seq, flags, req_len


def decode_record(b: bytes) -> Record:
    src = b[0]
    stamp = defs.sym("ERR_RECORD_STAMP_BYTES")
    (time_ms,) = struct.unpack_from("<Q", b, 1)
    at = 1 + stamp
    if src != defs.sym("ERR_RECORD_SRC_COMMAND"):
        nodes, cut = decode_chain(b[at:])
        return Record(src=src, time_ms=time_ms, nodes=nodes, chain_cut=cut)
    sender, seq, flags, rl = RECORD_CMD.unpack_from(b, at)
    n = rl & ~defs.sym("ERR_RECORD_REQ_CUT") & 0xFF
    at += RECORD_CMD.size
    nodes, cut = decode_chain(b[at + n :])
    return Record(src, time_ms, sender, seq, flags, b[at : at + n], bool(rl & defs.sym("ERR_RECORD_REQ_CUT")), nodes, cut)


@dataclass
class Response:
    seq: int
    status: int
    data: bytes
    t: float
    returns: dict | None = None  # the descriptor's layout of the answer, when the request named a known command

    @property
    def ok(self) -> bool:
        return self.status == 0

    @property
    def record(self) -> Record | None:
        return decode_record(self.data) if not self.ok else None

    @property
    def value(self):
        """The answer decoded as its descriptor lays it out (a dict, a list of rows, a value; hex without a layout)."""
        return defs.decode(self.returns, self.data) if self.ok else None

    def __str__(self) -> str:
        return f"seq {self.seq} OK {self.data.hex(' ')}" if self.ok else f"seq {self.seq} ERROR {self.record}"


class Link:
    def __init__(self, url: str, baud: int = 921600, echo: bool = False, open_timeout: float = 3.0,
                 client_id: int = CLIENT_ID):
        # Both reset lines low before the port opens, so opening does not pulse EN / IO0 through the auto-reset circuit
        # (the board keeps running, with its outputs); close() releases them in the matching order.
        self.ser = serial.serial_for_url(url, baudrate=baud, timeout=0.05, do_not_open=True)
        try:
            self.ser.rts = False
            self.ser.dtr = False
        except (AttributeError, ValueError, OSError):
            pass  # a socket:// target (QEMU) has no modem lines
        self.ser.open()
        self.echo = echo
        self.logs: list[tuple[float, str]] = []  # the LOG stream's lines and the console's text
        self.console: list[tuple[float, str]] = []  # only the text on the line that is no frame
        self.streams: list[tuple[float, int, bytes]] = []  # (time, stream key, payload)
        self.responses: dict[int, Response] = {}
        self._returns: dict[int, dict | None] = {}
        self._seq = 0
        self._lock = threading.Lock()
        self._write_lock = threading.Lock()
        self._stop = False
        # The session: this client's id, the board's id, boot id and build (from its hello).
        self.my_id = client_id
        self.my_boot = int(time.time() * 1000) & 0xFFFFFFFF
        self.board_id: int | None = None
        self.boot_id: int | None = None
        self.build_id: int | None = None
        self.opened = threading.Event()
        self.opens = 0  # sessions opened so far: a restart of the board opens a new one
        self._asked = 0.0  # when this client last said hello (the board's answer needs none back)
        self._last_tx = 0.0
        self.silent = False  # True: no PING (a test of the board's dead-man)
        self._thread = threading.Thread(target=self._reader, daemon=True)
        self._thread.start()
        self._pinger = threading.Thread(target=self._keepalive, daemon=True)
        self._pinger.start()
        self.wait_open(open_timeout)

    def close(self) -> None:
        self._stop = True
        self._thread.join(1)
        self._pinger.join(1)
        try:
            self.ser.rts = False  # RTS first: (DTR, RTS) = (1, 0) only pulls IO0; DTR first would pull EN (a reset)
            self.ser.dtr = False
        except (AttributeError, ValueError, OSError):
            pass
        self.ser.close()

    def __enter__(self) -> "Link":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    # ---- the session --------------------------------------------------------

    def _write(self, data: bytes) -> None:
        with self._write_lock:
            try:
                self.ser.write(data)
            except (serial.SerialException, OSError):
                pass  # the port is coming back (a reset): the reader reopens it, the session opens again
            self._last_tx = time.time()

    def send_frame(self, kind: int, flags: int, key: int, seq: int, body: bytes, src: int | None = None) -> None:
        hdr = HDR.pack((kind << 6) | (flags & (TYPE_FLAGS | TYPE_STATUS)), self.my_id if src is None else src, key, seq)
        self._write(encode_line(hdr + body))

    def hello(self) -> None:
        self._asked = time.time()
        self.send_frame(KIND_CONTROL, 0, KEY["SESSION"], 0, bytes([CTRL_HELLO]) + struct.pack("<II", self.my_boot, 0))

    def wait_open(self, timeout: float) -> bool:
        """Waits for the session; says hello again every 0.5 s: a board still booting has not heard the first."""
        end = time.time() + timeout
        while time.time() < end:
            if not self.opened.is_set():
                self.hello()
            if self.opened.wait(0.5):
                return True
        return self.opened.is_set()

    def wait_reopen(self, opens_before: int, timeout: float = 10.0) -> bool:
        """After a restart of the board: waits until a new session opened."""
        end = time.time() + timeout
        while time.time() < end:
            if self.opens > opens_before and self.opened.is_set():
                return True
            time.sleep(0.05)
        return False

    def _keepalive(self) -> None:
        while not self._stop:
            time.sleep(0.05)
            if not self.silent and self.opened.is_set() and time.time() - self._last_tx >= KEEPALIVE_S:
                self.send_frame(KIND_CONTROL, 0, KEY["SESSION"], 0, bytes([CTRL_PING]))

    def _on_control(self, src: int, body: bytes) -> None:
        if not body:
            return
        if body[0] == CTRL_HELLO and len(body) >= 9:
            boot, build = struct.unpack_from("<II", body, 1)
            fresh = boot != self.boot_id or src != self.board_id
            self.board_id, self.boot_id, self.build_id = src, boot, build
            if fresh:
                self.opens += 1
                if time.time() - self._asked > 1.0:
                    self.hello()  # the board's own hello (its start): ours opens the session
            self.opened.set()
        elif body[0] == CTRL_NO_SESSION:
            self.opened.clear()
            self.hello()

    # ---- reader -------------------------------------------------------------

    def _reader(self) -> None:
        buf = bytearray()
        while not self._stop:
            try:
                chunk = self.ser.read(512)
            except (serial.SerialException, OSError):
                self._reopen_port()  # the native USB port re-enumerates on a reset: wait for it
                continue
            for b in chunk:
                if b != 0:
                    buf.append(b)
                    continue
                if buf:
                    self._candidate(bytes(buf))
                buf.clear()

    def _reopen_port(self) -> None:
        try:
            self.ser.close()
        except (serial.SerialException, OSError):
            pass
        while not self._stop:
            time.sleep(0.2)
            try:
                self.ser.rts = False
                self.ser.dtr = False
                self.ser.open()
                return
            except (serial.SerialException, OSError, AttributeError, ValueError):
                pass

    def _text(self, now: float, data: bytes, console: bool) -> None:
        for line in data.decode(errors="replace").replace("\r", "").split("\n"):
            clean = ANSI.sub("", line)
            if clean.strip():
                with self._lock:
                    self.logs.append((now, clean))
                    if console:
                        self.console.append((now, clean))
                if self.echo:
                    print("  |", clean)

    def _candidate(self, data: bytes) -> None:
        now = time.time()
        f = decode_candidate(data)
        if f is None:
            self._text(now, data, True)  # no frame: the ROM's text, a panic, the mirrored log
            return
        typ, src, key, seq = HDR.unpack_from(f)
        body = f[HDR.size :]
        kind = typ >> 6
        if kind == KIND_CONTROL:
            self._on_control(src, body)
        elif kind == KIND_ANSWER:
            with self._lock:
                self.responses[seq] = Response(seq, 1 if typ & TYPE_STATUS else 0, body, now, self._returns.pop(seq, None))
        elif kind == KIND_PUSH:
            with self._lock:
                self.streams.append((now, key, body))
            if key == STREAM_LOGS:
                self._text(now, body, False)

    # ---- requests -----------------------------------------------------------

    def next_seq(self) -> int:
        with self._lock:
            self._seq = (self._seq + 1) & 0xFFFF
            return self._seq

    def send_raw(self, seq: int, flags: int, body: bytes) -> None:
        """One request as it is: `body` from the key, [key][dir][op...][args] (a test of the router's own checks)."""
        with self._lock:
            if len(body) >= 2:
                self._returns[seq] = returns_of(body[:1] + body[2:], body[1])
        self.send_frame(KIND_REQUEST, flags, body[0], seq, body[1:])

    def request(self, keys: bytes, payload: bytes = b"", urgent: bool = False, timeout: float = 2.0,
                dir: int | None = None, raw: bool = False) -> Response | None:
        """`keys` without the direction byte (`frame` adds it; `dir` for a command with both sides). `raw`: `keys` go
        as they are (a test of the direction byte itself)."""
        seq = self.next_seq()
        with self._lock:
            self.responses.pop(seq, None)
        self.send_raw(seq, FLAG_URGENT if urgent else 0, (keys if raw else frame(keys, dir)) + payload)
        return self.wait_response(seq, timeout)

    def call(self, service: str, cmd: str, payload: bytes = b"", dir: int | None = None, id: int = 0xFF,
             **kw) -> Response | None:
        """A module's command by its names: `link.call("SYS", "TASKS").value` is the answer decoded. A command with
        both sides is read without a payload and written with one, unless `dir` says; `id`: see by_name."""
        keys = by_name(service, cmd, id)
        if dir is None and all(_sides(command(keys))):
            dir = WRITE if payload else READ
        return self.request(keys, payload, dir=dir, **kw)

    def wait_response(self, seq: int, timeout: float = 2.0) -> Response | None:
        end = time.time() + timeout
        while time.time() < end:
            with self._lock:
                if seq in self.responses:
                    return self.responses.pop(seq)
            time.sleep(0.01)
        return None

    # ---- logs / streams -----------------------------------------------------

    def mark(self) -> float:
        return time.time()

    def logs_since(self, t: float) -> list[str]:
        with self._lock:
            return [l for (ts, l) in self.logs if ts >= t]

    def console_since(self, t: float) -> list[str]:
        with self._lock:
            return [l for (ts, l) in self.console if ts >= t]

    def wait_log(self, needle: str, timeout: float, since: float = 0.0) -> bool:
        end = time.time() + timeout
        while time.time() < end:
            if any(needle in l for l in self.logs_since(since)):
                return True
            time.sleep(0.05)
        return False

    def stream_since(self, stream: int, t: float) -> list[bytes]:
        with self._lock:
            return [p for (ts, s, p) in self.streams if s == stream and ts >= t]

    def error_records_since(self, t: float) -> list[Record]:
        return [decode_record(p) for p in self.stream_since(STREAM_ERRORS, t)]


STREAM_NAMES = {v: k for k, v in KEY.items()}
CTRL_NAMES = {CTRL_HELLO: "HELLO", CTRL_PING: "PING", CTRL_NO_SESSION: "NO_SESSION"}


class LineSplitter:
    """Splits raw console bytes into text and frames, for the capture tools: `feed(bytes)` returns what it can say now."""

    KINDS = {KIND_REQUEST: "request", KIND_ANSWER: "answer", KIND_PUSH: "push", KIND_CONTROL: "control"}

    def __init__(self) -> None:
        self.buf = bytearray()

    def feed(self, data: bytes) -> str:
        out = []
        for b in data:
            if b != 0:
                self.buf.append(b)
                continue
            if self.buf:
                out.append(self._say(bytes(self.buf)))
            self.buf.clear()
        return "".join(out)

    def _say(self, data: bytes) -> str:
        f = decode_candidate(data)
        if f is None:
            return data.decode("utf-8", errors="replace")
        typ, src, key, seq = HDR.unpack_from(f)
        body = f[HDR.size :]
        kind = self.KINDS[typ >> 6]
        if kind == "push" and key == STREAM_LOGS:
            return body.decode("utf-8", errors="replace").rstrip("\n") + "\n"
        if kind == "push" and key == STREAM_ERRORS:
            return f"<error from {src:02x}: {decode_record(body)}>\n"
        name = STREAM_NAMES.get(key, f"{key:02x}")
        if kind == "control" and body:
            name += " " + CTRL_NAMES.get(body[0], f"{body[0]:02x}")
            body = body[1:]
        return f"<{kind} {src:02x} {name} seq {seq} {body[:24].hex(' ')}{' ...' if len(body) > 24 else ''}>\n"
