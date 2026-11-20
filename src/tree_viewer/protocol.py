"""
Message definitions for the tree viewer protocol.

Everything the browser can display is described by protocol.py and blocks.py. The browser
doesn't know anything about the logic of the trees, it just works with the set of objects
it receives from the server.

Adding support for a new tree format then involves writing a module to translate it from
its original form into something expressible using this set of simple components.

Conventions:
    - all human-visible strings are plain text (HTML formatting won't work)
    - fields set to None are omitted from the JSON, and the viewer treats missing as null
    - numbers meant for display are pre-formatted strings; raw numbers only appear where the
      viewer needs to compute something (sort order, chart coordinates, sizes)
"""

from __future__ import annotations

import json
import math
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import asdict, dataclass, field, is_dataclass
from typing import Any, Literal

from .blocks import Block, Chart

PROTOCOL_VERSION = 1

ServerState = Literal["running", "paused", "idle"]
NodeShape = Literal["circle", "square", "diamond", "triangle"]
InputValue = float | str


@dataclass(frozen=True, kw_only=True)
class EventSpec:
    """
    An event type the source can emit.

    The viewer shows one auto-skip checkbox per skippable event, in the order given.

    A change of `group` between consecutive specs adds a visual gap.
    """

    id: str
    label: str
    group: int = 0
    # if True the viewer initially pauses on this event (i.e. its skip box is unticked)
    pause_default: bool = False
    # non-skippable events always pause the viewer (e.g. explicit pause points)
    skippable: bool = True


@dataclass(frozen=True, kw_only=True)
class InputSpec:
    """
    An input widget the viewer shows in its controls panel.

    This is currently used to allow things like sampled observation values to be overriden
    by the viewer and sent back to the server.

    Inputs are disabled unless the current paused event lists them in `inputs_enabled`,
    and their values are returned to the source with the response.
    """

    id: str
    label: str
    kind: Literal["number", "text"] = "number"
    min: float | None = None
    max: float | None = None
    step: float | None = None
    placeholder: str | None = None


@dataclass(frozen=True, kw_only=True)
class NodeStyle:
    """
    How to draw nodes that reference this style.

    Colours are any CSS colour string.

    `radius` overrides the viewer's default node radius (in px).
    """

    shape: NodeShape = "circle"
    fill: str = "#999999"
    text: str = "#000000"
    stroke: str | None = None
    radius: float | None = None


@dataclass(frozen=True, kw_only=True)
class Emphasis:
    """
    Emphasise a path through the tree.

    This allows the server to request that the viewer highlight the path associated with
    the current event (see `Event` below) by scaling the nodes on the path and applying
    a colour tint.

    This can be used to e.g. highlight the path from a new leaf node back to the root.
    """

    radius_scale: float = 1.0
    tint: str | None = None


@dataclass(frozen=True, kw_only=True)
class LegendEntry:
    """
    An entry in a legend for the viewer to display.

    The label is the text to be shown, style controls what it looks like.
    """

    style: str
    label: str


@dataclass(frozen=True, kw_only=True)
class Session:
    """
    This message contains session-level metadata.

    It should be sent once per run of a source, and the server sends it to the browser when
    one connects.

    The viewer shows its progress bar and Pause button once the source reports progress
    (a `total` passed to begin_tree, or a Progress sent with a tree or event).
    """

    title: str
    subtitle: str | None = None
    events: Sequence[EventSpec] = ()
    inputs: Sequence[InputSpec] = ()
    styles: dict[str, NodeStyle] = field(default_factory=dict)
    legend: Sequence[LegendEntry] = ()
    emphases: dict[str, Emphasis] = field(default_factory=dict)

    def __post_init__(self) -> None:
        ids = [e.id for e in self.events]
        if len(ids) != len(set(ids)):
            raise ValueError(f"duplicate event ids in session: {ids}")
        input_ids = [i.id for i in self.inputs]
        if len(input_ids) != len(set(input_ids)):
            raise ValueError(f"duplicate input ids in session: {input_ids}")

    def event_spec(self, event_id: str) -> EventSpec | None:
        for spec in self.events:
            if spec.id == event_id:
                return spec
        return None

    def input_spec(self, input_id: str) -> InputSpec | None:
        for spec in self.inputs:
            if spec.id == input_id:
                return spec
        return None


@dataclass(frozen=True, kw_only=True, slots=True)
class NodeView:
    """
    Display data for one node.

    `order` is used to sort siblings (ascending).
    `size` scales the node's radius.
    `tooltip` is a sequence of (label, value) string pairs.
    """

    id: int
    parent: int | None
    style: str
    label: str
    sublabel: str | None = None
    order: float = 0.0
    size: float = 1.0
    tooltip: Sequence[tuple[str, str]] = ()


class TreeView:
    """
    Builder for a tree snapshot.

    Nodes are stored in insertion order and encoded as columns (one list per NodeView field).

    Optional columns are left out when every node has the default value.
    """

    def __init__(self, nodes: Iterable[NodeView] = ()) -> None:
        self._nodes: list[NodeView] = list(nodes)

    def add(self, node: NodeView) -> None:
        self._nodes.append(node)

    def __len__(self) -> int:
        return len(self._nodes)

    def __iter__(self) -> Iterator[NodeView]:
        return iter(self._nodes)

    def to_wire(self) -> dict[str, list[Any]]:
        nodes = self._nodes
        cols: dict[str, list[Any]] = {
            "id": [n.id for n in nodes],
            "parent": [n.parent for n in nodes],
            "style": [n.style for n in nodes],
            "order": [n.order for n in nodes],
            "label": [n.label for n in nodes],
        }
        if any(n.sublabel is not None for n in nodes):
            cols["sublabel"] = [n.sublabel for n in nodes]
        if any(n.size != 1.0 for n in nodes):
            cols["size"] = [n.size for n in nodes]
        if any(len(n.tooltip) > 0 for n in nodes):
            cols["tooltip"] = [[list(row) for row in n.tooltip] for n in nodes]
        return cols


