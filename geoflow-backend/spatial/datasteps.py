"""Data steps: a list of small edits to a table (new columns, values, keep rows, missing values,
rename, group, sort), run in order. Each step also gives the pandas line that does the same."""
import json
import os
import re

import geopandas as gpd
import numpy as np
import pandas as pd

from .common import VECTOR_KEYS, InputError, fill_values, read_table
from .inspect import _columns_summary, _number
from .raster_ops import TABLE_DIR
from .vector_io import vector_result
from .formulas import evaluate_frame, formula_names, pandas_code

_STATS = {"mean", "median", "min", "max", "sum", "count", "std"}


def _plain_name(name):
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name):
        raise InputError("Name it with letters, numbers and underscores, like height_ft.")
    return name


def _formula(step):
    f = step.get("formula")
    if not isinstance(f, str) or not f.strip():
        raise InputError("Type a formula for this step.")
    return f


def _need(frame, *columns):
    for c in columns:
        if not isinstance(c, str) or not c:
            raise InputError("Pick a column.")
        if c not in frame.columns:
            raise InputError(f"There's no column named '{c}'. Columns: {', '.join(map(str, frame.columns))}")


def _column(frame, step, values):
    name, formula = _plain_name(step.get("name")), _formula(step)
    if name == "geometry" or name == getattr(frame, "_geometry_column_name", None):
        raise InputError("geometry holds the shapes, pick another name.")
    result = evaluate_frame(formula, frame, values)
    frame = frame.copy()
    frame[name] = result
    return frame, None, f"df['{name}'] = {pandas_code(formula, set(values))}"


def _value(frame, step, values):
    name, formula = _plain_name(step.get("name")), _formula(step)
    if name in frame.columns:
        raise InputError(f"{name} is already a column. Pick another name for the value.")
    result = evaluate_frame(formula, frame, values)
    if isinstance(result, (pd.Series, str, bool, np.bool_)):
        raise InputError("A value has to be one number. Use a statistic like mean(height_MS).")
    if pd.isna(result):
        used = [n for n in formula_names(formula) if n in frame.columns]
        raise InputError(f"{name} has no value: there are no rows with {', '.join(sorted(used)) or 'data'} left.")
    return frame, float(result), f"{name} = {pandas_code(formula, set(values))}"


def _keep(frame, step, values):
    formula = _formula(step)
    result = evaluate_frame(formula, frame, values)
    if not isinstance(result, pd.Series) or result.dtype != bool:
        raise InputError("Keep rows needs a condition, like height_MS > 10.")
    return frame[result], None, f"df = df[{pandas_code(formula, set(values))}]"


def _missing(frame, step, values):
    cols = list(step.get("columns") or [])
    _need(frame, *cols)
    if not cols:  # none picked means every column except the shapes
        cols = [c for c in frame.columns if c != getattr(frame, "_geometry_column_name", None)]
    if step.get("action") == "drop":
        return frame.dropna(subset=cols), None, f"df = df.dropna(subset={cols})"
    fill = step.get("fill")
    frame = frame.copy()
    if fill in ("mean", "median"):
        if not all(pd.api.types.is_numeric_dtype(frame[c]) for c in cols):
            raise InputError(f"The {fill} needs number columns, and one of these holds text.")
        frame[cols] = frame[cols].fillna(getattr(frame[cols], fill)())
        return frame, None, f"df[{cols}] = df[{cols}].fillna(df[{cols}].{fill}())"
    try:
        number = float(fill)
    except (TypeError, ValueError):
        raise InputError("Fill with a number, the mean or the median.")
    frame[cols] = frame[cols].fillna(number)
    return frame, None, f"df[{cols}] = df[{cols}].fillna({number})"


def _columns(frame, step, values):
    remove, rename = list(step.get("remove") or []), dict(step.get("rename") or {})
    _need(frame, *remove, *rename)
    lines = []
    if remove:
        frame = frame.drop(columns=remove)
        lines.append(f"df = df.drop(columns={remove})")
    if rename:
        frame = frame.rename(columns=rename)
        lines.append(f"df = df.rename(columns={rename})")
    return frame, None, "\n".join(lines)


def _group(frame, step, values):
    by, stat, col = step.get("by"), step.get("stat"), step.get("column")
    _need(frame, by, col)
    name = _plain_name(step["name"]) if step.get("name") else f"{stat}_{col}"
    if name == by:
        raise InputError(f"'{by}' is already the group column. Pick another name for the result.")
    if stat not in _STATS:
        raise InputError(f"Pick a statistic: {', '.join(sorted(_STATS))}.")
    if stat != "count" and not pd.api.types.is_numeric_dtype(frame[col]):
        raise InputError(f"'{col}' holds text, so the {stat} can't be worked out.")
    out = pd.DataFrame(frame)  # drops the map part, a group is a plain table
    out = getattr(out.groupby(by)[col], stat)().reset_index(name=name)
    return out, None, f"df = df.groupby('{by}')['{col}'].{stat}().reset_index(name='{name}')"


