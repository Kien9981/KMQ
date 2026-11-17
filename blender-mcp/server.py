#!/usr/bin/env python3
"""MCP server 'blender': each chat gets its own Blender on its own port.

- One process of this server = one chat. It holds at most one Blender at a time.
- Blenders outlive chats. A Blender whose holder chat is gone is "free" and can be reused.
- Registry: ~/.paseo/kmq/blender/instances/<port>.json
Stdlib only; speaks MCP (JSON-RPC 2.0, newline-delimited) over stdio.
"""
import json, os, sys, socket, subprocess, time, signal, glob

HERE = os.path.dirname(os.path.abspath(__file__))
BLENDER = os.environ.get("BLENDER_BIN", os.path.expanduser("~/Apps/blender-5.2.4-linux-x64/blender"))
HOME = os.path.expanduser("~/.paseo/kmq/blender")
REG = os.path.join(HOME, "instances")
AUTOSAVE = os.path.join(HOME, "autosave")
BASE_PORT = int(os.environ.get("BLENDER_BASE_PORT", "9876"))
MAX_INSTANCES = int(os.environ.get("BLENDER_MAX", "5"))
ME = os.getpid()
CHAT = os.environ.get("PASEO_AGENT_ID") or f"pid {os.getppid()}"
os.makedirs(REG, exist_ok=True)

current = None  # port this chat holds


# ---------- registry ----------
def alive(pid):
    try:
        os.kill(int(pid), 0)
        return True
    except (OSError, TypeError, ValueError):
        return False


def reg_path(port):
    return os.path.join(REG, f"{port}.json")


def read(port):
    try:
        with open(reg_path(port)) as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def write(port, data):
    tmp = reg_path(port) + f".{ME}"
    with open(tmp, "w") as f:
        json.dump(data, f)
    os.replace(tmp, reg_path(port))


def instances():
    """Live Blenders; drops records of Blenders that have died."""
    out = []
    for p in glob.glob(os.path.join(REG, "*.json")):
        try:
            port = int(os.path.basename(p)[:-5])
        except ValueError:
            continue
        r = read(port)
        if not r or not alive(r.get("blender_pid")):
            try: os.remove(p)
            except OSError: pass
            continue
        r["busy"] = bool(r.get("holder_pid")) and alive(r["holder_pid"]) and r["holder_pid"] != ME
        out.append(r)
    return sorted(out, key=lambda r: r["port"])


def port_open(port):
    with socket.socket() as s:
        s.settimeout(0.3)
        return s.connect_ex(("127.0.0.1", port)) == 0


# ---------- talking to one Blender ----------
def call(port, req, timeout=600):
    with socket.create_connection(("127.0.0.1", port), timeout=timeout) as s:
        s.sendall((json.dumps(req) + "\n").encode())
        buf = b""
        while b"\n" not in buf:
            chunk = s.recv(1 << 20)
            if not chunk:
                break
            buf += chunk
    return json.loads(buf.split(b"\n", 1)[0])


def take(port, force=False):
    global current
    r = read(port)
    if not r or not alive(r.get("blender_pid")):
        raise RuntimeError(f"Không có Blender nào đang chạy ở cổng {port}.")
    if r.get("holder_pid") and r["holder_pid"] != ME and alive(r["holder_pid"]) and not force:
        raise RuntimeError(f"Blender cổng {port} đang bận (chat {r.get('holder_chat')}). "
                           "Hỏi người dùng; chỉ dùng force=true khi họ xác nhận chat kia đã xong.")
    release()
    r.update(holder_pid=ME, holder_chat=CHAT, since=time.time())
    write(port, r)
    current = port
    return r


def release():
    global current
    if current is None:
        return
    r = read(current)
    if r and r.get("holder_pid") == ME:
        r.update(holder_pid=None, holder_chat=None)
        write(current, r)
    current = None


