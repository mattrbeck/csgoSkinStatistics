#!/usr/bin/env python3
"""Static server for the renderer bench, plus one write endpoint for its own results.

    python tools/devserver.py [port] [out-dir] [icons-dir]

Serves docs/prototypes/ so the bench can reach ../pack/. `POST /_save/<name>` writes the
request body to <out-dir>/<name> - that is how fitted cameras and comparison sheets get
out of the browser and onto disk. It binds to localhost and the name is flattened to a
basename, so it can only ever write inside out-dir.

`GET /_icons/<name>.png` reads one picture from icons-dir, when one is given: the game's
own generated icons (light, medium and heavy wear for every finish), which live outside the
repository. The name is flattened the same way.
"""
import http.server, os, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 5391
OUT = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(ROOT, 'render', 'out')
ICONS = os.path.abspath(sys.argv[3]) if len(sys.argv) > 3 else None


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def do_GET(self):
        if not self.path.startswith('/_icons/'):
            return super().do_GET()
        name = os.path.basename(self.path[len('/_icons/'):].split('?')[0])
        f = os.path.join(ICONS, name) if ICONS and name.endswith('.png') and not name.startswith('.') else None
        if not f or not os.path.isfile(f):
            self.send_error(404)
            return
        with open(f, 'rb') as fh:
            body = fh.read()
        self.send_response(200)
        self.send_header('Content-Type', 'image/png')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if not self.path.startswith('/_save/'):
            self.send_error(404)
            return
        name = os.path.basename(self.path[len('/_save/'):])
        if not name or name.startswith('.'):
            self.send_error(400)
            return
        os.makedirs(OUT, exist_ok=True)
        body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        with open(os.path.join(OUT, name), 'wb') as f:
            f.write(body)
        self.send_response(204)
        self.end_headers()

    def log_message(self, *a):
        pass


if __name__ == '__main__':
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
