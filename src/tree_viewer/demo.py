"""
Synthetic sources for developing and testing the viewer without a real planner.

The "live" demo grows a random MCTS-like tree and emits events at the same kinds of points
a real search would (selection, expansion, observation sampling, backprop), including a
blocking event with an input override. The "finished" version skips the events and just
pauses to show each complete tree.
"""

from __future__ import annotations

import math
import random
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

from .blocks import (
    KV,
    Band,
    BarChart,
    Block,
    Line,
    Points,
    Sparkline,
    Table,
    Text,
    XYChart,
    fmt,
)
from .protocol import (
    Emphasis,
    Event,
    EventSpec,
    InputSpec,
    LegendEntry,
    NodeInfo,
    NodeStyle,
    NodeView,
    Progress,
    Response,
    Session,
    TreeView,
)
from .server import ViewerServer

OBSERVATION, ACTION = "observation", "action"

STYLES = {
    "root": NodeStyle(shape="circle", fill="#59a14f", text="#ffffff", radius=26),
    OBSERVATION: NodeStyle(shape="circle", fill="#4e79a7", text="#ffffff"),
    ACTION: NodeStyle(shape="square", fill="#f28e2b", text="#000000"),
    "action_best": NodeStyle(
        shape="square", fill="#e15759", text="#ffffff", stroke="#000000"
    ),
}

LEGEND = (
    LegendEntry(style=OBSERVATION, label="Observation node"),
    LegendEntry(style=ACTION, label="Action node"),
    LegendEntry(style="action_best", label="Best root action"),
)

LIVE_EVENTS = (
    EventSpec(id="SIM_START", label="Simulation start", group=0),
    EventSpec(id="ACTION_EXPANDED", label="Action expanded", group=1),
    EventSpec(id="ACTION_SELECTED", label="Action selected", group=1),
    EventSpec(id="OBS_SAMPLED", label="Observation sampled", group=2),
    EventSpec(id="OBS_EXPANDED", label="Observation expanded", group=2),
    EventSpec(id="LEAF_EVALUATED", label="Leaf evaluated", group=3),
    EventSpec(id="BACKPROP", label="Backpropagation", group=4),
    EventSpec(
        id="SIM_COMPLETE", label="Simulation complete", group=5, pause_default=True
    ),
    EventSpec(id="PAUSE_POINT", label="Pause point", group=5, skippable=False),
    EventSpec(id="STEP_DONE", label="Step done", group=5, pause_default=True),
)

FINISHED_TREE_EVENTS = (
    EventSpec(id="TREE_READY", label="Tree ready", skippable=False),
)


@dataclass
class DemoNode:
    id: int
    parent: DemoNode | None
    kind: str
    # action for action nodes, observation for observation nodes (None for the root)
    value: float | None
    depth: int
    children: list[DemoNode] = field(default_factory=list)
    visits: int = 0
    q: float = 0.0
    history: list[float] = field(default_factory=list)

    def path(self) -> list[int]:
        ids: list[int] = []
        node: DemoNode | None = self
        while node is not None:
            ids.append(node.id)
            node = node.parent
        return ids[::-1]


