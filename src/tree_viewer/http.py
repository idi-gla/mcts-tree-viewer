"""
Static HTTP server for the browser viewer.

Serves the files in tree_viewer/static plus a generated /config.js telling the viewer
where the websocket server is.
"""

from __future__ import annotations

import functools
import json
import logging
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from typing_extensions import override

logger = logging.getLogger(__name__)

STATIC_DIR = Path(__file__).resolve().parent / "static"


def _make_handler(config_js: bytes) -> type[SimpleHTTPRequestHandler]:
    class ViewerRequestHandler(SimpleHTTPRequestHandler):
        @override
        def end_headers(self) -> None:
            # TODO/NOTE: for now with the viewer likely to be changing a lot, tell the browser not to cache
            # its files to make testing updates a bit simpler
            self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
            super().end_headers()

        @override
        def do_GET(self) -> None:
            # if the client requested /config.js specifically, return the content created
            # below in make_http_server. this tells the viewer where to connect to the 
            # websocket server
            if self.path.split("?")[0] == "/config.js":
                self.send_response(200)
                self.send_header("Content-Type", "text/javascript; charset=utf-8")
                self.send_header("Content-Length", str(len(config_js)))
                self.end_headers()
                _ = self.wfile.write(config_js)
                return
            super().do_GET()

        @override
        def log_message(self, format: str, *args: object) -> None:
            logger.debug("http: " + format, *args)

    # .mjs/.js must be served as JavaScript for ES modules to load
    ViewerRequestHandler.extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
    }
    return ViewerRequestHandler


def make_http_server(
    host: str, port: int, ws_host: str, ws_port: int, directory: Path = STATIC_DIR
) -> ThreadingHTTPServer:
    directory = directory.resolve()
    if not (directory / "index.html").is_file():
        raise FileNotFoundError(f"no index.html in viewer directory {directory}")

    # create a small Javascript statement string containing the Python-defined
    # websocket hostname and port number that the Javascript viewer should connect
    # to. this is then served under /config.js (see do_GET above) and read by the 
    # browser-side code in static/main.js. The idea was to avoid having these values
    # defined in two different places. 
    config_js = (
        "window.VIEWER_CONFIG = "
        + json.dumps({"wsUrl": f"ws://{ws_host}:{ws_port}"})
        + ";\n"
    ).encode()
    handler = functools.partial(_make_handler(config_js), directory=str(directory))
    return ThreadingHTTPServer((host, port), handler)


def serve_viewer(
    host: str, port: int, ws_host: str, ws_port: int, directory: Path = STATIC_DIR
) -> None:
    """Serve the viewer until interrupted."""
    with make_http_server(host, port, ws_host, ws_port, directory) as httpd:
        logger.info(f"viewer running at http://{host}:{port}")
        httpd.serve_forever()


def serve_viewer_in_background(
    host: str, port: int, ws_host: str, ws_port: int, directory: Path = STATIC_DIR
) -> ThreadingHTTPServer:
    """
    Serves the viewer from a daemon thread. 

    Call .shutdown() on the returned object to stop it.
    """
    httpd = make_http_server(host, port, ws_host, ws_port, directory)
    thread = threading.Thread(
        target=httpd.serve_forever, daemon=True, name="tree-viewer-http"
    )
    thread.start()
    logger.info(f"viewer running at http://{host}:{port}")
    return httpd
