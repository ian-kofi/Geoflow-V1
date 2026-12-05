"""The Plot node: the plots you'd make in a notebook with geopandas or seaborn. A map of shapes
coloured by a column (gdf.plot), scatter, histogram, bar, line, box and a correlation heatmap.
It reads a DataFrame (a Dataset's table), the attributes of vector data, or rasters, and saves
the plot as a PNG and an SVG. The Python shown is seaborn where seaborn is what people use; the
drawing itself is matplotlib, so seaborn needn't be installed.

A raster is a grid of numbers, so it charts like a table: every band is a column and every
cell a row. Several rasters are lined up on the first one's grid, so a scatter can compare
them cell by cell, like NDVI against height.

The look follows a small set of chart rules: one series colour, thin marks, dots with a white
ring so overlaps stay readable, a hairline grid, and text in grey inks rather than the series
colour.
"""
import os

import matplotlib.pyplot as plt
from matplotlib.ticker import FuncFormatter
import numpy as np
import pandas as pd

from .common import VECTOR_KEYS, InputError, fill_values
from .raster_io import align_to, read_raster
from .vector_io import read_vector

OUTPUT_DIR = "outputs"
CHART_TYPES = ("map", "scatter", "histogram", "bar", "line", "box", "heatmap")
STATS = ("mean", "median", "sum", "count", "min", "max")
MAX_GROUPS = 30          # bars or boxes beyond this are left out, keeping the biggest groups
MAX_HEATMAP_COLUMNS = 20
MAX_SCATTER_POINTS = 50_000   # more cells than this are sampled at random for a scatter
SERIES = "#3a81f6"        # one series, one colour: chart-2 of the GeoFlow palette
INK = "#191919"           # titles
INK_SOFT = "#666666"      # axis titles and tick labels
GRID = "#e7e7e7"
AXIS = "#c2c2c2"


def _raster_table(ctx):
    """Every connected raster as one table: a column per band, a row per cell of the first
    raster's grid. A band name already taken by an earlier raster keeps the earlier one."""
    columns, reference = {}, None
    for parent in ctx.inputs():
        path = ctx.safe_path(parent.get("rasterPath"))
        if not path:
            continue
        raster = read_raster(path)
        reference = reference or raster
        raster = align_to(raster, reference)
        for name, band in zip(raster.names, raster.data):
            columns.setdefault(str(name), band.ravel())
    return pd.DataFrame(columns)


def _table(ctx):
    """The connected data as a plain table: rasters as columns of cells when the first input is a
    raster, otherwise a DataFrame from a Dataset or the attributes of vector data (its shapes
    left out)."""
    first = next(iter(ctx.inputs()), {})
    if ctx.safe_path(first.get("rasterPath")):
        return _raster_table(ctx)
    for parent in ctx.inputs():
        path = ctx.safe_path(parent.get("dataframePath"))
        if path:
            return pd.read_csv(path)
        for key in VECTOR_KEYS:
            path = ctx.safe_path(parent.get(key))
            if path:
                gdf = read_vector(path)
                return pd.DataFrame(gdf.drop(columns=gdf.geometry.name))
    raise InputError("Connect a table (a Dataset), vector data or a raster to plot.")


def _shapes(ctx):
    """The connected shapes, for a map."""
    for parent in ctx.inputs():
        for key in VECTOR_KEYS:
            path = ctx.safe_path(parent.get(key))
            if path:
                return read_vector(path)
    raise InputError("A map needs shapes. Connect vector data, like buildings from Upload File or Data steps.")


def _column(df, column, what):
    """A column of any kind, with a clear message if it's missing."""
    if not column:
        raise InputError(f"Choose a column for the {what}.")
    if column not in df.columns:
        raise InputError(f"There's no column named '{column}'. Columns: {', '.join(map(str, df.columns))}.")
    return df[column]


def _numbers(df, column, axis):
    """A column as numbers, with a clear message if it doesn't exist or isn't numbers."""
    numeric = [c for c in df.columns if pd.api.types.is_numeric_dtype(df[c]) and not pd.api.types.is_bool_dtype(df[c])]
    if not column:
        raise InputError(f"Choose a column for the {axis}. Number columns: {', '.join(numeric) or 'none'}.")
    if column not in df.columns:
        raise InputError(f"There's no column named '{column}'. Columns: {', '.join(map(str, df.columns))}.")
    if column not in numeric:
        raise InputError(f"'{column}' holds text, so it can't go on the {axis}. Number columns: {', '.join(numeric) or 'none'}.")
    return df[column].astype(float)


