"""
Report generation: the same report spec renders to
  * Excel — a summary sheet, one sheet per chart (with a native, editable Excel chart),
            one sheet per table (with colour scales and totals) and optionally the data;
  * PDF   — a printable landscape report with KPI cards, insights, charts and tables.

Report spec (stored per dataset, built in the Reports tab):
{
  "title": "...", "subtitle": "...",
  "include_data": false,
  "sections": [
    {"type": "kpis"}, {"type": "insights"}, {"type": "quality"},
    {"type": "chart", "chart": {...same as dashboard chart...}},
    {"type": "table", "table": {...saved table...}},
    {"type": "rootcause", "target": {"measure": "Rejection %"}},
    {"type": "text", "text": "..."}
  ]
}
"""

import io
import os
import re
from datetime import datetime

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib import font_manager  # noqa: E402

from . import analytics as A  # noqa: E402
from . import cleaning, smart  # noqa: E402

SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"]
INK, INK2, GRID, ACCENT = "#111827", "#5b6474", "#e5e7eb", "#257de0"
FONT_DIR = os.path.join(matplotlib.get_data_path(), "fonts", "ttf")

plt.rcParams.update({
    "font.family": "DejaVu Sans", "font.size": 9, "axes.edgecolor": "#c7ccd6", "axes.labelcolor": INK2,
    "xtick.color": INK2, "ytick.color": INK2, "axes.spines.top": False, "axes.spines.right": False,
    "axes.grid": True, "grid.color": GRID, "grid.linewidth": 0.8, "axes.axisbelow": True,
})


# ======================================================================= content
def _fmt(v, fmt=None):
    if v is None:
        return "—"
    try:
        v = float(v)
    except (TypeError, ValueError):
        return str(v)
    if v != v:  # NaN
        return "—"
    if fmt == "percent":
        return f"{v:.2f}%" if abs(v) < 10 else f"{v:.1f}%"
    if fmt == "currency":
        return f"₹{v:,.0f}" if abs(v) >= 100 else f"₹{v:,.2f}"
    if abs(v) >= 1000:
        return f"{v:,.0f}"
    return f"{v:,.2f}".rstrip("0").rstrip(".") if abs(v - round(v)) > 1e-9 else f"{v:,.0f}"


def _status(value, m):
    """On-target check for a measure with a target."""
    t = m.get("target") if m else None
    if t in (None, "") or value is None:
        return None
    try:
        t = float(t)
    except (TypeError, ValueError):
        return None
    ok = value <= t if m.get("better", "lower") == "lower" else value >= t
    return {"target": t, "ok": bool(ok)}


def describe_filters(filters):
    out = []
    for f in filters or []:
        v = f.get("value")
        op = f.get("op")
        if op in ("in", "not_in"):
            txt = ", ".join(map(str, v[:4])) + (f" +{len(v) - 4}" if len(v) > 4 else "")
            out.append(f"{f['column']} {'is not' if op == 'not_in' else 'is'} {txt}")
        elif op in ("between", "date_between"):
            out.append(f"{f['column']} from {v[0] or '…'} to {v[1] or '…'}")
        elif op == "contains":
            out.append(f"{f['column']} contains '{v}'")
    return out


