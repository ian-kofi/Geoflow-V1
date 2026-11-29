# GeoFlow frontend

The node editor, built with React and Vite. It talks to the FastAPI backend in
[`../geoflow-backend`](../geoflow-backend).

## Run it

```bash
# Backend (from geoflow-backend/)
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt      # Windows
.venv/bin/pip install -r requirements.txt                         # macOS or Linux
.venv\Scripts\python.exe -m uvicorn main:app --reload             # http://localhost:8000

# Frontend (from geoflow-project/)
npm install
npm run dev                                                       # http://localhost:5173
```

If the backend isn't at `http://localhost:8000`, set `VITE_API_URL` to its address.

## Using it

- Drag nodes from the sidebar onto the canvas (or click them), then connect one node's output on the right
  to another's input on the left.
- The **Place** node runs in the browser and passes the chosen place on to the nodes after it.
- **Run workflow** (`Ctrl+Enter`) runs every node in the right order. Separate branches run at the same time,
  and nodes whose settings and inputs haven't changed aren't run again. Shift+click, or `Ctrl+Shift+Enter`,
  runs everything again. `Esc` stops a run.
- **Run** on a node runs that node plus anything it depends on.
- The **Map** tab shows every result on an interactive map.
- The workflow is saved in your browser as you go. You can also export it to a JSON file and import it
  again with the buttons at the bottom of the sidebar.

## Code layout

| Folder or file | What's in it |
|---|---|
| `src/App.jsx` | The editor: sidebar, canvas, toolbar and right hand panel |
| `src/nodes/registry.js`, `src/nodes/spatialNodes.js` | Every node type: its name, help text, settings and inputs |
| `src/nodes/GeoNode.jsx` | How a node looks on the canvas |
| `src/workflow/` | Running workflows, following connections, templates and Make a map recipes |
| `src/components/` | The Inspector, map, settings controls, dialogs and other parts of the screen |
| `src/config.js` | The backend address and other shared settings |

## Nodes

Rasters (grids of values) are passed between nodes as GeoTIFFs and vector data (points, lines and shapes)
as GeoJSON. Both can be downloaded from the Inspector. Any result made of shapes can also be used as an
outline by later nodes.

Every node, with its inputs and outputs, settings and allowed values, and an example, is listed in
[NODES.md](NODES.md). That file is generated from the node definitions in `src/nodes/`, so it always
matches the app: run `npm run catalogue` after changing a node (`npm run build` does it too), or
`npm run catalogue -- --check` to see whether it's up to date.

The **Slope stability** and **Vegetation (NDVI)** templates in the sidebar show complete analysis workflows.
