"""
Data quality checks and cleaning.

Cleaning is stored as a list of steps on the dataset and replayed on top of the
original file every time it is loaded. Nothing in the uploaded file is changed,
so any step can be undone and "Reset" always gets back to the original data.
"""

import re

import numpy as np
import pandas as pd
from pandas.api.types import is_numeric_dtype

from .analytics import to_py

PLACEHOLDERS = {"", "nan", "none", "null", "n/a", "na", "#n/a", "-", "--", "?", "#value!", "#ref!", "#div/0!", "nil"}

ISSUE_LABELS = {
    "missing": "Missing values",
    "invalid": "Invalid values",
    "duplicates": "Duplicate rows",
    "inconsistent": "Inconsistent spelling",
    "outliers": "Extreme values (outliers)",
    "empty": "Empty column",
    "constant": "Single-value column",
}


# ----------------------------------------------------------------------------
# Masks
# ----------------------------------------------------------------------------
def blank_mask(raw_col):
    """True where the original cell was empty or a placeholder like N/A, -, #N/A."""
    m = raw_col.isna()
    if not is_numeric_dtype(raw_col):
        txt = raw_col.astype(str).str.strip().str.lower()
        m |= txt.isin(PLACEHOLDERS)
    return m


def _raw_for(raw, df, col):
    if raw is None or col not in raw.columns:
        return None
    return raw[col].reindex(df.index)


def missing_mask(raw, df, col):
    r = _raw_for(raw, df, col)
    if r is None:
        return df[col].isna()
    return df[col].isna() & blank_mask(r)


def invalid_mask(raw, df, types, col):
    """Cells that had a value in the file but could not be read as number/date."""
    if types.get(col) not in ("numeric", "datetime"):
        return pd.Series(False, index=df.index)
    r = _raw_for(raw, df, col)
    if r is None:
        return pd.Series(False, index=df.index)
    return df[col].isna() & ~blank_mask(r)


def _norm_key(v):
    return re.sub(r"[\s_\-]+", " ", str(v)).strip().lower()


def inconsistent_groups(s):
    """Groups of spellings that only differ by case/spaces/dashes, e.g. 'Line 1', 'line-1', 'LINE 1'."""
    vc = s.dropna().astype(str).value_counts()
    if vc.empty:
        return []
    keys = pd.Series({v: _norm_key(v) for v in vc.index})
    groups = []
    for key, members in keys.groupby(keys):
        variants = list(members.index)
        if len(variants) > 1:
            counts = {v: int(vc[v]) for v in variants}
            main = max(counts, key=counts.get)
            groups.append({"key": key, "use": main, "variants": counts,
                           "rows": sum(c for v, c in counts.items() if v != main)})
    return sorted(groups, key=lambda g: -g["rows"])


def outlier_bounds(s, k=3.0):
    s = s.dropna()
    if len(s) < 20 or s.nunique() < 5:
        return None
    q1, q3 = s.quantile(0.25), s.quantile(0.75)
    iqr = q3 - q1
    if iqr <= 0:
        return None
    return float(q1 - k * iqr), float(q3 + k * iqr)