class DemoTree:
    def __init__(self, rng: random.Random, max_depth: int = 4) -> None:
        self.rng = rng
        self.max_depth = max_depth
        self.nodes: list[DemoNode] = []
        self.root = self._new(None, OBSERVATION, None)

    def _new(self, parent: DemoNode | None, kind: str, value: float | None) -> DemoNode:
        depth = 0 if parent is None else parent.depth + 1
        node = DemoNode(
            id=len(self.nodes), parent=parent, kind=kind, value=value, depth=depth
        )
        self.nodes.append(node)
        if parent is not None:
            parent.children.append(node)
        return node

    def ucb(self, parent: DemoNode, child: DemoNode, c: float = 1.0) -> float:
        if child.visits == 0:
            return math.inf
        return child.q + c * math.sqrt(math.log(max(parent.visits, 1)) / child.visits)

    def best_root_child(self) -> DemoNode | None:
        if len(self.root.children) == 0:
            return None
        return max(self.root.children, key=lambda c: c.q)

    # ---- viewer conversion ----

    def tree_view(self) -> TreeView:
        best = self.best_root_child()
        view = TreeView()
        for n in self.nodes:
            if n.parent is None:
                style, label = "root", "R"
            elif n.kind == ACTION:
                style = "action_best" if n is best else ACTION
                label = fmt(n.value, 2)
            else:
                style, label = OBSERVATION, fmt(n.value, 2)
            view.add(
                NodeView(
                    id=n.id,
                    parent=n.parent.id if n.parent is not None else None,
                    style=style,
                    label=label,
                    sublabel=fmt(n.q, 2) if n.kind == ACTION else None,
                    order=n.value if n.value is not None else 0.0,
                    tooltip=(
                        ("Kind", n.kind),
                        ("Visits", str(n.visits)),
                        ("Q", fmt(n.q, 3)),
                        ("Depth", str(n.depth)),
                    ),
                )
            )
        return view

    def node_info(self, node_id: int) -> NodeInfo:
        n = self.nodes[node_id]
        blocks: list[Block] = [
            KV(
                rows=(
                    ("ID", str(n.id)),
                    ("Kind", "root" if n.parent is None else n.kind),
                    ("Value", fmt(n.value, 3)),
                    ("Visits", str(n.visits)),
                    ("Q", fmt(n.q, 4)),
                    ("Depth", str(n.depth)),
                    ("Children", str(len(n.children))),
                )
            )
        ]
        if len(n.history) > 0:
            blocks.append(
                Sparkline(
                    label="Q",
                    values=n.history,
                    range_label=f"{fmt(min(n.history), 3)} → {fmt(max(n.history), 3)}",
                )
            )
        if len(n.children) > 0:
            children = sorted(n.children, key=lambda c: c.value or 0.0)
            best = max(range(len(children)), key=lambda i: children[i].visits)
            blocks.append(
                Table(
                    title="Children",
                    columns=("node", "value", "visits", "Q"),
                    rows=[
                        (str(c.id), fmt(c.value, 2), str(c.visits), fmt(c.q, 3))
                        for c in children
                    ],
                    highlight_rows=(best,),
                    max_height=200,
                )
            )

        # a fake belief: a curve with uncertainty bands that narrow with visits
        xs = [i / 49 for i in range(50)]
        phase = (n.id % 7) / 7
        median = [0.5 + 0.4 * math.sin(2 * math.pi * (x + phase)) * (1 - x) for x in xs]
        width = 0.5 / math.sqrt(1 + n.visits)
        truth = [0.5 + 0.4 * math.sin(2 * math.pi * x) * (1 - x) for x in xs]
        rng = random.Random(n.id)
        obs_x = [rng.random() for _ in range(min(n.depth * 2 + 1, 8))]
        curve = XYChart(
            id="belief",
            title="Belief",
            x_label="x",
            y_label="f(x)",
            y_domain=(0.0, None),
            layers=(
                Band(
                    x=xs,
                    lo=[m - 2 * width for m in median],
                    hi=[m + 2 * width for m in median],
                    color="#4e79a7",
                    opacity=0.15,
                    label="95%",
                ),
                Band(
                    x=xs,
                    lo=[m - width for m in median],
                    hi=[m + width for m in median],
                    color="#4e79a7",
                    opacity=0.3,
                    label="50%",
                ),
                Line(x=xs, y=median, color="#4e79a7", width=2, label="median"),
                Line(x=xs, y=truth, color="#000000", dash="4,3", label="ground truth"),
                Points(
                    x=obs_x,
                    y=[0.5 + 0.4 * math.sin(2 * math.pi * x) * (1 - x) for x in obs_x],
                    color="#d62728",
                    symbol="cross",
                    label="observed",
                ),
            ),
        )
        # total will either be 1 for a node with no child visits or children,
        # of the sum of visits to the children)
        total = max(sum(c.visits for c in n.children), 1)

        bars = BarChart(
            id="visits",
            title="Child visits",
            y_label="Fraction of visits",
            y_domain=(0.0, 1.0),
            categories=[fmt(c.value, 2) for c in n.children],
            values=[c.visits / total for c in n.children],
            highlight=[
                i for i, c in enumerate(n.children) if c is self.best_root_child()
            ],
        )
        return NodeInfo(
            title=f"{n.kind.capitalize()} node {n.id}",
            blocks=blocks,
            charts=(curve, bars),
        )


def _backprop(node: DemoNode, value: float) -> None:
    current: DemoNode | None = node
    while current is not None:
        current.visits += 1
        current.q += (value - current.q) / current.visits
        current.history.append(current.q)
        current = current.parent


