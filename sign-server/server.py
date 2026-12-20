"""
Lucid ISL server: serves the webcam test page and predicts Indian Sign
Language signs from MediaPipe Holistic keypoints sent by the browser.

  GET  /                 live sign captions (share screen, select the signer)
  GET  /test             webcam test page (record one sign)
  GET  /signs?lang=isl   signs a model knows (isl: 263 Indian, asl: 2000 American)
  POST /predict          {"frames": [[[x,y]*75], ...], "t": [ms, ...], "top": 5, "lang": "isl"|"asl"}
                         -> {"top": [[sign, prob], ...], "frames_used": n}
  GET  /video/<name>     (optional) serves a local test video from --videos

Run:
  OPENHANDS_DIR=./OpenHands ./venv/bin/python server.py --ckpt ckpt [--port 8770] [--videos DIR]
"""
import argparse
import json
import mimetypes
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

import numpy as np

from isl_model import SignModel

HERE = os.path.dirname(os.path.abspath(__file__))
TARGET_FPS = 25.0  # INCLUDE videos were recorded at ~25 fps

# INCLUDE folder names lost their spaces ("Thankyou"); show readable labels
PRETTY = {
    "Goodafternoon": "Good afternoon", "Goodevening": "Good evening", "GoodMorning": "Good morning",
    "Goodnight": "Good night", "Howareyou": "How are you", "Thankyou": "Thank you",
    "biglarge": "Big / large", "smalllittle": "Small / little", "StoreorShop": "Store / shop",
    "StreetorRoad": "Street / road", "TrainStation": "Train station", "trainticket": "Train ticket",
    "Ex.Monsoon": "Monsoon", "Race(ethnicity)": "Race (ethnicity)", "Second(Number)": "Second (number)",
    "you(plural)": "You (plural)",
}


def pretty(g):
    g = PRETTY.get(g, g)
    return g[:1].upper() + g[1:]


def resample(frames, t_ms):
    """Resample to a steady 25 fps so a slow webcam doesn't look like slow signing."""
    frames = np.asarray(frames, dtype=np.float32)
    if t_ms is None or len(t_ms) != len(frames) or len(frames) < 2:
        return frames
    t = (np.asarray(t_ms, dtype=np.float64) - t_ms[0]) / 1000.0
    if t[-1] <= 0:
        return frames
    n = max(2, int(round(t[-1] * TARGET_FPS)) + 1)
    grid = np.linspace(0, t[-1], n)
    idx = np.clip(np.searchsorted(t, grid), 1, len(t) - 1)
    lo, hi = idx - 1, idx
    w = ((grid - t[lo]) / np.maximum(t[hi] - t[lo], 1e-6))[:, None, None]
    a, b = frames[lo], frames[hi]
    out = a * (1 - w) + b * w
    # a missing hand is all zeros: don't interpolate between "missing" and "present"
    missing = (a == 0).all(-1, keepdims=True) | (b == 0).all(-1, keepdims=True)
    nearest = np.where(w < 0.5, a, b)
    return np.where(missing, nearest, out)


