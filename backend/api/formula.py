"""
Safe formula engine for calculated columns, measures and rules.

Syntax (Excel-like):
    [Column Name]                 a column (always in square brackets)
    + - * /  ( )                  arithmetic
    = <> != < <= > >=             comparisons ( "=" works like "==" )
    AND OR NOT                    logic
    "text"  123  1.5              literals

Row functions:   IF(cond, a, b), ABS(x), ROUND(x, n), MIN(a, b, ...), MAX(a, b, ...),
                 COALESCE(x, default) / IFNULL, ISNULL(x), CONTAINS(text, "part"),
                 IN(x, "a", "b", ...), LOWER(x), UPPER(x), YEAR(d), MONTH(d), DAY(d),
                 WEEKDAY(d), HOUR(d)
Aggregates (measures only):
                 SUM(x), AVG(x), MEDIAN(x), MIN(x), MAX(x), COUNT(), COUNT(x),
                 COUNTIF(cond), DISTINCT(x)

Examples:
    Total Rejection (column) = [Rej Casting] + [Rej Machining] + [Rej Visual]
    Rejection %      (measure) = SUM([Total Rejection]) / SUM([Production Qty]) * 100
    Rejection excl. setup      = SUM(IF([Setup] = "X", 0, [Rejection]))
    Exclude trial rows (rule)  = [Batch Type] = "Trial"

Only the constructs above are allowed — formulas are parsed with Python's `ast`
module and anything else (attributes, imports, subscripts...) is rejected.
"""

import ast
import re

import numpy as np
import pandas as pd
from pandas.api.types import is_datetime64_any_dtype, is_numeric_dtype


class FormulaError(ValueError):
    pass


AGG_FUNCS = {"SUM", "AVG", "AVERAGE", "MEAN", "MEDIAN", "COUNT", "COUNTIF", "DISTINCT", "MIN", "MAX"}
ROW_FUNCS = {"IF", "ABS", "ROUND", "MIN", "MAX", "COALESCE", "IFNULL", "ISNULL", "CONTAINS", "IN", "LOWER",
             "UPPER", "YEAR", "MONTH", "DAY", "WEEKDAY", "HOUR", "NOT"}
_COL = re.compile(r"\[([^\[\]]+)\]")


def _prepare(text, columns):
    """Replace [Column] with safe placeholders and translate Excel-style operators."""
    if not text or not str(text).strip():
        raise FormulaError("Formula is empty.")
    text = str(text).strip()
    if text.startswith("="):
        text = text[1:]
    refs = {}
    colset = list(columns)

    def sub(m):
        name = m.group(1).strip()
        match = next((c for c in colset if c == name), None) or next((c for c in colset if c.lower() == name.lower()), None)
        if match is None:
            raise FormulaError(f"Unknown column [{name}].")
        key = f"_c{len(refs)}"
        for k, v in refs.items():
            if v == match:
                return k
        refs[key] = match
        return key

    # protect string literals while rewriting operators
    strings = []

    def keep(m):
        strings.append(m.group(0))
        return f"__S{len(strings) - 1}__"

    body = re.sub(r'"[^"]*"|\'[^\']*\'', keep, text)
    body = _COL.sub(sub, body)
    body = body.replace("<>", "!=")
    body = re.sub(r"(?<![=!<>])=(?!=)", "==", body)
    body = re.sub(r"\bAND\b", " and ", body, flags=re.I)
    body = re.sub(r"\bOR\b", " or ", body, flags=re.I)
    body = re.sub(r"\bNOT\b(?!\s*\()", " not ", body, flags=re.I)
    body = re.sub(r"\bTRUE\b", "True", body, flags=re.I)
    body = re.sub(r"\bFALSE\b", "False", body, flags=re.I)
    body = re.sub(r"__S(\d+)__", lambda m: strings[int(m.group(1))], body)
    if re.search(r"[\[\]]", body):
        raise FormulaError("Column names must be written as [Column Name].")
    return body, refs


_ALLOWED = (ast.Expression, ast.BinOp, ast.UnaryOp, ast.Compare, ast.BoolOp, ast.Call, ast.Name, ast.Constant,
            ast.Add, ast.Sub, ast.Mult, ast.Div, ast.Mod, ast.Pow, ast.USub, ast.UAdd, ast.Not, ast.And, ast.Or,
            ast.Eq, ast.NotEq, ast.Lt, ast.LtE, ast.Gt, ast.GtE, ast.Load)


