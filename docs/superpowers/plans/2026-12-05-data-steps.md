# Data steps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "Data steps" node whose ordered calculation and cleaning steps are edited in a Data tab next to the Console, with named values that later nodes can use.

**Architecture:** The steps live in the node's `steps` setting (JSON), so they save, export and run like any setting. The backend runs them with a new safe formula reader over pandas and GeoPandas (never `eval`), returns the changed data plus `values` and a per-step report, and offers a preview endpoint the pane calls while editing. Values ride along in each result (`result.values`), so Filter, Chart and Interactive Map can use them by name.

**Tech Stack:** FastAPI, pandas, GeoPandas, pytest (backend). React 19, Vite, @xyflow/react v12, `node --test` for plain JS logic (frontend). Playwright (msedge) for the end-to-end check.

**Spec:** `docs/superpowers/specs/2026-12-05-data-steps-design.md`

## Global Constraints

- User-facing wording in plain language, no dashes as punctuation, "and" rather than "&".
- Formulas are never passed to `eval` or `exec`: only the allow-listed `ast` walk in `spatial/formulas.py`.
- Both light and dark themes; reuse the existing CSS tokens (`--bg`, `--panel`, `--border`, `--text`, `--muted`, `--primary`).
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Work stays on branch `fix-import-drafts`.
- Backend tests: `cd geoflow-backend && .venv/Scripts/python.exe -m pytest tests -q`. Frontend logic tests: `cd geoflow-project && node --test src/workflow/`. Build: `cd geoflow-project && npm run build`.
- No new runtime dependencies. `pytest` goes in a new `geoflow-backend/requirements-dev.txt`.

## The step format (shared by frontend and backend)

Every step is a plain object with `id` (string) and `type`, and may have `off: true` (skipped).

| type | fields | example |
|---|---|---|
| `column` | `name`, `formula` | `{name: 'height_ft', formula: 'height_MS * 3.28'}` |
| `value` | `name`, `formula` (must give one number) | `{name: 'avg_height', formula: 'mean(height_MS)'}` |
| `keep` | `formula` (true or false per row) | `{formula: 'height_MS > avg_height'}` |
| `missing` | `columns` (list, empty means all), `action` `'drop'` or `'fill'`, `fill` `'0'`, `'mean'`, `'median'` or a number as text | |
| `columns` | `remove` (list), `rename` (object old to new) | |
| `group` | `by`, `stat`, `column`, `name` (optional; default `<stat>_<column>`) | |
| `sort` | `column`, `descending` (bool) | |

Formulas: column names, value names, numbers, quoted text, `+ - * / ** %`, `> >= < <= == != =` (a single `=` means equals), `and`, `or`, `not`, parentheses, column names in backticks when they aren't plain names. Functions: statistics `mean median min max sum count std` (one column, gives a number) and `percentile(col, p)`; per row `abs round log log10 sqrt exp`, `contains(col, 'text')`, `isempty(col)`.

## Review Focus

- Column names with spaces or symbols (`` `Height (m)` ``): must work in formulas, not error.
- A Value over no rows (everything removed earlier): must say so in words, not give `nan`.
- Keep rows that removes every row: the node must fail with "No rows are left after step N", not write an empty file.
- Arithmetic on a text column (`name * 2`): must say "'name' holds text", not show a pandas traceback.
- A Value named like an existing column: must be refused with a clear message, since `height_MS > height_MS` would silently mean the wrong thing.

---

### Task 1: Safe formulas over tables

**Files:**
- Create: `geoflow-backend/spatial/formulas.py`
- Create: `geoflow-backend/tests/__init__.py` (empty), `geoflow-backend/tests/test_formulas.py`
- Create: `geoflow-backend/requirements-dev.txt` (`pytest`)

**Interfaces:**
- Produces: `evaluate_frame(expression: str, frame: pandas.DataFrame, values: dict[str, float]) -> pandas.Series | float`, raising `spatial.common.InputError` with a plain message on any problem. `formula_names(expression: str) -> set[str]` (column and value names used). `pandas_code(expression: str, values: set[str]) -> str` (the expression written with `df['col']`, `df['col'].mean()` and value names as Python names).

