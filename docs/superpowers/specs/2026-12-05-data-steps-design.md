# Data steps: calculations and data preparation in GeoFlow

## Why

GeoFlow can fetch, show and map data, but it can't analyse it. A typical coursework question
shows the gap:

> Load nyc_buildings.geojson. 1. Plot the footprints coloured by height_MS. 2. Make an
> interactive map coloured by height_MS. 3. Calculate the average building height.
> 4. Select the buildings taller than the average.

Parts 1 and 2 work today (Upload File, Drawing to Picture, Interactive Map). Part 3 only half
works: the Analysis window shows the mean, but as a number to read, not something the
workflow can use. Part 4 needs that number typed into a Filter by hand, and the Filter is wrong
as soon as the data changes.

The goal is for someone to work through a question like this part by part, the way they would
in a notebook: each part a visible step, its answer shown, nothing typed in twice. More
broadly, GeoFlow should cover the whole route from raw uploaded data to a result: look at it,
clean it, prepare it, calculate, then map or chart it.

**Who it's for:** both students who know some Python (pandas and GeoPandas) and people who
can't code. Both have to be served by the same feature.

**The owner's constraint:** the canvas is already busy. One node per operation (info, head,
missing values, every calculation) would crowd it. Calculations should happen in one place.
But they must still be saved with the workflow, so they travel when it's shared and run again
on new data.

## Goals

- Work out values (like the average height) and new columns from tables and shapes, without code.
- Use a worked-out value further on, by name (part 4: `height_MS > avg_height`).
- Look at data (info, first rows, missing values, describe) without adding anything to the canvas.
- Clean data: missing values, renaming and removing columns, sorting.
- Summarise by group (mean height per borough).
- Show what each step did, straight away: the value, or rows before and after.
- Calculations are part of the workflow: saved, exported, imported, and run again with the rest.
- Students can see the pandas line that matches each step.

## Non-goals (first version)

- Rasters. Raster Calculator and Combine Factors already cover raster maths.
- Joining two datasets (table to shapes, spatial join). It's the most likely next addition, but
  it's a separate piece of work.
- Charts or maps inside the pane. The canvas nodes already do that.
- Running arbitrary Python.

## Anti-goals (would make this a failure even if it works)

- Calculations that only live in the pane and are lost when the workflow is shared or run again.
- Hidden changes: someone opening a workflow must be able to see that data is being changed, and how.
- A formula box as the only way in. People who can't code must be able to do everything by picking.
- Typed text evaluated as code on the server. Formulas are read by the existing safe
  formula reader (see Constraints), never `eval`.

## Approaches considered

- **A. One "Data steps" node, edited in the pane (chosen).** A single compact node on the
  canvas holds an ordered list of steps. The bottom pane is where you edit them and see their
  effect. Looking at data is never saved; changing it is saved inside the node. Visible,
  shareable and re-runnable, with one node per chain of preparation instead of one per operation.
- **B. Calculations attached to existing nodes.** Steps stored on Upload File, or whichever node
  holds the data, and edited in the pane, with no new node. Even less on the canvas, but the
  changes are hidden, and it's unclear what happens when two branches want different versions
  of the data.
- **C. A notebook pane separate from the graph.** Cells that read node results by name, saved in
  the workflow file. The most Python-like, but results don't flow back onto the canvas, so part
  4's buildings couldn't go on into Interactive Map without an extra step.
- One node per operation was ruled out as the clutter the owner wants to avoid.

The owner chose A.

## The design

### On the canvas