def run_live(
    server: ViewerServer, *, steps: int, sims: int, delay: float, seed: int
) -> None:
    rng = random.Random(seed)

    # tell the server information about the session we want to run. this includes things like:
    # - the title to display in the browser
    # - a list of events that can be paused on
    # - a list of input widgets that are optionally enabled by specific events (here allowing
    #   for an observation to be overridden)
    # - basic styling for nodes and legend info
    # - highlighting effects (emphases) used to e.g. highlight the path from a node to the root
    server.begin_session(
        Session(
            title="Demo: live search",
            subtitle=f"{steps} steps x {sims} simulations",
            events=LIVE_EVENTS,
            inputs=(
                InputSpec(
                    id="observation",
                    label="Observation",
                    min=0,
                    max=10,
                    step=1,
                    placeholder="observation (0-10)",
                ),
            ),
            styles=STYLES,
            legend=LEGEND,
            emphases={"backprop": Emphasis(radius_scale=1.35, tint="#d62728")},
        )
    )

    for step in range(1, steps + 1):
        tree = DemoTree(rng)

        # pyrefly: ignore[unused-call-result]
        server.begin_tree(
            f"Step {step} / {steps}", total=sims, node_info=tree.node_info
        )

        for sim in range(1, sims + 1):
            progress = Progress(
                done=sim, total=sims, label=f"Simulation {sim} / {sims}"
            )
            prefix = f"Sim {sim}/{sims}"

            # helper method to pass events to the server
            def emit(
                event: Event,
                blocks: Callable[[], Sequence[Block]] | None = None,
                progress: Progress = progress,
                tree: DemoTree = tree,
            ) -> Response | None:
                return server.emit(
                    event, tree=tree.tree_view, blocks=blocks, progress=progress
                )

            # pyrefly: ignore[unused-call-result]
            emit(
                Event(
                    event="SIM_START",
                    log=f"{prefix} - starting from the root",
                    current=0,
                    path=[0],
                )
            )

            node = tree.root
            while node.depth < tree.max_depth * 2:
                # observation node: widen or select an action
                if len(node.children) < math.ceil((node.visits + 1) ** 0.5):
                    child = tree._new(node, ACTION, round(rng.uniform(0, 10), 2))

                    # expanding an observation node with a new action node child. the
                    # event sent is ACTION_EXPANDED, and the associated "blocks" include
                    # a text field showing the result of the DPW threshold check for adding
                    # a new child node plus a key-value field showing the newly sampled action.
                    # pyrefly: ignore[unused-call-result]
                    emit(
                        Event(
                            event="ACTION_EXPANDED",
                            log=f"{prefix} - new action {fmt(child.value)} (node {child.id})",
                            current=child.id,
                            path=child.path(),
                        ),
                        blocks=lambda n=node, c=child: [
                            Text(
                                text=f"visits^0.5 = {fmt((n.visits + 1) ** 0.5, 3)} ≥ "
                                f"{len(n.children) - 1} children → expand",
                                tone="formula",
                            ),
                            KV(rows=(("Action", fmt(c.value)),)),
                        ],
                    )
                else:
                    scored = [(tree.ucb(node, c), c) for c in node.children]
                    _, child = max(scored, key=lambda sc: sc[0])

                    # selecting an existing child triggers the ACTION_SELECTED event. 
                    # this currently includes a "Table" block which shows the UCB scores
                    # across the child nodes, highlighting the one that was selected.
                    # pyrefly: ignore[unused-call-result]
                    emit(
                        Event(
                            event="ACTION_SELECTED",
                            log=f"{prefix} - selected action {fmt(child.value)} by UCB",
                            current=child.id,
                            path=child.path(),
                        ),
                        blocks=lambda n=node, sc=scored, c=child: [
                            Table(
                                title="UCB scores",
                                subtitle="ucb = Q + c·√(ln nₚₐᵣₑₙₜ / n)",
                                columns=("node", "action", "visits", "Q", "ucb"),
                                rows=[
                                    (
                                        str(ch.id),
                                        fmt(ch.value),
                                        str(ch.visits),
                                        fmt(ch.q, 3),
                                        fmt(u, 3),
                                    )
                                    for u, ch in sc
                                ],
                                highlight_rows=[
                                    i for i, (_, ch) in enumerate(sc) if ch is c
                                ],
                            )
                        ],
                    )
                node = child

                # action node: sample an observation, which the user may override (this is enabled 
                # by the "inputs_enabled" parameter). A key-value block shows the new observation.
                # NOTE: deliberately discretized small observation space to force the tree to grow 
                # downwards
                obs = rng.randint(0, 10)
                response = emit(
                    Event(
                        event="OBS_SAMPLED",
                        log=f"{prefix} - sampled observation {fmt(obs, 2)} (you can override it)",
                        current=node.id,
                        path=node.path(),
                        inputs_enabled=("observation",),
                    ),
                    blocks=lambda o=obs: [KV(rows=(("Observation", fmt(o, 2)),))],
                )

                # if the override was used, replace the sampled value. the browser sends
                # numbers as floats, so need to round it to an integer before use
                if response is not None and "observation" in response.inputs:
                    obs = round(float(response.inputs["observation"]), 2)

                # check if this a new observation for the action node, and add
                # a new observation node if so
                existing = next((c for c in node.children if c.value == obs), None)
                if existing is None:
                    existing = tree._new(node, OBSERVATION, obs)
                    # pyrefly: ignore[unused-call-result]
                    emit(
                        Event(
                            event="OBS_EXPANDED",
                            log=f"{prefix} - new observation node {existing.id} (obs={fmt(obs)})",
                            current=existing.id,
                            path=existing.path(),
                        )
                    )
                    node = existing
                    break
                node = existing

            # random value assigned to the created/existing node
            value = rng.gauss(node.depth / 4, 1.0)
            # pyrefly: ignore[unused-call-result]
            emit(
                Event(
                    event="LEAF_EVALUATED",
                    log=f"{prefix} - leaf {node.id} evaluated: {fmt(value, 4)}",
                    current=node.id,
                    path=node.path(),
                ),
                blocks=lambda v=value: [KV(rows=(("Value", fmt(v, 4)),))],
            )

            # emit the pre-backprop event. this uses the "emphasis" parameter to
            # highlight the path from the current leaf node to the root
            # pyrefly: ignore[unused-call-result]
            emit(
                Event(
                    event="BACKPROP",
                    log=f"{prefix} - backpropagating {fmt(value, 4)} from node {node.id}",
                    current=node.id,
                    path=node.path(),
                    emphasis="backprop",
                )
            )
            _backprop(node, value)

            # and the sim complete event after backprop is finished
            # pyrefly: ignore[unused-call-result]
            emit(
                Event(
                    event="SIM_COMPLETE",
                    log=f"{prefix} - complete, {len(tree.nodes)} nodes",
                    current=node.id,
                    path=node.path(),
                )
            )

            # tell the server to update the UI showing current progress
            server.update(progress, tree.tree_view)

            # if the user has clicked the pause button, that request to pause
            # will get consumed here (to avoid displaying a partially updated tree)
            if server.consume_pause_request():
                # pyrefly: ignore[unused-call-result]
                emit(
                    Event(
                        event="PAUSE_POINT",
                        log=f"{prefix} - paused (requested from the viewer)",
                        current=0,
                        path=[0],
                    )
                )

            if delay > 0:
                time.sleep(delay)

        best = tree.best_root_child()
        assert best is not None

        # pyrefly: ignore[unused-call-result]
        server.emit(
            Event(
                event="STEP_DONE",
                log=f"Step {step} - chose action {fmt(best.value)}",
                current=best.id,
                path=best.path(),
            ),
            tree=tree.tree_view,
            blocks=lambda b=best: [
                KV(rows=(("Chosen action", fmt(b.value)), ("Q", fmt(b.q, 4))))
            ],
        )

    server.set_idle("Demo finished")


