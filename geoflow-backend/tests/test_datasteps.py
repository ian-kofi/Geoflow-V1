import json, pytest
import geopandas as gpd, pandas as pd
from shapely.geometry import box
from spatial.common import Context, InputError, fill_values
from spatial.datasteps import data_steps, preview, run_steps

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
             {"id": "2", "type": "sort", "column": "height_MS", "descending": True},
             {"id": "3", "type": "keep", "formula": "height_MS > 25"}]
    out, _, report = run_steps(buildings(), steps, upto=1)
    assert len(out) == 4 and report[0].get("off")
    assert len(report) == 3 and report[2]["rowsAfter"] == 1

def test_off_step_after_failure_is_still_off():
    steps = [{"id": "1", "type": "sort", "column": "nope"}, {"id": "2", "type": "sort", "column": "x", "off": True}]
    _, _, report = run_steps(buildings(), steps)
    assert report[1]["ok"] and report[1]["off"]

def test_group_custom_name_and_clash():
    g = {"id": "1", "type": "group", "by": "borough", "stat": "sum", "column": "height_MS", "name": "total"}
    out, _, _ = run_steps(buildings(), [g])
    assert list(out.columns) == ["borough", "total"]
    _, _, report = run_steps(buildings(), [{**g, "name": "borough"}])
    assert "already the group column" in report[0]["error"]

def test_missing_with_no_columns_means_all():
    out, _, report = run_steps(buildings(), [{"id": "1", "type": "missing", "columns": [], "action": "drop"}])
    assert len(out) == 3 and report[0]["ok"] and "subset=[]" not in report[0]["code"]
    out, _, _ = run_steps(buildings(), [{"id": "1", "type": "missing", "columns": [], "action": "fill", "fill": 0}])
    assert list(out["height_MS"]) == [10.0, 20.0, 30.0, 0.0] and isinstance(out, gpd.GeoDataFrame)
    out, _, _ = run_steps(buildings(), [{"id": "1", "type": "missing", "columns": ["height_MS"], "action": "fill", "fill": "mean"}])
    assert list(out["height_MS"]) == [10.0, 20.0, 30.0, 20.0]

def test_half_made_steps_give_plain_errors():
    for step in [{"type": "keep"}, {"type": "value", "name": "a"}, {"type": "sort"},
                 {"type": "sort", "column": ["a"]}, {"type": "group", "by": [], "stat": "mean", "column": "height_MS"},
                 {"type": "column", "name": "geometry", "formula": "1"},
                 {"type": "value", "name": "t", "formula": "borough = 'A'"},
                 {"type": "value", "name": "t", "formula": "'abc'"}]:
        _, _, report = run_steps(buildings(), [{"id": "1", **step}])
        assert not report[0]["ok"] and report[0]["error"] and "Traceback" not in report[0]["error"], step

def test_unexpected_failure_is_a_plain_error():
    df = pd.DataFrame({"m": [1, "a", 2]})
    _, _, report = run_steps(df, [{"id": "1", "type": "sort", "column": "m"}])
    assert report[0]["error"] == "Couldn't run this step. Check its settings and the data."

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

def test_node_names_the_failed_step(tmp_path):
    ctx, _ = ctx_for(tmp_path, [{"id": "1", "type": "keep", "formula": "nope > 1"}])
    with pytest.raises(InputError, match=r"Step 1 \(Keep rows\): "):
        data_steps(ctx)

def test_preview_looks(tmp_path):
    _, parent = ctx_for(tmp_path, [])
    out = preview(parent, [], {}, None, "missing", lambda p: p)
    assert out["rowCount"] == 4 and len(out["rows"]) == 4
    assert any(r["column"] == "height_MS" and r["empty"] == 1 for r in out["look"])
    json.dumps(out)
    assert "geometry" not in out["rows"][0]

def test_preview_needs_data():
    with pytest.raises(InputError, match="Connect"):
        preview({}, [], {}, None, "rows", lambda p: p)

def test_fill_values():
    assert fill_values("Taller than {avg} m, {nope}", {"avg": 17.4012}) == "Taller than 17.4 m, {nope}"


def test_reports_carry_the_columns_going_into_each_step():
    steps = [{"id": "1", "type": "column", "name": "x", "formula": "height_MS * 2"},
             {"id": "2", "type": "columns", "remove": ["height_MS"], "rename": {}}]
    _, _, report = run_steps(buildings(), steps)
    assert report[0]["columnsBefore"] == ["height_MS", "borough"]
    assert report[1]["columnsBefore"] == ["height_MS", "borough", "x"]


def test_reports_carry_the_value_names_known_before_each_step():
    steps = [{"id": "1", "type": "value", "name": "avg", "formula": "mean(height_MS)"},
             {"id": "2", "type": "keep", "formula": "height_MS > avg"},
             {"id": "3", "type": "value", "name": "top", "formula": "max(height_MS)"}]
    _, _, report = run_steps(buildings(), steps, {"given": 1})
    assert report[0]["valuesBefore"] == ["given"]
    assert report[1]["valuesBefore"] == ["given", "avg"]
    assert report[2]["valuesBefore"] == ["given", "avg"]