def _validate(tree):
    for node in ast.walk(tree):
        if not isinstance(node, _ALLOWED):
            raise FormulaError(f"Not allowed in formulas: {type(node).__name__}")
        if isinstance(node, ast.Call):
            if not isinstance(node.func, ast.Name):
                raise FormulaError("Only built-in functions like SUM(), IF() are allowed.")
            name = node.func.id.upper()
            if name not in AGG_FUNCS | ROW_FUNCS:
                raise FormulaError(f"Unknown function {node.func.id}(). Try SUM, AVG, COUNT, COUNTIF, IF, ROUND, MIN, MAX…")
            if node.keywords:
                raise FormulaError("Function arguments can't be named.")
        if isinstance(node, ast.Name) and not re.fullmatch(r"_c\d+", node.id):
            # bare names are only valid as function names (checked above via Call.func)
            pass
        if isinstance(node, ast.Constant) and not isinstance(node.value, (int, float, str, bool)):
            raise FormulaError("Unsupported value in formula.")


def _is_agg_call(node):
    if not isinstance(node, ast.Call):
        return False
    n = node.func.id.upper()
    if n in ("MIN", "MAX"):
        return len(node.args) == 1
    return n in AGG_FUNCS


class Formula:
    def __init__(self, text, columns):
        self.text = text
        body, self.refs = _prepare(text, columns)
        try:
            self.tree = ast.parse(body, mode="eval")
        except SyntaxError:
            raise FormulaError("Formula has a syntax error — check brackets, quotes and commas.")
        _validate(self.tree)
        # function names used as bare variables
        for node in ast.walk(self.tree):
            if isinstance(node, ast.Name) and not node.id.startswith("_c"):
                parent_ok = any(isinstance(p, ast.Call) and p.func is node for p in ast.walk(self.tree))
                if not parent_ok and node.id not in ("True", "False"):
                    raise FormulaError(f"Unknown name '{node.id}'. Put column names in [brackets] and text in \"quotes\".")
        self.is_aggregate = any(_is_agg_call(n) for n in ast.walk(self.tree))
        self.columns = list(self.refs.values())

    @property
    def additive(self):
        """True for a plain SUM/COUNT/COUNTIF measure (safe to add up across groups)."""
        b = self.tree.body
        return _is_agg_call(b) and b.func.id.upper() in ("SUM", "COUNT", "COUNTIF")

    # -- row level ----------------------------------------------------------------
    def eval_rows(self, df):
        if self.is_aggregate:
            raise FormulaError("This formula uses SUM/AVG/COUNT, so it is a measure, not a row formula.")
        out = _RowEval(df, self.refs).visit(self.tree.body)
        if not isinstance(out, pd.Series):
            out = pd.Series(out, index=df.index)
        return out

    # -- aggregate level ----------------------------------------------------------
    def eval_groups(self, df, by=None):
        """Scalar when by is None, else a Series indexed by the group keys."""
        if not self.is_aggregate:
            raise FormulaError("A measure needs an aggregate like SUM(), AVG(), COUNT() or COUNTIF().")
        keys = None
        if by is not None:
            keys = [df[k] if isinstance(k, str) else k for k in (by if isinstance(by, list) else [by])]
        out = _AggEval(df, self.refs, keys).visit(self.tree.body)
        if isinstance(out, pd.Series):
            out = out.replace([np.inf, -np.inf], np.nan).astype(float)
        elif out is not None:
            out = float(out)
            if not np.isfinite(out):
                out = np.nan
        return out


# ------------------------------------------------------------------------------------
def _num(x):
    if isinstance(x, pd.Series) and not is_numeric_dtype(x) and not is_datetime64_any_dtype(x):
        conv = pd.to_numeric(x, errors="coerce")
        if conv.notna().any():
            return conv
    return x


def _bool(x):
    if isinstance(x, pd.Series):
        return x.fillna(False).astype(bool)
    return bool(x)


