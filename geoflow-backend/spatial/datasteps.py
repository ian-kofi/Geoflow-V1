"""Data steps: a list of small edits to a table (new columns, values, keep rows, missing values,
rename, group, sort), run in order. Each step also gives the pandas line that does the same."""
import re

import pandas as pd

from .common import InputError
from .formulas import evaluate_frame, formula_names, pandas_code

_STATS = {"mean", "median", "min", "max", "sum", "count", "std"}


def _plain_name(name):
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name):
        raise InputError("Name it with letters, numbers and underscores, like height_ft.")
    return name


def _need(frame, *columns):
    for c in columns:
        if c not in frame.columns:
            raise InputError(f"There's no column named '{c}'. Columns: {', '.join(map(str, frame.columns))}")


def _column(frame, step, values):
    name = _plain_name(step.get("name"))
    result = evaluate_frame(step["formula"], frame, values)
    frame = frame.copy()
    frame[name] = result
    return frame, None, f"df['{name}'] = {pandas_code(step['formula'], set(values))}"


def _value(frame, step, values):
    name = _plain_name(step.get("name"))
    if name in frame.columns:
        raise InputError(f"{name} is already a column. Pick another name for the value.")
    result = evaluate_frame(step["formula"], frame, values)
    if isinstance(result, pd.Series):
        raise InputError("A value has to be one number. Use a statistic like mean(height_MS).")
    if pd.isna(result):
        used = [n for n in formula_names(step["formula"]) if n in frame.columns]
        raise InputError(f"{name} has no value: there are no rows with {', '.join(sorted(used)) or 'data'} left.")
    return frame, float(result), f"{name} = {pandas_code(step['formula'], set(values))}"


def _keep(frame, step, values):
    result = evaluate_frame(step["formula"], frame, values)
    if not isinstance(result, pd.Series) or result.dtype != bool:
        raise InputError("Keep rows needs a condition, like height_MS > 10.")
    return frame[result], None, f"df = df[{pandas_code(step['formula'], set(values))}]"


def _missing(frame, step, values):
    cols = list(step.get("columns") or [])
    _need(frame, *cols)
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
    if stat not in _STATS:
        raise InputError(f"Pick a statistic: {', '.join(sorted(_STATS))}.")
    if stat != "count" and not pd.api.types.is_numeric_dtype(frame[col]):
        raise InputError(f"'{col}' holds text, so the {stat} can't be worked out.")
    out = pd.DataFrame(frame)  # drops the map part, a group is a plain table
    out = getattr(out.groupby(by)[col], stat)().reset_index(name=f"{stat}_{col}")
    return out, None, f"df = df.groupby('{by}')['{col}'].{stat}().reset_index(name='{stat}_{col}')"


def _sort(frame, step, values):
    col, desc = step.get("column"), bool(step.get("descending"))
    _need(frame, col)
    return frame.sort_values(col, ascending=not desc), None, f"df = df.sort_values('{col}', ascending={not desc})"


_STEPS = {"column": _column, "value": _value, "keep": _keep, "missing": _missing,
          "columns": _columns, "group": _group, "sort": _sort}


def run_steps(frame, steps, values=None, upto=None):
    """Runs the steps in order, up to step index `upto` if given.
    Returns the table, all values (incoming plus made) and one report per step run."""
    values, report, failed = dict(values or {}), [], False
    for i, step in enumerate(steps):
        if upto is not None and i > upto:
            break
        entry = {"id": step.get("id"), "ok": True, "error": None, "rowsBefore": len(frame),
                 "rowsAfter": len(frame), "value": None, "code": ""}
        if failed:
            entry.update(ok=False, error="Not run: an earlier step has a problem.")
        elif step.get("off"):
            entry["off"] = True
        else:
            try:
                handler = _STEPS.get(step.get("type"))
                if handler is None:
                    raise InputError("This step type isn't known.")
                frame, value, code = handler(frame, step, values)
                if value is not None:
                    values[step["name"]] = value
                entry.update(rowsAfter=len(frame), value=value, code=code)
            except InputError as e:
                entry.update(ok=False, error=str(e))
                failed = True
        report.append(entry)
    return frame, values, report