def new_blender(blend_file=None, headless=False):
    global current
    live = instances()
    if len(live) >= MAX_INSTANCES:
        raise RuntimeError(f"Đã có {len(live)} Blender đang mở (tối đa {MAX_INSTANCES}). "
                           "Đóng bớt bằng blender_close hoặc dùng lại cổng đang rảnh.")
    used = {r["port"] for r in live}
    port = next(p for p in range(BASE_PORT, BASE_PORT + 200) if p not in used and not port_open(p))
    args = [BLENDER]
    if headless:
        args.append("--background")
    if blend_file:
        args.append(os.path.abspath(os.path.expanduser(blend_file)))
    args += ["--python", os.path.join(HERE, "blender_side.py"), "--", "--port", str(port), "--autosave", AUTOSAVE]
    log = open(os.path.join(HOME, f"blender-{port}.log"), "w")
    proc = subprocess.Popen(args, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                            start_new_session=True)  # survives this chat ending
    release()
    write(port, {"port": port, "blender_pid": proc.pid, "holder_pid": ME, "holder_chat": CHAT,
                 "started": time.time(), "headless": headless})
    current = port
    deadline = time.time() + 90
    while time.time() < deadline:
        if proc.poll() is not None:
            os.remove(reg_path(port)); current = None
            raise RuntimeError(f"Blender thoát ngay khi mở, xem log {log.name}")
        if port_open(port):
            return port
        time.sleep(0.5)
    raise RuntimeError(f"Blender cổng {port} không phản hồi sau 90 giây, xem log {log.name}")


def ensure():
    """Port for this chat: what it holds, else a free Blender, else a new one."""
    if current is not None and read(current):
        return current, "đang dùng"
    for r in instances():
        if not r["busy"]:
            take(r["port"])
            return r["port"], "dùng lại Blender đang rảnh"
    return new_blender(), "mở Blender mới"


# ---------- tools ----------
def tag(port, how=None):
    return f"[Blender cổng {port}{' · ' + how if how else ''}]"


def t_list(_):
    rows = []
    for r in instances():
        info = {}
        try: info = call(r["port"], {"cmd": "info"}, timeout=5)
        except Exception: pass
        who = "chat này" if r.get("holder_pid") == ME else (f"bận: {r.get('holder_chat')}" if r["busy"] else "rảnh")
        rows.append(f"- cổng {r['port']}: {who}; file: {info.get('file') or '(chưa lưu)'}; "
                    f"{len(info.get('objects', []))} object")
    return "\n".join(rows) or "Chưa có Blender nào đang mở."


def t_new(a):
    port = new_blender(a.get("blend_file"), a.get("headless", False))
    return f"{tag(port, 'mở Blender mới')} Đã mở Blender mới ở cổng {port}."


def t_attach(a):
    r = take(int(a["port"]), a.get("force", False))
    return f"{tag(r['port'], 'đã kết nối')} Chat này đang dùng Blender cổng {r['port']}."


def t_exec(a):
    port, how = ensure()
    res = call(port, {"code": a["code"]})
    parts = [tag(port, how if how != "đang dùng" else None)]
    if res.get("output"): parts.append(res["output"].rstrip())
    if res.get("result") is not None: parts.append(f"result = {res['result']}")
    if not res.get("ok"): parts.append("LỖI:\n" + res.get("error", ""))
    return "\n".join(parts), not res.get("ok")


def t_info(_):
    port, how = ensure()
    res = call(port, {"cmd": "info"}, timeout=10)
    return f"{tag(port, how if how != 'đang dùng' else None)} file: {res.get('file') or '(chưa lưu)'}; " \
           f"chưa lưu thay đổi: {res.get('dirty')}; object: {', '.join(res.get('objects', [])) or '(trống)'}"


def t_save(a):
    port, _ = ensure()
    res = call(port, {"cmd": "save", "path": a.get("path")}, timeout=120)
    return f"{tag(port)} Đã lưu: {res.get('file')}"


def t_release(_):
    p = current
    release()
    return f"{tag(p)} Đã nhả Blender cổng {p}; nó vẫn mở và chat khác có thể dùng tiếp." if p else "Chat này không giữ Blender nào."


def t_close(a):
    port = int(a.get("port") or current or 0)
    r = read(port)
    if not r:
        return f"Không có Blender ở cổng {port}."
    if r.get("holder_pid") not in (None, ME) and alive(r["holder_pid"]) and not a.get("force"):
        raise RuntimeError(f"Blender cổng {port} đang bận (chat {r.get('holder_chat')}); cần force=true.")
    saved = None
    try: saved = call(port, {"cmd": "save"}, timeout=120).get("file")
    except Exception: pass
    try: os.killpg(r["blender_pid"], signal.SIGTERM)
    except OSError: pass
    try: os.remove(reg_path(port))
    except OSError: pass
    if current == port: globals()["current"] = None
    return f"{tag(port, 'đã đóng')} Đã lưu ({saved or 'không có gì để lưu'}) và đóng Blender cổng {port}."


