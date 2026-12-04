"""The Chart node: a scatter plot or a histogram of a table's columns, like df.plot.scatter(...)
or df[column].plot.hist(...) in a notebook. It reads a DataFrame (a Variable's table) or the
attributes of vector data, and saves the chart as a picture.

The look follows a small set of chart rules: one series colour, thin marks, dots with a white
ring so overlaps stay readable, a hairline grid, and text in grey inks rather than the series
colour.
"""
import os

import matplotlib.pyplot as plt
from matplotlib.ticker import FuncFormatter
import numpy as np
import pandas as pd

from .common import VECTOR_KEYS, InputError
from .vector_io import read_vector

OUTPUT_DIR = "outputs"
CHART_TYPES = ("scatter", "histogram")
SERIES = "#257de0"        # one series, one colour
INK = "#191919"           # titles
INK_SOFT = "#666666"      # axis titles and tick labels
GRID = "#e7e7e7"
AXIS = "#c2c2c2"


def _table(ctx):
    """The connected data as a plain table: a DataFrame from a Variable, or the attributes of
    vector data (its shapes left out)."""
    for parent in ctx.inputs():
        path = ctx.safe_path(parent.get("dataframePath"))
        if path:
            return pd.read_csv(path)
        for key in VECTOR_KEYS:
            path = ctx.safe_path(parent.get(key))
            if path:
                gdf = read_vector(path)
                return pd.DataFrame(gdf.drop(columns=gdf.geometry.name))
    raise InputError("Connect a table (a Variable) or vector data to chart.")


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


def chart(ctx):
    df = _table(ctx)
    kind = ctx.choice("chartType", CHART_TYPES, "scatter")
    x_name = ctx.text("xColumn")
    x = _numbers(df, x_name, "X axis" if kind == "scatter" else "values")
    fig, ax = plt.subplots(figsize=(7, 4.5), dpi=150)
    fig.patch.set_facecolor("white")
    _style(ax)

    if kind == "scatter":
        y_name = ctx.text("yColumn")
        y = _numbers(df, y_name, "Y axis")
        both = x.notna() & y.notna()
        x, y = x[both], y[both]
        if not len(x):
            raise InputError(f"No row has values in both '{x_name}' and '{y_name}'.")
        # 8 px dots with a white ring; fainter when there are so many that they pile up
        ax.scatter(x, y, s=22, color=SERIES, edgecolors="white", linewidths=0.8,
                   alpha=0.85 if len(x) <= 2000 else 0.45, zorder=3)
        ax.set_xlabel(x_name)
        ax.set_ylabel(y_name)
        title = ctx.text("chartTitle") or f"{y_name} against {x_name}"
        r = x.corr(y) if len(x) > 2 and x.std() > 0 and y.std() > 0 else None
        details = {"Code": f"df.plot.scatter(x='{x_name}', y='{y_name}')", "Points": f"{len(x):,}"}
        if r is not None:
            details["Correlation (r)"] = f"{r:.2f}"
    else:
        values = x.dropna()
        if not len(values):
            raise InputError(f"'{x_name}' has no values to count.")
        bins = int(ctx.number("bins", 20, 2, 200))
        counts, edges = np.histogram(values, bins=bins)
        widths = np.diff(edges)
        # Touching bars are told apart by a thin white gap, not an outline
        ax.bar(edges[:-1], counts, width=widths, align="edge", color=SERIES, edgecolor="white", linewidth=1.2, zorder=3)
        ax.grid(False, axis="x")   # bars read against the count lines only
        ax.set_xlabel(x_name)
        ax.set_ylabel("Count")
        title = ctx.text("chartTitle") or f"How {x_name} is spread"
        details = {"Code": f"df['{x_name}'].plot.hist(bins={bins})", "Values": f"{len(values):,}",
                   "Average": _figure(values.mean()), "Median": _figure(values.median())}

    left_out = len(df) - (len(x) if kind == "scatter" else len(x.dropna()))
    if left_out:
        details["Left out"] = f"{left_out:,} row{'s' if left_out != 1 else ''} without a value"
    ax.set_title(title, loc="left", color=INK, fontsize=12, pad=12)
    fig.tight_layout()
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    filename = f"chart_{ctx.tag}.png"
    fig.savefig(os.path.join(OUTPUT_DIR, filename), facecolor="white")
    plt.close(fig)
    return {"outputImage": filename, "details": details}
