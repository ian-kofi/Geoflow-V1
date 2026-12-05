import geopandas as gpd, pandas as pd, pytest
from shapely.geometry import box
from spatial.common import Context, InputError
from spatial.variables import variable


def run(tmp_path, path, keep, becomes="geodataframe"):
    ctx = Context(node_type="VariableNode", params={"varName": "df", "becomes": becomes, "keepColumns": keep},
                  parents=[{"vectorPath" if path.endswith("json") else "dataframePath": path}], tag="t", location="", place=None,
                  safe_path=lambda p: p)
    return variable(ctx)


def test_no_columns_ticked_keeps_only_the_shapes(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    path = str(tmp_path / "b.geojson")
    gpd.GeoDataFrame({"h": [1.0], "name": ["a"]}, geometry=[box(0, 0, 1, 1)], crs=4326).to_file(path)
    out = run(tmp_path, path, "[]")
    kept = gpd.read_file(out["vectorPath"])
    assert list(kept.columns) == ["geometry"]
    assert "columns=[]" in out["details"]["Code"]


def test_no_columns_ticked_on_a_table_says_tick_one(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    path = str(tmp_path / "t.csv")
    pd.DataFrame({"a": [1], "b": [2]}).to_csv(path, index=False)
    with pytest.raises(InputError, match="Tick at least one"):
        run(tmp_path, path, "[]", becomes="dataframe")
