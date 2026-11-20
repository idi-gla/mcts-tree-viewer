"""
Regenerate the JSDoc typedefs in static/js/protocol.js from the Python protocol types.

The dataclasses and type aliases in tree_viewer/protocol.py and tree_viewer/blocks.py are
the source of truth for what gets sent to the viewer. This script rewrites the block
between the GENERATED markers in protocol.js to match them, so the viewer's JS can be
type-checked (by tsc, see the README) against the Python definitions.

Usage (from the tree_viewer repo root):
    uv run python scripts/gen_js_types.py          # rewrite protocol.js
    uv run python scripts/gen_js_types.py --check  # exit 1 if protocol.js is out of date

Mapping rules:
    - str -> string, bool -> boolean, int/float -> number, None -> null
    - Literal[...] -> union of the literal values
    - Sequence[X] -> X[], tuple[A, B] -> [A, B], dict/Mapping[str, X] -> Record<string, X>
    - a field annotated `X | None` becomes optional (`name?: X`), since to_wire() omits
      None-valued fields; None nested inside containers is kept as `null`
    - dataclasses and module-level aliases are referenced by name

Anything else raises an error.
"""

from __future__ import annotations

import argparse
import ast
import dataclasses
import functools
import inspect
import json
import operator
import sys
import types
import typing
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from tree_viewer import blocks, protocol

MODULES = (protocol, blocks)

# dataclasses that never travel to the browser as objects
EXCLUDE = {
    # sent as columns, see TreeView.to_wire() and TreeColumns in protocol.js
    "NodeView",
    # built server-side from the viewer's reply, never sent to it
    "Response",
}

JS_FILE = (
    Path(__file__).resolve().parents[1]
    / "src"
    / "tree_viewer"
    / "static"
    / "js"
    / "protocol.js"
)
BEGIN = "// BEGIN GENERATED"
END = "// END GENERATED"
HEADER = (
    f"{BEGIN} by scripts/gen_js_types.py from protocol.py and blocks.py, do not edit"
)

LINE_WIDTH = 100
_NONE = type(None)


def _definitions() -> list[tuple[str, str, Any]]:
    """
    (module, name, object) for the dataclasses and type aliases defined (not imported) at
    module level, in source order.
    """
    found: list[tuple[str, str, Any]] = []
    for module in MODULES:
        tree = ast.parse(inspect.getsource(module))
        for node in tree.body:
            if isinstance(node, ast.ClassDef):
                names = [node.name]
            elif isinstance(node, ast.Assign):
                names = [t.id for t in node.targets if isinstance(t, ast.Name)]
            else:
                continue
            for name in names:
                if name in EXCLUDE:
                    continue
                obj = getattr(module, name)
                if (
                    inspect.isclass(obj) and dataclasses.is_dataclass(obj)
                ) or _is_type_alias(obj):
                    found.append((module.__name__, name, obj))
    return found


def _is_type_alias(obj: object) -> bool:
    return isinstance(obj, types.UnionType) or typing.get_origin(obj) is not None


class Generator:
    def __init__(self, definitions: list[tuple[str, str, Any]]) -> None:
        self.definitions = definitions
        self.dataclass_names = {
            obj: name for _, name, obj in definitions if dataclasses.is_dataclass(obj)
        }
        self.aliases = [
            (name, obj) for _, name, obj in definitions if _is_type_alias(obj)
        ]

    def ts(self, t: Any, *, skip_alias: str | None = None) -> str:
        """
        Generate the JS type expression for a Python annotation
        """
        for name, alias in self.aliases:
            if name != skip_alias and alias == t:
                return name
        if inspect.isclass(t) and dataclasses.is_dataclass(t):
            if t not in self.dataclass_names:
                raise TypeError(f"{t.__name__} is referenced but not generated")
            return self.dataclass_names[t]
        if t is str:
            return "string"
        if t is bool:
            return "boolean"
        if t is int or t is float:
            return "number"
        if t is _NONE:
            return "null"

        origin = typing.get_origin(t)
        args = typing.get_args(t)
        if origin is typing.Literal:
            return " | ".join(json.dumps(a) for a in args)
        if origin is types.UnionType or origin is typing.Union:
            return " | ".join(self.ts(a) for a in args)
        if origin in (list, Sequence) and len(args) == 1:
            inner = self.ts(args[0])
            return f"({inner})[]" if " | " in inner else f"{inner}[]"
        if origin is tuple and args and Ellipsis not in args:
            return "[" + ", ".join(self.ts(a) for a in args) + "]"
        if origin in (dict, Mapping) and len(args) == 2 and args[0] is str:
            return f"Record<string, {self.ts(args[1])}>"
        raise TypeError(f"don't know how to map {t!r} to a JS type")

    def field(self, name: str, t: Any) -> str:
        args = typing.get_args(t)
        if typing.get_origin(t) in (types.UnionType, typing.Union) and _NONE in args:
            rest = [a for a in args if a is not _NONE]
            # rebuild the union without None, so e.g. `Block | None` still matches Block
            inner = functools.reduce(operator.or_, rest)
            return f"{name}?: {self.ts(inner)}"
        return f"{name}: {self.ts(t)}"

    def typedef(self, name: str, obj: Any) -> list[str]:
        if dataclasses.is_dataclass(obj):
            hints = typing.get_type_hints(obj)
            parts = [self.field(f.name, hints[f.name]) for f in dataclasses.fields(obj)]
            return _wrap(" * @typedef {{ ", parts, f" }}}} {name}")
        return [f" * @typedef {{{self.ts(obj, skip_alias=name)}}} {name}"]

    def render(self) -> str:
        lines = [HEADER, "/**"]
        previous_module = None
        for module, name, obj in self.definitions:
            # blank line between the protocol.py and blocks.py types
            if previous_module is not None and module != previous_module:
                lines.append(" *")
            previous_module = module
            lines.extend(self.typedef(name, obj))
        lines += [" */", END]
        return "\n".join(lines)


def _wrap(prefix: str, parts: list[str], suffix: str) -> list[str]:
    """
    Join parts with ", ", wrapping lines at LINE_WIDTH under the opening brace
    """
    indent = " *" + " " * (len(prefix) - 2)
    lines: list[str] = []
    current = prefix
    for i, part in enumerate(parts):
        # the closing "}} Name" stays attached to the last field
        piece = part + ("," if i < len(parts) - 1 else suffix)
        at_start = current in (prefix, indent)
        candidate = current + piece if at_start else f"{current} {piece}"
        if len(candidate) > LINE_WIDTH and not at_start:
            lines.append(current)
            current = indent + piece
        else:
            current = candidate
    lines.append(current)
    return lines


def generate() -> str:
    return Generator(_definitions()).render()


def updated_source(source: str) -> str:
    start = source.find(BEGIN)
    end = source.find(END)
    if start == -1 or end == -1 or end < start:
        raise ValueError(f"{JS_FILE} is missing the {BEGIN} / {END} markers")
    return source[:start] + generate() + source[end + len(END) :]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    # pyrefly: ignore[unused-call-result]
    parser.add_argument(
        "--check", action="store_true", help="exit 1 if protocol.js is out of date"
    )
    args = parser.parse_args()

    source = JS_FILE.read_text()
    new = updated_source(source)
    if args.check:
        if new != source:
            print(f"{JS_FILE} is out of date: run scripts/gen_js_types.py")
            return 1
        return 0
    if new != source:
        # pyrefly: ignore[unused-call-result]
        JS_FILE.write_text(new)
        print(f"updated {JS_FILE}")
    else:
        print(f"{JS_FILE} already up to date")
    return 0


if __name__ == "__main__":
    sys.exit(main())
