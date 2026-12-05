"""Join node: puts two datasets together, by where their shapes are (a spatial join) or by a
column they share. Left and Right are named inputs; each can be a table or shapes."""
import os

import geopandas as gpd
import pandas as pd
import pyproj
import shapely

from .common import VECTOR_KEYS, InputError, read_table
from .raster_ops import TABLE_DIR
from .vector_io import read_vector, vector_result
from .vector_ops import _local_utm

PREDICATES = ("intersects", "within", "contains", "touches", "nearest")
HOWS = ("left", "inner", "right")
SUMMARIES = ("none", "count", "mean", "sum", "min", "max")


def _read(ctx, handle, label):
    """The table or shapes plugged into one input."""
    for parent in ctx.inputs(handle):
        table = ctx.safe_path(parent.get("dataframePath"))
        if table:
            return read_table(table, parent)
        for key in ("exportPath", *VECTOR_KEYS):
            path = ctx.safe_path(parent.get(key))
            if path:
                return read_vector(path)
    raise InputError(f"Connect a table or vector data to the {label} input.")


def _need(frame, column, side):
    if not column:
        raise InputError(f"Choose the {side} column to match on.")
    if column not in frame.columns:
        raise InputError(f"The {side} data has no column called {column}.")


def by_column(left, right, left_col, right_col, how):
    """left.merge(right): rows whose key columns hold the same value. Keys of different kinds
    (numbers on one side, text on the other) are compared as text."""
    _need(left, left_col, "Left")
    _need(right, right_col, "Right")
    lk, rk = left[left_col], right[right_col]
    if lk.dtype != rk.dtype:
        lk, rk = lk.astype(str), rk.astype(str)
    left, right = left.assign(_key=lk, _row=left.index), right.assign(_key=rk)
    geo = left if isinstance(left, gpd.GeoDataFrame) else right if isinstance(right, gpd.GeoDataFrame) else None
    if isinstance(right, gpd.GeoDataFrame) and geo is left:
        right = pd.DataFrame(right.drop(columns=right.geometry.name))  # keep only the Left shapes
    out = pd.merge(pd.DataFrame(left), pd.DataFrame(right), on="_key", how=how, suffixes=("", "_right"),
                   indicator=True)
    # The same marks gpd.sjoin leaves: Left's row numbers as the index, index_right empty where nothing matched
    out["index_right"] = (out["_merge"] == "both").map({True: 1, False: None})
    if how != "right":
        out = out.set_index("_row").rename_axis(None)
    if left_col == right_col:  # one key column, as left.merge(right, on=...) gives
        out[left_col] = out[left_col].where(out[left_col].notna(), out[f"{right_col}_right"])
        out = out.drop(columns=f"{right_col}_right")
    out = out.drop(columns=["_key", "_merge", "_row"], errors="ignore")
    if geo is not None:
        out = gpd.GeoDataFrame(out, geometry=geo.geometry.name, crs=geo.crs)
    code = f"joined = left.merge(right, left_on='{left_col}', right_on='{right_col}', how='{how}')"
    return out, code


def _nearest(left, right, how, max_m):
    """sjoin_nearest with distance_m in metres. Data in one region is measured in its UTM zone;
    data spread wider (a world of earthquakes) breaks a single UTM zone, so there the nearest is
    found on a plain longitude and latitude grid and the distance measured on the globe."""
    minx = min(left.total_bounds[0], right.total_bounds[0])
    maxx = max(left.total_bounds[2], right.total_bounds[2])
    if maxx - minx <= 12:
        crs = _local_utm(left)
        out = gpd.sjoin_nearest(left.to_crs(crs), right.to_crs(crs), how=how, max_distance=max_m or None,
                                distance_col="distance_m", lsuffix="left", rsuffix="right")
        return out.to_crs(left.crs)
    # shortcut: on the wide path "nearest" is picked in degree-like units, so near the poles a slightly
    # further shape can win; switch to a geodesic nearest search if that ever matters.
    crs = "EPSG:4087"
    l, r = left.to_crs(crs), right.to_crs(crs)
    out = gpd.sjoin_nearest(l, r, how=how, lsuffix="left", rsuffix="right")
    other, idx = (r, "index_right") if how != "right" else (l, "index_left")
    near = other.geometry.reindex(out[idx]).values
    lines = shapely.shortest_line(out.geometry.values, near)
    to_lonlat = pyproj.Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
    x0, y0 = to_lonlat.transform(shapely.get_x(shapely.get_point(lines, 0)), shapely.get_y(shapely.get_point(lines, 0)))
    x1, y1 = to_lonlat.transform(shapely.get_x(shapely.get_point(lines, 1)), shapely.get_y(shapely.get_point(lines, 1)))
    out["distance_m"] = pyproj.Geod(ellps="WGS84").inv(x0, y0, x1, y1)[2]
    out = out.to_crs(left.crs)
    if max_m:
        far = out["distance_m"] > max_m
        if how == "inner":
            out = out[~far]
        else:  # too far counts as no match: blank what came from the other side
            mine = left if how == "left" else right
            blank = [c for c in out.columns if c not in mine.columns and c != out.geometry.name]
            out.loc[far, blank] = None
    return out


