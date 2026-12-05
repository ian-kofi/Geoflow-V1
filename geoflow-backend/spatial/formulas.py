"""Formulas over tables, for Data steps: "height_MS * 2", "mean(height_MS)", "name = 'tower'".

Like the raster calculator, a formula is never run as Python. It is parsed into a tree and each
part is checked and worked out by hand, so only column names, values, arithmetic, comparisons and
the functions below are allowed.
"""
import ast
import re

import numpy as np
import pandas as pd

from .common import InputError, date_operands
from .raster_ops import _BIN_OPS as _RASTER_BIN_OPS, _CMP_OPS

_BIN_OPS = {k: v for k, v in _RASTER_BIN_OPS.items() if k is not ast.FloorDiv}

# Functions that turn a whole column into one number, and the pandas call that shows them
_STATS = {"mean": "mean", "median": "median", "sum": "sum", "std": "std", "count": "count"}
# Functions that work on every row, and the numpy name that shows them
_ROWWISE = {"sqrt": np.sqrt, "abs": np.abs, "log": np.log, "log10": np.log10, "exp": np.exp,
            "round": np.round}

# A quoted text, a backticked name, or a lone = (not part of ==, <=, >= or !=)
_TOKENS = re.compile(r"'[^']*'|\"[^\"]*\"|`([^`]*)`|(?<![=<>!])=(?!=)")


def _parse(expression):
    """Returns the tree and the real name behind each backtick placeholder."""
    names = {}

    def swap(m):
        if m.group(1) is not None:
            names[f"_bt{len(names)}"] = m.group(1)
            return f"_bt{len(names) - 1}"
        return "==" if m.group(0) == "=" else m.group(0)

    try:
        return ast.parse(_TOKENS.sub(swap, expression.strip()), mode="eval"), names
    except (SyntaxError, ValueError, RecursionError, MemoryError):  # ValueError: null bytes
        raise InputError(f"Couldn't read '{expression}'. Check for a missing number or bracket.")


def formula_names(expression):
    """The column and value names a formula uses."""
    tree, names = _parse(expression)
    funcs = {n.func for n in ast.walk(tree) if isinstance(n, ast.Call)}
    return {names.get(n.id, n.id) for n in ast.walk(tree) if isinstance(n, ast.Name) and n not in funcs}


def _number(x):
    if isinstance(x, str):
        raise InputError(f"'{x}' is text, so it can't be used in a calculation.")
    if isinstance(x, pd.Series) and not pd.api.types.is_numeric_dtype(x):
        raise InputError(f"'{x.name}' holds text, so it can't be used in a calculation.")
    return x


def _is_dates(x):
    return isinstance(x, pd.Series) and pd.api.types.is_datetime64_any_dtype(x)


