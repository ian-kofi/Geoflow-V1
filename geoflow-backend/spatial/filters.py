"""The Filter node: keeps only the rows (or raster cells) that meet conditions like
"building_height > 20" or "classification = tower", joined with AND or OR, like
df[(df['height'] > 20) & (df['class'] == 'tower')] in a notebook.

Tables and vector data keep the matching rows. Rasters keep the matching cells and empty the
rest; their columns are the band names. Conditions are applied as plain comparisons, never by
evaluating typed text as code.
"""
import json
import os

import geopandas as gpd
import numpy as np
import pandas as pd

from .common import VECTOR_KEYS, InputError, date_operands, read_table
from .raster_io import preview_like, raster_result, read_raster
from .raster_ops import TABLE_DIR
from .vector_io import vector_result

# The operators, and how each one reads in words and in pandas
OPERATORS = {
    ">": ">", ">=": ">=", "<": "<", "<=": "<=", "=": "==", "!=": "!=",
    "contains": "str.contains", "empty": "isna", "notempty": "notna",
}


def _conditions(ctx):
    """The node's conditions as a list of {column, op, value}, without half-filled rows."""
    try:
        rows = json.loads(ctx.text("conditions") or "[]")
    except json.JSONDecodeError:
        rows = []
    rows = [r for r in rows if isinstance(r, dict) and r.get("column") and r.get("op") in OPERATORS]
    if not rows:
        raise InputError("Add a condition, for example building_height > 20.")
    return rows


def _number(text, column, known):
    try:
        return float(text)
    except (TypeError, ValueError):
        pass
    if text in known:
        return float(known[text])
    hint = (f"Values from earlier steps: {', '.join(known)}." if known else "There are no values from earlier steps.")
    if str(text).isidentifier():
        raise InputError(f"'{column}' holds numbers, so compare it with a number or a value name. "
                         f"There's no value named '{text}'. {hint}")
    raise InputError(f"'{column}' holds numbers, so compare it with a number, not '{text}'.")


def _test(values, numeric, op, raw, column, known):
    """True where one condition holds, for a pandas Series (table column) or a numpy array (band)."""
    if op == "empty":
        return pd.isna(values)
    if op == "notempty":
        return ~pd.isna(values)
    if pd.api.types.is_datetime64_any_dtype(values):
        if op == "contains":
            raise InputError(f"'contains' is for text, but '{column}' holds dates.")
        values, value = date_operands(values, raw)
        result = {">": values > value, ">=": values >= value, "<": values < value, "<=": values <= value,
                  "=": values == value, "!=": values != value}[op]
        return result & ~pd.isna(values) if op != "!=" else result
    if op == "contains":
        if numeric:
            raise InputError(f"'contains' is for text, but '{column}' holds numbers.")
        return values.astype(str).str.contains(str(raw), case=False, regex=False, na=False)
    if numeric:
        value = _number(raw, column, known)
    else:
        if op not in ("=", "!="):
            sample = values.dropna().astype(str).head(20)
            if len(sample) and pd.to_datetime(sample, errors="coerce", format="mixed").notna().all():
                raise InputError(f"'{column}' holds dates written as text, so > and < can't compare them. "
                                 "Add a Change type step to make it a date (or run that step again if it's "
                                 "already there), then filter.")
            raise InputError(f"'{column}' holds text, so only =, ≠ (not equal), contains, is empty and is not empty "
                             "work on it.")
        value = str(raw)
        values = values.astype(str).where(values.notna())
    with np.errstate(invalid="ignore"):
        result = {">": values > value, ">=": values >= value, "<": values < value, "<=": values <= value,
                  "=": values == value, "!=": values != value}[op]
    return result & ~pd.isna(values) if op != "!=" else result


def _code(rows, match, known, numeric_of, frame=None):
    """The conditions as the pandas line you'd write."""
    def one(r):
        col, op, raw = r["column"], r["op"], r.get("value", "")
        if op == "empty":
            return f"df['{col}'].isna()"
        if op == "notempty":
            return f"df['{col}'].notna()"
        if op == "contains":
            return f"df['{col}'].str.contains('{raw}')"
        if frame is not None and pd.api.types.is_datetime64_any_dtype(frame[col]):
            whole_day = ".dt.normalize()" if ":" not in str(raw) else ""
            return f"(df['{col}']{whole_day} {OPERATORS[op]} '{str(raw).strip()}')"
        try:
            value = repr(float(raw)).removesuffix(".0")
        except ValueError:
            value = str(raw) if raw in known and numeric_of(col) else repr(str(raw))
        return f"(df['{col}'] {OPERATORS[op]} {value})"
    return "df[" + f" {'&' if match == 'all' else '|'} ".join(one(r) for r in rows) + "]"