def _figure(v):
    """A number written for people: 466,300 or 0.4213, never 4.663e+05."""
    return f"{v:,.0f}" if abs(v) >= 1000 else f"{v:.4g}"


def _tick(v, _pos=None):
    """Axis labels without scientific notation: 400k and 1.2M instead of a "1e6" in the corner."""
    for size, suffix in ((1e9, "B"), (1e6, "M"), (1e3, "k")):
        if abs(v) >= size:
            return f"{v / size:g}{suffix}"
    return f"{v:g}"


def _style(ax):
    """Recessive axes: a hairline grid behind the data, light axis lines, grey labels."""
    ax.set_facecolor("white")
    ax.grid(True, color=GRID, linewidth=1, zorder=0)
    ax.set_axisbelow(True)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    for side in ("left", "bottom"):
        ax.spines[side].set_color(AXIS)
    ax.tick_params(colors=INK_SOFT, labelsize=9, length=0)
    ax.xaxis.label.set_color(INK_SOFT)
    ax.yaxis.label.set_color(INK_SOFT)
    ax.xaxis.set_major_formatter(FuncFormatter(_tick))
    ax.yaxis.set_major_formatter(FuncFormatter(_tick))


def _scatter(ctx, df, ax):
    x_name, y_name, hue = ctx.text("xColumn"), ctx.text("yColumn"), ctx.text("hueColumn")
    x, y = _numbers(df, x_name, "X axis"), _numbers(df, y_name, "Y axis")
    colour = _column(df, hue, "colour") if hue else None
    both = x.notna() & y.notna()
    x, y = x[both], y[both]
    if not len(x):
        raise InputError(f"No row has values in both '{x_name}' and '{y_name}'.")
    usable = len(x)
    # The correlation uses every row; only the drawing is sampled
    r = x.corr(y) if usable > 2 and x.std() > 0 and y.std() > 0 else None
    if usable > MAX_SCATTER_POINTS:
        # Too many dots to draw or read: a fixed random sample keeps the shape of the cloud
        pick = np.random.default_rng(0).choice(usable, MAX_SCATTER_POINTS, replace=False)
        x, y = x.iloc[pick], y.iloc[pick]
    few = len(x) <= 2000
    style = (dict(s=22, edgecolors="white", linewidths=0.8, alpha=0.85) if few   # dots with a white ring
             else dict(s=3, linewidths=0, alpha=max(0.06, min(0.4, 800 / len(x)))))
    if colour is None:
        ax.scatter(x, y, color=SERIES, zorder=3, **style)
        code = f"df.plot.scatter(x='{x_name}', y='{y_name}')"
    else:
        c = colour.loc[x.index]
        if pd.api.types.is_numeric_dtype(c):
            dots = ax.scatter(x, y, c=c.astype(float), cmap=ctx.text("colormap", "viridis"), zorder=3, **style)
            ax.figure.colorbar(dots, ax=ax, label=hue, shrink=0.8)
        else:
            for name, group in list(c.astype(str).groupby(c.astype(str)))[:12]:
                ax.scatter(x[group.index], y[group.index], label=name, zorder=3, **style)
            ax.legend(title=hue, frameon=False, fontsize=8)
        code = f"sns.scatterplot(data=df, x='{x_name}', y='{y_name}', hue='{hue}')"
    ax.set_xlabel(x_name)
    ax.set_ylabel(y_name)
    details = {"Code": code, "Points": f"{len(x):,}"}
    if usable > len(x):
        details["Sample"] = f"{len(x):,} of {usable:,} chosen at random, so the plot stays readable"
    if r is not None:
        details["Correlation (r)"] = f"{r:.2f}"
    return f"{y_name} against {x_name}", details, len(df) - usable


