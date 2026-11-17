"""Runs inside Blender: a small socket server on one port.

Started by server.py as:  blender [file.blend] --python blender_side.py -- --port 9877 --autosave DIR
Protocol: one JSON object per line. Request {"code": "..."} -> reply {"ok", "output", "error"}.
The code runs on Blender's main thread; set a variable named `result` to return a value.
"""
import bpy, sys, os, io, json, socket, traceback, contextlib, time

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
PORT = int(argv[argv.index("--port") + 1]) if "--port" in argv else 9876
AUTOSAVE_DIR = argv[argv.index("--autosave") + 1] if "--autosave" in argv else None
AUTOSAVE_SEC = 120

srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", PORT))
srv.listen(4)
srv.setblocking(False)
clients = {}  # socket -> buffer
ns = {"bpy": bpy}


def run(code):
    out = io.StringIO()
    local = dict(ns)
    try:
        with contextlib.redirect_stdout(out):
            exec(compile(code, "<mcp>", "exec"), local)
        ns.update({k: v for k, v in local.items() if not k.startswith("__")})
        res = local.get("result")
        return {"ok": True, "output": out.getvalue(), "result": None if res is None else repr(res)}
    except Exception:
        return {"ok": False, "output": out.getvalue(), "error": traceback.format_exc()}


def handle(req):
    if req.get("cmd") == "info":
        return {"ok": True, "port": PORT, "file": bpy.data.filepath, "dirty": bpy.data.is_dirty,
                "objects": [o.name for o in bpy.data.objects][:200]}
    if req.get("cmd") == "save":
        return {"ok": True, "file": save(req.get("path"))}
    if req.get("cmd") == "quit":
        save()
        bpy.app.timers.register(lambda: bpy.ops.wm.quit_blender() and None, first_interval=0.2)
        return {"ok": True}
    return run(req.get("code", ""))


def save(path=None):
    if path:
        bpy.ops.wm.save_as_mainfile(filepath=path)
    elif bpy.data.filepath:
        bpy.ops.wm.save_mainfile()
    elif AUTOSAVE_DIR:
        os.makedirs(AUTOSAVE_DIR, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=os.path.join(AUTOSAVE_DIR, f"port-{PORT}.blend"))
    return bpy.data.filepath


def poll():
    try:
        while True:
            c, _ = srv.accept()
            c.setblocking(False)
            clients[c] = b""
    except BlockingIOError:
        pass
    for c in list(clients):
        try:
            data = c.recv(1 << 20)
            if not data:
                clients.pop(c)
                c.close()
                continue
            clients[c] += data
        except BlockingIOError:
            pass
        except OSError:
            clients.pop(c, None)
            continue
        while c in clients and b"\n" in clients[c]:
            line, clients[c] = clients[c].split(b"\n", 1)
            try:
                reply = handle(json.loads(line))
            except Exception:
                reply = {"ok": False, "error": traceback.format_exc()}
            c.setblocking(True)
            c.sendall((json.dumps(reply) + "\n").encode())
            c.setblocking(False)
    return 0.05


last_save = [time.time()]


def autosave():
    if bpy.data.is_dirty:
        try:
            save()
        except Exception:
            traceback.print_exc()
    return AUTOSAVE_SEC


print(f"[blender-mcp] listening on 127.0.0.1:{PORT}", flush=True)
if bpy.app.background:
    nxt = time.time() + AUTOSAVE_SEC
    while True:
        time.sleep(poll())
        if time.time() > nxt:
            autosave()
            nxt = time.time() + AUTOSAVE_SEC
else:
    bpy.app.timers.register(poll, persistent=True)
    bpy.app.timers.register(autosave, first_interval=AUTOSAVE_SEC, persistent=True)