- [ ] **Step 1: Install pytest and write the failing tests**

Run: `cd geoflow-backend && .venv/Scripts/python.exe -m pip install pytest`

```python
import pandas as pd, pytest
from spatial.common import InputError
from spatial.formulas import evaluate_frame, pandas_code

DF = pd.DataFrame({"height_MS": [10.0, 20.0, 30.0, None], "name": ["a", "tower", "b", "c"], "Height (m)": [1, 2, 3, 4]})

def test_arithmetic_makes_a_column():
    assert list(evaluate_frame("height_MS * 2", DF, {}).fillna(-1)) == [20, 40, 60, -1]

def test_statistic_gives_a_number():
    assert evaluate_frame("mean(height_MS)", DF, {}) == 20.0
    assert evaluate_frame("percentile(height_MS, 50)", DF, {}) == 20.0

def test_value_names_and_single_equals():
    assert list(evaluate_frame("height_MS > avg", DF, {"avg": 15})) == [False, True, True, False]
    assert list(evaluate_frame("name = 'tower'", DF, {})) == [False, True, False, False]

def test_backticks_for_awkward_names():
    assert list(evaluate_frame("`Height (m)` + 1", DF, {})) == [2, 3, 4, 5]

def test_text_and_empty_helpers():
    assert list(evaluate_frame("contains(name, 'TOW')", DF, {})) == [False, True, False, False]
    assert list(evaluate_frame("isempty(height_MS)", DF, {})) == [False, False, False, True]

@pytest.mark.parametrize("bad, words", [
    ("name * 2", "'name' holds text"),
    ("nope + 1", "no column or value named 'nope'"),
    ("__import__('os')", "is not allowed"),
    ("height_MS +", "Couldn't read"),
])
def test_plain_errors(bad, words):
    with pytest.raises(InputError, match=words):
        evaluate_frame(bad, DF, {})

def test_pandas_code():
    assert pandas_code("height_MS > avg", {"avg"}) == "df['height_MS'] > avg"
    assert pandas_code("mean(height_MS)", set()) == "df['height_MS'].mean()"
```

- [ ] **Step 2: Run them to see them fail**

Run: `.venv/Scripts/python.exe -m pytest tests/test_formulas.py -q`
Expected: FAIL, `ModuleNotFoundError: spatial.formulas`

- [ ] **Step 3: Implement `spatial/formulas.py`**

Follow the allow-listed `ast` walk of `raster_ops.evaluate` (same operator tables), but over pandas Series. Before parsing, swap each backtick name for a placeholder Python name and map it back, and turn a lone `=` (not part of `==`, `<=`, `>=`, `!=`) into `==`. A name resolves to a column first, then a value; anything else is "There's no column or value named 'x'. Columns: …". Arithmetic on a non-numeric column raises "'name' holds text, so it can't be used in a calculation." `and`/`or`/`not` map to `&`/`|`/`~`. A `SyntaxError` becomes "Couldn't read 'height_MS +'. Check for a missing number or bracket."

- [ ] **Step 4: Run the tests until they pass**

Run: `.venv/Scripts/python.exe -m pytest tests/test_formulas.py -q`
Expected: all pass

- [ ] **Step 5: Commit**

```bash
git add geoflow-backend/spatial/formulas.py geoflow-backend/tests geoflow-backend/requirements-dev.txt
git commit -m "Safe formulas over tables, for Data steps"
```

---

### Task 2: Running a list of steps

**Files:**
- Create: `geoflow-backend/spatial/datasteps.py`
- Create: `geoflow-backend/tests/test_datasteps.py`