def _histogram(ctx, df, ax):
    x_name = ctx.text("xColumn")
    values = _numbers(df, x_name, "values").dropna()
    if not len(values):
        raise InputError(f"'{x_name}' has no values to count.")
    bins = int(ctx.number("bins", 20, 2, 200))
    counts, edges = np.histogram(values, bins=bins)
    # Touching bars are told apart by a thin white gap, not an outline
    ax.bar(edges[:-1], counts, width=np.diff(edges), align="edge", color=SERIES, edgecolor="white", linewidth=1.2, zorder=3)
    ax.grid(False, axis="x")   # bars read against the count lines only
    ax.set_xlabel(x_name)
    ax.set_ylabel("Count")
    details = {"Code": f"sns.histplot(data=df, x='{x_name}', bins={bins})", "Values": f"{len(values):,}",
               "Average": _figure(values.mean()), "Median": _figure(values.median())}
    return f"How {x_name} is spread", details, len(df) - len(values)


def _bar(ctx, df, ax):
    x_name, y_name = ctx.text("xColumn"), ctx.text("yColumn")
    stat = ctx.choice("stat", STATS, "mean")
    groups = _column(df, x_name, "groups").astype(str)
    if stat == "count":
        totals = groups.value_counts()
        code = f"sns.countplot(data=df, x='{x_name}')"
        y_label, title = "Count", f"How many rows per {x_name}"
    else:
        values = _numbers(df, y_name, "value")
        totals = values.groupby(groups).agg(stat).dropna().sort_values(ascending=False)
        code = f"sns.barplot(data=df, x='{x_name}', y='{y_name}', estimator='{stat}', errorbar=None)"
        y_label, title = f"{stat} of {y_name}", f"{stat.capitalize()} {y_name} per {x_name}"
    details = {"Code": code, "Groups": f"{len(totals):,}"}
    if len(totals) > MAX_GROUPS:
        details["Shown"] = f"The {MAX_GROUPS} biggest of {len(totals):,} groups"
        totals = totals.head(MAX_GROUPS)
    ax.bar([str(k) for k in totals.index], totals.values, color=SERIES, edgecolor="white", linewidth=1.2, zorder=3)
    ax.grid(False, axis="x")
    ax.set_xticks(range(len(totals)), [str(k) for k in totals.index], rotation=45 if len(totals) > 6 else 0, ha="right" if len(totals) > 6 else "center")
    ax.set_xlabel(x_name)
    ax.set_ylabel(y_label)
    return title, details, 0


def _line(ctx, df, ax):
    x_name, y_name = ctx.text("xColumn"), ctx.text("yColumn")
    x, y = _numbers(df, x_name, "X axis"), _numbers(df, y_name, "Y axis")
    both = x.notna() & y.notna()
    data = pd.DataFrame({"x": x[both], "y": y[both]}).sort_values("x")
    if data.empty:
        raise InputError(f"No row has values in both '{x_name}' and '{y_name}'.")
    ax.plot(data["x"], data["y"], color=SERIES, linewidth=2, zorder=3)
    ax.set_xlabel(x_name)
    ax.set_ylabel(y_name)
    return f"{y_name} by {x_name}", {"Code": f"sns.lineplot(data=df, x='{x_name}', y='{y_name}')", "Points": f"{len(data):,}"}, len(df) - len(data)


def _box(ctx, df, ax):
    y_name, by = ctx.text("xColumn"), ctx.text("hueColumn")
    values = _numbers(df, y_name, "values")
    if by:
        groups = _column(df, by, "groups").astype(str)
        parts = [(name, v.dropna()) for name, v in values.groupby(groups)]
        parts = sorted((p for p in parts if len(p[1])), key=lambda p: -len(p[1]))[:MAX_GROUPS]
        code = f"sns.boxplot(data=df, x='{by}', y='{y_name}')"
        title = f"{y_name} per {by}"
    else:
        parts, code, title = [(y_name, values.dropna())], f"sns.boxplot(data=df, y='{y_name}')", f"How {y_name} is spread"
    if not parts or not len(parts[0][1]):
        raise InputError(f"'{y_name}' has no values to plot.")
    ax.boxplot([v for _, v in parts], tick_labels=[n for n, _ in parts], patch_artist=True, zorder=3,
               boxprops=dict(facecolor=SERIES, alpha=0.35, edgecolor=SERIES), medianprops=dict(color=SERIES, linewidth=2),
               whiskerprops=dict(color=AXIS), capprops=dict(color=AXIS), flierprops=dict(marker="o", markersize=3, markeredgecolor=INK_SOFT))
    if by:
        ax.set_xlabel(by)
        for label in ax.get_xticklabels():
            label.set_rotation(45 if len(parts) > 6 else 0)
    ax.set_ylabel(y_name)
    return title, {"Code": code, "Values": f"{int(values.notna().sum()):,}"}, int(values.isna().sum())


