"""The Dataset node (type VariableNode): a named dataset, like `df = pd.read_csv(...)` in a notebook.

It takes a table or vector data from the node connected to it (Upload File, Map Features,
an analysis result), keeps the columns and number of rows you pick, and makes it a DataFrame
(a plain table) or a GeoDataFrame (shapes on the map). Only the kept columns and rows are read,
like `pd.read_csv(path, usecols=[...], nrows=N)`, so a large file stays quick.

Also here: load_table, which Upload File uses for CSV and Excel files.
"""
import json
import os
import re
import shutil

import geopandas as gpd
import pandas as pd
import pyogrio

from .common import VECTOR_KEYS, InputError
from .raster_ops import TABLE_DIR
from .vector_io import vector_result

TABLE_EXTENSIONS = (".csv", ".tsv", ".xlsx", ".xls")
GEO_EXTENSIONS = (".shp", ".geojson", ".json", ".gpkg", ".kml", ".fgb", ".zip")
BECOMES = ("dataframe", "geodataframe")
# Column names that usually hold coordinates or shapes, tried when none are chosen
LON_NAMES = ("longitude", "lon", "lng", "long", "x")
LAT_NAMES = ("latitude", "lat", "y")
WKT_NAMES = ("geometry", "wkt", "geom", "the_geom")


def _source(paths):
    """The file to read: a table if there is one, otherwise the geodata (a shapefile's .shp)."""
    lower = {p: p.lower() for p in paths}
    table = next((p for p in paths if lower[p].endswith(TABLE_EXTENSIONS)), None)
    if table:
        return table, "table"
    geo = next((p for p in paths if lower[p].endswith(".shp")), None) or next(
        (p for p in paths if lower[p].endswith(GEO_EXTENSIONS)), None)
    if geo:
        return (f"zip://{os.path.abspath(geo)}" if lower[geo].endswith(".zip") else geo), "geo"
    names = ", ".join(os.path.basename(p) for p in paths)
    raise InputError(f"A Dataset can hold a table (CSV or Excel) or geodata (GeoJSON, GeoPackage, KML or a "
                     f"zipped shapefile), not {names}.")


def _read_table(path, columns=None, rows=None):
    """Like pd.read_csv or pd.read_excel, reading only the given columns and first rows."""
    if path.lower().endswith((".xlsx", ".xls")):
        return pd.read_excel(path, usecols=columns, nrows=rows)
    return pd.read_csv(path, sep="\t" if path.lower().endswith(".tsv") else ",", usecols=columns, nrows=rows)


def _all_columns(path, kind):
    """Every column in the file, read from its header only."""
    if kind == "geo":
        return [str(c) for c in pyogrio.read_info(path)["fields"]]
    return [str(c) for c in _read_table(path, rows=0).columns]


def _pick(columns, names, chosen, what):
    """The column to use for `what`: the one chosen, or else the first with a usual name."""
    if chosen:
        if chosen not in columns:
            raise InputError(f"There's no column named '{chosen}' for the {what}. Columns: {', '.join(columns)}.")
        return chosen
    return next((c for c in columns if c.lower() in names), None)


def load_table(path, tag):
    """Upload File with a table: a CSV copy in files/tables that later nodes read (a CSV is
    copied as it is, TSV and Excel are converted once), and the names of its columns."""
    os.makedirs(TABLE_DIR, exist_ok=True)
    csv_path = os.path.join(TABLE_DIR, f"file_{tag}.csv")
    if path.lower().endswith(".csv"):
        shutil.copyfile(path, csv_path)
        with open(csv_path, encoding="utf-8", errors="replace") as f:
            rows = max(0, sum(1 for _ in f) - 1)
    else:
        data = _read_table(path)
        data.to_csv(csv_path, index=False)
        rows = len(data)
    columns = [str(c) for c in _read_table(csv_path, rows=0).columns]
    return {"dataframePath": csv_path, "tablePath": csv_path, "columns": columns,
            "details": {"File": os.path.basename(path), "Rows": f"{rows:,}", "Columns": ", ".join(columns)}}


def _connected_source(ctx):
    """The data connected to the Dataset (a table, or the file of vector data), and the name of
    the file it came from, for the Python line in the details."""
    for parent in ctx.inputs():
        named = (parent.get("details") or {}).get("File")
        path = ctx.safe_path(parent.get("dataframePath"))
        if path:
            return path, "table", named
        # After Change Coordinate System the data in the new system is its GeoPackage; the
        # GeoJSON passed between steps always stays in latitude and longitude
        for key in ("exportPath", *VECTOR_KEYS):
            path = ctx.safe_path(parent.get(key))
            if path:
                return path, "geo", named
    return None, None, None