# ----------------------------------------------------------------------------
# Applying steps
# ----------------------------------------------------------------------------
def _fill_value(s, method, value, col_type):
    if method == "value":
        if col_type == "numeric":
            try:
                return float(value)
            except (TypeError, ValueError):
                return None
        if col_type == "datetime":
            return pd.to_datetime(value, errors="coerce")
        return value if value not in (None, "") else "Unknown"
    if method == "unknown":
        return "Unknown"
    nn = s.dropna()
    if nn.empty:
        return None
    if method == "mean" and col_type == "numeric":
        return nn.mean()
    if method == "median":
        if col_type == "numeric":
            return nn.median()
        if col_type == "datetime":
            return nn.sort_values().iloc[len(nn) // 2]
    if method == "zero" and col_type == "numeric":
        return 0.0
    if method == "mode":
        return nn.mode().iloc[0]
    return None


def apply_steps(raw, df, types, steps):
    """Replay cleaning steps. Rows keep their original index so masks stay aligned with the raw file."""
    for st in steps or []:
        op = st.get("op")
        cols = [c for c in (st.get("columns") or []) if c in df.columns]
        if op == "ignore":
            continue
        if op == "drop_duplicates":
            df = df[~df.duplicated(keep="first")]
        elif op == "drop_missing":
            mask = pd.Series(False, index=df.index)
            for c in cols:
                mask |= missing_mask(raw, df, c)
            df = df[~mask]
        elif op == "drop_invalid":
            mask = pd.Series(False, index=df.index)
            for c in cols:
                mask |= invalid_mask(raw, df, types, c)
            df = df[~mask]
        elif op == "fill_missing":
            # Fills both blank cells and invalid cells (both are empty after typing)
            df = df.copy()
            for c in cols:
                val = _fill_value(df[c], st.get("method", "median"), st.get("value"), types.get(c))
                if val is None or (isinstance(val, float) and np.isnan(val)):
                    continue
                target = df[c].isna()
                if st.get("only") == "invalid":
                    target &= invalid_mask(raw, df, types, c)
                elif st.get("only") == "missing":
                    target &= missing_mask(raw, df, c)
                df.loc[target, c] = val
        elif op == "standardize":
            df = df.copy()
            for c in cols:
                mapping = {}
                for g in inconsistent_groups(df[c]):
                    for v in g["variants"]:
                        if v != g["use"]:
                            mapping[v] = g["use"]
                if mapping:
                    df[c] = df[c].map(lambda v: mapping.get(v, v) if v is not None else v)
        elif op in ("remove_outliers", "cap_outliers"):
            df = df.copy() if op == "cap_outliers" else df
            for c in cols:
                if types.get(c) != "numeric":
                    continue
                b = outlier_bounds(df[c])
                if not b:
                    continue
                if op == "remove_outliers":
                    df = df[~((df[c] < b[0]) | (df[c] > b[1]))]
                else:
                    df[c] = df[c].clip(lower=b[0], upper=b[1])
        elif op == "drop_columns":
            df = df.drop(columns=cols)
    return df


def describe_step(st):
    cols = st.get("columns") or []
    on = (cols[0] if len(cols) == 1 else f"{len(cols)} columns") if cols else "all rows"
    methods = {"median": "median", "mean": "average", "mode": "most common value", "zero": "0",
               "unknown": "'Unknown'", "value": f"'{st.get('value')}'"}
    op = st.get("op")
    if op == "drop_duplicates":
        return "Removed duplicate rows"
    if op == "drop_missing":
        return f"Removed rows with missing values in {on}"
    if op == "drop_invalid":
        return f"Removed rows with invalid values in {on}"
    if op == "fill_missing":
        what = {"invalid": "invalid", "missing": "missing"}.get(st.get("only"), "empty/invalid")
        return f"Filled {what} cells in {on} with {methods.get(st.get('method'), st.get('method'))}"
    if op == "standardize":
        return f"Standardised spelling in {on}"
    if op == "remove_outliers":
        return f"Removed outlier rows in {on}"
    if op == "cap_outliers":
        return f"Capped outliers in {on}"
    if op == "drop_columns":
        return f"Removed column{'s' if len(cols) > 1 else ''} {', '.join(cols)}"
    if op == "ignore":
        return f"Ignored issue: {st.get('issue')}"
    return op


# ----------------------------------------------------------------------------
# Quality report
# ----------------------------------------------------------------------------
def _sev(pct, high, med):
    return "high" if pct >= high else "medium" if pct >= med else "low"


def _recommended_fill(col_type):
    if col_type == "numeric":
        return {"op": "fill_missing", "method": "median"}
    if col_type == "datetime":
        return {"op": "drop_missing"}
    return {"op": "fill_missing", "method": "unknown"}


def quality(raw, df, types, steps):
    n = len(df)
    ignored = {s.get("issue") for s in steps or [] if s.get("op") == "ignore"}
    issues = []

    def add(issue):
        if issue["id"] not in ignored:
            issues.append(issue)

    dups = int(df.duplicated(keep="first").sum()) if n else 0
    if dups:
        pct = dups / n * 100
        add({"id": "duplicates", "type": "duplicates", "column": None, "count": dups, "pct": pct,
             "severity": _sev(pct, 5, 0.5),
             "message": f"{dups:,} rows are exact copies of another row. They inflate counts and totals.",
             "recommended": {"op": "drop_duplicates"},
             "actions": [{"label": "Remove duplicates", "step": {"op": "drop_duplicates"}}]})

    for c in df.columns:
        t = types.get(c, "text")
        s = df[c]
        if n == 0:
            break

        nonnull = s.notna().sum()
        if nonnull == 0:
            add({"id": f"empty:{c}", "type": "empty", "column": c, "count": n, "pct": 100.0, "severity": "low",
                 "message": "This column has no values at all.",
                 "recommended": {"op": "drop_columns", "columns": [c]},
                 "actions": [{"label": "Remove column", "step": {"op": "drop_columns", "columns": [c]}}]})
            continue

        miss = missing_mask(raw, df, c)
        m = int(miss.sum())
        if m:
            pct = m / n * 100
            fills = []
            if t == "numeric":
                fills = [("median", "Fill with median"), ("mean", "Fill with average"), ("zero", "Fill with 0")]
            elif t == "datetime":
                fills = [("median", "Fill with middle date")]
            else:
                fills = [("unknown", "Fill with 'Unknown'"), ("mode", "Fill with most common")]
            actions = [{"label": lbl, "step": {"op": "fill_missing", "columns": [c], "method": meth, "only": "missing"}}
                       for meth, lbl in fills]
            actions.append({"label": "Remove these rows", "step": {"op": "drop_missing", "columns": [c]}})
            if pct >= 60:
                actions.append({"label": "Remove column", "step": {"op": "drop_columns", "columns": [c]}})
            rec = {**_recommended_fill(t), "columns": [c]}
            if rec["op"] == "fill_missing":
                rec["only"] = "missing"
            add({"id": f"missing:{c}", "type": "missing", "column": c, "count": m, "pct": pct,
                 "severity": "low" if t == "text" else _sev(pct, 20, 5),
                 "message": f"{m:,} empty cells ({pct:.1f}% of rows)." + (" Free-text column, used only for search." if t == "text" else ""),
                 "recommended": rec, "actions": actions})

        inv = invalid_mask(raw, df, types, c)
        k = int(inv.sum())
        if k:
            pct = k / n * 100
            examples = raw[c].reindex(df.index)[inv].astype(str).value_counts().head(5)
            ex = [{"value": v, "count": int(cnt)} for v, cnt in examples.items()]
            kind = "a number" if t == "numeric" else "a date"
            fill_m = "median"
            add({"id": f"invalid:{c}", "type": "invalid", "column": c, "count": k, "pct": pct,
                 "severity": _sev(pct, 2, 0.01),
                 "message": f"{k:,} cells can't be read as {kind}, e.g. " + ", ".join(f"'{e['value']}'" for e in ex[:3]) + ". They are treated as empty.",
                 "examples": ex,
                 "recommended": {"op": "drop_invalid", "columns": [c]},
                 "actions": [
                     {"label": "Remove these rows", "step": {"op": "drop_invalid", "columns": [c]}},
                     {"label": "Fill with median" if t == "numeric" else "Fill with middle date",
                      "step": {"op": "fill_missing", "columns": [c], "method": fill_m, "only": "invalid"}},
                 ]})

        if t == "category":
            groups = inconsistent_groups(s)
            rows = sum(g["rows"] for g in groups)
            if groups:
                pct = rows / n * 100
                add({"id": f"inconsistent:{c}", "type": "inconsistent", "column": c, "count": rows, "pct": pct,
                     "severity": _sev(pct, 5, 0.5),
                     "message": f"{len(groups)} value{'s are' if len(groups) > 1 else ' is'} written in different ways, e.g. "
                                + " / ".join(f"'{v}'" for v in list(groups[0]["variants"])[:3])
                                + f". They are counted as separate values.",
                     "examples": [{"value": " / ".join(g["variants"].keys()), "count": g["rows"], "use": g["use"]} for g in groups[:5]],
                     "recommended": {"op": "standardize", "columns": [c]},
                     "actions": [{"label": "Merge spellings", "step": {"op": "standardize", "columns": [c]}}]})

            if s.nunique() == 1 and n > 10:
                add({"id": f"constant:{c}", "type": "constant", "column": c, "count": n, "pct": 100.0, "severity": "low",
                     "message": f"Every row has the same value ('{s.dropna().iloc[0]}'), so it can't explain differences.",
                     "recommended": None,
                     "actions": [{"label": "Remove column", "step": {"op": "drop_columns", "columns": [c]}}]})

        if t == "numeric":
            b = outlier_bounds(s)
            if b:
                out = (s < b[0]) | (s > b[1])
                k = int(out.sum())
                if k and k / n < 0.1:
                    pct = k / n * 100
                    vals = s[out].sort_values(key=lambda x: -x.abs()).head(5).tolist()
                    lo, hi = b
                    if lo < s.min():
                        rng_txt = f"above {hi:,.2f}"
                    elif hi > s.max():
                        rng_txt = f"below {lo:,.2f}"
                    else:
                        rng_txt = f"outside {lo:,.2f} to {hi:,.2f}"
                    add({"id": f"outliers:{c}", "type": "outliers", "column": c, "count": k, "pct": pct, "severity": "low",
                         "message": f"{k:,} values are unusually far from the rest ({rng_txt}), e.g. "
                                    + ", ".join(f"{v:,.2f}" for v in vals[:3]) + ". Check if they are typos or real events.",
                         "examples": [{"value": v} for v in vals],
                         "recommended": None,  # real spikes can be the root cause — never removed automatically
                         "actions": [
                             {"label": "Remove these rows", "step": {"op": "remove_outliers", "columns": [c]}},
                             {"label": "Cap to normal range", "step": {"op": "cap_outliers", "columns": [c]}},
                         ]})

    order = {"high": 0, "medium": 1, "low": 2}
    issues.sort(key=lambda i: (order[i["severity"]], -i["pct"]))

    # Bulk actions per issue type
    by_type = {}
    for i in issues:
        by_type.setdefault(i["type"], []).append(i)
    bulk = []
    for typ, items in by_type.items():
        cols = [i["column"] for i in items if i["column"]]
        acts = []
        if typ == "missing":
            smart = [{**i["recommended"]} for i in items if i["recommended"]]
            acts.append({"label": "Fill all (smart)", "steps": smart,
                         "hint": "Numbers → median, categories/text → 'Unknown', dates → remove rows"})
            acts.append({"label": "Remove all rows with missing values",
                         "steps": [{"op": "drop_missing", "columns": [i["column"] for i in items if types.get(i["column"]) != "text"]}]})
        elif typ == "invalid":
            acts.append({"label": "Remove all rows with invalid values", "steps": [{"op": "drop_invalid", "columns": cols}]})
            acts.append({"label": "Fill all invalid", "steps": [{"op": "fill_missing", "columns": cols, "method": "median", "only": "invalid"}]})
        elif typ == "duplicates":
            acts.append({"label": "Remove duplicates", "steps": [{"op": "drop_duplicates"}]})
        elif typ == "inconsistent":
            acts.append({"label": "Merge all spellings", "steps": [{"op": "standardize", "columns": cols}]})
        elif typ == "outliers":
            acts.append({"label": "Remove all outlier rows", "steps": [{"op": "remove_outliers", "columns": cols}]})
            acts.append({"label": "Cap all outliers", "steps": [{"op": "cap_outliers", "columns": cols}]})
        elif typ in ("empty", "constant"):
            acts.append({"label": f"Remove {len(cols)} column{'s' if len(cols) > 1 else ''}", "steps": [{"op": "drop_columns", "columns": cols}]})
        bulk.append({"type": typ, "label": ISSUE_LABELS[typ], "issues": len(items),
                     "cells": sum(i["count"] for i in items), "actions": acts,
                     "ignore": [{"op": "ignore", "issue": i["id"]} for i in items]})

    # "Fix all": every recommended fix. Outliers and single-value columns are never auto-fixed.
    fix_all = []
    for i in issues:
        if i["recommended"]:
            fix_all.append(i["recommended"])
    # duplicates first so fills don't create/destroy duplicates unexpectedly
    fix_all.sort(key=lambda s: 0 if s["op"] == "drop_duplicates" else 1)

    total_cells = max(n * max(len(df.columns), 1), 1)
    problem = sum(i["count"] for i in issues if i["type"] in ("missing", "invalid", "inconsistent")) \
        + dups * len(df.columns)
    score = max(0.0, 100 * (1 - problem / total_cells))

    return to_py({
        "score": score,
        "rows": n,
        "raw_rows": len(raw) if raw is not None else n,
        "columns": len(df.columns),
        "raw_columns": len(raw.columns) if raw is not None else len(df.columns),
        "issues": issues,
        "issue_count": len(issues),
        "high": sum(1 for i in issues if i["severity"] == "high"),
        "bulk": bulk,
        "fix_all": fix_all,
        "steps": [{"index": idx, "label": describe_step(s), "step": s} for idx, s in enumerate(steps or [])],
        "labels": ISSUE_LABELS,
    })