def _compare(a, b, op):
    # compare a datetime column with a "2026-01-31" string
    if isinstance(a, pd.Series) and is_datetime64_any_dtype(a) and isinstance(b, str):
        b = pd.Timestamp(b)
    if isinstance(b, pd.Series) and is_datetime64_any_dtype(b) and isinstance(a, str):
        a = pd.Timestamp(a)
    # text comparisons are case-insensitive and trimmed for == / !=
    if isinstance(op, (ast.Eq, ast.NotEq)):
        if isinstance(b, str) and isinstance(a, pd.Series) and not is_numeric_dtype(a):
            a = a.astype(str).str.strip().str.lower().where(a.notna(), None)
            b = b.strip().lower()
        elif isinstance(a, str) and isinstance(b, pd.Series) and not is_numeric_dtype(b):
            b = b.astype(str).str.strip().str.lower().where(b.notna(), None)
            a = a.strip().lower()
        elif isinstance(b, (int, float)) and isinstance(a, pd.Series):
            a = _num(a)
        elif isinstance(a, (int, float)) and isinstance(b, pd.Series):
            b = _num(b)
    else:
        a, b = _num(a), _num(b)
    ops = {ast.Eq: lambda x, y: x == y, ast.NotEq: lambda x, y: x != y, ast.Lt: lambda x, y: x < y,
           ast.LtE: lambda x, y: x <= y, ast.Gt: lambda x, y: x > y, ast.GtE: lambda x, y: x >= y}
    return ops[type(op)](a, b)


class _RowEval(ast.NodeVisitor):
    def __init__(self, df, refs):
        self.df = df
        self.refs = refs

    def generic_visit(self, node):
        raise FormulaError(f"Not allowed: {type(node).__name__}")

    def visit_Constant(self, node):
        return node.value

    def visit_Name(self, node):
        if node.id in self.refs:
            return self.df[self.refs[node.id]]
        raise FormulaError(f"Unknown name '{node.id}'.")

    def visit_UnaryOp(self, node):
        v = self.visit(node.operand)
        if isinstance(node.op, ast.USub):
            return -_num(v)
        if isinstance(node.op, ast.UAdd):
            return _num(v)
        return ~_bool(v) if isinstance(v, pd.Series) else (not v)

    def visit_BinOp(self, node):
        a, b = self.visit(node.left), self.visit(node.right)
        if isinstance(node.op, ast.Add) and (isinstance(a, str) or isinstance(b, str)):
            return (a.astype(str) if isinstance(a, pd.Series) else str(a)) + (b.astype(str) if isinstance(b, pd.Series) else str(b))
        a, b = _num(a), _num(b)
        if isinstance(node.op, ast.Add):
            return a + b
        if isinstance(node.op, ast.Sub):
            return a - b
        if isinstance(node.op, ast.Mult):
            return a * b
        if isinstance(node.op, ast.Pow):
            return a ** b
        if isinstance(node.op, ast.Mod):
            return a % b
        with np.errstate(divide="ignore", invalid="ignore"):
            out = a / b
        if isinstance(out, pd.Series):
            return out.replace([np.inf, -np.inf], np.nan)
        return np.nan if not np.isfinite(out) else out

    def visit_Compare(self, node):
        left = self.visit(node.left)
        result = None
        for op, comp in zip(node.ops, node.comparators):
            right = self.visit(comp)
            r = _compare(left, right, op)
            result = r if result is None else (_bool(result) & _bool(r))
            left = right
        return result

    def visit_BoolOp(self, node):
        vals = [_bool(self.visit(v)) for v in node.values]
        out = vals[0]
        for v in vals[1:]:
            out = (out & v) if isinstance(node.op, ast.And) else (out | v)
        return out

    def _series(self, v):
        return v if isinstance(v, pd.Series) else pd.Series(v, index=self.df.index)

    def visit_Call(self, node):
        name = node.func.id.upper()
        if _is_agg_call(node):
            raise FormulaError(f"{name}() adds up many rows, so it can only be used in a measure.")
        args = [self.visit(a) for a in node.args]
        n = len(args)
        if name == "IF":
            if n not in (2, 3):
                raise FormulaError("IF needs (condition, value if true, value if false).")
            cond = _bool(self._series(args[0]))
            a = self._series(args[1])
            b = self._series(args[2] if n == 3 else np.nan)
            return a.where(cond, b)
        if name == "NOT":
            return ~_bool(self._series(args[0]))
        if name == "ABS":
            return _num(args[0]).abs() if isinstance(args[0], pd.Series) else abs(args[0])
        if name == "ROUND":
            digits = int(args[1]) if n > 1 else 0
            return _num(args[0]).round(digits) if isinstance(args[0], pd.Series) else round(args[0], digits)
        if name in ("MIN", "MAX"):
            frame = pd.concat([_num(self._series(a)) for a in args], axis=1)
            return frame.min(axis=1) if name == "MIN" else frame.max(axis=1)
        if name in ("COALESCE", "IFNULL"):
            out = self._series(args[0])
            for a in args[1:]:
                out = out.where(out.notna(), self._series(a))
            return out
        if name == "ISNULL":
            return self._series(args[0]).isna()
        if name == "CONTAINS":
            return self._series(args[0]).astype(str).str.contains(str(args[1]), case=False, regex=False, na=False)
        if name == "IN":
            vals = {str(v).strip().lower() for v in args[1:]}
            return self._series(args[0]).astype(str).str.strip().str.lower().isin(vals)
        if name in ("LOWER", "UPPER"):
            s = self._series(args[0]).astype(str)
            return s.str.lower() if name == "LOWER" else s.str.upper()
        if name in ("YEAR", "MONTH", "DAY", "WEEKDAY", "HOUR"):
            d = pd.to_datetime(self._series(args[0]), errors="coerce")
            return {"YEAR": d.dt.year, "MONTH": d.dt.month, "DAY": d.dt.day, "WEEKDAY": d.dt.dayofweek + 1,
                    "HOUR": d.dt.hour}[name].astype(float)
        raise FormulaError(f"{name}() can't be used here.")