def _heatmap(ctx, df, ax):
    numeric = df.select_dtypes("number").loc[:, lambda d: d.std() > 0].iloc[:, :MAX_HEATMAP_COLUMNS]
    if numeric.shape[1] < 2:
        raise InputError("A correlation heatmap needs at least two number columns that vary.")
    corr = numeric.corr()
    image = ax.imshow(corr.values, cmap="RdBu_r", vmin=-1, vmax=1)
    ax.set_xticks(range(len(corr)), corr.columns, rotation=45, ha="right")
    ax.set_yticks(range(len(corr)), corr.columns)
    ax.grid(False)
    if len(corr) <= 12:
        for i in range(len(corr)):
            for j in range(len(corr)):
                v = corr.values[i, j]
                ax.text(j, i, f"{v:.2f}", ha="center", va="center", fontsize=8, color="white" if abs(v) > 0.6 else INK)
    ax.figure.colorbar(image, ax=ax, shrink=0.8)
    return "How the number columns move together", {
        "Code": "sns.heatmap(df.corr(numeric_only=True), annot=True, cmap='RdBu_r', vmin=-1, vmax=1)",
        "Columns": f"{len(corr)}"}, 0


def _map(ctx, ax):
    gdf = _shapes(ctx)
    column, cmap = ctx.text("hueColumn"), ctx.text("colormap", "viridis")
    if column:
        _column(gdf, column, "colour")
        gdf.plot(ax=ax, column=column, cmap=cmap, legend=True, missing_kwds={"color": "#d9d9d9"},
                 legend_kwds={"shrink": 0.8, "label": column} if pd.api.types.is_numeric_dtype(gdf[column]) else {"frameon": False})
        code = f"gdf.plot(column='{column}', cmap='{cmap}', legend=True)"
        title = f"{column} across the area"
    else:
        gdf.plot(ax=ax, color=SERIES, edgecolor="white", linewidth=0.3)
        code, title = "gdf.plot()", "The shapes"
    ax.set_aspect("equal" if not gdf.crs or not gdf.crs.is_geographic else 1 / np.cos(np.radians(gdf.total_bounds[1::2].mean())))
    return title, {"Code": code, "Shapes": f"{len(gdf):,}"}, 0


def chart(ctx):
    kind = ctx.choice("chartType", CHART_TYPES, "scatter")
    fig, ax = plt.subplots(figsize=(7, 5.5 if kind in ("map", "heatmap") else 4.5), dpi=150)
    fig.patch.set_facecolor("white")
    _style(ax)
    try:
        if kind == "map":
            title, details, left_out = _map(ctx, ax)
        else:
            df = _table(ctx)
            title, details, left_out = {"scatter": _scatter, "histogram": _histogram, "bar": _bar, "line": _line,
                                        "box": _box, "heatmap": _heatmap}[kind](ctx, df, ax)
        if left_out:
            details["Left out"] = f"{left_out:,} row{'s' if left_out != 1 else ''} without a value"
        ax.set_title(fill_values(ctx.text("chartTitle") or title, ctx.values()), loc="left", color=INK, fontsize=12, pad=12)
        fig.tight_layout()
        os.makedirs(OUTPUT_DIR, exist_ok=True)
        filename = f"chart_{ctx.tag}.png"
        fig.savefig(os.path.join(OUTPUT_DIR, filename), facecolor="white")
        fig.savefig(os.path.join(OUTPUT_DIR, f"chart_{ctx.tag}.svg"), facecolor="white")
    finally:
        plt.close(fig)
    return {"outputImage": filename, "outputSvg": f"chart_{ctx.tag}.svg", "details": details}
