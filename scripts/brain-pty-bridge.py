#!/usr/bin/env python3
"""Zero-dependency POSIX PTY bridge for Brain Agent Studio.

Protocol (newline-delimited JSON):
  stdin  -> {"op":"input","data":"..."} | {"op":"resize","cols":100,"rows":30} | {"op":"signal","sig":"SIGINT"}
  stdout <- {"op":"ready","pid":12345} | {"op":"data","b64":"..."} | {"op":"exit","code":0}
"""
import base64
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios
import time


MAX_STDIN_BYTES = 256 * 1024
ALLOWED_SIGNALS = {"SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT", "SIGKILL"}


def set_winsize(fd: int, rows: int, cols: int) -> None:
    rows = max(4, min(200, int(rows)))
    cols = max(20, min(400, int(cols)))
    winsize = struct.pack("HHHH", rows, cols, 0, 0)
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)
    except OSError:
        pass


def emit(payload: dict) -> bool:
    try:
        sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
        sys.stdout.flush()
        return True
    except BrokenPipeError:
        return False


def main() -> int:
    if len(sys.argv) < 4:
        sys.stderr.write("Usage: brain-pty-bridge.py <cols> <rows> <cmd> [args...]\n")
        return 2

    cols = int(sys.argv[1])
    rows = int(sys.argv[2])
    cmd = sys.argv[3:]

    pid, master_fd = pty.fork()
    if pid == 0:
        os.environ.setdefault("TERM", "xterm-256color")
        os.environ.setdefault("COLORTERM", "truecolor")
        try:
            os.execvp(cmd[0], cmd)
        except Exception as exc:
            sys.stderr.write(f"exec failed: {exc}\n")
            os._exit(127)

    set_winsize(master_fd, rows, cols)
    stdin_fd = sys.stdin.fileno()
    stdin_buf = b""
    stdin_open = True
    stopping = False
    reaped = False
    exit_code = 0

    def send(payload: dict) -> bool:
        nonlocal stopping
        if not emit(payload):
            stopping = True
            return False
        return True

    def signal_group(sig_num: int) -> None:
        try:
            os.killpg(pid, sig_num)
            return
        except OSError:
            pass
        try:
            os.kill(pid, sig_num)
        except OSError:
            pass

    def reap(timeout_seconds: float) -> tuple[bool, int]:
        deadline = time.monotonic() + timeout_seconds
        while True:
            try:
                waited_pid, status = os.waitpid(pid, os.WNOHANG)
            except ChildProcessError:
                return True, 0
            if waited_pid == pid:
                if os.WIFEXITED(status):
                    return True, os.WEXITSTATUS(status)
                if os.WIFSIGNALED(status):
                    return True, 128 + os.WTERMSIG(status)
                return True, 1
            if time.monotonic() >= deadline:
                return False, 0
            time.sleep(0.025)

    def handle_term(_signum: int, _frame: object) -> None:
        nonlocal stopping
        stopping = True

    send({"op": "ready", "pid": pid})
    signal.signal(signal.SIGTERM, handle_term)
    signal.signal(signal.SIGINT, handle_term)

    try:
        while not stopping:
            read_fds = [master_fd]
            if stdin_open:
                read_fds.append(stdin_fd)
            try:
                ready, _, _ = select.select(read_fds, [], [], 0.2)
            except (InterruptedError, OSError):
                ready = []

            if master_fd in ready:
                try:
                    chunk = os.read(master_fd, 8192)
                except OSError:
                    chunk = b""
                if not chunk:
                    break
                send({"op": "data", "b64": base64.b64encode(chunk).decode("ascii")})

            if stdin_open and stdin_fd in ready:
                try:
                    raw = os.read(stdin_fd, 4096)
                except OSError:
                    raw = b""
                if not raw:
                    stdin_open = False
                    stopping = True
                else:
                    stdin_buf += raw
                    if len(stdin_buf) > MAX_STDIN_BYTES:
                        stdin_buf = stdin_buf[-MAX_STDIN_BYTES:]
                    while b"\n" in stdin_buf:
                        line, stdin_buf = stdin_buf.split(b"\n", 1)
                        text = line.decode("utf-8", errors="replace").strip()
                        if not text:
                            continue
                        try:
                            msg = json.loads(text)
                        except json.JSONDecodeError:
                            continue
                        op = msg.get("op")
                        if op == "input":
                            data = msg.get("data", "")
                            if isinstance(data, str) and data:
                                view = memoryview(data.encode("utf-8"))
                                while view:
                                    try:
                                        written = os.write(master_fd, view)
                                    except OSError:
                                        break
                                    if written <= 0:
                                        break
                                    view = view[written:]
                        elif op == "resize":
                            set_winsize(master_fd, msg.get("rows", rows), msg.get("cols", cols))
                            try:
                                os.kill(pid, signal.SIGWINCH)
                            except OSError:
                                pass
                        elif op == "signal":
                            sig_name = str(msg.get("sig", "SIGINT"))
                            if sig_name in ALLOWED_SIGNALS:
                                signal_group(getattr(signal, sig_name))

            try:
                waited_pid, status = os.waitpid(pid, os.WNOHANG)
            except ChildProcessError:
                waited_pid, status = pid, 0
            if waited_pid == pid:
                reaped = True
                if os.WIFEXITED(status):
                    exit_code = os.WEXITSTATUS(status)
                elif os.WIFSIGNALED(status):
                    exit_code = 128 + os.WTERMSIG(status)
                while True:
                    r, _, _ = select.select([master_fd], [], [], 0.02)
                    if master_fd not in r:
                        break
                    try:
                        tail = os.read(master_fd, 8192)
                    except OSError:
                        break
                    if not tail or not send({"op": "data", "b64": base64.b64encode(tail).decode("ascii")}):
                        break
                break
    finally:
        if not reaped:
            signal_group(signal.SIGHUP)
            signal_group(signal.SIGTERM)
            reaped, exit_code = reap(1.5)
            if not reaped:
                signal_group(signal.SIGKILL)
                _, exit_code = reap(0.25)
        try:
            os.close(master_fd)
        except OSError:
            pass

    send({"op": "exit", "code": exit_code})
    return 0


if __name__ == "__main__":
    sys.exit(main())