def evaluate_frame(expression, frame, values):
    """Works out a formula over a table. Gives a column (one value per row) or a single number."""
    tree, names = _parse(expression)

    def ev(node):
        if isinstance(node, ast.Expression):
            return ev(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float, str)):
            return node.value
        if isinstance(node, ast.Name):
            name = names.get(node.id, node.id)
            if name in frame.columns:
                return frame[name]
            if name in values:
                return values[name]
            raise InputError(f"There's no column or value named '{name}'. Columns: {', '.join(map(str, frame.columns))}")
        if isinstance(node, ast.BinOp) and type(node.op) in _BIN_OPS:
            left, right = _number(ev(node.left)), _number(ev(node.right))
            if isinstance(node.op, ast.Pow) and not isinstance(left, pd.Series) and not isinstance(right, pd.Series):
                left, right = float(left), float(right)  # floats overflow quickly instead of building huge integers
            return _BIN_OPS[type(node.op)](left, right)
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
            value = _number(ev(node.operand))
            return -value if isinstance(node.op, ast.USub) else value
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
            return ~ev(node.operand)
        if isinstance(node, ast.Compare) and len(node.ops) == 1 and type(node.ops[0]) in _CMP_OPS:
            left, right = ev(node.left), ev(node.comparators[0])
            if _is_dates(left) and isinstance(right, str):
                left, right = date_operands(left, right)
            elif _is_dates(right) and isinstance(left, str):
                right, left = date_operands(right, left)
            elif type(node.ops[0]) not in (ast.Eq, ast.NotEq):
                left, right = _number(left), _number(right)
            return _CMP_OPS[type(node.ops[0])](left, right)
        if isinstance(node, ast.BoolOp):
            parts = [ev(v) for v in node.values]
            result = parts[0]
            for p in parts[1:]:
                result = result & p if isinstance(node.op, ast.And) else result | p
            return result
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and not node.keywords:
            fn, args = node.func.id, node.args
            if fn in _STATS and len(args) == 1:
                return float(getattr(_number(ev(args[0])), _STATS[fn])())
            if fn in ("min", "max") and len(args) == 1:
                return float(getattr(_number(ev(args[0])), fn)())
            if fn == "percentile" and len(args) == 2:
                q = ev(args[1])
                if isinstance(q, str) or not 0 <= q <= 100:
                    raise InputError("The percentile must be a number from 0 to 100.")
                return float(_number(ev(args[0])).quantile(q / 100))
            if fn in _ROWWISE and len(args) == 1:
                return _ROWWISE[fn](_number(ev(args[0])))
            if fn == "contains" and len(args) == 2:
                found = ev(args[0]).astype("string").str.contains(str(ev(args[1])), case=False, regex=False)
                return found.fillna(False).astype(bool)
            if fn == "isempty" and len(args) == 1:
                return ev(args[0]).isna()
        raise InputError(f"'{ast.unparse(node)}' is not allowed in a formula.")

    try:
        with np.errstate(all="ignore"):
            return ev(tree)
    except InputError:
        raise
    except ZeroDivisionError:
        raise InputError(f"Can't divide by zero in '{expression}'.")
    except OverflowError:
        raise InputError(f"'{expression}' gives a number that is too large.")
    except Exception:
        raise InputError(f"Couldn't work out '{expression}'. Check the columns hold the right kind of data.")


def pandas_code(expression, values):
    """The formula written as pandas code, with df['col'] for columns and value names as plain names."""
    tree, names = _parse(expression)

    class Rewrite(ast.NodeTransformer):
        def visit_Name(self, node):
            name = names.get(node.id, node.id)
            if name in values:
                return ast.Name(name, ast.Load())
            return ast.Subscript(ast.Name("df", ast.Load()), ast.Constant(name), ast.Load())

        def visit_BoolOp(self, node):
            self.generic_visit(node)
            op = ast.BitAnd() if isinstance(node.op, ast.And) else ast.BitOr()
            result = node.values[0]
            for v in node.values[1:]:
                result = ast.BinOp(result, op, v)
            return result

        def visit_UnaryOp(self, node):
            self.generic_visit(node)
            return ast.UnaryOp(ast.Invert(), node.operand) if isinstance(node.op, ast.Not) else node

        def visit_Call(self, node):
            fn = node.func.id
            args = [self.visit(a) for a in node.args]
            method = lambda target, name, *a, **kw: ast.Call(
                ast.Attribute(target, name, ast.Load()), list(a),
                [ast.keyword(k, ast.Constant(v)) for k, v in kw.items()])
            if fn in _STATS or fn in ("min", "max"):
                return method(args[0], fn)
            if fn == "percentile":
                return method(args[0], "quantile", ast.BinOp(args[1], ast.Div(), ast.Constant(100)))
            if fn == "isempty":
                return method(args[0], "isna")
            if fn == "contains":
                return method(ast.Attribute(args[0], "str", ast.Load()), "contains", args[1], case=False, regex=False, na=False)
            if fn in _ROWWISE:
                return ast.Call(ast.Attribute(ast.Name("np", ast.Load()), fn, ast.Load()), args, [])
            return node

    return ast.unparse(ast.fix_missing_locations(Rewrite().visit(tree.body)))
