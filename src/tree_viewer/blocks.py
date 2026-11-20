"""
Display building blocks for the viewer.

The idea is to define a small set of simple UI elements/widgets, implement support
for them in the viewer's Javascript code, and then have the Python clients decide
which blocks are appropriate for each event they want to emit.

All label/value strings are plain text. Use fmt() to format numbers consistently.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Literal


def fmt(value: object, dp: int = 2) -> str:
    """
    Format a value for display.

    <dp> sets the number of decimal places for numbers.

    Some special cases:
        - None => "-",
        - +inf/-inf/NaN => "NaN"

    Other data types are handled with str().
    """
    if value is None:
        return "-"

    if isinstance(value, bool):
        return str(value)

    if isinstance(value, int):
        return str(value)

    try:
        number = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return str(value)

    if math.isnan(number):
        return "NaN"

    if math.isinf(number):
        return "∞" if number > 0 else "-∞"

    return f"{number:.{dp}f}"



@dataclass(frozen=True, kw_only=True)
class KV:
    """
    Simple key-value element.

    The `highlight` field lists indices of rows to emphasise.
    """

    kind: Literal["kv"] = field(default="kv", init=False)
    rows: Sequence[tuple[str, str]]
    title: str | None = None
    highlight: Sequence[int] = ()


@dataclass(frozen=True, kw_only=True)
class Table:
    """
    A table of pre-formatted cells. 

    `subtitle` is shown under the title (e.g. a formula).
    `footer` rows are (label, value) pairs: the label spans all but the last two columns
    and the value spans the last two. 
    `max_height` (px) makes the body scroll if the table exceeds that height.
    """

    kind: Literal["table"] = field(default="table", init=False)
    columns: Sequence[str]
    rows: Sequence[Sequence[str]]
    title: str | None = None
    subtitle: str | None = None
    highlight_rows: Sequence[int] = ()
    footer: Sequence[tuple[str, str]] = ()
    max_height: int | None = None

    def __post_init__(self) -> None:
        for i, row in enumerate(self.rows):
            if len(row) != len(self.columns):
                raise ValueError(
                    f"table row {i} has {len(row)} cells, expected {len(self.columns)}"
                )


@dataclass(frozen=True, kw_only=True)
class Sparkline:
    """
    A tiny line plot of a sequence of values.
    """

    kind: Literal["sparkline"] = field(default="sparkline", init=False)
    label: str
    values: Sequence[float]
    range_label: str | None = None


@dataclass(frozen=True, kw_only=True)
class Text:
    """
    A plain label element with a few different styles. 
    """
    kind: Literal["text"] = field(default="text", init=False)
    text: str
    tone: Literal["normal", "muted", "formula", "warning"] = "normal"


# typedef covering the available block types
Block = KV | Table | Sparkline | Text

# 
# layers that can be applied to charts
#

@dataclass(frozen=True, kw_only=True)
class Band:
    """
    Shade an area between lo and hi.

    Allows the colour and opacity to be set, optional label.
    """

    type: Literal["band"] = field(default="band", init=False)
    x: Sequence[float]
    lo: Sequence[float]
    hi: Sequence[float]
    color: str
    opacity: float = 0.2
    label: str | None = None


@dataclass(frozen=True, kw_only=True)
class Line:
    """
    Draw a polyline from a sequence of (x, y) points.

    Allows the line colour, width, stroke style and label to be set.
    """
    type: Literal["line"] = field(default="line", init=False)
    x: Sequence[float]
    y: Sequence[float]
    color: str
    width: float = 1.5
    # SVG stroke-dasharray, e.g. "4,3"
    dash: str | None = None
    label: str | None = None


@dataclass(frozen=True, kw_only=True)
class Points:
    """
    Draw a scatter of (x, y) points.

    Allows point colour, marker, size, label to be set.
    """
    type: Literal["points"] = field(default="points", init=False)
    x: Sequence[float]
    y: Sequence[float]
    color: str
    symbol: Literal["circle", "cross", "square", "diamond", "triangle"] = "circle"
    size: float = 40.0
    label: str | None = None


Layer = Band | Line | Points

#
# simple chart widgets
#

# (min, max) axis bounds; None means the viewer computes that bound from the data
Domain = tuple[float | None, float | None]

@dataclass(frozen=True, kw_only=True)
class XYChart:
    """
    A chart with numeric x and y axes made of layers drawn in order. 

    Missing bounds (None) are computed by the viewer from the layer data.
    """

    kind: Literal["xy"] = field(default="xy", init=False)
    id: str
    title: str
    layers: Sequence[Layer]
    x_label: str | None = None
    y_label: str | None = None
    x_domain: Domain | None = None
    y_domain: Domain | None = None

    def __post_init__(self) -> None:
        for layer in self.layers:
            ys = [layer.lo, layer.hi] if isinstance(layer, Band) else [layer.y]
            for y in ys:
                if len(y) != len(layer.x):
                    raise ValueError(f"chart {self.id!r}: layer x/y lengths differ")


@dataclass(frozen=True, kw_only=True)
class BarChart:
    """
    Bar charts for categorical data.

    `highlight` lists indices of bars to emphasise.
    """

    kind: Literal["bar"] = field(default="bar", init=False)
    id: str
    title: str
    categories: Sequence[str]
    values: Sequence[float]
    y_label: str | None = None
    y_domain: Domain | None = None
    colors: Sequence[str] | None = None
    highlight: Sequence[int] = ()
    value_labels: Sequence[str] | None = None

    def __post_init__(self) -> None:
        n = len(self.categories)
        if len(self.values) != n:
            raise ValueError(
                f"chart {self.id!r}: {len(self.values)} values for {n} categories"
            )
        if self.colors is not None and len(self.colors) != n:
            raise ValueError(
                f"chart {self.id!r}: colors length differs from categories"
            )
        if self.value_labels is not None and len(self.value_labels) != n:
            raise ValueError(
                f"chart {self.id!r}: value_labels length differs from categories"
            )


Chart = XYChart | BarChart