def run_finished_only(
    server: ViewerServer, *, steps: int, sims: int, seed: int
) -> None:
    rng = random.Random(seed)
    server.begin_session(
        Session(
            title="Demo: post-hoc trees",
            subtitle=f"{steps} finished trees of {sims} simulations",
            events=FINISHED_TREE_EVENTS,
            styles=STYLES,
            legend=LEGEND,
        )
    )

    for step in range(1, steps + 1):
        tree = DemoTree(rng)

        for _ in range(sims):
            node = tree.root

            # a stripped down version of the above loop without all the events being emitted
            while node.depth < tree.max_depth * 2:
                if len(node.children) < math.ceil((node.visits + 1) ** 0.5):
                    node = tree._new(node, ACTION, round(rng.uniform(0, 10), 2))
                else:
                    node = max(node.children, key=lambda c, p=node: tree.ucb(p, c))

                obs = round(rng.randint(0, 10))
                child = next((c for c in node.children if c.value == obs), None)

                if child is None:
                    node = tree._new(node, OBSERVATION, obs)
                    break

                node = child
            _backprop(node, rng.gauss(node.depth / 4, 1.0))

        # pyrefly: ignore[unused-call-result]
        server.begin_tree(f"Step {step} / {steps}", node_info=tree.node_info)

        best = tree.best_root_child()
        assert best is not None
        
        # pyrefly: ignore[unused-call-result]
        server.emit(
            Event(
                event="TREE_READY",
                log=f"Step {step}: {len(tree.nodes)} nodes, best action {fmt(best.value)}",
                current=best.id,
                path=best.path(),
            ),
            tree=tree.tree_view,
            blocks=lambda t=tree, b=best, s=step: [
                KV(
                    rows=(
                        ("Step", f"{s} / {steps}"),
                        ("Nodes", str(len(t.nodes))),
                        ("Best action", fmt(b.value)),
                        ("Best Q", fmt(b.q, 4)),
                    )
                ),
                Text(text="Click Continue to show the next tree.", tone="muted"),
            ],
        )

    server.set_idle("All trees shown")
