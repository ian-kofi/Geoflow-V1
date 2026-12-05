import os, pytest
from spatial import charts
from spatial.common import InputError
from tests.test_values_downstream import ctx_for

KINDS = {
    "map": {"hueColumn": "height_MS"},
    "scatter": {"xColumn": "height_MS", "yColumn": "height_MS", "hueColumn": "borough"},
    "histogram": {"xColumn": "height_MS"},
    "bar": {"xColumn": "borough", "yColumn": "height_MS", "stat": "mean"},
    "line": {"xColumn": "height_MS", "yColumn": "height_MS"},
    "box": {"xColumn": "height_MS", "hueColumn": "borough"},
}
CODE = {"map": "ax = gdf.plot(column='height_MS', cmap='viridis', legend=True); ax.set_axis_off()",
        "scatter": "sns.scatterplot(data=df, x='height_MS', y='height_MS', hue='borough')",
        "bar": "sns.barplot(data=df, x='borough', y='height_MS', estimator='mean', errorbar=None)",
        "box": "sns.boxplot(data=df, x='borough', y='height_MS')"}


@pytest.mark.parametrize("kind", KINDS)
def test_every_kind_draws_a_png_and_an_svg(tmp_path, monkeypatch, kind):
    monkeypatch.setattr(charts, "OUTPUT_DIR", str(tmp_path))
    ctx = ctx_for(tmp_path, "", {})
    ctx.params = {"chartType": kind, **KINDS[kind]}
    out = charts.chart(ctx)
    assert os.path.getsize(tmp_path / out["outputImage"]) and os.path.getsize(tmp_path / out["outputSvg"])
    if kind in CODE:
        assert out["details"]["Code"] == CODE[kind]


def test_heatmap_needs_two_number_columns(tmp_path, monkeypatch):
    monkeypatch.setattr(charts, "OUTPUT_DIR", str(tmp_path))
    ctx = ctx_for(tmp_path, "", {})
    ctx.params = {"chartType": "heatmap"}
    with pytest.raises(InputError, match="two number columns"):
        charts.chart(ctx)


def test_style_settings(tmp_path, monkeypatch):
    monkeypatch.setattr(charts, "OUTPUT_DIR", str(tmp_path))
    seen = {}
    def close(fig):
        ax = fig.axes[0]
        seen.update(grid=[l.get_visible() for l in ax.get_ygridlines()], style={l.get_linestyle() for l in ax.get_ygridlines()},
                    xgrid=any(l.get_visible() for l in ax.get_xgridlines()), ylim=ax.get_ylim(), ylabel=ax.get_ylabel(),
                    yscale=ax.get_yscale(), box=ax.spines["top"].get_visible(), legend=ax.get_legend(), size=tuple(fig.get_size_inches()))
    monkeypatch.setattr(charts.plt, "close", close)
    ctx = ctx_for(tmp_path, "", {})
    ctx.params = {"chartType": "scatter", "xColumn": "height_MS", "yColumn": "height_MS", "hueColumn": "borough",
                  "gridLines": "horizontal", "gridStyle": "dashed", "yRange": ", 100", "yLabel": "Height (m)", "logY": "true",
                  "frame": "box", "legendPosition": "none", "plotSize": "square", "plotColour": "#ff0000", "fontSize": "large"}
    charts.chart(ctx)
    assert all(seen["grid"]) and seen["style"] == {"--"} and not seen["xgrid"]
    assert seen["ylim"][1] == 100 and seen["ylabel"] == "Height (m)" and seen["yscale"] == "log"
    assert seen["box"] and seen["legend"] is None and seen["size"] == (6, 6)


def test_a_bad_axis_range_says_how_to_write_it(tmp_path, monkeypatch):
    monkeypatch.setattr(charts, "OUTPUT_DIR", str(tmp_path))
    ctx = ctx_for(tmp_path, "", {})
    ctx.params = {"chartType": "histogram", "xColumn": "height_MS", "xRange": "zero to ten"}
    with pytest.raises(InputError, match="like 0, 100"):
        charts.chart(ctx)


def test_a_map_has_no_axes(tmp_path, monkeypatch):
    monkeypatch.setattr(charts, "OUTPUT_DIR", str(tmp_path))
    seen = []
    monkeypatch.setattr(charts.plt, "close", lambda fig: seen.append(fig.axes[0].axison))
    ctx = ctx_for(tmp_path, "", {})
    ctx.params = {"chartType": "map", "hueColumn": "height_MS", "gridLines": "both", "frame": "box"}
    charts.chart(ctx)
    assert seen == [False]


@pytest.mark.parametrize("units, xlabel", [("degrees", "Longitude (°)"), ("metres", "Easting (m)")])
def test_map_axes_when_asked(tmp_path, monkeypatch, units, xlabel):
    monkeypatch.setattr(charts, "OUTPUT_DIR", str(tmp_path))
    seen = []
    monkeypatch.setattr(charts.plt, "close", lambda fig: seen.append(fig.axes[0]))
    ctx = ctx_for(tmp_path, "", {})
    ctx.params = {"chartType": "map", "mapAxes": "both", "mapUnits": units}
    out = charts.chart(ctx)
    ax = seen[0]
    assert ax.axison and ax.get_xlabel() == xlabel and "set_axis_off" not in out["details"]["Code"]
    if units == "metres":
        assert out["details"]["Code"].startswith("gdf = gdf.to_crs(gdf.estimate_utm_crs())") and ax.get_xlim()[1] > 1000


def test_map_with_only_the_x_axis(tmp_path, monkeypatch):
    monkeypatch.setattr(charts, "OUTPUT_DIR", str(tmp_path))
    seen = []
    monkeypatch.setattr(charts.plt, "close", lambda fig: seen.append(fig.axes[0]))
    ctx = ctx_for(tmp_path, "", {})
    ctx.params = {"chartType": "map", "mapAxes": "x", "xLabel": "East to west"}
    charts.chart(ctx)
    ax = seen[0]
    assert ax.xaxis.get_visible() and not ax.yaxis.get_visible() and ax.get_xlabel() == "East to west"
