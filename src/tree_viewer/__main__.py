"""
Command line entry point:

    python -m tree_viewer serve              # serve the browser viewer over HTTP
    python -m tree_viewer demo [--finished]  # run a demo with generated data (also serves the viewer)
"""

from __future__ import annotations

import argparse
import contextlib
import logging
import webbrowser

from . import demo as demo_mod
from .http import serve_viewer, serve_viewer_in_background
from .server import ViewerServer

DEFAULT_HOST = "localhost"
DEFAULT_WS_PORT = 8765
DEFAULT_HTTP_PORT = 8766

logger = logging.getLogger(__name__)


def _add_address_args(parser: argparse.ArgumentParser) -> None:
    # pyrefly: ignore[unused-call-result]
    parser.add_argument("--host", default=DEFAULT_HOST, help="host for the HTTP server")
    # pyrefly: ignore[unused-call-result]
    parser.add_argument("--port", type=int, default=DEFAULT_HTTP_PORT, help="HTTP port")
    # pyrefly: ignore[unused-call-result]
    parser.add_argument("--ws-host", default=DEFAULT_HOST, help="websocket server host")
    # pyrefly: ignore[unused-call-result]
    parser.add_argument(
        "--ws-port", type=int, default=DEFAULT_WS_PORT, help="websocket port"
    )
    # pyrefly: ignore[unused-call-result]
    parser.add_argument(
        "--browser", action="store_true", help="open the viewer in a browser"
    )


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="tree_viewer")
    # pyrefly: ignore[unused-call-result]
    parser.add_argument("-v", "--verbose", action="store_true", help="debug logging")
    sub = parser.add_subparsers(dest="command", required=True)

    serve = sub.add_parser("serve", help="serve the browser viewer")
    _add_address_args(serve)

    demo = sub.add_parser("demo", help="run with a synthetic tree source")
    _add_address_args(demo)
    # pyrefly: ignore[unused-call-result]
    demo.add_argument("--finished", action="store_true", help="show finished trees only")
    # pyrefly: ignore[unused-call-result]
    demo.add_argument("--steps", type=int, default=3)
    # pyrefly: ignore[unused-call-result]
    demo.add_argument("--sims", type=int, default=100)
    # pyrefly: ignore[unused-call-result]
    demo.add_argument(
        "--delay", type=float, default=0.0, help="seconds to sleep per simulation"
    )
    # pyrefly: ignore[unused-call-result]
    demo.add_argument("--seed", type=int, default=0)
    # pyrefly: ignore[unused-call-result]
    demo.add_argument(
        "--no-http", action="store_true", help="don't serve the viewer as well"
    )

    args = parser.parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    url = f"http://{args.host}:{args.port}"

    if args.command == "serve":

        if args.browser:
            # pyrefly: ignore[unused-call-result]
            webbrowser.open(url)
        with contextlib.suppress(KeyboardInterrupt):
            serve_viewer(args.host, args.port, args.ws_host, args.ws_port)
        return


    httpd = None
    if not args.no_http:
        httpd = serve_viewer_in_background(
            args.host, args.port, args.ws_host, args.ws_port
        )
        if args.browser:
            # pyrefly: ignore[unused-call-result]
            webbrowser.open(url)
        else:
            logger.info(f"open {url} in a browser")

    server = ViewerServer(args.ws_host, args.ws_port)
    server.start()
    try:
        # pyrefly: ignore[unused-call-result]
        server.wait_for_client(timeout=300)
        if args.finished:
            demo_mod.run_finished_only(
                server, steps=args.steps, sims=args.sims, seed=args.seed
            )
        else:
            demo_mod.run_live(
                server,
                steps=args.steps,
                sims=args.sims,
                delay=args.delay,
                seed=args.seed,
            )
        logger.info("demo finished, Ctrl+C to exit")

        # just keep serving so the final tree can be viewed/interacted with
        while True:
            # pyrefly: ignore[unused-call-result]
            input()
    except (KeyboardInterrupt, EOFError):
        pass
    finally:
        server.stop()
        if httpd is not None:
            httpd.shutdown()


if __name__ == "__main__":
    main()