def _sort(frame, step, values):
    col, desc = step.get("column"), bool(step.get("descending"))
    _need(frame, col)
    return frame.sort_values(col, ascending=not desc), None, f"df = df.sort_values('{col}', ascending={not desc})"


_TRUE, _FALSE = {"true", "yes", "y", "1"}, {"false", "no", "n", "0"}


def _as_date(series, source):
    """Reads dates: numbers as time since 1970 (milliseconds or seconds; "auto" tells them apart by
    size), text by pattern or by pandas' own guess."""
    if source in ("ms", "s") or (source == "auto" and pd.api.types.is_numeric_dtype(series)):
        numbers = pd.to_numeric(series, errors="coerce")
        unit = source if source in ("ms", "s") else ("ms" if numbers.abs().max() > 1e11 else "s")
        return pd.to_datetime(numbers, unit=unit, errors="coerce"), f"pd.to_datetime(df['{{c}}'], unit='{unit}')"
    if source == "auto":
        return pd.to_datetime(series, errors="coerce", format="mixed"), "pd.to_datetime(df['{c}'])"
    try:
        return pd.to_datetime(series, format=source, errors="coerce"), f"pd.to_datetime(df['{{c}}'], format='{source}')"
    except ValueError:
        raise InputError(f"'{source}' isn't a date pattern. Write it like %d/%m/%Y.")


def _convert(frame, step, values):
    """Change type: a column to numbers, whole numbers, text, dates or true and false. A date
    stays a date, so it can still be compared and sorted; its pattern is only how it's shown, kept
    in the table's attrs as dateFormats and passed on with the result."""
    col, to = step.get("column"), step.get("to")
    _need(frame, col)
    if col == getattr(frame, "_geometry_column_name", None):
        raise InputError("geometry holds the shapes, so its type can't change.")
    name = _plain_name(step["name"]) if step.get("name") else col
    before = frame[col]
    if to in ("number", "integer"):
        out, code = pd.to_numeric(before, errors="coerce"), "pd.to_numeric(df['{c}'], errors='coerce')"
        if to == "integer":
            out, code = out.round().astype("Int64"), code + ".round().astype('Int64')"
        elif str(step.get("decimals", "")).strip() != "":
            places = int(float(step["decimals"]))
            out, code = out.round(places), code + f".round({places})"
    elif to == "text":
        out, code = before.astype("string"), "df['{c}'].astype('string')"
    elif to == "boolean":
        words = before.astype("string").str.strip().str.lower()
        out = pd.Series(pd.NA, index=before.index, dtype="boolean")
        out[words.isin(_TRUE)], out[words.isin(_FALSE)] = True, False
        code = "df['{c}'].str.lower().map({'true': True, 'yes': True, 'false': False, 'no': False})"
    elif to == "date":
        out, code = _as_date(before, step.get("from") or "auto")
    else:
        raise InputError("Pick the type to change to.")
    lost = int((before.notna() & out.isna()).sum())
    if lost and lost == int(before.notna().sum()):
        raise InputError(f"None of the values in '{col}' could be read as {_TYPE_WORDS.get(to, to)}.")
    frame = frame.copy()
    frame[name] = out
    formats = {k: v for k, v in frame.attrs.get("dateFormats", {}).items() if k != name}
    fmt = step.get("format") or ""
    if to == "date" and fmt:
        formats[name] = fmt
    frame.attrs["dateFormats"] = formats
    line = f"df['{name}'] = {code.replace('{c}', col)}"
    if to == "date" and fmt:
        line += f"\n# shown as df['{name}'].dt.strftime('{fmt}'), but kept as a date for comparing and sorting"
    if lost:
        line += f"  # {lost:,} values couldn't be read and are now empty"
    return frame, None, line


_TYPE_WORDS = {"number": "numbers", "integer": "whole numbers", "text": "text", "date": "dates", "boolean": "true or false"}


_STEPS = {"column": _column, "value": _value, "keep": _keep, "missing": _missing,
          "columns": _columns, "group": _group, "sort": _sort,
          "convert": _convert}


def run_steps(frame, steps, values=None, upto=None):
    """Runs every step in order and reports on each. The table and values returned are the ones
    right after step index `upto` (after the last step if not given)."""
    values, report, failed = dict(values or {}), [], False
    result = None
    for i, step in enumerate(steps):
        entry = {"id": step.get("id"), "ok": True, "error": None, "rowsBefore": len(frame),
                 "rowsAfter": len(frame), "value": None, "code": "",
                 "columnsBefore": [str(c) for c in frame.columns if c != getattr(frame, "_geometry_column_name", None)],
                 "valuesBefore": list(values)}
        if step.get("off"):
            entry["off"] = True
        elif failed:
            entry.update(ok=False, error="Not run: an earlier step has a problem.")
        else:
            try:
                handler = _STEPS.get(step.get("type"))
                if handler is None:
                    raise InputError("This step type isn't known.")
                frame, value, code = handler(frame, step, values)
                if value is not None:
                    values[step["name"]] = value
                entry.update(rowsAfter=len(frame), value=value, code=code)
            except Exception as e:
                msg = str(e) if isinstance(e, InputError) else "Couldn't run this step. Check its settings and the data."
                entry.update(ok=False, error=msg)
                failed = True
        report.append(entry)
        if i == upto:
            result = (frame, dict(values))
    frame, values = result or (frame, values)
    return frame, values, report


