"""
"Smart" features: picks a sensible problem to explain, then runs root cause,
Pareto, trend and anomaly analyses together and turns the results into short
plain-language insight cards for the Overview page.
"""

import re

import pandas as pd

from . import analytics as A

STATUS_COL = re.compile(r"status|result|outcome|verdict|judg|disposition|pass|fail|\bok\b|\bng\b|accept|quality", re.I)
DEFECT_COL = re.compile(r"defect|reject|reason|cause|fault|error|issue|problem|category|type", re.I)
BAD_VAL = re.compile(r"reject|fail|\bng\b|defect|not ?ok|\bbad\b|scrap|\bnok\b|rework|hold|error|late|delay|breach|escalat", re.I)
BAD_NUM = re.compile(r"reject|defect|scrap|fail|downtime|delay|loss|error|complaint|cost|return|ppm|rework|breakdown", re.I)


def guess_target(df, types):
    best = None
    for c, t in types.items():
        if t != "category" or c not in df.columns:
            continue
        vc = df[c].value_counts()
        if not 2 <= len(vc) <= 12:
            continue
        score = 3 * bool(STATUS_COL.search(c)) + bool(DEFECT_COL.search(c)) + (len(vc) <= 4)
        bad = [v for v in vc.index if BAD_VAL.search(str(v))]
        score += 3 if bad else 0
        if score >= 4 and (best is None or score > best[0]):
            best = (score, c, str(bad[0]) if bad else str(vc.index[-1]))
    if best:
        return {"column": best[1], "value": best[2]}
    nums = [c for c, t in types.items() if t == "numeric" and c in df.columns]
    n = next((c for c in nums if BAD_NUM.search(c)), None)
    return {"column": n} if n else None


def _problem_metric(target, types):
    """Metric that counts 'how much problem' — used for trend/anomaly/pareto."""
    if target and target.get("value") is not None:
        return None  # handled via a 0/1 column
    if target:
        return {"column": target["column"], "agg": "sum"}
    return {"agg": "count"}


def summary(df, types, measures=None, deps=None):
    """measures: list of resolved metric dicts ({measure, formula, format, better}) defined by the user."""
    out = {"target": None, "insights": [], "top_factors": []}
    if len(df) < 10:
        return out
    problem = next((m for m in measures or [] if m.get("better") == "lower" and not m["formula"].additive), None) \
        or next((m for m in measures or [] if m.get("better") == "lower"), None)
    if problem:
        return _summary_measure(df, types, problem, measures, out, deps(problem["formula"].columns) if deps else set())
    target = guess_target(df, types)
    out["target"] = target
    work = df
    metric = _problem_metric(target, types)
    problem_label = "rows"
    if target and target.get("value") is not None:
        flag = "__problem__"
        work = df.assign(**{flag: (df[target["column"]].astype(str) == target["value"]).astype(float)})
        metric = {"column": flag, "agg": "sum"}
        problem_label = f"'{target['value']}' rows"
    elif target:
        problem_label = target["column"]

    ins = out["insights"]

    # 1. Root cause
    if target:
        try:
            d = A.drivers(df, types, target)
            if not d.get("error"):
                out["top_factors"] = [f["column"] for f in d["factors"]
                                      if f["kind"] == "category" and not f.get("possible_leak")][:2]
            if not d.get("error") and d["findings"]:
                f = d["findings"][0]
                share = f["impact"] / (d["total_excess"] or 1) * 100
                ins.append({"type": "driver", "tab": "rootcause", "severity": "high" if (f.get("lift") or 0) >= 1.5 else "medium",
                            "title": f"Biggest driver: {f['column']} = {f['value']}",
                            "text": f"{_val(f['group_value'], d['is_rate'])} vs {_val(d['overall'], d['is_rate'])} overall"
                                    + (f" ({f['lift']:.1f}×)" if f.get("lift") else "") + f". Explains ~{share:.0f}% of the excess.",
                            "value": f["lift"]})
            if not d.get("error") and d["combos"]:
                big = [x for x in d["combos"] if x["count"] >= max(30, d["rows"] * 0.01)] or d["combos"]
                c = max(big, key=lambda x: x.get("lift") or 0)
                ins.append({"type": "combo", "tab": "rootcause", "severity": "medium",
                            "title": f"Risky combination: {c['values'][0]} + {c['values'][1]}",
                            "text": f"{c['columns'][0]} {c['values'][0]} with {c['columns'][1]} {c['values'][1]} reaches "
                                    f"{_val(c['group_value'], d['is_rate'])} across {c['count']:,} rows.",
                            "value": c.get("lift")})
        except Exception:
            pass

    # 2. Pareto on a defect/reason-like column, measuring the problem
    cats = [c for c, t in types.items() if t == "category" and c in df.columns and (not target or c != target["column"])]
    pcol = next((c for c in cats if DEFECT_COL.search(c) and 3 <= df[c].nunique() <= 60), None) \
        or next((c for c in cats if 3 <= df[c].nunique() <= 30), None)
    if pcol:
        try:
            p = A.pareto(work, pcol, metric)
            if p.get("rows"):
                top = p["rows"][0]
                ins.append({"type": "pareto", "tab": "pareto", "severity": "medium",
                            "title": f"80/20: {p['vital_few']} of {p['total_categories']} {pcol} values",
                            "text": f"'{top['x']}' alone is {top['share']:.0f}% of {problem_label}. "
                                    f"Fixing the top {p['vital_few']} covers ~{p['vital_share']:.0f}%.",
                            "value": p["vital_few"]})
        except Exception:
            pass

    # 3. Trend + anomaly on the first date column
    dates = [c for c, t in types.items() if t == "datetime" and c in df.columns]
    if dates:
        try:
            t = A.trend(work, dates[0], metric, freq="auto")
            st = t.get("stats")
            if st and st.get("change_pct") is not None:
                word = {"rising": "is rising", "falling": "is falling", "flat": "is stable"}[st["direction"]]
                bad_up = True
                sev = "high" if (st["direction"] == "rising") == bad_up and abs(st.get("slope_pct_per_period") or 0) > 2 else "low"
                ins.append({"type": "trend", "tab": "trends", "severity": sev,
                            "title": f"Trend: {problem_label} {word.replace('is ', '')}",
                            "text": f"Per {t['freq_label'].lower()}: {A_fmt(st['first'])} → {A_fmt(st['last'])}. "
                                    f"Peak {A_fmt(st['peak']['value'])} in {st['peak']['x']}.",
                            "value": st["change_pct"]})
            an = A.anomalies(work, types, dates[0], metric, freq="W" if t.get("freq") in ("D", "W") else t.get("freq"),
                             exclude=[target["column"]] if target else None)
            if an.get("anomalies"):
                a = an["anomalies"][0]
                contrib = a["contributors"][0] if a["contributors"] else None
                ins.append({"type": "anomaly", "tab": "anomalies", "severity": "high" if a["direction"] == "spike" else "medium",
                            "title": f"Unusual {a['direction']} in {an['freq_label'].lower()} of {a['x']}",
                            "text": f"{A_fmt(a['value'])} vs ~{A_fmt(a['baseline'])} expected"
                                    + (f"; mostly from {contrib['column']} = {contrib['value']}." if contrib else "."),
                            "value": a.get("change_pct")})
        except Exception:
            pass
    return A.to_py(out)