def variable(ctx):
    path, kind, named = _connected_source(ctx)
    if not path:
        # Datasets made before they took an input had their own upload; keep those working
        paths = ctx.uploaded_files()
        if not paths:
            raise InputError("Connect the data to put in this Dataset: a table or shapes from Upload File, "
                             "Map Features or another step.")
        path, kind = _source(paths)
    file_name = named or os.path.basename(path.split("://")[-1])

    name = ctx.text("varName", "df")
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name):
        raise InputError(f"'{name}' can't be a variable name. Use letters, numbers and _, starting with a "
                         "letter, for example houses or df_2026.")
    becomes = ctx.choice("becomes", BECOMES, "dataframe")
    rows = int(ctx.number("rowLimit", 0, 0, 100_000_000)) or None   # 0 means every row
    columns = _all_columns(path, kind)
    none = ctx.text("keepColumns") == "[]"   # every box unticked; an empty setting means every column
    try:
        keep = json.loads(ctx.text("keepColumns") or "[]")
    except json.JSONDecodeError:
        keep = []
    keep = [c for c in keep if isinstance(c, str)]
    missing = [c for c in keep if c not in columns]
    if missing:
        raise InputError(f"The file has no column named '{missing[0]}'. Its columns: {', '.join(columns)}.")

    # A GeoDataFrame from a table needs its coordinate (or shape) columns, even when they
    # aren't among the kept ones.
    lon = lat = wkt = None
    if kind == "table" and becomes == "geodataframe":
        wkt = _pick(columns, WKT_NAMES, None, "shapes")
        if not wkt:
            lon = _pick(columns, LON_NAMES, ctx.text("lonColumn"), "longitude")
            lat = _pick(columns, LAT_NAMES, ctx.text("latColumn"), "latitude")
            if not (lon and lat):
                raise InputError("To become a GeoDataFrame, the table needs longitude and latitude columns "
                                 "(or a geometry column of WKT shapes). Choose them under Longitude column and "
                                 f"Latitude column. Columns: {', '.join(columns)}.")
    needed = [c for c in (wkt, lon, lat) if c]
    if none and kind != "geo" and not needed:
        raise InputError("No columns are ticked under Columns to keep. Tick at least one.")
    read_columns = needed if none else (keep + [c for c in needed if c not in keep]) if keep else None

    if kind == "geo":
        # With none ticked, only the shapes are kept
        data = gpd.read_file(path, columns=[] if none else keep or None, rows=rows)
        call = f"gpd.read_file('{file_name}'{f', columns={keep}' if keep or none else ''}{f', rows={rows}' if rows else ''})"
    else:
        data = _read_table(path, read_columns, rows)
        reader = "pd.read_excel" if path.lower().endswith((".xlsx", ".xls")) else "pd.read_csv"
        call = (f"{reader}('{file_name}'{f', usecols={read_columns}' if read_columns else ''}"
                f"{f', nrows={rows}' if rows else ''})")

    crs = data.crs.to_string() if isinstance(data, gpd.GeoDataFrame) and data.crs else None
    if becomes == "dataframe":
        if isinstance(data, gpd.GeoDataFrame):
            # A plain table keeps the shapes as text (WKT), like a CSV export from a GIS
            data = pd.DataFrame(data.assign(geometry=data.geometry.to_wkt()))
        os.makedirs(TABLE_DIR, exist_ok=True)
        csv_path = os.path.join(TABLE_DIR, f"variable_{ctx.tag}.csv")
        data.to_csv(csv_path, index=False)
        return {"dataframePath": csv_path, "tablePath": csv_path, "allColumns": columns,
                "columns": [str(c) for c in data.columns],   # the kept ones, for later nodes' column pickers
                "details": {"Code": f"{name} = {call}", "Becomes": "DataFrame (a table)",
                            "Rows": f"{len(data):,}", "Columns": ", ".join(map(str, data.columns)),
                            **({"Coordinate system": crs} if crs else {})}}

    dropped = 0
    if kind == "table":
        if wkt:
            geometry = gpd.GeoSeries.from_wkt(data[wkt], on_invalid="ignore")
            data = data.drop(columns=[wkt])
        else:
            coords = data[[lon, lat]].apply(pd.to_numeric, errors="coerce")
            usable = coords.notna().all(axis=1)
            dropped = int((~usable).sum())
            data, coords = data[usable], coords[usable]
            geometry = gpd.points_from_xy(coords[lon], coords[lat])
            data = data.drop(columns=[c for c in (lon, lat) if c not in keep] if keep else [])
        data = gpd.GeoDataFrame(data, geometry=geometry, crs="EPSG:4326")
        # The two lines you'd write in a notebook: read the table, then give it shapes
        call = f"{call}; {name} = gpd.GeoDataFrame({name}, geometry=" + (
            f"gpd.GeoSeries.from_wkt({name}['{wkt}'])" if wkt else
            f"gpd.points_from_xy({name}['{lon}'], {name}['{lat}'])") + ", crs='EPSG:4326')"
    data = data[~data.geometry.isna() & ~data.geometry.is_empty]
    if data.empty:
        raise InputError("None of the rows have a usable location, so there is nothing to put on the map.")
    details = {"Code": f"{name} = {call}", "Becomes": "GeoDataFrame (shapes on the map)", "Rows": f"{len(data):,}",
               "Coordinate system": data.crs.to_string() if data.crs else "EPSG:4326"}
    if dropped:
        details["Note"] = (f"{dropped:,} row{'s' if dropped != 1 else ''} had no usable longitude or latitude "
                           f"and {'were' if dropped != 1 else 'was'} left out.")
    output = vector_result(data, "variable", ctx.tag, details=details)
    output["allColumns"] = columns
    return output