**Interfaces:**
- Consumes: `evaluate_frame`, `formula_names`, `pandas_code` (Task 1).
- Produces: `run_steps(frame, steps: list[dict], values: dict[str, float] | None = None, upto: int | None = None) -> tuple[frame, dict[str, float], list[dict]]`. Returns the frame after the last step run (or after step index `upto`), all values (incoming plus made), and one report per step: `{"id", "ok": bool, "error": str | None, "rowsBefore": int, "rowsAfter": int, "value": float | None, "code": str}`. Steps after a failed one get `{"ok": False, "error": "Not run: an earlier step has a problem."}`. Off steps get `{"ok": True, "off": True}` and change nothing. A `group` step turns a GeoDataFrame into a plain DataFrame.

- [ ] **Step 1: Write the failing tests**

```python
import geopandas as gpd, pandas as pd
from shapely.geometry import box
from spatial.datasteps import run_steps

def buildings():
    return gpd.GeoDataFrame({"height_MS": [10.0, 20.0, 30.0, None], "borough": ["A", "A", "B", "B"]},
                            geometry=[box(i, 0, i + 1, 1) for i in range(4)], crs=4326)

def test_coursework_question():
    steps = [{"id": "1", "type": "value", "name": "avg_height", "formula": "mean(height_MS)"},
             {"id": "2", "type": "keep", "formula": "height_MS > avg_height"}]
    out, values, report = run_steps(buildings(), steps)
    assert values == {"avg_height": 20.0}
    assert list(out["height_MS"]) == [30.0]
    assert report[1]["rowsBefore"] == 4 and report[1]["rowsAfter"] == 1
    assert report[0]["code"] == "avg_height = df['height_MS'].mean()"
    assert isinstance(out, gpd.GeoDataFrame)

def test_column_missing_rename_sort_group():
    steps = [{"id": "1", "type": "column", "name": "height_ft", "formula": "height_MS * 3.28"},
             {"id": "2", "type": "missing", "columns": ["height_MS"], "action": "fill", "fill": "mean"},
             {"id": "3", "type": "columns", "remove": [], "rename": {"borough": "area"}},
             {"id": "4", "type": "sort", "column": "height_MS", "descending": True},
             {"id": "5", "type": "group", "by": "area", "stat": "mean", "column": "height_MS"}]
    out, _, report = run_steps(buildings(), steps)
    assert all(r["ok"] for r in report)
    assert list(out.columns) == ["area", "mean_height_MS"] and not isinstance(out, gpd.GeoDataFrame)
    assert list(out["mean_height_MS"]) == [15.0, 25.0]

def test_off_steps_and_upto():
    steps = [{"id": "1", "type": "keep", "formula": "height_MS > 15", "off": True},
             {"id": "2", "type": "sort", "column": "height_MS", "descending": True}]
    out, _, report = run_steps(buildings(), steps, upto=0)
    assert len(out) == 4 and report[0].get("off")

def test_error_stops_later_steps():
    steps = [{"id": "1", "type": "column", "name": "x", "formula": "nope * 2"},
             {"id": "2", "type": "sort", "column": "height_MS"}]
    _, _, report = run_steps(buildings(), steps)
    assert not report[0]["ok"] and "nope" in report[0]["error"]
    assert report[1]["error"] == "Not run: an earlier step has a problem."

def test_value_over_no_rows_is_explained():
    steps = [{"id": "1", "type": "keep", "formula": "height_MS > 100"},
             {"id": "2", "type": "value", "name": "avg", "formula": "mean(height_MS)"}]
    _, _, report = run_steps(buildings(), steps)
    assert "no rows" in report[1]["error"]

def test_value_named_like_a_column_is_refused():
    steps = [{"id": "1", "type": "value", "name": "height_MS", "formula": "mean(height_MS)"}]
    _, _, report = run_steps(buildings(), steps)
    assert "already a column" in report[0]["error"]
```

- [ ] **Step 2: Run them to see them fail**

Run: `.venv/Scripts/python.exe -m pytest tests/test_datasteps.py -q`
Expected: FAIL, `ModuleNotFoundError: spatial.datasteps`

- [ ] **Step 3: Implement `run_steps` in `spatial/datasteps.py`**