A new node type, **Data steps** (category "Style and combine" or a new "Prepare data" group:
the builder's call, see below). It takes tables or shapes and gives out the same kind, changed.
The card stays compact: its title, a short list or count of its steps ("3 steps: new column
height_ft, value avg_height, keep rows height_MS > avg_height"), its status, and an **Edit
steps** button. A workflow can have several Data steps nodes, one per chain of preparation.

```
[Upload nyc_buildings] ──► [Data steps · 2] ──► [Interactive Map]
        ├──► [Drawing to Picture]     (part 1)
        └──► [Interactive Map]        (part 2)
```

### The pane

The bottom pane (today only the Console) gets tabs: **Console | Data**, like VS Code's
Terminal and Output tabs. It keeps the console's height handle, so it can be dragged taller.
Selecting a Data steps node, or pressing its Edit steps button, opens the Data tab on that
node. With no Data steps node selected, the Data tab says how to add one.

```
Console | Data: nyc_buildings
┌ Steps ─────────────────────────────────────────┬ Preview ──────────────────────┐
│ 1  New column  height_ft = height_MS × 3.28     │ (data at the selected step:   │
│ 2  Value       avg_height = mean(height_MS)  →  17.4 m      first rows, or the    │
│ 3  Keep rows   height_MS > avg_height  →  4,212 of 10,000   value, or the look    │
│ + Add step                                      │  picked below)                │
│ Look: Info · First rows · Missing values · Describe                            │
└────────────────────────────────────────────────┴───────────────────────────────┘
```

- **Steps** run top to bottom. Each can be edited, reordered (drag, or move up and down
  buttons for the keyboard), turned off, or removed.
- **Each step shows its effect** next to it: the value it produced, the column it added, or rows
  before and after. A step with an error shows the error in plain words and stops the steps after it.
- **Clicking a step** previews the data as it is after that step.
- **Look** buttons show views of the data at the selected step: Info (columns, types, non-empty
  counts), First rows, Missing values per column, and Describe. They're never saved and never
  appear on the canvas. They can build on what the Analysis window's `/inspect` summary already
  works out.
- **The matching pandas line** shows under each step as an optional detail (collapsed by
  default, opened with a "Python" toggle that's remembered), e.g.
  `gdf['height_ft'] = gdf['height_MS'] * 3.28`.

### Steps in the first version

| Step | Picking | Typing | Python shown |
|---|---|---|---|
| New column | name, then column or number, operation, column or number | `height_ft = height_MS * 3.28` | `gdf['height_ft'] = gdf['height_MS'] * 3.28` |
| Value | name, statistic (mean, median, min, max, sum, count, standard deviation, percentile), column | `avg_height = mean(height_MS)` | `avg_height = gdf['height_MS'].mean()` |
| Keep rows | the same conditions as the Filter node, where a value name can stand in for a number | `height_MS > avg_height` | `gdf = gdf[gdf['height_MS'] > avg_height]` |
| Missing values | columns, then drop the rows or fill with a number, the mean or the median | | `gdf = gdf.dropna(subset=['height_MS'])` |
| Rename or remove columns | pick columns, type new names | | `gdf = gdf.rename(columns=...)` / `gdf.drop(columns=...)` |
| Summarise by group | group by a column, a statistic, a column | | `gdf.groupby('borough')['height_MS'].mean()` |
| Sort | column, ascending or descending | | `gdf = gdf.sort_values('height_MS', ascending=False)` |

**Picking and typing are two views of the same step.** Every step can be built entirely by
picking. Steps that have a formula (New column, Value, Keep rows) can also be typed. Switching
keeps what was built, the same way sticky notes switch between the formatting buttons and
Markdown. A typed formula that can't be shown in the picker stays typed; it doesn't get lost.

**Formulas** allow column names, value names, numbers, `+ - * / ** %`, comparisons, `and`/`or`
and a fixed list of functions (the statistics above, plus `abs`, `round`, `log`, `sqrt` and
similar). Column names that aren't valid Python names (spaces, symbols) can be written in
backticks or picked from a list.

### Values

- A Value step makes a named number, like `avg_height = 17.4`. It shows in the step list and is
  usable by every later step in the same node.
- **Values travel along the wire.** A node downstream of the Data steps node can use the name
  wherever it takes a number. In the first version that means the Filter node's condition
  values (`height_MS > avg_height`) and text fields like a chart or map title
  (`Buildings taller than {avg_height} m`). Wiring values into every number field is left for later.
- Values are recomputed whenever the steps run, so a Filter using `avg_height` stays right when
  the data changes.

### Summarise by group

This changes the shape of the data: one row per group, and the shapes are dropped. After it, the
node's output is a table, not shapes, and the step says so ("Gives a table: 5 rows, one per
borough"). Later steps work on that table.

### Running and saving

- The steps are stored in the node's data, as a list of plain objects (type plus settings), so
  they're saved, exported and imported with the workflow like any other setting. Import cleans
  them like it cleans other node data: unknown step types are dropped with a note in the console.
- The node runs on the backend like every other node: its input file plus its steps in, a
  result file plus the values out. The run happens when the workflow runs or when the node
  is run on its own.
- **Live preview while editing:** changing a step reruns the node's steps on the backend
  (debounced) so the effects and preview update without pressing Run. This is the builder's
  call on exact behaviour, as long as it feels immediate on the coursework file (about 10,000
  buildings) and doesn't block the rest of the app.
- Changing a step makes the node, and everything after it, out of date, as changing any
  setting does today.

## Constraints

- Frontend: React 19 and Vite, plain JavaScript, @xyflow/react v12. Nodes are defined in
  `geoflow-project/src/nodes/registry.js` and `spatialNodes.js`. Settings panels are drawn from
  each node type's `params` (see `ParamFields.jsx`); the Filter node already has a custom
  conditions editor (`ConditionsField`) worth reusing for Keep rows.
- Backend: FastAPI, GeoPandas. Each node type has a handler in `geoflow-backend/spatial/nodes.py`;
  the Filter node's logic is in `spatial/filters.py`. Tables are passed between nodes as files
  (`dataframePath`, `vectorPath`).
- **Formulas must be read with the safe formula reader** in `spatial/raster_ops.py`
  (`evaluate`, an allow-listed `ast` walk), extended for columns and statistics, never `eval`.
- The Console lives in `components/LogPanel.jsx`, with its height handle and remembered height.
- User-facing wording: plain language, no dashes as punctuation, "and" rather than "&".
- Both light and dark themes.

## Calls made while writing (the owner can overrule)

- **Filter and Variable stay.** Keep rows overlaps the Filter node, and Rename or remove columns
  overlaps Variable, but both nodes stay: workflows already use them, and some people will
  prefer a node on the canvas. They're the canvas versions; Data steps is the pane version.
- **Preview needs the data first.** If the node feeding Data steps hasn't run yet, the Data tab
  says so and offers a button to run what comes before. It doesn't guess at columns.
- **The Data tab follows the selection.** Selecting another Data steps node switches the tab to
  it. Selecting something else leaves the tab on the last Data steps node, so clicking around
  the canvas doesn't lose your place.

## What's left to the builder

- Which palette group Data steps belongs to, and its icon.
- Exactly how the step editor looks in the pane: layout of step rows, the picker controls, how
  the preview table is drawn (it can reuse the Analysis window's tables).
- The exact list of functions allowed in formulas, beyond the statistics named above.
- How live preview is scheduled and cancelled.
- How the node card lists its steps when there are many.