class Handler(BaseHTTPRequestHandler):
    models: dict = {}  # "isl" / "asl" -> SignModel
    videos_dir: str = None

    def log_message(self, fmt, *args):  # quieter console
        if "/predict" not in (args[0] if args else ""):
            super().log_message(fmt, *args)

    def end_headers(self):
        # Let the Lucid extension (and local test pages) call this server. Websites can't.
        origin = self.headers.get("Origin", "")
        if origin.startswith(("chrome-extension://", "http://localhost:", "http://127.0.0.1:")):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Vary", "Origin")
        super().end_headers()

    def do_OPTIONS(self):  # CORS preflight for POST /predict
        self.send_response(204)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()

    def _send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _send_file_ranged(self, full):
        """Serve a file with HTTP Range support (browsers need it to seek in videos)."""
        size = os.path.getsize(full)
        start, end = 0, size - 1
        rng = self.headers.get("Range")
        if rng and rng.startswith("bytes="):
            a, _, b = rng[6:].split(",")[0].partition("-")
            if a:
                start, end = int(a), int(b) if b else size - 1
            else:  # suffix range: last N bytes
                start = max(0, size - int(b))
            end = min(end, size - 1)
        with open(full, "rb") as f:
            f.seek(start)
            data = f.read(end - start + 1)
        self.send_response(206 if rng else 200)
        self.send_header("Content-Type", mimetypes.guess_type(full)[0] or "video/mp4")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(len(data)))
        if rng:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        pages = {"/": "live.html", "/live": "live.html", "/test": "webcam.html", "/webcam.html": "webcam.html"}
        if path in pages:
            with open(os.path.join(HERE, "static", pages[path]), "rb") as f:
                return self._send(200, f.read(), "text/html; charset=utf-8")
        if path == "/signs":
            lang = (parse_qs(urlparse(self.path).query).get("lang") or ["isl"])[0]
            if lang not in self.models:
                return self._send(404, {"error": f"language {lang!r} not loaded", "languages": list(self.models)})
            return self._send(200, {"lang": lang, "languages": list(self.models),
                                    "signs": sorted({pretty(g) for g in self.models[lang].glosses}, key=str.lower)})
        if path.startswith("/video/") and self.videos_dir:
            name = os.path.basename(path[len("/video/"):])
            full = os.path.join(self.videos_dir, name)
            if os.path.isfile(full):
                return self._send_file_ranged(full)
        return self._send(404, {"error": "not found"})

    def do_POST(self):
        if urlparse(self.path).path != "/predict":
            return self._send(404, {"error": "not found"})
        try:
            n = int(self.headers.get("Content-Length", 0))
            if n > 20_000_000:
                return self._send(413, {"error": "too large"})
            req = json.loads(self.rfile.read(n))
            frames = np.asarray(req["frames"], dtype=np.float32)
            if frames.ndim != 3 or frames.shape[1:] != (75, 2) or len(frames) < 8:
                return self._send(400, {"error": f"expected (T>=8, 75, 2), got {list(frames.shape)}"})
            frames = resample(frames, req.get("t"))
            t0 = time.time()
            lang = req.get("lang", "isl")
            if lang not in self.models:
                return self._send(400, {"error": f"language {lang!r} not loaded"})
            top = [(pretty(g), p) for g, p in self.models[lang].predict(frames, int(req.get("top", 5)))]
            return self._send(200, {"top": top, "frames_used": len(frames), "ms": round((time.time() - t0) * 1000)})
        except Exception as e:  # report errors to the page instead of crashing
            return self._send(500, {"error": str(e)})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", default="ckpt", help="folder with include_slgcn/, include_metadata/ (ISL) and wlasl_slgcn/, wlasl_metadata/ (ASL)")
    ap.add_argument("--port", type=int, default=8770)
    ap.add_argument("--videos", default=None, help="optional folder of test videos served at /video/<name>")
    args = ap.parse_args()
    sources = {
        "isl": ("include_slgcn/include/sl_gcn", "include_metadata/Train_Test_Split/train_include.csv"),
        "asl": ("wlasl_slgcn/wlasl/sl_gcn", "wlasl_metadata/splits/asl2000.json"),
    }
    for lang, (model_dir, meta) in sources.items():
        model_dir, meta = os.path.join(args.ckpt, model_dir), os.path.join(args.ckpt, meta)
        if os.path.isdir(model_dir) and os.path.isfile(meta):
            Handler.models[lang] = SignModel(model_dir, meta)
            print(f"{lang.upper()} model ready ({len(Handler.models[lang].glosses)} signs)", flush=True)
    if not Handler.models:
        raise SystemExit(f"No models found in {args.ckpt}. See README for the download steps.")
    Handler.videos_dir = args.videos
    print(f"Open http://localhost:{args.port}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
