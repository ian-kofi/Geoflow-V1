import geopandas as gpd, pandas as pd, pytest
from shapely.geometry import Point, box
from spatial.common import Context, InputError
from spatial.joins import join


def run(tmp_path, left, right, **params):
    paths = {}
    for side, frame in (("left", left), ("right", right)):
        if isinstance(frame, gpd.GeoDataFrame):
            paths[side] = {"vectorPath": str(tmp_path / f"{side}.geojson"), "_input": side}
            frame.to_file(paths[side]["vectorPath"])
        else:
            paths[side] = {"dataframePath": str(tmp_path / f"{side}.csv"), "_input": side}
            frame.to_csv(paths[side]["dataframePath"], index=False)
    ctx = Context(node_type="JoinNode", params=params, parents=[paths["left"], paths["right"]], tag="t",
                  location="", place=None, safe_path=lambda p: p)
    return join(ctx)


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    areas = gpd.GeoDataFrame({"area": ["A", "B", "C"]}, geometry=[box(0, 0, 1, 1), box(1, 0, 2, 1), box(5, 5, 6, 6)], crs=4326)
    points = gpd.GeoDataFrame({"h": [10.0, 20.0, 30.0], "code": [1, 2, 9]},
                              geometry=[Point(0.5, 0.5), Point(0.2, 0.3), Point(1.5, 0.5)], crs=4326)
    return areas, points


def test_points_within_areas(tmp_path, data):
    areas, points = data
    r = run(tmp_path, points, areas, joinBy="location", predicate="within", how="left")
    out = gpd.read_file(r["vectorPath"])
    assert sorted(out["area"]) == ["A", "A", "B"]
    assert "index_right" not in r["columns"]
    assert "gpd.sjoin" in r["details"]["Code"]


def test_inner_drops_areas_with_no_points(tmp_path, data):
    areas, points = data
    r = run(tmp_path, areas, points, joinBy="location", predicate="intersects", how="inner")
    assert r["featureCount"] == 3 and "C" not in set(gpd.read_file(r["vectorPath"])["area"])


def test_count_and_mean_per_area(tmp_path, data):
    areas, points = data
    r = run(tmp_path, areas, points, joinBy="location", predicate="intersects", summarise="count")
    out = gpd.read_file(r["vectorPath"]).set_index("area")
    assert out["match_count"].to_dict() == {"A": 2, "B": 1, "C": 0}
    r = run(tmp_path, areas, points, joinBy="location", predicate="intersects", summarise="mean", summaryColumn="h")
    out = gpd.read_file(r["vectorPath"]).set_index("area")
    assert out.loc["A", "mean_h"] == 15 and out.loc["B", "mean_h"] == 30 and pd.isna(out.loc["C", "mean_h"])


def test_nearest_with_max_distance_in_metres(tmp_path, data):
    areas, points = data
    far = gpd.GeoDataFrame({"name": ["x"]}, geometry=[Point(0.5, 0.501)], crs=4326)  # about 110 m north of the first point
    r = run(tmp_path, points, far, joinBy="location", predicate="nearest", how="inner", maxDistance=500)
    out = gpd.read_file(r["vectorPath"])
    assert len(out) == 1 and 100 < out["distance_m"][0] < 120


def test_table_joined_to_shapes_by_column(tmp_path, data):
    _, points = data
    table = pd.DataFrame({"code": ["1", "2"], "label": ["one", "two"]})  # text codes, number codes on the left
    r = run(tmp_path, points, table, joinBy="column", leftColumn="code", rightColumn="code", how="inner")
    out = gpd.read_file(r["vectorPath"])
    assert sorted(out["label"]) == ["one", "two"]


def test_column_join_count_keeps_every_left_row(tmp_path, data):
    _, points = data
    table = pd.DataFrame({"code": [1, 1, 2]})
    r = run(tmp_path, points, table, joinBy="column", leftColumn="code", rightColumn="code", summarise="count")
    out = gpd.read_file(r["vectorPath"]).set_index("code")
    assert out["match_count"].to_dict() == {1: 2, 2: 1, 9: 0}


def test_two_tables_give_a_table(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    r = run(tmp_path, pd.DataFrame({"k": [1, 2]}), pd.DataFrame({"k": [2], "v": [5]}), joinBy="column",
            leftColumn="k", rightColumn="k", how="left")
    out = pd.read_csv(r["dataframePath"])
    assert len(out) == 2 and r["columns"] == ["k", "v"]


def test_location_needs_shapes_on_both(tmp_path, data):
    _, points = data
    with pytest.raises(InputError, match="needs shapes on both"):
        run(tmp_path, points, pd.DataFrame({"a": [1]}), joinBy="location")


def test_missing_right_input(tmp_path, data):
    _, points = data
    points.to_file(tmp_path / "p.geojson")
    ctx = Context(node_type="JoinNode", params={}, parents=[{"vectorPath": str(tmp_path / "p.geojson"), "_input": "left"}],
                  tag="t", location="", place=None, safe_path=lambda p: p)
    with pytest.raises(InputError, match="Right input"):
        join(ctx)


def test_nearest_on_world_wide_data(tmp_path, data):
    _, points = data
    world = gpd.GeoDataFrame({"name": ["far", "near"]}, geometry=[box(170, 60, 175, 65), box(0.5, 1.5, 1, 2)], crs=4326)
    quakes = pd.concat([points, gpd.GeoDataFrame({"h": [1.0], "code": [5]}, geometry=[Point(-170, -60)], crs=4326)])
    r = run(tmp_path, quakes, world, joinBy="location", predicate="nearest")
    out = gpd.read_file(r["vectorPath"])
    assert len(out) == 4 and out["distance_m"].notna().all()
    assert 100_000 < out["distance_m"][0] < 115_000  # (0.5, 0.5) is 1 degree south of the near box, about 111 km
    r = run(tmp_path, quakes, world, joinBy="location", predicate="nearest", how="left", maxDistance=200_000)
    out = gpd.read_file(r["vectorPath"])
    assert len(out) == 4 and out["name"].isna().sum() == 1 and r["details"]["Matched"] == "3 of 4 Left rows"
