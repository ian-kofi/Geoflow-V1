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