One small function per step type, looked up in a dict, each taking `(frame, step, values)` and returning `(frame, value_or_None, code)`. Names for new columns and values must be plain names (letters, digits, underscores, not starting with a digit): otherwise "Name it with letters, numbers and underscores, like height_ft." A `value` formula that gives a Series is refused: "A value has to be one number. Use a statistic like mean(height_MS)." A value that is NaN gives "avg has no value: there are no rows with height_MS left." A value name that's already a column is refused: "height_MS is already a column. Pick another name for the value." The code line for each type is the matching pandas line from the spec's table, built with `pandas_code`.

- [ ] **Step 4: Run the tests until they pass**

Run: `.venv/Scripts/python.exe -m pytest tests -q`
Expected: all pass

- [ ] **Step 5: Commit**

```bash
git add geoflow-backend/spatial/datasteps.py geoflow-backend/tests/test_datasteps.py
git commit -m "Run a list of data steps: columns, values, keep rows, missing values, rename, group, sort"
```

---

### Task 3: The Data steps node and the preview endpoint

**Files:**
- Modify: `geoflow-backend/spatial/common.py` (Context gets `values()`; add `fill_values`)
- Modify: `geoflow-backend/spatial/datasteps.py` (add `data_steps(ctx)` and `preview(...)`)
- Modify: `geoflow-backend/spatial/nodes.py` (HANDLERS: `"DataStepsNode": data_steps`)
- Modify: `geoflow-backend/main.py` (add `POST /data-steps/preview`)
- Modify: `geoflow-backend/tests/test_datasteps.py`