def _words(rows, match):
    """The conditions in words, for rasters: "cells where elevation > 200 and slope < 15"."""
    sign = {">=": "≥", "<=": "≤", "!=": "≠"}
    def one(r):
        if r["op"] == "empty":
            return f"{r['column']} is empty"
        if r["op"] == "notempty":
            return f"{r['column']} is not empty"
        return f"{r['column']} {sign.get(r['op'], r['op'])} {r.get('value', '')}"
    return "cells where " + f" {'and' if match == 'all' else 'or'} ".join(one(r) for r in rows)


def _mask(frame, rows, match, numeric_of, known):
    """True for the rows (or cells) meeting all the conditions, or any of them."""
    tests = []
    for r in rows:
        if r["column"] not in frame:
            raise InputError(f"There's no column named '{r['column']}'. Columns: {', '.join(map(str, frame))}.")
        tests.append(_test(frame[r["column"]], numeric_of(r["column"]), r["op"], r.get("value", ""), r["column"], known))
    out = tests[0]
    for t in tests[1:]:
        out = (out & t) if match == "all" else (out | t)
    return out


def filter_rows(ctx):
    rows = _conditions(ctx)
    match = ctx.choice("match", ("all", "any"), "all")
    known = ctx.values()
    for parent in ctx.inputs():
        path = ctx.safe_path(parent.get("rasterPath"))
        if path:
            raster = read_raster(path)
            bands = {str(n): b for n, b in zip(raster.names, raster.data)}
            keep = np.asarray(_mask(bands, rows, match, lambda c: True, known))
            data = raster.data.copy()
            data[:, ~keep] = np.nan
            had = int(np.isfinite(raster.data[0]).sum())
            kept = int(np.isfinite(data[0]).sum())
            details = {"Kept": _words(rows, match),
                       "Cells kept": f"{kept:,} of {had:,} ({kept / had * 100 if had else 0:.1f}%)"}
            return {**raster_result(raster.with_data(data, raster.names), "filter", ctx.tag,
                                    preview_like(parent.get("legend"), raster), details), "values": known}

        table = ctx.safe_path(parent.get("dataframePath"))
        if table:
            df = read_table(table, parent)
            numeric = lambda c: pd.api.types.is_numeric_dtype(df[c]) and not pd.api.types.is_bool_dtype(df[c])
            out = df[_mask(df, rows, match, numeric, known).fillna(False).astype(bool)]
            code = _code(rows, match, known, numeric, df)
            os.makedirs(TABLE_DIR, exist_ok=True)
            csv_path = os.path.join(TABLE_DIR, f"filter_{ctx.tag}.csv")
            out.to_csv(csv_path, index=False)
            return {"dataframePath": csv_path, "tablePath": csv_path, "columns": [str(c) for c in out.columns],
                    "details": {"Code": code, "Rows kept": f"{len(out):,} of {len(df):,}"}, "values": known}

        # Vector data, in its own coordinate system if it was converted to another
        for key in ("exportPath", *VECTOR_KEYS):
            path = ctx.safe_path(parent.get(key))
            if path:
                gdf = gpd.read_file(path)
                numeric = lambda c: pd.api.types.is_numeric_dtype(gdf[c]) and not pd.api.types.is_bool_dtype(gdf[c])
                out = gdf[_mask(gdf, rows, match, numeric, known).fillna(False).astype(bool)]
                code = _code(rows, match, known, numeric, gdf)
                if out.empty:
                    raise InputError("No rows meet the conditions, so there is nothing to keep.")
                return {**vector_result(out, "filter", ctx.tag,
                                        details={"Code": code, "Rows kept": f"{len(out):,} of {len(gdf):,}"}),
                        "values": known}
    raise InputError("Connect a table, vector data or a raster to filter.")