@dataclass(frozen=True, kw_only=True)
class Progress:
    """
    Simple message to send progress through the current block of simulations.
    """

    done: int
    total: int
    label: str | None = None


@dataclass(frozen=True, kw_only=True)
class Event:
    """
    Something an implementation reports to the server.

    `event` must be the id of one of the session's EventSpecs.

    `log` is the one-line description shown in the event log (always sent).
    """

    event: str
    log: str
    current: int | None = None
    path: Sequence[int] = ()
    # key into Session.emphases
    emphasis: str | None = None
    # ids of Session.inputs the user may fill in while paused on this event
    inputs_enabled: Sequence[str] = ()


@dataclass(frozen=True, kw_only=True)
class NodeInfo:
    """
    Details for a single node.

    Returned by a source's node_info callback when the user clicks a node.
    """

    title: str
    blocks: Sequence[Block] = ()
    charts: Sequence[Chart] = ()


@dataclass(frozen=True)
class Response:
    """
    The viewer's reply to a blocking event.

    `inputs` only contains values for inputs that were enabled for the event, parsed according to their InputSpec.
    """

    inputs: Mapping[str, InputValue] = field(default_factory=dict)


def parse_inputs(
    session: Session | None, enabled: Sequence[str], raw: object
) -> dict[str, InputValue]:
    """
    Validate input values returned by the viewer.

    Unknown, disabled, unparseable or out-of-range values are discarded.
    """
    if session is None or not isinstance(raw, dict):
        return {}

    result: dict[str, InputValue] = {}
    for key, value in raw.items():
        if key not in enabled:
            continue
        spec = session.input_spec(key)
        if spec is None or value is None or value == "":
            continue
        if spec.kind == "text":
            result[key] = str(value)
            continue

        try:
            number = float(value)
        except (TypeError, ValueError):
            continue

        if not math.isfinite(number):
            continue
        if spec.min is not None and number < spec.min:
            continue
        if spec.max is not None and number > spec.max:
            continue
        result[key] = number
    return result


def to_wire(obj: Any) -> Any:
    """
    Convert dataclasses / containers to JSON-compatible values.

    Simple fields set to None are discarded, but Nones inside a list will be retained.

    Also replace +inf/-inf with None because Javascript doesn't support those values.
    """
    if is_dataclass(obj) and not isinstance(obj, type):
        return to_wire(asdict(obj))
    if isinstance(obj, TreeView):
        return obj.to_wire()
    if isinstance(obj, Mapping):
        return {str(k): to_wire(v) for k, v in obj.items() if v is not None}
    if isinstance(obj, (list, tuple)):
        return [None if v is None else to_wire(v) for v in obj]
    if isinstance(obj, float) and not math.isfinite(obj):
        return None
    return obj


def dumps(msg: Mapping[str, Any]) -> str:
    """
    Convert a dict to a string for sending to the viewer.
    """
    # allow_nan=False makes sure nothing slipped through to_wire unconverted
    return json.dumps(to_wire(msg), allow_nan=False, separators=(",", ":"))


def session_msg(session_id: str, session: Session) -> dict[str, Any]:
    """
    Message sent at the start of a session to let the viewer know how it's configured.
    """
    return {
        "type": "session",
        "protocol": PROTOCOL_VERSION,
        "session_id": session_id,
        **to_wire(session),
    }


def tree_begin_msg(tree_id: int, title: str, total: int | None) -> dict[str, Any]:
    """
    Message sent to tell the viewer a new tree is about to be constructed.
    """
    return {
        "type": "tree_begin",
        "tree_id": tree_id,
        "title": title,
        "total_simulations": total,
    }


def tree_msg(
    tree_id: int, version: int, nodes: dict[str, list[Any]], progress: Progress | None
) -> dict[str, Any]:
    """
    Message used to send updated tree snapshots.
    """
    return {
        "type": "tree",
        "tree_id": tree_id,
        "version": version,
        "progress": progress,
        "nodes": nodes,
    }


def event_msg(
    *,
    tree_id: int | None,
    seq: int,
    event: Event,
    progress: Progress | None,
    tree: dict[str, list[Any]] | None,
    blocks: Sequence[Block],
    await_response: bool,
) -> dict[str, Any]:
    """
    Message used to send events to the viewer.
    """
    return {
        "type": "event",
        "tree_id": tree_id,
        "seq": seq,
        **to_wire(event),
        "progress": progress,
        "tree": tree,
        "blocks": list(blocks),
        "await_response": await_response,
    }


def status_msg(state: ServerState, message: str | None = None) -> dict[str, Any]:
    """
    Message used to update the viewer on the server's state.
    """
    return {"type": "status", "state": state, "message": message}


def node_info_msg(
    tree_id: int, node_id: int, req: object, info: NodeInfo
) -> dict[str, Any]:
    """
    Message sent in response to the user clicking a node in the viewer, to send its details back.
    """
    return {
        "type": "node_info",
        "tree_id": tree_id,
        "node_id": node_id,
        "req": req,
        **to_wire(info),
    }


def node_info_error_msg(
    tree_id: object, node_id: object, req: object, error: str
) -> dict[str, Any]:
    """
    Message triggered if something goes wrong trying to find a clicked node.
    """
    return {
        "type": "node_info",
        "tree_id": tree_id,
        "node_id": node_id,
        "req": req,
        "error": error,
    }