def _val(v, is_rate):
    return f"{v * 100:.1f}%" if is_rate else f"{v:,.2f}"


def A_fmt(v):
    if v is None:
        return "—"
    return f"{v:,.0f}" if abs(v) >= 100 else f"{v:,.2f}"


def sparklines(df, types, items, points=24):
    """Small trend per KPI. Partly-covered first/last periods are dropped so the
    'vs previous period' change compares like with like."""
    dates = [c for c, t in types.items() if t == "datetime" and c in df.columns]
    if not dates:
        return [None] * len(items)
    dcol = df[dates[0]].dropna()
    out = []
    for m in items:
        try:
            s, _ = A.time_series(df, dates[0], m, "auto")
            s = s.dropna()
            if len(s) > 4 and not dcol.empty:
                last, first = s.index[-1], s.index[0]
                if dcol.max() < last.end_time - (last.end_time - last.start_time) * 0.25:
                    s = s.iloc[:-1]
                if dcol.min() > first.start_time + (first.end_time - first.start_time) * 0.25:
                    s = s.iloc[1:]
            s = s.tail(points)
            out.append([float(v) for v in s.values] if len(s) >= 3 else None)
        except Exception:
            out.append(None)
    return out


def matrix(df, types, x, y, target=None, metric=None, max_x=16, max_y=16):
    """Two-factor grid. With a target -> problem rate per cell, else the metric per cell."""
    if x not in df.columns or y not in df.columns:
        raise ValueError("Pick two columns")
    d = df[df[x].notna() & df[y].notna()]
    if target and target.get("formula") is not None:
        vals = A.aggregate(d, [x, y], target)
        cnt = d.groupby([x, y], observed=True).size()
        g = pd.DataFrame({"mean": vals, "count": cnt}).dropna()
        overall = A.total_metric(d, target)
        is_rate = False
        label = target.get("measure")
    elif target and target.get("column") in d.columns:
        col = target["column"]
        if target.get("value") not in (None, ""):
            val = (d[col].astype(str) == str(target["value"])).astype(float)
            is_rate = True
        else:
            val = pd.to_numeric(d[col], errors="coerce")
            is_rate = False
        d = d.assign(_v=val)
        g = d.groupby([x, y], observed=True)["_v"].agg(["mean", "count"])
        overall = float(d["_v"].mean())
        label = f"rate of {col} = '{target['value']}'" if is_rate else f"average {col}"
    else:
        is_rate = False
        g = A.aggregate(d, [x, y], metric or {"agg": "count"}).to_frame("mean")
        g["count"] = d.groupby([x, y], observed=True).size()
        overall = float(g["mean"].mean())
        label = A.metric_label(metric)
    xs = list(d[x].value_counts().head(max_x).index)
    ys = list(d[y].value_counts().head(max_y).index)
    cells = []
    for (a, b), r in g.iterrows():
        if a in xs and b in ys and r["count"] >= 3:
            cells.append({"x": str(a), "y": str(b), "value": r["mean"], "count": int(r["count"])})
    return A.to_py({"xs": sorted(map(str, xs), key=_nat), "ys": sorted(map(str, ys), key=_nat), "cells": cells,
                    "overall": overall, "is_rate": is_rate, "label": label,
                    "format": (target or {}).get("format")})


