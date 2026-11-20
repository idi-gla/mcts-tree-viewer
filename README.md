# tree_viewer

A browser-based interactive viewer for search trees (MCTS and similar). It consists of a 
Python websocket server with a small set of API methods for callers, and a d3.js-based 
webapp that communicates with the server using WebSockets.

The idea is to allow an arbitrary tree-building package to be wired up to the viewer by writing an
adapter that maps whatever tree/node structures it uses into the types used by this package. The
Python code provides a set of predefined building blocks of various types that can be used to define
and style objects to be interpreted by the viewer.

With such an adapter in place, a planner can describe the types of events it generates along with node 
styles and various other information in a `Session` messages which is passed to the server. While the
planner runs it then sends other messages to e.g. create new tree snapshots, retrieve information for
nodes clicked in the browser, and so on.

## Quick start

```bash
uv sync
uv run python -m tree_viewer demo            # live demo source + viewer at http://localhost:8766
uv run python -m tree_viewer demo --finished # step through finished trees
```

## Using it from a planner

The basics of using the API:

```python
from tree_viewer import Event, EventSpec, NodeView, Session, TreeView, ViewerServer

# start a server at localhost:8765 and run it (this uses a dedicated background thread)
server = ViewerServer("localhost", 8765)
server.start()

# tell the server and viewer about the session being created. The Session object here will 
# typically contain:
#   - a title to be displayed by the browser
#   - list of events the planner can emit
#   - styles to use for displaying its nodes
#   - legend entries to show in the viewer
#   - "inputs" that can be associated with events to allow values to be changed (e.g. overriding
#       the value of a sampled observation)
#
# Here we're just defining a session called "My planner" with a single SIM_DONE event.
server.begin_session(
    Session(
        title="My planner", events=[EventSpec(id="SIM_DONE", label="Simulation done")]
    )
)

# This method is then called each time a new tree is being constructed, e.g. at the 
# start of each new simulation run. the node_info parameter should be a callable which
# returns a NodeInfo type given a node ID, this is triggered by clicks on nodes in the 
# browser.
server.begin_tree("Step 1", node_info=my_node_info)

# when the planner wants to trigger one of the events its defined in the Session, it
# calls server.emit(Event(...)) with the appropriate parameters. The emit() method
# can accept a few other parameters, including as shown here a method that builds a
# tree snapshot and returns a TreeView object
response = server.emit(Event(event="SIM_DONE", log="..."), tree=build_tree_view)
```

## Viewer layout (`src/tree_viewer/static/js/`)

| Module | Responsibility |
|---|---|
| `main.js` | wiring, message dispatch, selection, bottom panel tabs, event log, settings |
| `connection.js` | websocket with auto-reconnect |
| `controls.js` | progress, pause/continue, inputs and auto-skip list built from the session |
| `tree.js` | d3 tree layout/rendering from the style palette, zoom/fit/anchor, tooltips |
| `blocks.js` | kv / table / sparkline / text blocks |
| `charts.js` | xy (band/line/points) and bar charts |
| `protocol.js` | JSDoc types mirroring `protocol.py`, columnar tree decoding (note this is partly auto-generated) |
| `dom.js` | DOM helpers (text only, never innerHTML) |
