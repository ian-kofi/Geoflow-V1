"""Reading and saving vector data (points, lines and shapes), and drawing their previews.

Vector results are always saved as GeoJSON in latitude and longitude (EPSG:4326), because
that's what the map in the browser reads.
"""
import os

import geopandas as gpd
import numpy as np
import pandas as pd
from matplotlib import colormaps
from matplotlib.colors import to_hex

from plotting import BOUNDARY_EDGE, new_map_figure, save_figure
from .common import InputError

VECTOR_DIR = os.path.join("files", "vectors")
OUTPUT_DIR = "outputs"
MAX_FEATURES = 200_000      # more than this would be too slow to draw and to send to the browser
PREVIEW_COLOR = "#38bdf8"   # light blue, used when features aren't coloured by an attribute


def read_vector(path):
    """Reads any file geopandas can open, in latitude and longitude, without empty shapes.

    Files that don't say which coordinate system they use are assumed to be latitude and longitude.
    """
    gdf = gpd.read_file(path)
    if len(gdf) > MAX_FEATURES:
        raise InputError(f"Too many features ({len(gdf):,}). Filter or clip the data first.")
    if gdf.crs is None:
        gdf = gdf.set_crs(epsg=4326)
    gdf = gdf[gdf.geometry.notna() & ~gdf.geometry.is_empty]
    return gdf.to_crs(epsg=4326)


def _serializable(gdf):
    """Turns any lists or dictionaries in the attributes into text, since GeoJSON can't store them."""
    gdf = gdf.copy()
    for col in gdf.columns:
        if col != gdf.geometry.name and gdf[col].dtype == object:
            gdf[col] = gdf[col].map(lambda v: v if v is None or isinstance(v, (str, int, float, bool)) else str(v))
    return gdf


def write_vector(gdf, name, tag):
    """Saves shapes as files/vectors/<name>_<tag>.geojson and returns the path."""
    os.makedirs(VECTOR_DIR, exist_ok=True)
    path = os.path.join(VECTOR_DIR, f"{name}_{tag}.geojson" if tag else f"{name}.geojson")
    if os.path.exists(path):
        os.remove(path)
    _serializable(gdf.to_crs(epsg=4326)).to_file(path, driver="GeoJSON", COORDINATE_PRECISION=7)
    return path


def geometry_kinds(gdf):
    """Which kinds of shape the data has: some of "polygon", "line" and "point"."""
    kinds = set()
    for geom_type in gdf.geometry.geom_type.unique():
        kinds.add("polygon" if "Polygon" in geom_type else "line" if "Line" in geom_type else "point")
    return kinds


def render_vector(gdf, name, tag, column=None, cmap="viridis", outline=None, color=None, ext="png"):
    """Draws a preview PNG of the shapes and returns its file name.

    If `column` is given, features are coloured by that attribute using the `cmap` colour
    scale. Otherwise they're drawn in `color`, or light blue if that isn't given. `outline`
    is an optional outline drawn faintly underneath for context.
    """
    minx, miny, maxx, maxy = gdf.total_bounds
    pad = max(maxx - minx, maxy - miny, 1e-4) * 0.04
    fig, ax = new_map_figure((minx - pad, miny - pad, maxx + pad, maxy + pad))
    if outline is not None:
        outline.boundary.plot(ax=ax, color=BOUNDARY_EDGE, linewidth=0.8, alpha=0.6)
    style = {"column": column, "cmap": cmap} if column else {"color": color or PREVIEW_COLOR}
    kinds = geometry_kinds(gdf)
    if "polygon" in kinds:
        polys = gdf[gdf.geometry.geom_type.str.contains("Polygon")]
        polys.plot(ax=ax, edgecolor="#e2e8f0", linewidth=0.4, alpha=0.75, **style)
    if "line" in kinds:
        gdf[gdf.geometry.geom_type.str.contains("Line")].plot(ax=ax, linewidth=0.8, **style)
    if "point" in kinds:
        gdf[gdf.geometry.geom_type.str.contains("Point")].plot(ax=ax, markersize=8, **style)
    ax.set_xlim(minx - pad, maxx + pad)
    ax.set_ylim(miny - pad, maxy + pad)
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    filename = f"{name}_{tag}.{ext}" if tag else f"{name}.{ext}"
    save_figure(fig, os.path.join(OUTPUT_DIR, filename), dpi=150)
    return filename


def column_legend(gdf, column, cmap, label):
    """A colour scale legend for features coloured by a number column.

    It includes the column and colour scale names, so later nodes can keep the same colours.
    """
    values = gdf[column].astype(float)
    return {"type": "continuous", "label": label, "unit": "", "min": float(np.nanmin(values)),
            "max": float(np.nanmax(values)), "colors": [to_hex(colormaps[cmap](i / 7)) for i in range(8)],
            "cmap": cmap, "column": column}


MAX_COLOUR_VALUES = 12   # a text column with more different values than this isn't coloured by value


def column_info(gdf):
    """What a map needs to colour features by each column: the lowest and highest value of a
    number column, or the different values of a text column with at most MAX_COLOUR_VALUES."""
    info = {}
    for name in gdf.columns:
        if name == gdf.geometry.name:
            continue
        col = gdf[name]
        if pd.api.types.is_numeric_dtype(col) and not pd.api.types.is_bool_dtype(col):
            values = pd.to_numeric(col, errors="coerce").dropna()
            if len(values):
                info[str(name)] = {"min": float(values.min()), "max": float(values.max())}
        else:
            values = col.dropna().astype(str)
            if 0 < values.nunique() <= MAX_COLOUR_VALUES:
                info[str(name)] = {"values": sorted(values.unique().tolist())}
    return info


def vector_result(gdf, name, tag, column=None, cmap="viridis", legend_label=None, details=None, outline=None,
                  color=None):
    """Saves a vector result with its preview and returns the fields the node sends back.

    If the result is made only of shapes (polygons), it's also passed on as an outline. That
    means later nodes like Satellite Photo, Map Features, Satellite and Elevation Data and
    Combine Layers can use it just like an Outline node's result.
    """
    if gdf.empty:
        raise InputError("The result is empty. No features matched.")
    gdf = gdf.to_crs(epsg=4326)
    path = write_vector(gdf, name, tag)
    image = render_vector(gdf, name, tag, column=column, cmap=cmap, outline=outline, color=color)
    minx, miny, maxx, maxy = (float(v) for v in gdf.total_bounds)
    bounds = [miny, maxy, minx, maxx]
    kinds = geometry_kinds(gdf)
    result = {
        "vectorPath": path,
        "outputImage": image,
        "vectorBounds": bounds,
        "featureCount": int(len(gdf)),
        "columns": [str(c) for c in gdf.columns if c != gdf.geometry.name],   # for map tooltips and popups
        "columnInfo": column_info(gdf),                                       # for colouring the map by a column
        "legend": column_legend(gdf, column, cmap, legend_label or column) if column else None,
        "details": {**(details or {}), "Features": f"{len(gdf):,}",
                    "Geometry": ", ".join(sorted(kinds))},
    }
    dates = {str(c): "" for c in gdf.columns if c != gdf.geometry.name and pd.api.types.is_datetime64_any_dtype(gdf[c])}
    if dates:  # date columns, so later nodes can offer a date picker; "" is the standard way of showing them
        result["dateFormats"] = dates
    if kinds == {"polygon"}:
        result["boundaryShpPath"] = path
        result["boundaryBounds"] = bounds
    return result
