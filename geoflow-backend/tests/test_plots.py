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
CODE = {"map": "gdf.plot(column='height_MS', cmap='viridis', legend=True)",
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