def by_location(left, right, predicate, how, max_m):
    """gpd.sjoin or gpd.sjoin_nearest. Nearest is worked out in metres."""
    if not isinstance(left, gpd.GeoDataFrame) or not isinstance(right, gpd.GeoDataFrame):
        raise InputError("Joining by location needs shapes on both inputs. Use Join by column for a table.")
    if predicate == "nearest":
        out = _nearest(left, right, how, max_m)
        limit = f", max_distance={max_m:g}" if max_m else ""
        code = f"joined = gpd.sjoin_nearest(left, right, how='{how}'{limit}, distance_col='distance_m')"
    else:
        out = gpd.sjoin(left, right, how=how, predicate=predicate, lsuffix="left", rsuffix="right")
        code = f"joined = gpd.sjoin(left, right, how='{how}', predicate='{predicate}')"
    return out, code


def summarise(left, joined, stat, column):
    """One row per Left feature: how many Right rows matched it, or a statistic of one of their
    columns. Left features with no match get 0 for a count and nothing for the rest."""
    matched = joined[joined["index_right"].notna()] if "index_right" in joined else joined
    groups = matched.groupby(level=0)
    if stat == "count":
        name = "match_count"
        values = groups.size()
        out = left.assign(**{name: values.reindex(left.index).fillna(0).astype(int)})
        return out, f"{name} = joined.groupby(level=0).size()", name
    if not column:
        raise InputError("Choose the Right column to summarise.")
    source = column if column in matched.columns else f"{column}_right"
    if source not in matched.columns:
        raise InputError(f"The Right data has no column called {column}.")
    numbers = pd.to_numeric(matched[source], errors="coerce")
    if numbers.notna().sum() == 0:
        raise InputError(f"{column} has no numbers to work out the {stat} of.")
    name = f"{stat}_{column}"
    values = numbers.groupby(level=0).agg(stat)
    out = left.assign(**{name: values.reindex(left.index)})
    return out, f"{name} = joined.groupby(level=0)['{column}'].{stat}()", name


def join(ctx):
    left = _read(ctx, "left", "Left")
    right = _read(ctx, "right", "Right")
    by = ctx.choice("joinBy", ("location", "column"), "location")
    stat = ctx.choice("summarise", SUMMARIES, "none")
    how = "left" if stat != "none" else ctx.choice("how", HOWS, "inner")
    if by == "column":
        out, code = by_column(left, right, ctx.text("leftColumn"), ctx.text("rightColumn"), how)
        what = f"{ctx.text('leftColumn')} = {ctx.text('rightColumn')}"
    else:
        predicate = ctx.choice("predicate", PREDICATES, "intersects")
        max_m = ctx.number("maxDistance", 0, lo=0)
        out, code = by_location(left, right, predicate, how, max_m)
        what = predicate if predicate != "nearest" or not max_m else f"nearest, up to {max_m:g} m"
    details = {"Joined by": what, "Left rows": f"{len(left):,}", "Right rows": f"{len(right):,}"}
    if "index_right" in out and how != "right":
        hit = out.loc[out["index_right"].notna()].index.nunique()
        details["Matched"] = f"{hit:,} of {len(left):,} Left rows"
    if stat != "none":
        out, line, name = summarise(left, out, stat, ctx.text("summaryColumn"))
        code += f"\n{line}"
        details["New column"] = name
    else:
        out = out.drop(columns=["index_right", "index_left"], errors="ignore").reset_index(drop=True)
        details["Keeps"] = {"left": "every Left row", "inner": "matches only", "right": "every Right row"}[how]
    details["Code"] = code
    if out.empty:
        raise InputError("Nothing matched, so the join is empty. Check which data is Left and which is Right (Left rows are the ones that sit within, touch or contain), or try another way to join.")
    if isinstance(out, gpd.GeoDataFrame) and out.geometry.notna().any():
        shapeless = int(out.geometry.isna().sum())
        if shapeless:
            details["Left out"] = f"{shapeless:,} rows with no shape"
        return vector_result(out[out.geometry.notna()], "join", ctx.tag, details=details)
    os.makedirs(TABLE_DIR, exist_ok=True)
    path = os.path.join(TABLE_DIR, f"join_{ctx.tag}.csv")
    frame = pd.DataFrame(out).drop(columns=[getattr(out, "_geometry_column_name", None)], errors="ignore")
    frame.to_csv(path, index=False)
    return {"dataframePath": path, "tablePath": path, "columns": [str(c) for c in frame.columns],
            "details": {**details, "Rows": f"{len(frame):,}"}}
