"""
InsightLens analytics engine.

Everything here works on ANY Excel/CSV: columns are auto-typed as
numeric / category / datetime / text, and every analysis takes column
names as parameters, so nothing is hard-coded to one file layout.
"""

import math
from itertools import combinations

import numpy as np
import pandas as pd
from pandas.api.types import (
    is_bool_dtype,
    is_datetime64_any_dtype,
    is_numeric_dtype,
)

COLUMN_TYPES = ("numeric", "category", "datetime", "text")
AGGS = ("count", "sum", "mean", "median", "min", "max", "nunique")
FREQS = {"D": "Day", "W": "Week", "M": "Month", "Q": "Quarter", "Y": "Year"}


# ----------------------------------------------------------------------------
# JSON helpers
# ----------------------------------------------------------------------------
def to_py(obj):
    """Convert numpy / pandas values into plain JSON-safe Python values."""
    if isinstance(obj, dict):
        return {str(k): to_py(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [to_py(v) for v in obj]
    if obj is None or obj is pd.NaT:
        return None
    if isinstance(obj, (np.bool_, bool)):
        return bool(obj)
    if isinstance(obj, (np.integer,)):
        return int(obj)
    if isinstance(obj, (np.floating, float)):
        f = float(obj)
        if math.isnan(f) or math.isinf(f):
            return None
        return round(f, 6)
    if isinstance(obj, (pd.Timestamp, np.datetime64)):
        ts = pd.Timestamp(obj)
        return None if pd.isna(ts) else ts.isoformat()
    if isinstance(obj, pd.Period):
        return str(obj)
    try:
        if pd.isna(obj):
            return None
    except (TypeError, ValueError):
        pass
    return obj


# ----------------------------------------------------------------------------
# Reading files
# ----------------------------------------------------------------------------
def _engine(path):
    """python-calamine reads Excel 5-10x faster than openpyxl; fall back if not installed."""
    try:
        import python_calamine  # noqa: F401
        return "calamine"
    except ImportError:
        return None


def list_sheets(path):
    if str(path).lower().endswith(".csv"):
        return ["CSV"]
    eng = _engine(path)
    try:
        with pd.ExcelFile(path, engine=eng) as xf:
            return list(xf.sheet_names)
    except Exception:
        with pd.ExcelFile(path) as xf:
            return list(xf.sheet_names)


def _find_header_row(raw, scan=20):
    """Excel reports often have title rows above the real header.
    Pick the first row (in the first `scan` rows) that is almost as 'full'
    as the fullest row."""
    head = raw.head(scan)
    counts = head.notna().sum(axis=1)
    if counts.empty or counts.max() == 0:
        return 0
    target = counts.max() * 0.8
    for idx, c in counts.items():
        if c >= target:
            return int(idx)
    return 0


def _unique_names(names):
    seen, out = {}, []
    for i, n in enumerate(names):
        n = str(n).strip() if n is not None and str(n).strip() not in ("", "nan", "None") else f"Column {i + 1}"
        n = " ".join(n.split())
        if n in seen:
            seen[n] += 1
            n = f"{n} ({seen[n]})"
        else:
            seen[n] = 0
        out.append(n)
    return out


def read_table(path, sheet=None):
    """Read one sheet (or a CSV) into a raw DataFrame with a clean header."""
    path = str(path)
    if path.lower().endswith(".csv"):
        raw = pd.read_csv(path, header=None, dtype=object, encoding_errors="replace")
    else:
        target = sheet if sheet is not None else 0
        eng = _engine(path)
        try:
            raw = pd.read_excel(path, sheet_name=target, header=None, engine=eng)
        except Exception:
            raw = pd.read_excel(path, sheet_name=target, header=None)

    raw = raw.dropna(how="all").dropna(axis=1, how="all")
    if raw.empty:
        return pd.DataFrame()
    raw = raw.reset_index(drop=True)
    h = _find_header_row(raw)
    header = raw.iloc[h].tolist()
    df = raw.iloc[h + 1:].reset_index(drop=True)
    df.columns = _unique_names(header)
    df = df.dropna(how="all").reset_index(drop=True)
    df = df.infer_objects()
    return df


# ----------------------------------------------------------------------------
# Column typing
# ----------------------------------------------------------------------------
def _try_numeric(s):
    cleaned = s.astype(str).str.strip().str.replace(",", "", regex=False).str.replace("%", "", regex=False)
    cleaned = cleaned.mask(cleaned.str.lower().isin(_PLACEHOLDERS))
    return pd.to_numeric(cleaned, errors="coerce")


def _dayfirst(s):
    """Decide day-first vs month-first for dates like 03/04/2026.
    If any first part is > 12 it must be the day; if any second part is > 12 it
    must be the day. Otherwise default to day-first (dd/mm/yyyy, used in India/UK)."""
    parts = s.str.extract(r"^\s*(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}")
    if parts.dropna().empty:
        return True
    a = pd.to_numeric(parts[0], errors="coerce")
    b = pd.to_numeric(parts[1], errors="coerce")
    if (a > 12).any():
        return True
    if (b > 12).any():
        return False
    return True


def _try_datetime(s):
    s = s.astype(str).str.strip()
    attempts = ({"format": "ISO8601"}, {"format": "mixed", "dayfirst": _dayfirst(s)})
    for kwargs in attempts:
        try:
            out = pd.to_datetime(s, errors="coerce", **kwargs)
        except (ValueError, TypeError):
            continue
        if out.notna().mean() > 0.9:
            return out
    return None


def detect_type(s):
    non_null = s.dropna()
    if non_null.empty:
        return "text"
    if is_bool_dtype(s):
        return "category"
    if is_datetime64_any_dtype(s):
        return "datetime"
    if is_numeric_dtype(s):
        # Integer codes with very few values (e.g. Shift 1/2/3) read better as categories
        if non_null.nunique() <= 3 and len(non_null) > 20:
            return "category"
        return "numeric"

    sample = non_null.head(1000)
    # Mixed object column that is mostly datetimes (Excel gives Python datetimes)
    if sample.map(lambda v: isinstance(v, (pd.Timestamp, np.datetime64)) or hasattr(v, "year")).mean() > 0.9:
        return "datetime"
    if _try_numeric(sample).notna().mean() > 0.9:
        return "numeric"
    sample_str = sample.astype(str)
    looks_like_date = sample_str.str.contains(r"\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}", regex=True).mean() > 0.8
    if looks_like_date and _try_datetime(sample) is not None:
        return "datetime"

    nunique = non_null.nunique()
    avg_len = sample_str.str.len().mean()
    if avg_len > 60:
        return "text"
    # Almost every value unique -> an ID / reference number, not a category
    if len(non_null) > 50 and nunique / len(non_null) > 0.9:
        return "text"
    if nunique <= 300 or nunique / max(len(non_null), 1) <= 0.3:
        return "category"
    return "text"


def convert_column(s, col_type):
    if col_type == "numeric":
        return s if is_numeric_dtype(s) and not is_bool_dtype(s) else _try_numeric(s)
    if col_type == "datetime":
        if is_datetime64_any_dtype(s):
            return s
        non_null = s.dropna()
        # Real date/datetime objects (what Excel usually gives) convert directly
        if len(non_null) and non_null.map(lambda v: hasattr(v, "year")).all():
            return pd.to_datetime(s, errors="coerce")
        out = _try_datetime(s)
        if out is None:
            out = pd.to_datetime(s.astype(str), errors="coerce", format="mixed", dayfirst=_dayfirst(s.astype(str)))
        return out
    # category / text -> clean strings; empty cells and placeholders (N/A, -, #N/A...) become missing
    def clean(v):
        if v is None or (isinstance(v, float) and math.isnan(v)) or v is pd.NaT:
            return None
        txt = _fmt(v)
        return None if txt.lower() in _PLACEHOLDERS else txt

    # Clean each distinct value once, then map — much faster on large files
    uniq = pd.unique(s.dropna())
    mapping = {u: clean(u) for u in uniq}
    out = s.map(mapping)
    return out.astype(object).where(out.notna(), None)


_PLACEHOLDERS = {"", "nan", "none", "null", "n/a", "na", "#n/a", "-", "--", "?", "#value!", "#ref!", "#div/0!", "nil"}


def _fmt(v):
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    if isinstance(v, pd.Timestamp):
        return v.strftime("%Y-%m-%d") if v == v.normalize() else v.isoformat()
    return str(v).strip()


def detect_types(df):
    return {c: detect_type(df[c]) for c in df.columns}


def apply_types(raw, types):
    df = raw.copy()
    for c, t in types.items():
        if c in df.columns:
            df[c] = convert_column(df[c], t)
    return df


# ----------------------------------------------------------------------------
# Profiling
# ----------------------------------------------------------------------------
def profile(df, types):
    n = len(df)
    cols = []
    for c in df.columns:
        s = df[c]
        t = types.get(c, "text")
        info = {
            "name": c,
            "type": t,
            "missing": int(s.isna().sum()),
            "missing_pct": float(s.isna().mean() * 100) if n else 0.0,
            "unique": int(s.nunique(dropna=True)),
        }
        if t == "numeric" and s.notna().any():
            info.update(min=s.min(), max=s.max(), mean=s.mean(), sum=s.sum(), median=s.median())
        elif t == "datetime" and s.notna().any():
            info.update(min=s.min(), max=s.max())
        elif t == "category":
            vc = s.value_counts(dropna=True).head(200)
            info["values"] = [{"value": k, "count": int(v)} for k, v in vc.items()]
        cols.append(info)
    return to_py({"rows": n, "columns": cols})


# ----------------------------------------------------------------------------
# Filters
# ----------------------------------------------------------------------------
def apply_filters(df, filters):
    """filters: list of {column, op, value}
    ops: in, not_in, between (numeric [min,max]), date_between ([start,end] ISO),
         contains (text), is_null, not_null
    """
    if not filters:
        return df
    mask = pd.Series(True, index=df.index)
    for f in filters:
        col, op, val = f.get("column"), f.get("op", "in"), f.get("value")
        if col not in df.columns:
            continue
        s = df[col]
        if op == "in":
            vals = [str(v) for v in (val or [])]
            mask &= s.astype(str).isin(vals) & s.notna()
        elif op == "not_in":
            vals = [str(v) for v in (val or [])]
            mask &= ~(s.astype(str).isin(vals) & s.notna())
        elif op == "between":
            lo, hi = (val or [None, None]) + [None] * (2 - len(val or []))
            if lo is not None and lo != "":
                mask &= s >= float(lo)
            if hi is not None and hi != "":
                mask &= s <= float(hi)
        elif op == "date_between":
            lo, hi = (val or [None, None]) + [None] * (2 - len(val or []))
            if lo:
                mask &= s >= pd.Timestamp(lo)
            if hi:
                mask &= s <= pd.Timestamp(hi) + pd.Timedelta(days=1) - pd.Timedelta(seconds=1)
        elif op == "contains":
            mask &= s.astype(str).str.contains(str(val or ""), case=False, na=False, regex=False)
        elif op == "is_null":
            mask &= s.isna()
        elif op == "not_null":
            mask &= s.notna()
    return df[mask.fillna(False)]


# ----------------------------------------------------------------------------
# Aggregation helpers
# ----------------------------------------------------------------------------
def metric_label(metric):
    if (metric or {}).get("measure"):
        return metric["measure"]
    col, agg = (metric or {}).get("column"), (metric or {}).get("agg", "count")
    if agg == "count" or not col:
        return "Row count"
    names = {"sum": "Total", "mean": "Average", "median": "Median", "min": "Min", "max": "Max", "nunique": "Distinct"}
    return f"{names.get(agg, agg)} of {col}"


def aggregate(df, by, metric):
    """Group df by `by` (column name or Series) and aggregate the metric."""
    f = (metric or {}).get("formula")
    if f is not None:  # a measure: evaluated per group (true ratios, not averages of ratios)
        if isinstance(by, list):
            keys = [df[k] if isinstance(k, str) else k for k in by]
        else:
            keys = [df[by] if isinstance(by, str) else by]
        out = f.eval_groups(df, keys)
        if len(keys) > 1 and not isinstance(out.index, pd.MultiIndex):
            out.index = pd.MultiIndex.from_tuples(out.index)
        if isinstance(by, list) and all(isinstance(k, str) for k in by):
            out.index = out.index.set_names(by)
        return out.astype(float)
    col, agg = (metric or {}).get("column"), (metric or {}).get("agg", "count")
    g = df.groupby(by, dropna=True, observed=True)
    if agg == "count" or not col:
        return g.size().astype(float)
    if agg not in AGGS:
        agg = "sum"
    return g[col].agg(agg).astype(float)


def total_metric(df, metric):
    f = (metric or {}).get("formula")
    if f is not None:
        v = f.eval_groups(df)
        return float(v) if v is not None else None
    col, agg = (metric or {}).get("column"), (metric or {}).get("agg", "count")
    if agg == "count" or not col:
        return float(len(df))
    s = df[col]
    return float(getattr(s, agg)()) if len(s.dropna()) else 0.0


def _is_additive(metric):
    if (metric or {}).get("formula") is not None:
        return metric["formula"].additive
    return (metric or {}).get("agg", "count") in ("count", "sum")


_AVG_WORDS = ("temp", "rate", "%", "pct", "percent", "ratio", "score", "price", "avg", "average", "age",
              "speed", "pressure", "humidity", "efficiency", "yield", "oee", "level", "index", "rating")


def default_agg(column):
    """Sum makes sense for quantities; average for measurements like temperature or rates."""
    name = str(column).lower()
    return "mean" if any(w in name for w in _AVG_WORDS) else "sum"


def pick_freq(dates):
    dates = dates.dropna()
    if dates.empty:
        return "M"
    span = (dates.max() - dates.min()).days
    if span <= 62:
        return "D"
    if span <= 550:
        return "W"
    if span <= 365 * 6:
        return "M"
    return "Q"


def _period_label(p, freq):
    if freq in ("D", "W"):
        return p.start_time.strftime("%Y-%m-%d")
    return str(p)


def time_series(df, date_col, metric, freq):
    d = df[df[date_col].notna()]
    if d.empty:
        return pd.Series(dtype=float), freq
    if freq in (None, "", "auto"):
        freq = pick_freq(d[date_col])
    periods = d[date_col].dt.to_period(freq)
    s = aggregate(d, periods, metric)
    full = pd.period_range(periods.min(), periods.max(), freq=freq)
    s = s.reindex(full)
    if _is_additive(metric):
        s = s.fillna(0.0)
    return s, freq


# ----------------------------------------------------------------------------
# Overview
# ----------------------------------------------------------------------------
def overview(df, full_rows, types):
    numeric = [c for c, t in types.items() if t == "numeric" and c in df.columns]
    cats = [c for c, t in types.items() if t == "category" and c in df.columns]
    dates = [c for c, t in types.items() if t == "datetime" and c in df.columns]

    kpis = [{"label": "Rows", "value": len(df), "sub": f"of {full_rows:,} total" if len(df) != full_rows else "all rows"}]
    for c in numeric[:5]:
        s = df[c].dropna()
        if s.empty:
            continue
        agg = default_agg(c)
        label = f"Total {c}" if agg == "sum" else f"Avg {c}"
        value = s.sum() if agg == "sum" else s.mean()
        kpis.append({"label": label, "value": value, "column": c, "agg": agg,
                     "sub": f"avg {s.mean():,.2f} · max {s.max():,.2f}" if agg == "sum"
                     else f"min {s.min():,.2f} · max {s.max():,.2f}"})

    highlights = []
    for c in cats:
        vc = df[c].value_counts(dropna=True)
        if len(vc) < 2 or len(vc) > 100:
            continue
        top_share = vc.iloc[0] / vc.sum() * 100
        cum = vc.cumsum() / vc.sum()
        vital = int((cum < 0.8).sum() + 1)
        highlights.append({
            "column": c,
            "text": f"'{vc.index[0]}' is the largest {c} with {top_share:.1f}% of rows; "
                    f"{vital} of {len(vc)} values make up 80%.",
            "score": top_share,
        })
    highlights.sort(key=lambda h: -h["score"])

    date_range = None
    if dates:
        s = df[dates[0]].dropna()
        if not s.empty:
            date_range = {"column": dates[0], "min": s.min(), "max": s.max()}

    quality = sorted(
        [{"column": c, "missing_pct": float(df[c].isna().mean() * 100)} for c in df.columns],
        key=lambda q: -q["missing_pct"],
    )[:8]

    return to_py({
        "kpis": kpis,
        "highlights": highlights[:6],
        "date_range": date_range,
        "quality": quality,
        "counts": {"numeric": len(numeric), "category": len(cats), "datetime": len(dates),
                   "text": sum(1 for t in types.values() if t == "text")},
    })


# ----------------------------------------------------------------------------
# Generic chart data (custom chart builder)
# ----------------------------------------------------------------------------
def chart(df, types, x, metric, split=None, limit=12, freq="auto", sort="value"):
    if x not in df.columns:
        raise ValueError(f"Unknown column: {x}")
    xt = types.get(x)
    keys = []
    total_categories = None

    if xt == "datetime":
        d = df[df[x].notna()]
        if freq in (None, "", "auto"):
            freq = pick_freq(d[x])
        xkey = d[x].dt.to_period(freq)
    elif xt == "numeric":
        d = df[df[x].notna()]
        bins = min(12, max(2, d[x].nunique()))
        xkey = pd.cut(d[x], bins=bins, duplicates="drop").astype(str)
    else:
        d = df
        xkey = df[x]

    if split and split in d.columns:
        top_split = aggregate(d, d[split], metric).sort_values(ascending=False).head(6).index
        split_s = d[split].where(d[split].isin(top_split), "Other").fillna("Other")
        grouped = aggregate(d.assign(_x=xkey, _s=split_s), ["_x", "_s"], metric)
        table = grouped.unstack("_s")
        keys = [str(k) for k in table.columns]
        table.columns = keys
    else:
        table = aggregate(d.assign(_x=xkey), "_x", metric).to_frame("value")
        keys = ["value"]

    table["_total"] = table.sum(axis=1, min_count=1)
    if xt == "datetime":
        table = table.sort_index()
        rows = [{"x": _period_label(i, freq), **{k: row[k] for k in keys}} for i, row in table.iterrows()]
    elif xt == "numeric":
        rows = [{"x": str(i), **{k: row[k] for k in keys}} for i, row in table.iterrows()]
    else:
        table = table.sort_values("_total", ascending=False) if sort == "value" else table.sort_index()
        total_categories = len(table)
        # Only the top values are drawn; an "Other" bar would dwarf them and mislead.
        table = table.head(limit)
        rows = [{"x": str(i), **{k: row[k] for k in keys}} for i, row in table.iterrows()]

    return to_py({"rows": rows, "keys": keys, "x": x, "x_type": xt, "freq": freq if xt == "datetime" else None,
                  "metric_label": metric_label(metric), "total_categories": total_categories,
                  "shown": len(rows)})


# ----------------------------------------------------------------------------
# Trend
# ----------------------------------------------------------------------------
def trend(df, date_col, metric, freq="auto", split=None):
    s, freq = time_series(df, date_col, metric, freq)
    if s.empty:
        return {"rows": [], "keys": [], "freq": freq, "stats": None}
    out = pd.DataFrame({"value": s})
    out["moving_avg"] = s.rolling(window=min(3, len(s)), min_periods=1).mean()
    keys = ["value"]

    if split and split in df.columns:
        d = df[df[date_col].notna()]
        top = aggregate(d, d[split], metric).sort_values(ascending=False).head(5).index
        for val in top:
            sub = d[d[split] == val]
            ss, _ = time_series(sub, date_col, metric, freq)
            name = str(val)
            out[name] = ss.reindex(out.index)
            if _is_additive(metric):
                out[name] = out[name].fillna(0.0)
            keys.append(name)

    rows = [{"x": _period_label(p, freq), **{k: r[k] for k in out.columns}} for p, r in out.iterrows()]

    vals = s.dropna()
    stats = None
    if len(vals) >= 2:
        first, last = vals.iloc[0], vals.iloc[-1]
        x = np.arange(len(vals))
        slope = np.polyfit(x, vals.values, 1)[0] if len(vals) >= 3 else last - first
        mean = vals.mean()
        stats = {
            "first": first, "last": last,
            "change_pct": (last - first) / abs(first) * 100 if first else None,
            "peak": {"x": _period_label(vals.idxmax(), freq), "value": vals.max()},
            "low": {"x": _period_label(vals.idxmin(), freq), "value": vals.min()},
            "slope_pct_per_period": slope / abs(mean) * 100 if mean else None,
            "direction": "rising" if slope > 0.01 * abs(mean) else "falling" if slope < -0.01 * abs(mean) else "flat",
        }
    return to_py({"rows": rows, "keys": keys, "freq": freq, "freq_label": FREQS.get(freq, freq),
                  "stats": stats, "metric_label": metric_label(metric)})


# ----------------------------------------------------------------------------
# Pareto
# ----------------------------------------------------------------------------
def pareto(df, column, metric, limit=25):
    s = aggregate(df, df[column], metric).sort_values(ascending=False)
    s = s[s > 0]
    total = s.sum()
    if total <= 0 or s.empty:
        return {"rows": [], "vital_few": 0, "total_categories": 0}
    cum = s.cumsum() / total * 100
    vital = int((cum < 80).sum() + 1)
    rows = [
        {"x": str(k), "value": v, "share": v / total * 100, "cumulative": cum[k], "vital": i < vital}
        for i, (k, v) in enumerate(s.head(limit).items())
    ]
    return to_py({
        "rows": rows,
        "vital_few": vital,
        "total_categories": len(s),
        "vital_share": cum.iloc[vital - 1] if vital <= len(cum) else 100,
        "metric_label": metric_label(metric),
        "insight": f"{vital} of {len(s)} {column} values ({vital / len(s) * 100:.0f}%) account for "
                   f"{cum.iloc[min(vital, len(cum)) - 1]:.0f}% of {metric_label(metric).lower()}.",
    })


# ----------------------------------------------------------------------------
# Root-cause drivers
# ----------------------------------------------------------------------------
def _target_series(df, target):
    """Return a numeric Series representing the outcome we want to explain.
    target = {"column": c, "value": v}  -> 1 if row == v else 0 (a rate)
    target = {"column": c}              -> numeric column itself
    """
    col = target.get("column")
    if col not in df.columns:
        raise ValueError("Pick a target column")
    if target.get("value") not in (None, ""):
        y = (df[col].astype(str) == str(target["value"])).astype(float)
        y[df[col].isna()] = np.nan
        return y, True
    y = pd.to_numeric(df[col], errors="coerce")
    return y, False


def _fmt_val(v, is_rate):
    return f"{v * 100:.1f}%" if is_rate else f"{v:,.2f}"


def drivers(df, types, target, direction="high", max_features=40, min_group=None, exclude=None):
    y, is_rate = _target_series(df, target)
    d = df.assign(_y=y)
    d = d[d["_y"].notna()]
    n = len(d)
    if n < 10:
        return {"error": "Not enough rows with a target value (need at least 10)."}
    overall = d["_y"].mean()
    total_var = ((d["_y"] - overall) ** 2).sum()
    sign = 1 if direction == "high" else -1
    min_group = min_group or max(5, int(n * 0.01))
    target_col = target.get("column")
    exclude = set(exclude or [])
    types = {c: t for c, t in types.items() if c not in exclude}

    cat_cols = [c for c, t in types.items()
                if t == "category" and c != target_col and c in d.columns and 2 <= d[c].nunique() <= 150]
    num_cols = [c for c, t in types.items() if t == "numeric" and c != target_col and c in d.columns]

    factors, findings = [], []
    for c in cat_cols[:max_features]:
        g = d.groupby(c, observed=True)["_y"].agg(["mean", "count", "sum"])
        g = g[g["count"] >= min_group]
        if len(g) < 2:
            continue
        between = (g["count"] * (g["mean"] - overall) ** 2).sum()
        strength = float(between / total_var) if total_var > 0 else 0.0
        factors.append({"column": c, "kind": "category", "strength": strength})
        for val, row in g.iterrows():
            diff = row["mean"] - overall
            impact = sign * diff * row["count"]  # excess outcome attributable to this group
            if impact <= 0:
                continue
            lift = row["mean"] / overall if overall else None
            findings.append({
                "column": c, "value": str(val), "count": int(row["count"]),
                "group_value": row["mean"], "overall": overall, "lift": lift,
                "impact": impact, "share_of_rows": row["count"] / n * 100,
            })

    for c in num_cols[:max_features]:
        x = d[c]
        ok = x.notna()
        if ok.sum() < 10 or x[ok].nunique() < 3:
            continue
        corr = x[ok].rank().corr(d.loc[ok, "_y"].rank())
        if corr is None or np.isnan(corr):
            continue
        try:
            bins = pd.qcut(x[ok], q=min(5, x[ok].nunique()), duplicates="drop")
            prof = d.loc[ok].groupby(bins, observed=True)["_y"].mean()
            bin_rows = [{"x": str(i), "value": v} for i, v in prof.items()]
        except ValueError:
            bin_rows = []
        factors.append({"column": c, "kind": "numeric", "strength": float(corr ** 2), "correlation": float(corr),
                        "bins": bin_rows})

    # Very strong factors are often just another form of the target (e.g. "Qty Rejected" vs "Status")
    for f in factors:
        f["possible_leak"] = f["strength"] >= 0.35

    factors.sort(key=lambda f: -f["strength"])
    findings.sort(key=lambda f: -f["impact"])

    # Two-factor combinations among the strongest categorical factors
    combos = []
    top_cats = [f["column"] for f in factors if f["kind"] == "category"][:5]
    for a, b in combinations(top_cats, 2):
        g = d.groupby([a, b], observed=True)["_y"].agg(["mean", "count"])
        g = g[g["count"] >= min_group]
        for (va, vb), row in g.iterrows():
            impact = sign * (row["mean"] - overall) * row["count"]
            if impact > 0:
                combos.append({"columns": [a, b], "values": [str(va), str(vb)], "count": int(row["count"]),
                               "group_value": row["mean"], "impact": impact,
                               "lift": row["mean"] / overall if overall else None})
    combos.sort(key=lambda c: -c["impact"])

    total_excess = sum(f["impact"] for f in findings) or 1
    word = "higher" if direction == "high" else "lower"
    insights = []
    for f in findings[:5]:
        lift_txt = f" ({f['lift']:.1f}× the average)" if f["lift"] and direction == "high" else ""
        insights.append(
            f"{f['column']} = '{f['value']}' has {word} {_target_name(target, is_rate)}: "
            f"{_fmt_val(f['group_value'], is_rate)} vs {_fmt_val(overall, is_rate)} overall{lift_txt}, "
            f"across {f['count']:,} rows."
        )
    for c in combos[:2]:
        insights.append(
            f"Combination {c['columns'][0]} = '{c['values'][0]}' + {c['columns'][1]} = '{c['values'][1]}' "
            f"reaches {_fmt_val(c['group_value'], is_rate)} across {c['count']:,} rows."
        )
    for f in [f for f in factors if f["kind"] == "numeric" and not f["possible_leak"]][:2]:
        if abs(f["correlation"]) >= 0.2:
            rel = "rises" if f["correlation"] > 0 else "falls"
            insights.append(f"As {f['column']} increases, {_target_name(target, is_rate)} {rel} "
                            f"(rank correlation {f['correlation']:+.2f}).")

    return to_py({
        "overall": overall, "is_rate": is_rate, "rows": n, "direction": direction,
        "target_label": _target_name(target, is_rate),
        "factors": factors[:15], "findings": findings[:20], "combos": combos[:10],
        "insights": insights, "total_excess": total_excess,
    })


def _target_name(target, is_rate):
    if is_rate:
        return f"rate of {target['column']} = '{target['value']}'"
    return f"average {target['column']}"


# ----------------------------------------------------------------------------
# Anomalies
# ----------------------------------------------------------------------------
def anomalies(df, types, date_col, metric, freq="auto", threshold=3.0, explain_cols=None, exclude=None):
    s, freq = time_series(df, date_col, metric, freq)
    s = s.dropna()
    if len(s) < 6:
        return {"rows": [], "anomalies": [], "freq": freq,
                "message": "Need at least 6 time periods to detect anomalies. Try a smaller time grain."}

    # The first/last period is often only partly covered by data (e.g. a week with 2 days).
    # Don't flag those as anomalies.
    dates = df[date_col].dropna()
    partial = set()
    if not dates.empty:
        first_p, last_p = s.index[0], s.index[-1]
        span_first = (first_p.end_time - first_p.start_time).total_seconds()
        span_last = (last_p.end_time - last_p.start_time).total_seconds()
        if span_first > 0 and (first_p.end_time - dates.min()).total_seconds() / span_first < 0.6:
            partial.add(first_p)
        if span_last > 0 and (dates.max() - last_p.start_time).total_seconds() / span_last < 0.6:
            partial.add(last_p)

    window = max(3, min(7, len(s) // 3))
    baseline = s.rolling(window=window, center=True, min_periods=1).median()
    resid = s - baseline
    mad = (resid - resid.median()).abs().median()
    scale = mad * 1.4826 if mad > 0 else (resid.std() or 1.0)
    z = resid / scale
    flaggable = pd.Series([p not in partial for p in s.index], index=s.index)

    rows = [{"x": _period_label(p, freq), "value": s[p], "baseline": baseline[p], "z": z[p],
             "anomaly": bool(abs(z[p]) >= threshold and flaggable[p]), "partial": p in partial} for p in s.index]

    d = df[df[date_col].notna()].copy()
    d["_p"] = d[date_col].dt.to_period(freq)
    n_periods = len(s)
    exclude = set(exclude or [])
    cat_cols = explain_cols or [c for c, t in types.items()
                                if t == "category" and c in d.columns and c not in exclude
                                and 2 <= d[c].nunique() <= 150][:12]
    explain_metric = metric if _is_additive(metric) else {"agg": "count"}

    found = []
    for p in z[(abs(z) >= threshold) & flaggable].abs().sort_values(ascending=False).index[:8]:
        in_p = d[d["_p"] == p]
        out_p = d[d["_p"] != p]
        contributors = []
        for c in cat_cols:
            cur = aggregate(in_p, in_p[c], explain_metric)
            base = aggregate(out_p, out_p[c], explain_metric) / max(n_periods - 1, 1)
            delta = cur.reindex(cur.index.union(base.index)).fillna(0) - base.reindex(cur.index.union(base.index)).fillna(0)
            for val, dv in delta.items():
                contributors.append({"column": c, "value": str(val), "delta": dv,
                                     "current": cur.get(val, 0.0), "typical": base.get(val, 0.0)})
        up = z[p] > 0
        contributors.sort(key=lambda r: -r["delta"] if up else r["delta"])
        found.append({
            "x": _period_label(p, freq), "value": s[p], "baseline": baseline[p], "z": z[p],
            "direction": "spike" if up else "drop",
            "change_pct": (s[p] - baseline[p]) / abs(baseline[p]) * 100 if baseline[p] else None,
            "contributors": contributors[:5],
        })

    return to_py({"rows": rows, "anomalies": found, "freq": freq, "freq_label": FREQS.get(freq, freq),
                  "threshold": threshold, "metric_label": metric_label(metric)})


# ----------------------------------------------------------------------------
# Data table
# ----------------------------------------------------------------------------
def rows_page(df, page=1, page_size=50, sort=None, desc=False, search=None):
    d = df
    if search:
        mask = pd.Series(False, index=d.index)
        for c in d.columns:
            s = d[c]
            if is_numeric_dtype(s) or is_datetime64_any_dtype(s):
                # numbers/dates: match the exact text only (fast)
                try:
                    num = float(search)
                    mask |= s == num
                except ValueError:
                    pass
                continue
            mask |= s.astype(str).str.contains(search, case=False, na=False, regex=False)
        d = d[mask]
    if sort and sort in d.columns:
        d = d.sort_values(sort, ascending=not desc, na_position="last")
    total = len(d)
    page_size = max(1, min(int(page_size), 500))
    page = max(1, int(page))
    chunk = d.iloc[(page - 1) * page_size: page * page_size]
    records = [{c: to_py(v) for c, v in zip(chunk.columns, r)} for r in chunk.itertuples(index=False, name=None)]
    return {"rows": records, "columns": list(d.columns), "total": total, "page": page, "page_size": page_size}


# ----------------------------------------------------------------------------
# Root cause for a MEASURE (e.g. Rejection % = SUM(rej)/SUM(prod)*100)
# ----------------------------------------------------------------------------
def drivers_measure(df, types, metric, name, direction="high", exclude=None, fmt=None, max_features=40):
    """Like drivers(), but the outcome is a measure computed per group.
    Impact of a group = (group value - overall) x its share of rows, so a big group that is a bit
    worse can matter more than a tiny group that is much worse."""
    n = len(df)
    if n < 10:
        return {"error": "Not enough rows (need at least 10)."}
    overall = total_metric(df, metric)
    if overall is None or (isinstance(overall, float) and math.isnan(overall)):
        return {"error": f"'{name}' can't be calculated for the current rows."}
    sign = 1 if direction == "high" else -1
    min_group = max(5, int(n * 0.01))
    exclude = set(exclude or [])
    used = set(metric["formula"].columns)
    cat_cols = [c for c, t in types.items() if t == "category" and c in df.columns and c not in exclude
                and c not in used and 2 <= df[c].nunique() <= 150]
    num_cols = [c for c, t in types.items() if t == "numeric" and c in df.columns and c not in exclude and c not in used]
    scale = abs(overall) if overall else 1.0

    factors, findings = [], []
    for c in cat_cols[:max_features]:
        vals = aggregate(df, c, metric)
        cnt = df.groupby(c, observed=True).size()
        g = pd.DataFrame({"v": vals, "n": cnt}).dropna()
        g = g[g["n"] >= min_group]
        if len(g) < 2:
            continue
        spread = math.sqrt(((g["n"] * (g["v"] - overall) ** 2).sum()) / g["n"].sum()) / scale
        factors.append({"column": c, "kind": "category", "strength": min(1.0, spread), "possible_leak": False})
        for val, r in g.iterrows():
            impact = sign * (r["v"] - overall) * r["n"] / n
            if impact > 0:
                findings.append({"column": c, "value": str(val), "count": int(r["n"]), "group_value": r["v"],
                                 "overall": overall, "lift": r["v"] / overall if overall else None, "impact": impact,
                                 "share_of_rows": r["n"] / n * 100})
    for c in num_cols[:max_features]:
        x = df[c]
        ok = x.notna()
        if ok.sum() < 20 or x[ok].nunique() < 5:
            continue
        try:
            bins = pd.qcut(x[ok], q=5, duplicates="drop")
            prof = aggregate(df.loc[ok], bins, metric)
        except Exception:
            continue
        if len(prof) < 3:
            continue
        corr = pd.Series(range(len(prof)), dtype=float).corr(pd.Series(prof.values), method="spearman")
        if corr is None or np.isnan(corr):
            continue
        spread = (prof.max() - prof.min()) / scale
        factors.append({"column": c, "kind": "numeric", "strength": min(1.0, abs(corr) * min(1.0, spread)),
                        "correlation": float(corr), "possible_leak": False,
                        "bins": [{"x": str(i), "value": v} for i, v in prof.items()]})
    factors.sort(key=lambda f: -f["strength"])
    findings.sort(key=lambda f: -f["impact"])

    combos = []
    top_cats = [f["column"] for f in factors if f["kind"] == "category"][:5]
    for a, b in combinations(top_cats, 2):
        vals = aggregate(df, [a, b], metric)
        cnt = df.groupby([a, b], observed=True).size()
        g = pd.DataFrame({"v": vals, "n": cnt}).dropna()
        g = g[g["n"] >= min_group]
        for (va, vb), r in g.iterrows():
            impact = sign * (r["v"] - overall) * r["n"] / n
            if impact > 0:
                combos.append({"columns": [a, b], "values": [str(va), str(vb)], "count": int(r["n"]),
                               "group_value": r["v"], "impact": impact, "lift": r["v"] / overall if overall else None})
    combos.sort(key=lambda c: -c["impact"])

    unit = "%" if fmt == "percent" else ""
    fv = lambda v: f"{v:,.2f}{unit}"
    word = "higher" if direction == "high" else "lower"
    insights = []
    for f in findings[:5]:
        insights.append(f"{f['column']} = '{f['value']}' has {word} {name}: {fv(f['group_value'])} vs {fv(overall)} overall"
                        + (f" ({f['lift']:.1f}×)" if f["lift"] and direction == "high" else "") + f", across {f['count']:,} rows.")
    for c in combos[:2]:
        insights.append(f"Combination {c['columns'][0]} = '{c['values'][0]}' + {c['columns'][1]} = '{c['values'][1]}' "
                        f"reaches {fv(c['group_value'])} across {c['count']:,} rows.")
    for f in [f for f in factors if f["kind"] == "numeric"][:2]:
        if abs(f["correlation"]) >= 0.6:
            insights.append(f"As {f['column']} increases, {name} {'rises' if f['correlation'] > 0 else 'falls'}.")
    return to_py({"overall": overall, "is_rate": False, "format": fmt, "rows": n, "direction": direction,
                  "target_label": name, "factors": factors[:15], "findings": findings[:20], "combos": combos[:10],
                  "insights": insights, "total_excess": sum(f["impact"] for f in findings) or 1})


# ----------------------------------------------------------------------------
# Pivot tables
# ----------------------------------------------------------------------------
def _natural(v):
    import re as _re
    return [int(t) if t.isdigit() else t.lower() for t in _re.split(r"(\d+)", str(v))]


def _dim_series(df, types, dim):
    """A row/column dimension: a category column, or a date column grouped by a time grain."""
    col = dim["column"] if isinstance(dim, dict) else dim
    if col not in df.columns:
        raise ValueError(f"Unknown column: {col}")
    if types.get(col) == "datetime":
        freq = (dim.get("freq") if isinstance(dim, dict) else None) or "M"
        if freq == "auto":
            freq = pick_freq(df[col])
        p = df[col].dt.to_period(freq)
        return p.map(lambda x: _period_label(x, freq) if pd.notna(x) else None), col, True
    if types.get(col) == "numeric":
        s = df[col]
        bins = pd.qcut(s, q=min(6, max(2, s.nunique())), duplicates="drop") if s.nunique() > 8 else s
        return bins.astype(str).where(s.notna(), None), col, True
    return df[col], col, False


def pivot(df, types, rows, columns=None, values=None, limit=200, col_limit=12, sort=None, totals=True):
    """
    rows:    list of dims (1-2) — {"column": name, "freq": "M"} for dates
    columns: optional dim spread across the top
    values:  list of resolved metrics (measures carry their formula)
    Totals are recalculated from the rows they cover, so ratio measures (e.g. Rejection %) stay correct.
    """
    values = values or [{"agg": "count"}]
    rows = rows or []
    if not rows:
        raise ValueError("Pick at least one row field.")
    d = df.copy(deep=False)
    row_keys, row_names, row_sorted = [], [], []
    for i, dim in enumerate(rows[:2]):
        s, name, ordered = _dim_series(d, types, dim)
        k = f"__r{i}"
        d[k] = s
        row_keys.append(k)
        row_names.append(name)
        row_sorted.append(ordered)
    col_key = None
    col_vals = []
    col_name = None
    if columns:
        s, col_name, ordered = _dim_series(d, types, columns)
        col_key = "__c"
        d[col_key] = s
        counts = d[col_key].value_counts()
        col_vals = sorted(counts.index[:col_limit], key=_natural)
    d = d[d[row_keys].notna().all(axis=1)]

    labels = [metric_label(v) for v in values]
    formats = [(v or {}).get("format") for v in values]

    # body
    frames = []
    for v in values:
        if col_key:
            dd = d[d[col_key].isin(col_vals)]
            s = aggregate(dd, row_keys + [col_key], v)
            frames.append(s.unstack(col_key).reindex(columns=col_vals))
        else:
            s = aggregate(d, row_keys if len(row_keys) > 1 else row_keys[0], v)
            frames.append(s.to_frame("__v"))
    index = frames[0].index
    for f in frames[1:]:
        index = index.union(f.index)
    rows_total = {}
    if totals:
        for i, v in enumerate(values):
            rows_total[i] = aggregate(d, row_keys if len(row_keys) > 1 else row_keys[0], v).reindex(index)

    # sorting: by first value total (desc) unless the rows are dates/ranges
    first = rows_total.get(0) if totals else (frames[0].sum(axis=1) if col_key else frames[0]["__v"])
    if sort == "label" or (sort is None and row_sorted[0]):
        index = sorted(index, key=lambda k: [str(x) for x in (k if isinstance(k, tuple) else (k,))])
    elif sort == "asc":
        index = list(first.reindex(index).sort_values(ascending=True, na_position="last").index)
    else:
        index = list(first.reindex(index).sort_values(ascending=False, na_position="last").index)
    truncated = len(index) > limit
    index = index[:limit]

    out_rows = []
    for key in index:
        keys = list(key) if isinstance(key, tuple) else [key]
        cells = []
        for i, f in enumerate(frames):
            if col_key:
                r = f.reindex([key]).iloc[0] if key in f.index else pd.Series(index=col_vals, dtype=float)
                cells += [r.get(c) for c in col_vals]
            else:
                cells.append(f["__v"].get(key))
        tot = [rows_total[i].get(key) for i in range(len(values))] if totals and col_key else []
        out_rows.append({"keys": [str(k) for k in keys], "cells": cells, "total": tot})

    # header
    headers = []
    if col_key:
        for i, lab in enumerate(labels):
            for c in col_vals:
                headers.append({"label": str(c), "group": lab, "value_index": i})
    else:
        headers = [{"label": lab, "group": None, "value_index": i} for i, lab in enumerate(labels)]

    foot = None
    if totals:
        foot = {"cells": [], "total": []}
        for i, v in enumerate(values):
            if col_key:
                ct = aggregate(d[d[col_key].isin(col_vals)], col_key, v).reindex(col_vals)
                foot["cells"] += [ct.get(c) for c in col_vals]
                foot["total"].append(total_metric(d, v))
            else:
                foot["cells"].append(total_metric(d, v))
    return to_py({
        "row_names": row_names, "col_name": col_name, "headers": headers, "value_labels": labels,
        "formats": formats, "rows": out_rows, "footer": foot, "has_columns": bool(col_key),
        "truncated": truncated, "total_rows": len(frames[0].index),
    })