_LABELS = {"column": "New column", "value": "Value", "keep": "Keep rows", "missing": "Missing values",
           "columns": "Columns", "group": "Group", "sort": "Sort",
           "convert": "Change type"}


def date_formats(frame):
    """Every date column and how it's shown: the pattern Change type set, or "" for the standard way."""
    set_ = frame.attrs.get("dateFormats", {})
    return {str(c): set_.get(c, "") for c in frame.columns if pd.api.types.is_datetime64_any_dtype(frame[c])}


def _read(parents, safe_path):
    """The first table or set of shapes among the connected results."""
    for parent in parents:
        table = safe_path(parent.get("dataframePath"))
        if table:
            return read_table(table, parent)
        for key in ("exportPath", *VECTOR_KEYS):
            path = safe_path(parent.get(key))
            if path:
                return gpd.read_file(path)
    raise InputError("Connect a table or vector data to work on.")


def data_steps(ctx):
    try:
        steps = json.loads(ctx.text("steps") or "[]")
    except json.JSONDecodeError:
        steps = []
    steps = [s for s in steps if isinstance(s, dict)] if isinstance(steps, list) else []
    frame = _read(ctx.inputs(), ctx.safe_path)
    frame.attrs["dateFormats"] = {k: v for p in ctx.inputs() for k, v in (p.get("dateFormats") or {}).items()}
    out, values, reports = run_steps(frame, steps, ctx.values())
    for i, r in enumerate(reports):
        if not r["ok"]:
            raise InputError(f"Step {i + 1} ({_LABELS.get(steps[i].get('type'), 'Step')}): {r['error']}")
    if out.empty:
        left = next((i + 1 for i, r in enumerate(reports) if not r.get("off") and r["rowsAfter"] == 0), len(steps))
        raise InputError(f"No rows are left after step {left}, so there is nothing to pass on.")
    details = {"Steps": f"{len(steps)} steps", "Rows": f"{len(out):,} of {len(frame):,}",
               **{k: fill_values("{%s}" % k, values) for k in values}}
    formats = date_formats(out)
    if isinstance(out, gpd.GeoDataFrame):
        result = vector_result(out, "steps", ctx.tag, details=details)
        result.pop("dateFormats", None)  # the patterns below win
    else:
        os.makedirs(TABLE_DIR, exist_ok=True)
        path = os.path.join(TABLE_DIR, f"steps_{ctx.tag}.csv")
        out.to_csv(path, index=False)
        result = {"dataframePath": path, "tablePath": path, "columns": [str(c) for c in out.columns],
                  "details": details}
    return {**result, "values": values, "steps": reports, **({"dateFormats": formats} if formats else {})}


def preview(parent, steps, values, upto, look, safe_path):
    """Runs the steps on the connected data for the editor: reports, values and a look at the table."""
    frame = _read([parent or {}], safe_path)
    frame.attrs["dateFormats"] = dict((parent or {}).get("dateFormats") or {})
    steps = [s for s in steps or [] if isinstance(s, dict)]
    out, values, reports = run_steps(frame, steps, values, upto)
    shown = pd.DataFrame(out).drop(columns=[getattr(out, "_geometry_column_name", None)], errors="ignore")
    table = None
    if look == "info":
        table = [{"column": str(c), "type": str(shown[c].dtype), "nonEmpty": int(shown[c].notna().sum())}
                 for c in shown.columns]
    elif look == "missing":
        table = [{"column": str(c), "empty": int(shown[c].isna().sum()),
                  "percent": _number(shown[c].isna().mean() * 100, 1) if len(shown) else 0} for c in shown.columns]
    elif look == "describe":
        table = _columns_summary(shown)[1]
    head = shown.head(20).copy()
    for c in head.columns:  # dates as plain text for the preview table
        if pd.api.types.is_datetime64_any_dtype(head[c]):
            pattern = date_formats(out).get(c) or "%Y-%m-%d %H:%M:%S"
            head[c] = head[c].dt.strftime(pattern).astype(object).where(head[c].notna(), None)
    head = head.astype(object).where(head.notna(), None)  # pandas' own gaps (pd.NA) as plain empties
    rows = [{str(k): _number(v) for k, v in r.items()} for r in head.to_dict("records")]
    return {"steps": reports, "values": values, "columns": [str(c) for c in shown.columns],
            "rowCount": len(shown), "rows": rows, "look": table, "dateFormats": date_formats(out)}
