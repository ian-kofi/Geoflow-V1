import json, pytest
import geopandas as gpd
from shapely.geometry import box
from spatial.common import Context, InputError
from spatial.filters import filter_rows


def ctx_for(tmp_path, value, values, column="height_MS"):
    gdf = gpd.GeoDataFrame({"height_MS": [10.0, 20.0, 30.0], "borough": ["A", "A", "B"]},
                           geometry=[box(i, 0, i + 1, 1) for i in range(3)], crs=4326)
    path = str(tmp_path / "b.geojson")
    gdf.to_file(path, driver="GeoJSON")
    cond = [{"column": column, "op": ">" if column == "height_MS" else "=", "value": value}]
    return Context(node_type="FilterNode", params={"conditions": json.dumps(cond), "match": "all"},
                   parents=[{"vectorPath": path, "values": values}], tag="t4", location=None, place=None)


def test_filter_uses_a_value(tmp_path):
    result = filter_rows(ctx_for(tmp_path, "avg_height", {"avg_height": 20.0}))
    assert gpd.read_file(result["vectorPath"])["height_MS"].tolist() == [30.0]
    assert result["values"] == {"avg_height": 20.0}
    assert "avg_height" in result["details"]["Code"] and "'avg_height'" not in result["details"]["Code"]


def test_filter_unknown_name_says_so(tmp_path):
    with pytest.raises(InputError, match="no value named 'avg_hieght'.*avg_height"):
        filter_rows(ctx_for(tmp_path, "avg_hieght", {"avg_height": 20.0}))
    with pytest.raises(InputError, match="no values from earlier steps"):
        filter_rows(ctx_for(tmp_path, "avg_hieght", {}))


def test_text_column_ignores_value_names(tmp_path):
    result = filter_rows(ctx_for(tmp_path, "A", {"A": 1.0}, column="borough"))
    assert len(gpd.read_file(result["vectorPath"])) == 2
    assert "'A'" in result["details"]["Code"]