def _nat(s):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", s)]


def _fmt_m(v, m):
    if v is None:
        return "—"
    return f"{v:,.2f}%" if m.get("format") == "percent" else A_fmt(v)


def _summary_measure(df, types, m, measures, out, exclude=()):
    name = m["measure"]
    out["target"] = {"measure": name}
    ins = out["insights"]
    try:
        d = A.drivers_measure(df, types, m, name, direction="high" if m.get("better") != "higher" else "low",
                              fmt=m.get("format"), exclude=list(exclude))
        if not d.get("error"):
            out["top_factors"] = [f["column"] for f in d["factors"] if f["kind"] == "category"][:2]
            if d["findings"]:
                f = d["findings"][0]
                share = f["impact"] / (d["total_excess"] or 1) * 100
                ins.append({"type": "driver", "tab": "rootcause", "severity": "high" if (f.get("lift") or 0) >= 1.5 else "medium",
                            "title": f"Biggest driver of {name}: {f['column']} = {f['value']}",
                            "text": f"{_fmt_m(f['group_value'], m)} vs {_fmt_m(d['overall'], m)} overall"
                                    + (f" ({f['lift']:.1f}×)" if f.get("lift") else "") + f". ~{share:.0f}% of the excess.",
                            "value": f.get("lift")})
            big = [c for c in d["combos"] if c["count"] >= max(30, d["rows"] * 0.01)] or d["combos"]
            if big:
                c = max(big, key=lambda x: x.get("lift") or 0)
                ins.append({"type": "combo", "tab": "rootcause", "severity": "medium",
                            "title": f"Risky combination: {c['values'][0]} + {c['values'][1]}",
                            "text": f"{name} reaches {_fmt_m(c['group_value'], m)} for {c['columns'][0]} {c['values'][0]} "
                                    f"with {c['columns'][1]} {c['values'][1]} ({c['count']:,} rows).",
                            "value": c.get("lift")})
    except Exception:
        pass
    # Pareto on an additive "lower is better" measure (e.g. Rejection Qty), else row count
    add_m = next((x for x in measures if x.get("better") == "lower" and x["formula"].additive), None)
    pm = add_m or {"agg": "count"}
    cats = [c for c, t in types.items() if t == "category" and c in df.columns]
    pcol = next((c for c in cats if DEFECT_COL.search(c) and 3 <= df[c].nunique() <= 60), None) \
        or next((c for c in cats if 3 <= df[c].nunique() <= 30), None)
    if pcol:
        try:
            p = A.pareto(df, pcol, pm)
            if p.get("rows"):
                top = p["rows"][0]
                ins.append({"type": "pareto", "tab": "pareto", "severity": "medium",
                            "title": f"80/20: {p['vital_few']} of {p['total_categories']} {pcol} values",
                            "text": f"'{top['x']}' alone is {top['share']:.0f}% of {A.metric_label(pm).lower()}. "
                                    f"The top {p['vital_few']} cover ~{p['vital_share']:.0f}%.",
                            "value": p["vital_few"]})
        except Exception:
            pass
    dates = [c for c, t in types.items() if t == "datetime" and c in df.columns]
    if dates:
        try:
            t = A.trend(df, dates[0], m, freq="auto")
            st = t.get("stats")
            if st and st.get("change_pct") is not None:
                word = {"rising": "rising", "falling": "falling", "flat": "stable"}[st["direction"]]
                bad = (st["direction"] == "rising" and m.get("better") == "lower") or (st["direction"] == "falling" and m.get("better") == "higher")
                ins.append({"type": "trend", "tab": "trends", "severity": "high" if bad else "low",
                            "title": f"Trend: {name} {word}",
                            "text": f"Per {t['freq_label'].lower()}: {_fmt_m(st['first'], m)} → {_fmt_m(st['last'], m)}. "
                                    f"Peak {_fmt_m(st['peak']['value'], m)} in {st['peak']['x']}.",
                            "value": st["change_pct"]})
            an = A.anomalies(df, types, dates[0], m, freq="W" if t.get("freq") in ("D", "W") else t.get("freq"))
            if an.get("anomalies"):
                a = an["anomalies"][0]
                contrib = a["contributors"][0] if a["contributors"] else None
                ins.append({"type": "anomaly", "tab": "anomalies", "severity": "high" if a["direction"] == "spike" else "medium",
                            "title": f"Unusual {a['direction']} of {name} in {an['freq_label'].lower()} of {a['x']}",
                            "text": f"{_fmt_m(a['value'], m)} vs ~{_fmt_m(a['baseline'], m)} expected"
                                    + (f"; most rows from {contrib['column']} = {contrib['value']}." if contrib else "."),
                            "value": a.get("change_pct")})
        except Exception:
            pass
    return A.to_py(out)
