"""What is inside a node's result, as tables, for the output window that opens from a node's
output connector. It answers "what did this step actually make?": the classes and how much
of the area each covers, how a raster's values are spread, or a vector's attribute table.
"""
import math

import numpy as np
import pandas as pd
from pyproj import Transformer

from .raster_io import read_raster
from .vector_io import read_vector

MAX_ROWS = 200          # attribute table rows sent to the browser
HISTOGRAM_STEPS = 10


def _number(value, digits=4):
    """A value the browser can show: rounded numbers, None for missing, text for the rest."""
    if value is None:
        return None
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, np.integer)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        return None if math.isnan(value) or math.isinf(value) else round(float(value), digits)
    return str(value)


def _cell_area_km2(raster):
    """The real ground area of one cell, in km². Web Mercator and latitude and longitude grids
    stretch with latitude, so their cells are corrected at the middle of the raster."""
    res_x, res_y = abs(raster.transform.a), abs(raster.transform.e)
    rows, cols = raster.shape
    x, y = raster.transform * (cols / 2, rows / 2)
    lat = Transformer.from_crs(raster.crs, "EPSG:4326", always_xy=True).transform(x, y)[1]
    if raster.crs.is_geographic:
        return res_x * 111.32 * math.cos(math.radians(lat)) * res_y * 110.57
    scale = math.cos(math.radians(lat)) ** 2 if raster.crs.to_epsg() == 3857 else 1.0
    return res_x * res_y * scale / 1e6


def inspect_raster(path, legend=None):
    """The raster's size and grid, each band's values, and either its classes (when the legend
    lists them) or how its first band's values are spread over ten equal steps."""
    raster = read_raster(path)
    cell_km2 = _cell_area_km2(raster)
    rows, cols = raster.shape
    summary = {
        "Size": f"{cols:,} × {rows:,} cells",
        "Cell size": f"{abs(raster.transform.a):.6g} by {abs(raster.transform.e):.6g} "
                     f"({'degrees' if raster.crs.is_geographic else 'metres'}), about {math.sqrt(cell_km2) * 1000:,.0f} m on the ground",
        "Coordinate system": raster.crs.to_string(),
        "Bands": ", ".join(raster.names),
    }
    bands = []
    for name, band in zip(raster.names, raster.data):
        valid = band[~np.isnan(band)]
        bands.append({"Band": name, "Cells with data": int(valid.size),
                      "Lowest": _number(valid.min()) if valid.size else None,
                      "Highest": _number(valid.max()) if valid.size else None,
                      "Average": _number(valid.mean()) if valid.size else None,
                      "Spread (std)": _number(valid.std()) if valid.size else None})
    tables = [{"title": "Values in each band", "columns": list(bands[0]), "rows": bands}]

    first = raster.data[0]
    valid = first[~np.isnan(first)]
    classes = (legend or {}).get("classes") if (legend or {}).get("type") == "categorical" else None
    if classes and valid.size:
        values, counts = np.unique(valid, return_counts=True)
        found = dict(zip(values.tolist(), counts.tolist()))
        rows_out = [{"Colour": c.get("color"), "Class": c.get("label"), "Value": _number(c.get("value")),
                     "Cells": int(found.get(float(c.get("value")), 0)),
                     "Share (%)": _number(found.get(float(c.get("value")), 0) / valid.size * 100, 1),
                     "Area (km²)": _number(found.get(float(c.get("value")), 0) * cell_km2, 2)}
                    for c in classes]
        tables.insert(0, {"title": "Classes", "columns": list(rows_out[0]), "rows": rows_out})
    elif valid.size:
        counts, edges = np.histogram(valid, bins=HISTOGRAM_STEPS)
        rows_out = [{"From": _number(edges[i]), "To": _number(edges[i + 1]), "Cells": int(n),
                     "Share": _number(n / valid.size * 100, 1), "Area (km²)": _number(n * cell_km2, 2)}
                    for i, n in enumerate(counts)]
        tables.insert(0, {"title": f"How the values of {raster.names[0]} are spread", "columns": list(rows_out[0]),
                          "rows": rows_out, "bars": "Share"})
    return {"kind": "raster", "summary": summary, "tables": tables}


def inspect_table(path):
    """A DataFrame's columns (type, how many values, lowest, highest and average) and its first rows."""
    df = pd.read_csv(path)
    columns = []
    for name in df.columns:
        col = df[name]
        numeric = pd.api.types.is_numeric_dtype(col)
        columns.append({"Column": str(name), "Type": "number" if numeric else "text", "Values": int(col.notna().sum()),
                        "Different values": int(col.nunique()),
                        "Lowest": _number(col.min()) if numeric and col.notna().any() else None,
                        "Highest": _number(col.max()) if numeric and col.notna().any() else None,
                        "Average": _number(col.mean()) if numeric and col.notna().any() else None})
    rows = [{k: _number(v) for k, v in row.items()} for row in df.head(MAX_ROWS).to_dict("records")]
    title = "Rows" + (f" (first {MAX_ROWS} of {len(df):,})" if len(df) > MAX_ROWS else "")
    return {"kind": "table", "summary": {"Rows": f"{len(df):,}", "Columns": f"{len(df.columns):,}"},
            "tables": [{"title": "Columns", "columns": list(columns[0]) if columns else [], "rows": columns},
                       {"title": title, "columns": [str(c) for c in df.columns], "rows": rows}]}


def inspect_vector(path):
    """The features' attribute table (the first MAX_ROWS rows), with each one's area or length."""
    gdf = read_vector(path)
    kinds = sorted(set(gdf.geom_type.dropna()))
    metric = gdf.to_crs(gdf.estimate_utm_crs()) if len(gdf) else gdf
    table = gdf.drop(columns="geometry").head(MAX_ROWS).copy()
    if any("Polygon" in k for k in kinds):
        table["Area (km²)"] = metric.area.head(MAX_ROWS) / 1e6
    elif any("Line" in k for k in kinds):
        table["Length (km)"] = metric.length.head(MAX_ROWS) / 1e3
    summary = {"Features": f"{len(gdf):,}", "Geometry": ", ".join(kinds) or "none",
               "Coordinate system": gdf.crs.to_string() if gdf.crs else "unknown"}
    if any("Polygon" in k for k in kinds):
        summary["Total area"] = f"{metric.area.sum() / 1e6:,.2f} km²"
    elif any("Line" in k for k in kinds):
        summary["Total length"] = f"{metric.length.sum() / 1e3:,.2f} km"
    rows = [{k: _number(v, 4) for k, v in row.items()} for row in table.to_dict("records")]
    title = "Attribute table" + (f" (first {MAX_ROWS} of {len(gdf):,})" if len(gdf) > MAX_ROWS else "")
    return {"kind": "vector", "summary": summary,
            "tables": [{"title": title, "columns": list(table.columns), "rows": rows}]}