S = lambda props, req=(): {"type": "object", "properties": props, "required": list(req)}
TOOLS = {
    "blender_list": (t_list, "Liệt kê các Blender đang mở: cổng, rảnh/bận, file, số object.", S({})),
    "blender_new": (t_new, "Mở một Blender MỚI ở cổng mới cho chat này, không dùng lại Blender cũ. "
                    "Dùng khi người dùng bảo tạo cổng/Blender mới.",
                    S({"blend_file": {"type": "string", "description": "File .blend cần mở (tuỳ chọn)"},
                       "headless": {"type": "boolean", "description": "Chạy không giao diện"}})),
    "blender_attach": (t_attach, "Kết nối chat này vào Blender đang mở ở một cổng cụ thể (vd người dùng bảo làm tiếp ở cổng 9876).",
                       S({"port": {"type": "integer"}, "force": {"type": "boolean",
                          "description": "Giành Blender đang bận; chỉ khi người dùng xác nhận"}}, ["port"])),
    "blender_exec": (t_exec, "Chạy code Python (bpy) trong Blender của chat này. Gán biến `result` để trả giá trị; print() cũng được trả về. "
                     "Nếu chat chưa có Blender: dùng lại Blender đang rảnh, không có thì mở mới.",
                     S({"code": {"type": "string"}}, ["code"])),
    "blender_scene_info": (t_info, "Xem file và danh sách object trong Blender của chat này.", S({})),
    "blender_save": (t_save, "Lưu file .blend (tuỳ chọn đường dẫn mới).", S({"path": {"type": "string"}})),
    "blender_release": (t_release, "Nhả Blender đang dùng (vẫn để mở) cho chat khác dùng tiếp.", S({})),
    "blender_close": (t_close, "Lưu rồi đóng hẳn một Blender (mặc định: cái chat này đang dùng).",
                      S({"port": {"type": "integer"}, "force": {"type": "boolean"}})),
}

INSTRUCTIONS = (
    "Mỗi chat có Blender riêng trên một cổng riêng. Mọi kết quả tool bắt đầu bằng [Blender cổng N]. "
    "LUÔN báo cho người dùng biết cổng đang dùng (vd 'Đang làm ở Blender cổng 9877'), cả khi bắt đầu và khi xong việc. "
    "Người dùng bảo tạo cổng/Blender mới -> gọi blender_new ngay, không kiểm tra cổng cũ. "
    "Người dùng nêu một cổng cụ thể -> gọi blender_attach với cổng đó. "
    "Không nói gì -> cứ gọi blender_exec, nó tự dùng lại Blender rảnh hoặc mở mới."
)


def reply(id_, result=None, error=None):
    msg = {"jsonrpc": "2.0", "id": id_}
    if error: msg["error"] = error
    else: msg["result"] = result
    sys.stdout.write(json.dumps(msg, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main():
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            m = json.loads(line)
        except ValueError:
            continue
        method, id_ = m.get("method"), m.get("id")
        if id_ is None:
            continue  # notification
        if method == "initialize":
            reply(id_, {"protocolVersion": m.get("params", {}).get("protocolVersion", "2024-11-05"),
                        "capabilities": {"tools": {}},
                        "serverInfo": {"name": "blender-ports", "version": "1.0.0"},
                        "instructions": INSTRUCTIONS})
        elif method == "tools/list":
            reply(id_, {"tools": [{"name": n, "description": d, "inputSchema": s} for n, (_, d, s) in TOOLS.items()]})
        elif method == "tools/call":
            p = m.get("params", {})
            fn = TOOLS.get(p.get("name"), (None,))[0]
            if not fn:
                reply(id_, error={"code": -32602, "message": "unknown tool"}); continue
            try:
                out = fn(p.get("arguments") or {})
                text, is_err = out if isinstance(out, tuple) else (out, False)
            except Exception as e:
                text, is_err = f"{tag(current) if current else '[Blender]'} {e}", True
            reply(id_, {"content": [{"type": "text", "text": text}], "isError": is_err})
        elif method == "ping":
            reply(id_, {})
        else:
            reply(id_, error={"code": -32601, "message": "method not found"})


if __name__ == "__main__":
    try:
        main()
    finally:
        release()  # chat ended: Blender stays open, now free