def build(ds, prepared, spec, filters, measures, resolve, deps=lambda cols: set()):
    """Run every section's analysis and return plain content for the renderers."""
    full = prepared.df
    types = prepared.types
    df = A.apply_filters(full, filters or [])
    content = {
        "title": spec.get("title") or f"{ds.name} — Report",
        "subtitle": spec.get("subtitle") or "",
        "dataset": ds.name,
        "generated": datetime.now().strftime("%d %b %Y, %H:%M"),
        "rows": len(df), "total_rows": len(full),
        "filters": describe_filters(filters),
        "sections": [],
        "include_data": bool(spec.get("include_data")),
        "data": df if spec.get("include_data") else None,
    }
    mlist = list(measures.values())
    for sec in spec.get("sections") or []:
        t = sec.get("type")
        try:
            if t == "kpis":
                items = sec.get("items") or ([{"measure": m["measure"]} for m in mlist[:8]] or [{"agg": "count"}])
                rows = []
                for it in items:
                    m = resolve(it)
                    val = A.total_metric(df, m)
                    mdef = next((x for x in ds.measures or [] if x.get("name") == m.get("measure")), None)
                    rows.append({"label": A.metric_label(m) if m.get("measure") or m.get("column") else "Rows",
                                 "value": val, "format": m.get("format"), "status": _status(val, mdef)})
                if not any(r["label"] == "Rows" for r in rows):
                    rows.append({"label": "Rows", "value": len(df), "format": None, "status": None})
                content["sections"].append({"type": "kpis", "title": sec.get("title") or "Key figures", "items": rows})
            elif t == "insights":
                s = smart.summary(df, types, mlist, deps=deps)
                content["sections"].append({"type": "insights", "title": sec.get("title") or "Smart insights",
                                            "items": [{"title": i["title"], "text": i["text"], "severity": i["severity"]} for i in s["insights"]]})
            elif t == "quality":
                q = cleaning.quality(prepared.raw, full, types, ds.cleaning)
                content["sections"].append({"type": "quality", "title": sec.get("title") or "Data quality",
                                            "score": q["score"], "issues": q["issues"][:15], "labels": q["labels"],
                                            "steps": [s["label"] for s in q["steps"]]})
            elif t == "chart":
                c = sec.get("chart") or {}
                m = resolve(c.get("metric"))
                res = A.chart(df, types, c["x"], m, split=c.get("split"), limit=int(c.get("limit") or 12),
                              freq=c.get("freq") or "auto")
                ctype = c.get("type") or "bar"
                if ctype == "stacked" and m.get("formula") is not None and not m["formula"].additive:
                    ctype = "bar"
                content["sections"].append({"type": "chart", "title": c.get("title") or f"{res['metric_label']} by {c['x']}",
                                            "chart_type": ctype, "x": c["x"], "rows": res["rows"], "keys": res["keys"],
                                            "metric_label": res["metric_label"], "format": m.get("format"),
                                            "target": _target_of(ds, c.get("metric"))})
            elif t == "table":
                tb = sec.get("table") or {}
                vals = [resolve(v) for v in tb.get("values") or [{"agg": "count"}]]
                res = A.pivot(df, types, tb.get("rows") or [], tb.get("columns"), vals, limit=int(tb.get("limit") or 200))
                res["better"] = [(_mdef(ds, v) or {}).get("better", "lower") for v in tb.get("values") or [{}]]
                res["targets"] = [_target_of(ds, v) for v in tb.get("values") or [{}]]
                content["sections"].append({"type": "table", "title": tb.get("title") or "Table", "pivot": res,
                                            "heat": tb.get("heat", True)})
            elif t == "rootcause":
                target = sec.get("target") or {}
                if target.get("measure"):
                    m = resolve(target)
                    mdef = _mdef(ds, target) or {}
                    r = A.drivers_measure(df, types, m, m["measure"], fmt=m.get("format"),
                                          direction="low" if mdef.get("better") == "higher" else "high",
                                          exclude=list(deps(m["formula"].columns)))
                else:
                    r = A.drivers(df, types, target)
                content["sections"].append({"type": "rootcause", "title": sec.get("title") or "Root cause",
                                            "insights": r.get("insights", []), "findings": r.get("findings", [])[:12],
                                            "overall": r.get("overall"), "format": r.get("format"),
                                            "is_rate": r.get("is_rate"), "label": r.get("target_label")})
            elif t == "text":
                content["sections"].append({"type": "text", "title": sec.get("title") or "", "text": sec.get("text") or ""})
        except Exception as exc:  # one bad section must not break the report
            content["sections"].append({"type": "text", "title": sec.get("title") or t, "text": f"(Could not build this section: {exc})"})
    return content


def _mdef(ds, metric):
    if metric and metric.get("measure"):
        return next((x for x in ds.measures or [] if x.get("name") == metric["measure"]), None)
    return None


def _target_of(ds, metric):
    m = _mdef(ds, metric)
    try:
        return float(m["target"]) if m and m.get("target") not in (None, "") else None
    except (TypeError, ValueError):
        return None