**Interfaces:**
- Consumes: `run_steps` (Task 2).
- Produces:
  - `Context.values() -> dict[str, float]`: the `values` dicts of all parents merged, later parents winning.
  - `fill_values(text: str, values: dict) -> str`: replaces `{name}` with the value, rounded to 2 decimal places and without trailing zeros; unknown names are left as written.
  - `data_steps(ctx) -> dict`: reads the first table (`dataframePath`) or shapes (`exportPath`, then `VECTOR_KEYS`) connected, and `steps` from `ctx.text("steps")` as JSON (unreadable means none). Shapes out: `vector_result(out, "steps", ctx.tag, details=...)`. Table out: CSV in `TABLE_DIR` as `steps_<tag>.csv` with `dataframePath`, `tablePath`, `columns`. Both add `"values": <all values>`, `"steps": <reports>` and `details` `{"Steps": "<n> steps", "Rows": "<after> of <before>"}` plus one detail line per value (`"avg_height": "17.4"`). A failed step raises `InputError("Step 2 (Keep rows): <its error>")`. No rows left raises `InputError("No rows are left after step 2, so there is nothing to pass on.")`.
  - `preview(parent: dict, steps: list, values: dict, upto: int | None, look: str, safe_path) -> dict`: `{"steps": reports, "values": values, "columns": [...], "rowCount": int, "rows": first 20 rows as a list of dicts (geometry left out), "look": table or None}` where `look` is one of `"info"` (column, type, non-empty count), `"missing"` (column, empty count, percent), `"describe"` (the Analysis window's numeric summary, reusing `inspect._columns_summary`), or `"rows"` (no extra table).
  - `POST /data-steps/preview` body `{"parent": result, "steps": [...], "values": {...}, "upto": int|null, "look": str}` returns `preview(...)` with paths checked by `_within(..., "files")`; `InputError` becomes 400 with `{"detail": message}`.

- [ ] **Step 1: Write the failing tests** (in `test_datasteps.py`)

```python
from spatial.common import Context, InputError, fill_values
from spatial.datasteps import data_steps, preview

def ctx_for(tmp_path, steps, values=None):
    path = tmp_path / "b.geojson"; buildings().to_file(path)
    parent = {"vectorPath": str(path), "values": values or {}}
    return Context(node_type="DataStepsNode", params={"steps": json.dumps(steps)}, parents=[parent],
                   tag="t1", location=None, place=None), parent

def test_node_passes_values_on(tmp_path):
    ctx, _ = ctx_for(tmp_path, [{"id": "1", "type": "value", "name": "avg", "formula": "mean(height_MS)"}])
    result = data_steps(ctx)
    assert result["values"] == {"avg": 20.0} and result["vectorPath"]

def test_node_fails_when_no_rows_are_left(tmp_path):
    ctx, _ = ctx_for(tmp_path, [{"id": "1", "type": "keep", "formula": "height_MS > 100"}])
    with pytest.raises(InputError, match="No rows are left after step 1"):
        data_steps(ctx)

def test_preview_looks(tmp_path):
    _, parent = ctx_for(tmp_path, [])
    out = preview(parent, [], {}, None, "missing", lambda p: p)
    assert out["rowCount"] == 4 and len(out["rows"]) == 4
    assert any(r["column"] == "height_MS" and r["empty"] == 1 for r in out["look"])

def test_fill_values():
    assert fill_values("Taller than {avg} m, {nope}", {"avg": 17.4012}) == "Taller than 17.4 m, {nope}"
```

(Add `import json, pytest` at the top of the file.)

- [ ] **Step 2: Run them to see them fail**

Run: `.venv/Scripts/python.exe -m pytest tests -q`
Expected: FAIL on the new imports

- [ ] **Step 3: Implement `Context.values`, `fill_values`, `data_steps`, `preview`, the HANDLERS entry and the endpoint**

- [ ] **Step 4: Run the tests until they pass, then check the endpoint by hand**

Run: `.venv/Scripts/python.exe -m pytest tests -q` (all pass), then with uvicorn on 8000:
`curl -s -X POST localhost:8000/data-steps/preview -H "Content-Type: application/json" -d "{\"parent\":{},\"steps\":[],\"look\":\"rows\"}"`
Expected: a 400 with a plain `detail` saying to connect data.

- [ ] **Step 5: Commit**

```bash
git add geoflow-backend
git commit -m "Data steps node and live preview endpoint"
```

---

### Task 4: Values in Filter and Chart titles

**Files:**
- Modify: `geoflow-backend/spatial/filters.py`
- Modify: `geoflow-backend/spatial/charts.py:141,159`
- Create: `geoflow-backend/tests/test_values_downstream.py`

**Interfaces:**
- Consumes: `Context.values()`, `fill_values` (Task 3).
- Produces: Filter conditions whose value is a value name compare against that number (numeric columns only); Filter's result carries `"values": ctx.values()` so values keep travelling; the Code detail shows the name (`df['height_MS'] > avg_height`). Chart titles go through `fill_values`.

- [ ] **Step 1: Write the failing tests**

```python
def test_filter_uses_a_value(tmp_path):
    # a vector parent with values {"avg_height": 20.0}; conditions [{"column": "height_MS", "op": ">", "value": "avg_height"}]
    result = filter_rows(ctx)
    assert gpd.read_file(result["vectorPath"])["height_MS"].tolist() == [30.0]
    assert result["values"] == {"avg_height": 20.0}
    assert "avg_height" in result["details"]["Code"]

def test_filter_unknown_name_says_so(tmp_path):
    # value "avg_hieght", no such value
    with pytest.raises(InputError, match="no value named 'avg_hieght'"):
        filter_rows(ctx)
```

(Build the context with the same helper pattern as Task 3's `ctx_for`.)

- [ ] **Step 2: Run them to see them fail**

Run: `.venv/Scripts/python.exe -m pytest tests/test_values_downstream.py -q`
Expected: FAIL, the comparison raises "compare it with a number"

- [ ] **Step 3: Implement**

In `_number`, before failing, look the text up in the values passed down from `filter_rows` (thread `values` through `_mask` and `_test`); the error for an unknown name is "There's no value named 'avg_hieght'. Values from earlier steps: avg_height." (or "There are no values from earlier steps." when none). Add `"values": ctx.values()` to all three Filter result shapes. In `charts.py`, wrap both title lines in `fill_values(..., ctx.values())`.

- [ ] **Step 4: Run all backend tests**

Run: `.venv/Scripts/python.exe -m pytest tests -q`
Expected: all pass

- [ ] **Step 5: Commit**

```bash
git add geoflow-backend
git commit -m "Filter conditions and chart titles can use values from earlier steps"
```

---

### Task 5: Steps in the browser: the node and the step logic

**Files:**
- Create: `geoflow-project/src/workflow/dataSteps.js`
- Create: `geoflow-project/src/workflow/dataSteps.test.js`
- Modify: `geoflow-project/src/nodes/spatialNodes.js` (add `DataStepsNode`)
- Modify: `geoflow-project/src/workflow/useWorkflowRunner.js` (nothing to change if `steps` is a plain param: confirm `paramValues` and `callBackend` send it)

**Interfaces:**
- Produces (`dataSteps.js`):
  - `STEP_TYPES: [type, label][]` in this order: `['column','New column'], ['value','Value'], ['keep','Keep rows'], ['missing','Missing values'], ['columns','Rename or remove columns'], ['group','Summarise by group'], ['sort','Sort']`.
  - `parseSteps(text: string) -> Step[]`: JSON list; drops entries that aren't objects or have an unknown `type`; never throws.
  - `newStep(type) -> Step` with a fresh `id` and empty fields.
  - `stepWords(step) -> string`: e.g. `New column height_ft = height_MS * 3.28`, `Value avg_height = mean(height_MS)`, `Keep rows height_MS > avg_height`, `Fill empty height_MS with the mean`, `Sort by height_MS, largest first`.
  - `pickedFormula(parts) -> string` and `formulaParts(formula) -> parts | null`, where `parts` is `{left, op, right}` for New column (op one of `+ - * /`) and `{stat, column, p?}` for Value. `formulaParts` returns null for anything the picker can't show, so a typed formula stays typed.
  - `keepFormula(conditions, match) -> string` and `keepConditions(formula) -> {conditions, match} | null`, using the Filter node's `{column, op, value}` rows; text values are quoted, numbers and value names aren't.
  - `valueNames(results: object[]) -> string[]`: the sorted keys of every result's `values`.
- Produces (`DataStepsNode`): `accepts: ['table','vector']`, `produces: ['table','vector']`, `category: 'process'`, `icon: 'calculator'`, `settingsInPanel: true`, `defaults: { steps: '' }`, `params: [{ key: 'steps', label: 'Steps', type: 'datasteps' }]`, `summary: (d) => ` the count and the first two `stepWords`, or `'No steps yet'`. Description in plain words: "Calculations and clean-up for a table or shapes, kept in one place: new columns, values like the average height, keeping rows, filling gaps, renaming, summarising by group and sorting. Edit them in the Data tab under the canvas."

- [ ] **Step 1: Write the failing tests** (`node:test` and `node:assert`)

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSteps, stepWords, formulaParts, pickedFormula, keepFormula, keepConditions, valueNames } from './dataSteps.js';

test('parseSteps drops what it cannot use', () => {
  assert.deepEqual(parseSteps('not json'), []);
  assert.equal(parseSteps('[{"id":"1","type":"sort","column":"a"},{"type":"rm -rf"},3]').length, 1);
});
test('picker and formula round trip', () => {
  assert.equal(pickedFormula({ left: 'height_MS', op: '*', right: '3.28' }), 'height_MS * 3.28');
  assert.deepEqual(formulaParts('height_MS * 3.28'), { left: 'height_MS', op: '*', right: '3.28' });
  assert.deepEqual(formulaParts('percentile(height_MS, 90)'), { stat: 'percentile', column: 'height_MS', p: '90' });
  assert.equal(formulaParts('(a + b) * 2'), null);
});
test('keep rows round trip', () => {
  const f = keepFormula([{ column: 'height_MS', op: '>', value: 'avg_height' }, { column: 'name', op: '=', value: 'tower' }], 'all');
  assert.equal(f, "height_MS > avg_height and name == 'tower'");
  assert.deepEqual(keepConditions(f).conditions[1], { column: 'name', op: '=', value: 'tower' });
});
test('words and value names', () => {
  assert.equal(stepWords({ type: 'value', name: 'avg_height', formula: 'mean(height_MS)' }), 'Value avg_height = mean(height_MS)');
  assert.deepEqual(valueNames([{ values: { b: 1 } }, { values: { a: 2 } }, {}]), ['a', 'b']);
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test src/workflow/`
Expected: FAIL, cannot find `dataSteps.js`

- [ ] **Step 3: Implement `dataSteps.js` and add `DataStepsNode` to `spatialNodes.js`**

- [ ] **Step 4: Run the tests and the build**

Run: `node --test src/workflow/` (all pass), then `npm run build` (builds; the node catalogue regenerates with Data steps in it).

- [ ] **Step 5: Commit**

```bash
git add geoflow-project/src/workflow/dataSteps.js geoflow-project/src/workflow/dataSteps.test.js geoflow-project/src/nodes/spatialNodes.js geoflow-project/NODES.md
git commit -m "Data steps node and the step logic in the browser"
```

---

### Task 6: The Data tab

**Files:**
- Modify: `geoflow-project/src/components/LogPanel.jsx` (tabs: Console and Data; keeps the height handle)
- Create: `geoflow-project/src/components/DataStepsPane.jsx` (the step list, editors, Look buttons and preview)
- Modify: `geoflow-project/src/components/ParamFields.jsx` (case `'datasteps'`: the step words as a list and an **Edit steps** button)
- Modify: `geoflow-project/src/App.jsx` (remember the last selected Data steps node; `ui.editSteps(id)`)
- Modify: `geoflow-project/src/uiContext.js` (default `editSteps: () => {}`)
- Modify: `geoflow-project/src/index.css`

**Interfaces:**
- Consumes: everything in `dataSteps.js` (Task 5); `POST /data-steps/preview` (Task 3); `useWorkflow().updateParam(nodeId, 'steps', json)` to save, which already marks the node and what follows out of date.
- Produces: `ui.editSteps(nodeId)` opens the pane on the Data tab for that node. `LogPanel` props become `{ dataNodeId, openData }`, where `openData` is `{ n: number }` and a change opens the Data tab. `DataStepsPane({ nodeId })`.

Behaviour to build (from the spec; exact layout is the builder's call):

- Tabs `Console | Data` in the pane's bar. The Data tab title includes the input's name, as `Data: <label of the connected node>`.
- `App` keeps `dataNodeId`: set when a DataStepsNode is selected, kept when something else is selected, cleared if that node is deleted. Selecting a Data steps node doesn't force the tab open; **Edit steps** does.
- Step rows: number, words (`stepWords`), its effect from the latest preview (`→ 17.4`, `→ 4,212 of 10,000 rows`, or the error in `--danger-text`), and buttons to turn it off or on, move it up or down, and remove it. Clicking a row selects it; the preview shows the data after the selected step (`upto`).
- Editing a row opens its editor under it. New column and Value have **Pick** and **Type** modes: Pick uses column selects (the columns from the preview) plus the operation or statistic; Type is a text input. Switching from Type to Pick uses `formulaParts`; when it returns null, Pick shows "This formula is too complex for the picker" and stays on Type. Keep rows uses the Filter node's rows (`column`, `op`, `value`) with value names offered in a `datalist`, via `keepFormula` and `keepConditions`.
- **+ Add step** opens a menu of `STEP_TYPES`.
- **Look** buttons: First rows (default), Info, Missing values, Describe. The preview area shows that table, at most 20 rows, with a line `Showing 20 of 10,000 rows`.
- A **Python** toggle shows each report's `code` under its row; remembered in `localStorage['geoflow:show-python']`, off by default.
- Preview requests: 400 ms after the last change, aborting the one before. Sent with the parent's saved result (the connected node's `data.result`), the steps, the merged `values` of that parent's result, `upto` and `look`. If the connected node has no result yet, show "Run the step before this first, to see its data." and a **Run it** button (`useWorkflow().runNode(parentId)`).
- With no Data steps node remembered, the Data tab says: "Add a Data steps node, from the palette or by right-clicking the canvas, to calculate and clean data here."

- [ ] **Step 1: Write the end-to-end check** (`scratchpad/data_tab_e2e.py`, Playwright, msedge)

The check: build a workflow by writing `geoflow:workflow:v1` with an Upload File node already holding a result for a small GeoJSON of 6 buildings (heights 10, 20, 30, 40, 50, 60 and one empty), connected to a Data steps node. Then:
- select the Data steps node, press **Edit steps**: the Data tab is open and shows "First rows" with 7 rows;
- add a Value step by picking `mean` of `height_MS`, named `avg_height`: its row shows `→ 35`;
- add Keep rows `height_MS > avg_height` with the picker: its row shows `→ 3 of 7 rows`;
- switch the Value step to Type, then back to Pick: the picks are unchanged;
- type `(height_MS + 1) * 2` in a New column step, switch to Pick: the "too complex" message shows and the text is kept;
- turn on Python: the Keep rows row shows `df[df['height_MS'] > avg_height]`;
- reload: the steps are still there;
- screenshots of the pane in light and dark.

- [ ] **Step 2: Run it to see it fail**

Run: `<scratchpad venv python> data_tab_e2e.py`
Expected: FAIL, no Edit steps button

- [ ] **Step 3: Build the tab, the pane and the Edit steps button**

- [ ] **Step 4: Run the check and the build until both pass; look at both screenshots**

- [ ] **Step 5: Commit**

```bash
git add geoflow-project/src
git commit -m "Data tab next to the Console for editing Data steps, with live preview"
```

---

### Task 7: Values in the browser, and the coursework question end to end

**Files:**
- Modify: `geoflow-project/src/components/ParamFields.jsx` (ConditionsField value input gets a `datalist` of value names from connected results, via `valueNames`)
- Modify: `geoflow-project/src/App.jsx:283` (Interactive Map title through `fillValues`)
- Modify: `geoflow-project/src/workflow/dataSteps.js` and its test (add `fillValues(text, values)` matching the backend's `fill_values`)
- Modify: `geoflow-project/src/App.jsx` `sanitize`/`onImport` (each DataStepsNode's `steps` is rewritten as `JSON.stringify(parseSteps(...))`; if any were dropped, the import log line adds `Dropped <n> data steps that couldn't be read.`)

**Interfaces:**
- Consumes: `valueNames` (Task 5), result `values` (Tasks 3 and 4).
- Produces: `fillValues(text: string, values: object) -> string`, same rules as `fill_values` (2 decimal places, no trailing zeros, unknown names left as written).

- [ ] **Step 1: Add the failing unit test and the end-to-end check**

```js
test('fillValues matches the backend', () => {
  assert.equal(fillValues('Taller than {avg} m, {nope}', { avg: 17.4012 }), 'Taller than 17.4 m, {nope}');
});
```

End to end (`scratchpad/coursework_e2e.py`, with the backend running): Upload File with the real `nyc_buildings.geojson` (find it with a search of the user's folders; if it can't be found, use a generated file of 1,000 buildings), then Data steps (Value `avg_height = mean(height_MS)`, Keep rows `height_MS > avg_height`), then Interactive Map titled `Buildings taller than {avg_height} m`; and a separate Filter fed by the Data steps node with `height_MS > avg_height`. Run the workflow. Expect: every node done, the map title shows the number, the Filter keeps the same row count as the Keep rows step, the Filter's value box offers `avg_height`.

- [ ] **Step 2: Run them to see them fail**

- [ ] **Step 3: Implement `fillValues`, the datalist and the title**

- [ ] **Step 4: Run the unit tests, the backend tests, the end-to-end checks and the build**

Run: `node --test src/workflow/`, `.venv/Scripts/python.exe -m pytest tests -q`, both e2e scripts, `npm run build`. Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add geoflow-project/src
git commit -m "Values from Data steps in Filter suggestions and Interactive Map titles"
```