class _AggEval(_RowEval):
    """Evaluates measures: aggregates are computed per group, arithmetic combines the results."""

    def __init__(self, df, refs, keys):
        super().__init__(df, refs)
        self.keys = keys

    def visit_Name(self, node):
        raise FormulaError("In a measure, wrap columns in SUM(), AVG(), COUNT(), MIN(), MAX()…  e.g. SUM([Qty]).")

    def visit_Call(self, node):
        name = node.func.id.upper()
        if not _is_agg_call(node):
            # row-style functions around aggregates, e.g. ROUND(SUM([a]) / SUM([b]) * 100, 1)
            if name == "IF" and len(node.args) == 3:
                cond, a, b = (self.visit(x) for x in node.args)
                if isinstance(cond, pd.Series) or isinstance(a, pd.Series) or isinstance(b, pd.Series):
                    idx = next(x.index for x in (cond, a, b) if isinstance(x, pd.Series))
                    s = lambda v: v if isinstance(v, pd.Series) else pd.Series(v, index=idx)
                    return s(a).where(_bool(s(cond)), s(b))
                return a if cond else b
            if name in ("ROUND", "ABS", "MIN", "MAX", "COALESCE", "IFNULL"):
                args = [self.visit(x) for x in node.args]
                if name == "ROUND":
                    return args[0].round(int(args[1]) if len(args) > 1 else 0) if isinstance(args[0], pd.Series) else round(args[0], int(args[1]) if len(args) > 1 else 0)
                if name == "ABS":
                    return args[0].abs() if isinstance(args[0], pd.Series) else abs(args[0])
                if name in ("COALESCE", "IFNULL"):
                    out = args[0]
                    for a in args[1:]:
                        out = out.where(out.notna(), a) if isinstance(out, pd.Series) else (a if out is None or (isinstance(out, float) and np.isnan(out)) else out)
                    return out
                frame = pd.concat([a if isinstance(a, pd.Series) else pd.Series(a) for a in args], axis=1)
                return frame.min(axis=1) if name == "MIN" else frame.max(axis=1)
            raise FormulaError(f"{name}() works on single rows; use it inside SUM()/AVG()… in a measure.")

        row = _RowEval(self.df, self.refs)
        if name == "COUNT" and not node.args:
            vals = pd.Series(1.0, index=self.df.index)
            how = "sum"
        else:
            if len(node.args) != 1:
                raise FormulaError(f"{name}() takes one argument.")
            vals = row.visit(node.args[0])
            if not isinstance(vals, pd.Series):
                vals = pd.Series(vals, index=self.df.index)
            if name == "COUNTIF":
                vals, how = _bool(vals).astype(float), "sum"
            elif name == "COUNT":
                vals, how = vals.notna().astype(float), "sum"
            elif name == "DISTINCT":
                how = "nunique"
            else:
                if vals.dtype == bool:
                    vals = vals.astype(float)
                vals = _num(vals)
                how = {"SUM": "sum", "AVG": "mean", "AVERAGE": "mean", "MEAN": "mean", "MEDIAN": "median",
                       "MIN": "min", "MAX": "max"}[name]
        if self.keys is None:
            return getattr(vals, how)() if how != "nunique" else vals.nunique()
        g = vals.groupby(self.keys, observed=True, dropna=True)
        return getattr(g, how)()


def infer_type(series):
    if is_datetime64_any_dtype(series):
        return "datetime"
    if series.dtype == bool:
        return "category"
    if is_numeric_dtype(series):
        return "numeric"
    return "category"