# ======================================================================= charts (PNG for PDF)
def chart_png(sec, width=10.5, height=2.7):
    rows, keys = sec["rows"], sec["keys"]
    xs = [str(r["x"]) for r in rows]
    fig, ax = plt.subplots(figsize=(width, height), dpi=170)
    ctype = sec["chart_type"]
    fmt = sec.get("format")
    names = {k: (sec["metric_label"] if k == "value" else k) for k in keys}
    if ctype in ("line", "area"):
        for i, k in enumerate(keys):
            ys = [r.get(k) for r in rows]
            ys = [float("nan") if v is None else v for v in ys]
            ax.plot(range(len(xs)), ys, color=SERIES[i % 8], lw=2, label=names[k], marker="o" if len(xs) <= 24 else None, ms=3)
            if ctype == "area":
                ax.fill_between(range(len(xs)), ys, color=SERIES[i % 8], alpha=0.12)
        step = max(1, len(xs) // 12)
        ax.set_xticks(range(0, len(xs), step))
        ax.set_xticklabels(xs[::step], rotation=0, fontsize=7.5)
    elif ctype == "hbar":
        import numpy as np
        y = np.arange(len(xs))
        h = 0.8 / len(keys)
        for i, k in enumerate(keys):
            ax.barh(y + i * h - 0.4 + h / 2, [r.get(k) or 0 for r in rows], height=h * 0.9, color=SERIES[i % 8], label=names[k])
        ax.set_yticks(y)
        ax.set_yticklabels([x[:22] for x in xs], fontsize=8)
        ax.invert_yaxis()
        ax.grid(axis="y", visible=False)
    else:
        import numpy as np
        x = np.arange(len(xs))
        if ctype == "stacked":
            bottom = np.zeros(len(xs))
            for i, k in enumerate(keys):
                v = np.array([r.get(k) or 0 for r in rows], dtype=float)
                ax.bar(x, v, bottom=bottom, color=SERIES[i % 8], label=names[k], width=0.7, edgecolor="white", linewidth=0.6)
                bottom += v
        else:
            w = 0.8 / len(keys)
            for i, k in enumerate(keys):
                ax.bar(x + i * w - 0.4 + w / 2, [r.get(k) or 0 for r in rows], width=w * 0.92, color=SERIES[i % 8], label=names[k])
        ax.set_xticks(x)
        ax.set_xticklabels([s[:14] for s in xs], rotation=30 if len(xs) > 8 else 0, ha="right" if len(xs) > 8 else "center", fontsize=8)
        ax.grid(axis="x", visible=False)
    if sec.get("target") is not None:
        line = ax.axvline if ctype == "hbar" else ax.axhline
        line(sec["target"], color="#dc3c3d", ls="--", lw=1.2, label=f"Target {_fmt(sec['target'], fmt)}")
    axis = ax.xaxis if ctype == "hbar" else ax.yaxis
    axis.set_major_formatter(matplotlib.ticker.FuncFormatter(lambda v, _: _fmt(v, fmt)))
    if len(keys) > 1 or sec.get("target") is not None:
        ax.legend(frameon=False, fontsize=7.5, ncol=min(6, len(keys) + 1), loc="upper left", bbox_to_anchor=(0, 1.18))
    fig.tight_layout()
    buf = io.BytesIO()
    fig.savefig(buf, format="png")
    plt.close(fig)
    buf.seek(0)
    return buf


# ======================================================================= Excel
def to_xlsx(content):
    from openpyxl import Workbook
    from openpyxl.chart import AreaChart, BarChart, LineChart, Reference
    from openpyxl.chart.shapes import GraphicalProperties
    from openpyxl.formatting.rule import ColorScaleRule
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    ws = wb.active
    ws.title = "Report"
    head_fill = PatternFill("solid", fgColor="1F3B64")
    head_font = Font(bold=True, color="FFFFFF")
    total_fill = PatternFill("solid", fgColor="EEF2F7")
    thin = Side(style="thin", color="D9DEE7")
    border = Border(bottom=thin)
    title_font = Font(bold=True, size=18, color="111827")
    h2 = Font(bold=True, size=13, color="1F3B64")
    muted = Font(color="6B7280", size=10)
    used_names = set()

    def num_format(fmt):
        return '0.00"%"' if fmt == "percent" else ('"₹"#,##0' if fmt == "currency" else "#,##0.##")

    def sheet_name(base):
        name = re.sub(r"[\[\]\:\*\?\/\\]", "", base)[:28] or "Sheet"
        n, i = name, 2
        while n.lower() in used_names:
            n = f"{name[:25]} {i}"
            i += 1
        used_names.add(n.lower())
        return n

    used_names.add("report")
    ws["A1"] = content["title"]
    ws["A1"].font = title_font
    r = 2
    if content["subtitle"]:
        ws.cell(r, 1, content["subtitle"]).font = Font(size=12, color="374151")
        r += 1
    ws.cell(r, 1, f"File: {content['dataset']}   ·   Generated: {content['generated']}   ·   Rows: {content['rows']:,} of {content['total_rows']:,}").font = muted
    r += 1
    ws.cell(r, 1, "Filters: " + ("; ".join(content["filters"]) if content["filters"] else "none (all data)")).font = muted
    r += 2
    contents_row = None
    sheets = []

    for sec in content["sections"]:
        t = sec["type"]
        if t == "kpis":
            ws.cell(r, 1, sec["title"]).font = h2
            r += 1
            for c, h in enumerate(["Measure", "Value", "Target", "Status"], 1):
                cell = ws.cell(r, c, h)
                cell.fill, cell.font = head_fill, head_font
            r += 1
            for it in sec["items"]:
                ws.cell(r, 1, it["label"])
                v = ws.cell(r, 2, it["value"])
                v.number_format = num_format(it["format"])
                v.font = Font(bold=True)
                st = it.get("status")
                if st:
                    tc = ws.cell(r, 3, st["target"])
                    tc.number_format = num_format(it["format"])
                    sc = ws.cell(r, 4, "On target" if st["ok"] else "Off target")
                    sc.font = Font(bold=True, color="006C10" if st["ok"] else "DC3C3D")
                for c in range(1, 5):
                    ws.cell(r, c).border = border
                r += 1
            r += 1
        elif t in ("insights", "text"):
            ws.cell(r, 1, sec["title"]).font = h2
            r += 1
            if t == "text":
                for line in (sec["text"] or "").split("\n"):
                    ws.cell(r, 1, line)
                    r += 1
            else:
                for i, it in enumerate(sec["items"], 1):
                    ws.cell(r, 1, f"{i}. {it['title']}").font = Font(bold=True, color="DC3C3D" if it["severity"] == "high" else INK[1:])
                    ws.cell(r + 1, 1, f"    {it['text']}").font = Font(color="374151")
                    r += 2
            r += 1
        elif t == "quality":
            ws.cell(r, 1, f"{sec['title']} — score {sec['score']:.1f}%").font = h2
            r += 1
            for c, h in enumerate(["Severity", "Issue", "Column", "Affected", "Details"], 1):
                cell = ws.cell(r, c, h)
                cell.fill, cell.font = head_fill, head_font
            r += 1
            for i in sec["issues"]:
                for c, v in enumerate([i["severity"].title(), sec["labels"][i["type"]], i["column"] or "all", i["count"], i["message"]], 1):
                    ws.cell(r, c, v).border = border
                r += 1
            if sec["steps"]:
                ws.cell(r, 1, "Cleaning applied: " + "; ".join(sec["steps"])).font = muted
                r += 1
            r += 1
        elif t == "rootcause":
            ws.cell(r, 1, f"{sec['title']} — {sec.get('label') or ''}").font = h2
            r += 1
            for i, line in enumerate(sec["insights"], 1):
                ws.cell(r, 1, f"{i}. {line}")
                r += 1
            r += 1
        elif t == "chart":
            sheets.append(("chart", sec))
        elif t == "table":
            sheets.append(("table", sec))
    if sheets:
        contents_row = r
        ws.cell(r, 1, "Charts & tables (see sheets)").font = h2
        r += 1

    ws.column_dimensions["A"].width = 46
    for col in "BCDE":
        ws.column_dimensions[col].width = 18

    for kind, sec in sheets:
        sh = wb.create_sheet(sheet_name(sec["title"]))
        if contents_row:
            link = ws.cell(r, 1, f"→ {sec['title']}")
            link.hyperlink = f"#'{sh.title}'!A1"
            link.font = Font(color="257DE0", underline="single")
            r += 1
        sh["A1"] = sec["title"]
        sh["A1"].font = Font(bold=True, size=14, color="1F3B64")
        if kind == "chart":
            keys = sec["keys"]
            sh.cell(3, 1, sec["x"]).font = head_font
            sh.cell(3, 1).fill = head_fill
            for j, k in enumerate(keys, 2):
                c = sh.cell(3, j, sec["metric_label"] if k == "value" else k)
                c.font, c.fill = head_font, head_fill
            for i, row in enumerate(sec["rows"], 4):
                sh.cell(i, 1, row["x"])
                for j, k in enumerate(keys, 2):
                    c = sh.cell(i, j, row.get(k))
                    c.number_format = num_format(sec.get("format"))
            n = len(sec["rows"])
            sh.column_dimensions["A"].width = 26
            for j in range(2, len(keys) + 2):
                sh.column_dimensions[get_column_letter(j)].width = 16
            if n:
                ct = sec["chart_type"]
                ch = LineChart() if ct == "line" else AreaChart() if ct == "area" else BarChart()
                if isinstance(ch, BarChart):
                    ch.type = "bar" if ct == "hbar" else "col"
                    if ct == "stacked":
                        ch.grouping, ch.overlap = "stacked", 100
                    ch.gapWidth = 60
                data = Reference(sh, min_col=2, max_col=len(keys) + 1, min_row=3, max_row=3 + n)
                cats = Reference(sh, min_col=1, min_row=4, max_row=3 + n)
                ch.add_data(data, titles_from_data=True)
                ch.set_categories(cats)
                ch.title = sec["title"]
                ch.height, ch.width = 9.5, 22
                ch.y_axis.numFmt = num_format(sec.get("format"))
                ch.y_axis.majorGridlines = ch.y_axis.majorGridlines
                for i, s in enumerate(ch.series):
                    color = SERIES[i % 8][1:]
                    s.graphicalProperties = GraphicalProperties(solidFill=color)
                    s.graphicalProperties.line.solidFill = color
                    if ct == "line":
                        s.smooth = False
                if len(keys) == 1:
                    ch.legend = None
                sh.add_chart(ch, f"{get_column_letter(len(keys) + 3)}3")
        else:
            p = sec["pivot"]
            _write_pivot(sh, p, sec.get("heat", True), head_fill, head_font, total_fill, border, num_format, ColorScaleRule, get_column_letter, Alignment)
        sh.freeze_panes = "B4" if kind == "chart" else sh.freeze_panes
        sh.sheet_view.showGridLines = False

    if content.get("include_data") and content.get("data") is not None:
        df = content["data"]
        sh = wb.create_sheet(sheet_name("Data"))
        limit = 200_000
        part = df.head(limit)
        cols = list(part.columns)
        for j, c in enumerate(cols, 1):
            cell = sh.cell(1, j, c)
            cell.font, cell.fill = head_font, head_fill
            sh.column_dimensions[get_column_letter(j)].width = max(10, min(28, len(str(c)) + 4))
        for row in part.itertuples(index=False, name=None):
            sh.append([_xl(v) for v in row])
        sh.freeze_panes = "A2"
        sh.auto_filter.ref = f"A1:{get_column_letter(len(cols))}{len(part) + 1}"
        if len(df) > limit:
            ws.cell(r + 1, 1, f"Data sheet holds the first {limit:,} of {len(df):,} rows.").font = muted

    ws.sheet_view.showGridLines = False
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


def _xl(v):
    import pandas as pd
    if v is None:
        return None
    if isinstance(v, pd.Timestamp):
        return None if pd.isna(v) else v.to_pydatetime()
    try:
        if pd.isna(v):
            return None
    except (TypeError, ValueError):
        pass
    if hasattr(v, "item"):
        return v.item()
    return v


def _write_pivot(sh, p, heat, head_fill, head_font, total_fill, border, num_format, ColorScaleRule, gcl, Alignment):
    from openpyxl.styles import Font
    nr = len(p["row_names"])
    r0 = 3
    if p["has_columns"]:
        # two header rows: value label (merged) / column value
        c = nr + 1
        groups = []
        for h in p["headers"]:
            if not groups or groups[-1][0] != h["group"]:
                groups.append([h["group"], c, c])
            else:
                groups[-1][2] = c
            c += 1
        for g, a, b in groups:
            sh.cell(r0, a, g).font = head_font
            for cc in range(a, b + 1):
                sh.cell(r0, cc).fill = head_fill
            if b > a:
                sh.merge_cells(start_row=r0, start_column=a, end_row=r0, end_column=b)
            sh.cell(r0, a).alignment = Alignment(horizontal="center")
        tot_start = c
        for i, lab in enumerate(p["value_labels"]):
            cell = sh.cell(r0, tot_start + i, f"Total {lab}")
            cell.font, cell.fill = head_font, head_fill
        r0 += 1
    for j, name in enumerate(p["row_names"], 1):
        cell = sh.cell(r0, j, name)
        cell.font, cell.fill = head_font, head_fill
    for j, h in enumerate(p["headers"], nr + 1):
        cell = sh.cell(r0, j, h["label"])
        cell.font, cell.fill = head_font, head_fill
    if p["has_columns"]:
        for i in range(len(p["value_labels"])):
            sh.cell(r0, nr + len(p["headers"]) + 1 + i).fill = head_fill
    first = r0 + 1
    for i, row in enumerate(p["rows"]):
        rr = first + i
        for j, k in enumerate(row["keys"], 1):
            sh.cell(rr, j, k).border = border
        for j, v in enumerate(row["cells"], nr + 1):
            fmt = p["formats"][p["headers"][j - nr - 1]["value_index"]]
            c = sh.cell(rr, j, v)
            c.number_format = num_format(fmt)
            c.border = border
        for t, v in enumerate(row.get("total") or []):
            c = sh.cell(rr, nr + len(p["headers"]) + 1 + t, v)
            c.number_format = num_format(p["formats"][t])
            c.font = Font(bold=True)
            c.border = border
    last = first + len(p["rows"]) - 1
    if p.get("footer"):
        fr = last + 1
        sh.cell(fr, 1, "Total").font = Font(bold=True)
        for j in range(1, nr + len(p["headers"]) + len(p["footer"]["total"]) + 1):
            sh.cell(fr, j).fill = total_fill
        for j, v in enumerate(p["footer"]["cells"], nr + 1):
            c = sh.cell(fr, j, v)
            c.number_format = num_format(p["formats"][p["headers"][j - nr - 1]["value_index"]])
            c.font = Font(bold=True)
        for t, v in enumerate(p["footer"]["total"]):
            c = sh.cell(fr, nr + len(p["headers"]) + 1 + t, v)
            c.number_format = num_format(p["formats"][t])
            c.font = Font(bold=True)
    if heat and p["rows"]:
        # one colour scale per value: red = worse, green = better (respecting "lower is better")
        for vi in range(len(p["value_labels"])):
            cols = [nr + 1 + j for j, h in enumerate(p["headers"]) if h["value_index"] == vi]
            if not cols:
                continue
            rng = f"{gcl(cols[0])}{first}:{gcl(cols[-1])}{last}"
            lower_better = (p.get("better") or ["lower"] * 99)[vi] != "higher"
            lo, hi = ("63BE7B", "F8696B") if lower_better else ("F8696B", "63BE7B")
            sh.conditional_formatting.add(rng, ColorScaleRule(start_type="min", start_color=lo, mid_type="percentile",
                                                              mid_value=50, mid_color="FFFFFF", end_type="max", end_color=hi))
    for j in range(1, nr + 1):
        sh.column_dimensions[gcl(j)].width = 22
    for j in range(nr + 1, nr + len(p["headers"]) + len(p["value_labels"]) + 2):
        sh.column_dimensions[gcl(j)].width = 15
    sh.freeze_panes = sh.cell(first, nr + 1)
    if p.get("truncated"):
        sh.cell(last + 3, 1, f"Showing the first {len(p['rows'])} of {p['total_rows']} rows.")


# ======================================================================= PDF
def to_pdf(content):
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_LEFT
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import cm
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.platypus import (Image, KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table,
                                    TableStyle)

    try:
        pdfmetrics.registerFont(TTFont("DV", os.path.join(FONT_DIR, "DejaVuSans.ttf")))
        pdfmetrics.registerFont(TTFont("DVB", os.path.join(FONT_DIR, "DejaVuSans-Bold.ttf")))
        F, FB = "DV", "DVB"
    except Exception:
        F, FB = "Helvetica", "Helvetica-Bold"

    page = landscape(A4)
    W = page[0] - 3 * cm
    ink, ink2 = colors.HexColor(INK), colors.HexColor(INK2)
    accent = colors.HexColor(ACCENT)
    st = {
        "title": ParagraphStyle("t", fontName=FB, fontSize=22, leading=26, textColor=ink),
        "sub": ParagraphStyle("s", fontName=F, fontSize=12, leading=16, textColor=ink2),
        "meta": ParagraphStyle("m", fontName=F, fontSize=8.5, leading=12, textColor=ink2),
        "h2": ParagraphStyle("h2", fontName=FB, fontSize=13.5, leading=18, textColor=colors.HexColor("#1F3B64"), spaceBefore=10, spaceAfter=6),
        "body": ParagraphStyle("b", fontName=F, fontSize=9.5, leading=13.5, textColor=ink, alignment=TA_LEFT),
        "small": ParagraphStyle("sm", fontName=F, fontSize=8, leading=10.5, textColor=ink2),
        "cell": ParagraphStyle("c", fontName=F, fontSize=8, leading=10, textColor=ink),
        "cellb": ParagraphStyle("cb", fontName=FB, fontSize=8, leading=10, textColor=colors.white),
        "kpiv": ParagraphStyle("kv", fontName=FB, fontSize=17, leading=21, textColor=ink),
        "kpil": ParagraphStyle("kl", fontName=F, fontSize=8.5, leading=11, textColor=ink2),
    }

    def esc(s):
        return (str(s) if s is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    story = [Paragraph(esc(content["title"]), st["title"])]
    if content["subtitle"]:
        story.append(Paragraph(esc(content["subtitle"]), st["sub"]))
    story += [Spacer(1, 4), Paragraph(
        f"File: <b>{esc(content['dataset'])}</b> &nbsp;·&nbsp; Generated {esc(content['generated'])} &nbsp;·&nbsp; "
        f"{content['rows']:,} of {content['total_rows']:,} rows &nbsp;·&nbsp; Filters: "
        f"{esc('; '.join(content['filters'])) if content['filters'] else 'none (all data)'}", st["meta"]), Spacer(1, 10)]

    for sec in content["sections"]:
        t = sec["type"]
        block = []
        if sec.get("title"):
            block.append(Paragraph(esc(sec["title"]), st["h2"]))
        if t == "kpis":
            cells = []
            for it in sec["items"]:
                s = it.get("status")
                sub = ""
                if s:
                    color = "#006C10" if s["ok"] else "#DC3C3D"
                    sub = f"<font color='{color}'><b>{'✓ On target' if s['ok'] else '✗ Off target'}</b></font> &nbsp;target {esc(_fmt(s['target'], it['format']))}"
                cells.append([Paragraph(esc(it["label"]), st["kpil"]), Paragraph(esc(_fmt(it["value"], it["format"])), st["kpiv"]),
                              Paragraph(sub, st["small"])])
            per = 4
            grid = []
            for i in range(0, len(cells), per):
                row = cells[i:i + per] + [""] * (per - len(cells[i:i + per]))
                grid.append(row)
            tbl = Table(grid, colWidths=[W / per] * per)
            tbl.setStyle(TableStyle([
                ("BOX", (0, 0), (-1, -1), 0, colors.white),
                ("INNERGRID", (0, 0), (-1, -1), 6, colors.white),
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#F3F6FB")),
                ("LINEABOVE", (0, 0), (-1, -1), 2, accent),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("TOPPADDING", (0, 0), (-1, -1), 8), ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
                ("LEFTPADDING", (0, 0), (-1, -1), 10),
            ]))
            block.append(tbl)
        elif t == "insights":
            for i, it in enumerate(sec["items"], 1):
                color = "#DC3C3D" if it["severity"] == "high" else "#C25A22" if it["severity"] == "medium" else "#1F3B64"
                block.append(Paragraph(f"<font color='{color}'><b>{i}. {esc(it['title'])}</b></font><br/>{esc(it['text'])}", st["body"]))
                block.append(Spacer(1, 5))
        elif t == "text":
            for para in (sec["text"] or "").replace("\\n", "\n").split("\n\n"):
                block.append(Paragraph(esc(para).replace("\n", "<br/>"), st["body"]))
                block.append(Spacer(1, 4))
        elif t == "quality":
            block.append(Paragraph(f"Quality score <b>{sec['score']:.1f}%</b> · {len(sec['issues'])} open issue(s)"
                                   + (f" · cleaning applied: {esc('; '.join(sec['steps']))}" if sec["steps"] else ""), st["body"]))
            block.append(Spacer(1, 5))
            if sec["issues"]:
                data = [[Paragraph(h, st["cellb"]) for h in ["Severity", "Issue", "Column", "Affected", "Details"]]]
                for i in sec["issues"]:
                    data.append([Paragraph(esc(i["severity"].title()), st["cell"]), Paragraph(esc(sec["labels"][i["type"]]), st["cell"]),
                                 Paragraph(esc(i["column"] or "all"), st["cell"]), Paragraph(f"{i['count']:,}", st["cell"]),
                                 Paragraph(esc(i["message"]), st["cell"])])
                block.append(_ptable(data, [2.2 * cm, 4.2 * cm, 4 * cm, 2.3 * cm, W - 12.7 * cm], colors, TableStyle))
        elif t == "rootcause":
            if sec.get("label"):
                block.append(Paragraph(f"Explaining <b>{esc(sec['label'])}</b> — overall "
                                       f"{esc(_fmt(sec['overall'] * 100, 'percent') if sec.get('is_rate') else _fmt(sec['overall'], sec.get('format')))}", st["body"]))
                block.append(Spacer(1, 4))
            for i, line in enumerate(sec["insights"], 1):
                block.append(Paragraph(f"<b>{i}.</b> {esc(line)}", st["body"]))
                block.append(Spacer(1, 3))
        elif t == "chart":
            img = chart_png(sec)
            block.append(Image(img, width=W, height=W * 2.7 / 10.5))
        elif t == "table":
            block += _pdf_pivot(sec, st, W, colors, TableStyle, Paragraph, esc, cm)
        block.append(Spacer(1, 10))
        story.append(KeepTogether(block) if t in ("kpis", "chart") else block[0] if len(block) == 1 else KeepTogether(block[:2]))
        if t not in ("kpis", "chart") and len(block) > 2:
            story += block[2:]

    def on_page(canvas, doc):
        canvas.saveState()
        canvas.setStrokeColor(accent)
        canvas.setLineWidth(2)
        canvas.line(1.5 * cm, page[1] - 1.1 * cm, page[0] - 1.5 * cm, page[1] - 1.1 * cm)
        canvas.setFont(F, 7.5)
        canvas.setFillColor(ink2)
        canvas.drawString(1.5 * cm, 0.8 * cm, f"InsightLens · {content['dataset']}")
        canvas.drawRightString(page[0] - 1.5 * cm, 0.8 * cm, f"Page {doc.page}")
        canvas.restoreState()

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=page, leftMargin=1.5 * cm, rightMargin=1.5 * cm, topMargin=1.5 * cm,
                            bottomMargin=1.4 * cm, title=content["title"], author="InsightLens")
    doc.build(story, onFirstPage=on_page, onLaterPages=on_page)
    buf.seek(0)
    return buf


def _ptable(data, widths, colors, TableStyle, extra=None, total_row=False):
    from reportlab.platypus import Table
    t = Table(data, colWidths=widths, repeatRows=1)
    style = [
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1F3B64")),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F7F9FC")]),
        ("LINEBELOW", (0, 0), (-1, -1), 0.4, colors.HexColor("#E3E7EE")),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 3.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 3.5),
    ]
    if total_row:
        style.append(("BACKGROUND", (0, -1), (-1, -1), colors.HexColor("#E8EEF7")))
    t.setStyle(TableStyle(style + (extra or [])))
    return t


def _heat(v, lo, hi, lower_better, colors):
    if v is None or hi == lo:
        return None
    x = (v - lo) / (hi - lo)
    if not lower_better:
        x = 1 - x
    good, mid, bad = (99, 190, 123), (255, 255, 255), (248, 105, 107)
    a, b, t = (good, mid, x * 2) if x < 0.5 else (mid, bad, (x - 0.5) * 2)
    c = [int(a[i] + (b[i] - a[i]) * t) for i in range(3)]
    return colors.Color(c[0] / 255, c[1] / 255, c[2] / 255)


def _pdf_pivot(sec, st, W, colors, TableStyle, Paragraph, esc, cm):
    p = sec["pivot"]
    nr = len(p["row_names"])
    max_rows = 250
    head = [Paragraph(esc(n), st["cellb"]) for n in p["row_names"]]
    for h in p["headers"]:
        lab = f"{h['group']} · {h['label']}" if p["has_columns"] and len(p["value_labels"]) > 1 else h["label"]
        head.append(Paragraph(esc(lab), st["cellb"]))
    if p["has_columns"]:
        head += [Paragraph(esc(f"Total {lab}"), st["cellb"]) for lab in p["value_labels"]]
    data = [head]
    rows = p["rows"][:max_rows]
    for row in rows:
        line = [Paragraph(esc(k), st["cell"]) for k in row["keys"]]
        for j, v in enumerate(row["cells"]):
            line.append(_fmt(v, p["formats"][p["headers"][j]["value_index"]]))
        for t, v in enumerate(row.get("total") or []):
            line.append(_fmt(v, p["formats"][t]))
        data.append(line)
    if p.get("footer"):
        f = ["Total"] + [""] * (nr - 1)
        f += [_fmt(v, p["formats"][p["headers"][j]["value_index"]]) for j, v in enumerate(p["footer"]["cells"])]
        f += [_fmt(v, p["formats"][t]) for t, v in enumerate(p["footer"]["total"])]
        data.append(f)
    ncols = len(data[0])
    keyw = min(5 * cm, W * 0.28 / max(nr, 1))
    valw = (W - keyw * nr) / max(ncols - nr, 1)
    widths = [keyw] * nr + [valw] * (ncols - nr)
    extra = [("ALIGN", (nr, 1), (-1, -1), "RIGHT"), ("FONTNAME", (nr, 1), (-1, -1), st["cell"].fontName),
             ("FONTSIZE", (0, 1), (-1, -1), 8)]
    if p.get("footer"):
        extra.append(("FONTNAME", (0, -1), (-1, -1), st["kpiv"].fontName))
    if sec.get("heat", True) and rows:
        for vi in range(len(p["value_labels"])):
            cols = [j for j, h in enumerate(p["headers"]) if h["value_index"] == vi]
            vals = [r["cells"][j] for r in rows for j in cols if r["cells"][j] is not None]
            if not vals:
                continue
            lo, hi = min(vals), max(vals)
            lower_better = (p.get("better") or ["lower"] * 99)[vi] != "higher"
            for ri, r in enumerate(rows, 1):
                for j in cols:
                    c = _heat(r["cells"][j], lo, hi, lower_better, colors)
                    if c is not None:
                        extra.append(("BACKGROUND", (nr + j, ri), (nr + j, ri), c))
    out = [_ptable(data, widths, colors, TableStyle, extra, total_row=bool(p.get("footer")))]
    if len(p["rows"]) > max_rows or p.get("truncated"):
        out.append(Paragraph(f"Showing {len(rows)} of {p['total_rows']} rows. Download Excel for the full table.", st["small"]))
    return out
