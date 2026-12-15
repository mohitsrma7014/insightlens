import re
import time
import traceback

from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.decorators import api_view, parser_classes
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response

from . import analytics, cleaning, reports, smart, store, suggest
from .formula import Formula, FormulaError, infer_type
from .models import Dataset

ALLOWED_EXT = (".xlsx", ".xlsm", ".xls", ".csv")


def serialize(ds, with_profile=False):
    data = {
        "id": ds.id,
        "name": ds.name,
        "sheet": ds.sheet,
        "sheets": ds.sheets,
        "rows": ds.row_count,
        "raw_rows": ds.raw_row_count or ds.row_count,
        "cleaning": ds.cleaning or [],
        "cleaning_steps": len(ds.cleaning or []),
        "columns": ds.column_count,
        "column_types": ds.column_types,
        "calc_columns": ds.calc_columns or [],
        "measures": ds.measures or [],
        "rules": ds.rules or [],
        "data_version": ds.data_version,
        "layout": ds.layout,
        "tables": ds.tables or [],
        "reports": ds.reports or [],
        "saved_views": ds.saved_views or [],
        "created_at": ds.created_at.isoformat(),
        "updated_at": ds.updated_at.isoformat(),
    }
    if with_profile:
        p = store.prepared(ds)
        data["rows"] = len(p.df)
        data["columns"] = p.df.shape[1]
        data["profile"] = analytics.profile(p.df, p.types)
        data["column_types"] = p.types  # includes calculated columns
        data["base_types"] = ds.column_types
        data["logic_errors"] = p.errors
        data["rule_counts"] = p.rule_counts
    return data


def error(msg, code=status.HTTP_400_BAD_REQUEST):
    return Response({"error": str(msg)}, status=code)


@api_view(["GET"])
def health(request):
    return Response({"status": "ok"})


@api_view(["GET", "POST"])
@parser_classes([MultiPartParser, FormParser, JSONParser])
def datasets(request):
    if request.method == "GET":
        return Response([serialize(d) for d in Dataset.objects.all()])

    f = request.FILES.get("file")
    if not f:
        return error("No file uploaded.")
    if not f.name.lower().endswith(ALLOWED_EXT):
        return error("Please upload an Excel (.xlsx, .xls, .xlsm) or CSV file.")
    ds = Dataset.objects.create(name=request.data.get("name") or f.name, file=f)
    t0 = time.time()
    try:
        store.ingest(ds, request.data.get("sheet") or None)
    except Exception as exc:  # bad / unreadable file
        traceback.print_exc()
        store.delete_files(ds)
        ds.delete()
        return error(f"Could not read this file: {exc}")
    data = serialize(ds, with_profile=True)
    try:
        p = store.prepared(ds)
        q = cleaning.quality(p.raw, p.df, p.types, ds.cleaning)
        store.put_result(store.result_key(ds, "quality", {}), q)
        data["quality"] = {"issue_count": q["issue_count"], "high": q["high"], "score": q["score"]}
        s = suggest.suggest(p.df, p.types)
        data["suggestions"] = {"domain": s["domain"], "count": len(s["items"])}
    except Exception:
        traceback.print_exc()
    data["load_seconds"] = round(time.time() - t0, 2)
    return Response(data, status=status.HTTP_201_CREATED)


def _clean_logic(items, kind):
    out = []
    for it in items or []:
        if not isinstance(it, dict) or not str(it.get("formula") or "").strip():
            continue
        if kind != "rule" and not str(it.get("name") or "").strip():
            continue
        clean = {k: it[k] for k in ("id", "name", "formula", "format", "better", "enabled", "type", "description", "target") if k in it}
        clean["name"] = str(clean.get("name") or clean["formula"])[:120]
        out.append(clean)
    return out


@api_view(["GET", "PATCH", "DELETE"])
def dataset_detail(request, pk):
    ds = get_object_or_404(Dataset, pk=pk)
    if request.method == "DELETE":
        store.delete_files(ds)
        ds.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    if request.method == "PATCH":
        body = request.data
        data_changed = False
        if "name" in body:
            ds.name = str(body["name"])[:255] or ds.name
        for field in ("layout", "tables", "reports", "saved_views"):  # presentation only: no data reload
            if field in body and isinstance(body[field], list):
                setattr(ds, field, body[field])
        if "column_types" in body and isinstance(body["column_types"], dict):
            types = dict(ds.column_types)
            for col, t in body["column_types"].items():
                if col in types and t in analytics.COLUMN_TYPES:
                    types[col] = t
            ds.column_types = types
            data_changed = True
        if "cleaning" in body and isinstance(body["cleaning"], list):
            ds.cleaning = [s for s in body["cleaning"] if isinstance(s, dict) and s.get("op")]
            data_changed = True
        for field, kind in (("calc_columns", "column"), ("measures", "measure"), ("rules", "rule")):
            if field in body and isinstance(body[field], list):
                setattr(ds, field, _clean_logic(body[field], kind))
                data_changed = True
        if body.get("sheet") and body["sheet"] != ds.sheet:
            try:
                store.ingest(ds, body["sheet"])  # new sheet -> cleaning steps reset
            except Exception as exc:
                return error(f"Could not read sheet: {exc}")
        if data_changed:
            store.bump(ds)
        ds.save()
        if data_changed:
            try:
                store.sync_counts(ds)
            except Exception as exc:
                traceback.print_exc()
                return error(f"Could not apply changes: {exc}")
    return Response(serialize(ds, with_profile=True))


# ------------------------------------------------------------------- measures
def _measure_map(ds, columns):
    out = {}
    for m in ds.measures or []:
        if m.get("enabled") is False:
            continue
        try:
            out[m["name"]] = {"measure": m["name"], "formula": Formula(m["formula"], columns),
                              "format": m.get("format"), "better": m.get("better")}
        except FormulaError:
            continue
    return out


def _resolve(metric, measures):
    """{"measure": "Rejection %"} -> metric dict carrying the compiled formula."""
    if metric and metric.get("measure"):
        m = measures.get(metric["measure"])
        if not m:
            raise ValueError(f"Measure '{metric['measure']}' no longer exists.")
        return m
    return metric or {"agg": "count"}


ANALYSES = {"pivot", "quality", "summary", "matrix", "overview", "chart", "trend", "pareto", "drivers", "anomalies", "rows",
            "kpis", "export", "formula_check", "suggest"}
NO_CACHE = {"export", "formula_check"}


@api_view(["POST"])
def analyze(request, pk, kind):
    if kind not in ANALYSES:
        return error("Unknown analysis", status.HTTP_404_NOT_FOUND)
    ds = get_object_or_404(Dataset, pk=pk)
    body = dict(request.data or {})
    body.pop("v", None)  # client-side cache buster, not part of the request
    key = None if kind in NO_CACHE else store.result_key(ds, kind, body)
    cached = store.get_result(key)
    if cached is not None:
        return Response(cached)
    try:
        result = _run(ds, kind, body)
        if isinstance(result, HttpResponse) and not isinstance(result, Response):
            return result
        store.put_result(key, result)
        return Response(result)
    except KeyError as exc:
        return error(f"Missing parameter: {exc}")
    except (FormulaError, ValueError) as exc:
        return error(exc)
    except Exception as exc:
        traceback.print_exc()
        return error(exc)


def _run(ds, kind, body):
    p = store.prepared(ds)
    types = p.types
    if kind == "quality":  # whole (cleaned) dataset, ignores filters
        q = cleaning.quality(p.raw, p.df, types, ds.cleaning)
        # A column that a rule filters on naturally has one value left — not a data problem
        ruled = set()
        for r in ds.rules or []:
            if r.get("enabled") is not False:
                ruled |= set(re.findall(r"\[([^\]]+)\]", r.get("formula") or ""))
        if ruled:
            q["issues"] = [i for i in q["issues"] if not (i["type"] == "constant" and i["column"] in ruled)]
            q["issue_count"] = len(q["issues"])
            q["fix_all"] = [s for s in q["fix_all"] if not (s.get("op") == "drop_columns" and set(s.get("columns", [])) & ruled)]
            for b in q["bulk"]:
                if b["type"] == "constant":
                    b["issues"] = sum(1 for i in q["issues"] if i["type"] == "constant")
            q["bulk"] = [b for b in q["bulk"] if b["issues"] > 0]
        return q
    if kind == "suggest":
        names = [m.get("name", "") for m in ds.measures or []] + [c.get("name", "") for c in ds.calc_columns or []] \
            + [r.get("name", "") for r in ds.rules or []]
        return suggest.suggest(p.df, types, existing_names=names)
    if kind == "formula_check":
        return _formula_check(ds, p, body)

    full = p.df
    measures = _measure_map(ds, full.columns)
    df = analytics.apply_filters(full, body.get("filters") or [])
    metric = _resolve(body.get("metric"), measures)

    if kind == "export":
        resp = HttpResponse(df.to_csv(index=False), content_type="text/csv; charset=utf-8")
        resp["Content-Disposition"] = 'attachment; filename="filtered_data.csv"'
        return resp
    if kind == "kpis":
        items = [_safe_resolve(m, measures) for m in body.get("items") or []]
        values = []
        for m in items:
            try:
                values.append(analytics.total_metric(df, m) if m else None)
            except Exception:
                values.append(None)
        sparks = smart.sparklines(df, types, [m or {"agg": "count"} for m in items]) if body.get("sparklines") else None
        return {"values": analytics.to_py(values), "sparks": sparks, "filtered_rows": len(df),
                "formats": [(m or {}).get("format") for m in items]}
    if kind == "summary":
        result = smart.summary(df, types, list(measures.values()), deps=lambda cols: _dependencies(ds, cols))
        result["filtered_rows"] = len(df)
        return result
    if kind == "matrix":
        target = body.get("target")
        if target and target.get("measure"):
            target = _resolve(target, measures)
        return _strip(smart.matrix(df, types, body["x"], body["y"], target=target, metric=metric))

    if kind == "pivot":
        vals = [_resolve(v, measures) for v in body.get("values") or [{"agg": "count"}]]
        return analytics.pivot(df, types, body.get("rows") or [], body.get("columns"), vals,
                               limit=int(body.get("limit") or 200), sort=body.get("sort"),
                               totals=body.get("totals", True))
    if kind == "overview":
        result = analytics.overview(df, len(full), types)
    elif kind == "chart":
        result = analytics.chart(df, types, body["x"], metric, split=body.get("split"),
                                 limit=int(body.get("limit") or 12), freq=body.get("freq") or "auto",
                                 sort=body.get("sort") or "value")
    elif kind == "trend":
        result = analytics.trend(df, body["date"], metric, freq=body.get("freq") or "auto", split=body.get("split"))
    elif kind == "pareto":
        result = analytics.pareto(df, body["column"], metric, limit=int(body.get("limit") or 25))
    elif kind == "drivers":
        target = body.get("target") or {}
        if target.get("measure"):
            m = _resolve(target, measures)
            # Columns the measure is built from (incl. those behind calculated columns) can't be "causes"
            deps = _dependencies(ds, m["formula"].columns)
            result = analytics.drivers_measure(df, types, m, m["measure"], direction=body.get("direction") or "high",
                                               exclude=list(set(body.get("exclude") or []) | deps), fmt=m.get("format"))
        else:
            result = analytics.drivers(df, types, target, direction=body.get("direction") or "high",
                                       exclude=body.get("exclude") or [])
    elif kind == "anomalies":
        result = analytics.anomalies(df, types, body["date"], metric, freq=body.get("freq") or "auto",
                                     threshold=float(body.get("threshold") or 3.0), exclude=body.get("exclude") or [])
    else:
        result = analytics.rows_page(df, page=body.get("page") or 1, page_size=body.get("page_size") or 50,
                                     sort=body.get("sort"), desc=bool(body.get("desc")), search=body.get("search"))
    if isinstance(result, dict):
        result["filtered_rows"] = len(df)
        result["metric_format"] = metric.get("format") if isinstance(metric, dict) else None
    return result


def _dependencies(ds, columns):
    """All source columns behind `columns`, following calculated-column formulas."""
    calc = {c.get("name"): c.get("formula") or "" for c in ds.calc_columns or []}
    seen, todo = set(), list(columns)
    while todo:
        c = todo.pop()
        if c in seen:
            continue
        seen.add(c)
        if c in calc:
            todo += re.findall(r"\[([^\]]+)\]", calc[c])
    return seen


def _safe_resolve(m, measures):
    try:
        return _resolve(m, measures)
    except ValueError:
        return None


def _strip(d):
    return d


def _formula_check(ds, p, body):
    """Validate a formula and show a preview, before it is saved."""
    kind, text = body.get("kind"), body.get("formula") or ""
    df = p.before_rules if (kind == "rule" and p.before_rules is not None) else p.df
    # A calculated column being edited must not see itself
    editing = body.get("editing")
    if kind == "column" and editing and editing in df.columns:
        df = df.drop(columns=[editing])
    try:
        f = Formula(text, df.columns)
    except FormulaError as exc:
        return {"ok": False, "error": str(exc)}
    try:
        if kind == "measure":
            if not f.is_aggregate:
                return {"ok": False, "error": "A measure must use SUM(), AVG(), COUNT(), COUNTIF(), DISTINCT(), MIN() or MAX()."}
            total = f.eval_groups(df)
            cats = [c for c, t in p.types.items() if t == "category" and c in df.columns and 2 <= df[c].nunique() <= 30
                    and c not in f.columns]
            by = None
            if cats:
                s = f.eval_groups(df, [df[cats[0]]]).sort_values(ascending=False).head(5)
                by = {"column": cats[0], "rows": [{"x": str(k), "value": v} for k, v in s.items()]}
            return analytics.to_py({"ok": True, "total": total, "by": by, "additive": f.additive})
        values = f.eval_rows(df)
        if kind == "rule":
            hit = values.fillna(False).astype(bool)
            return analytics.to_py({"ok": True, "rows": int(hit.sum()), "of": len(df),
                                    "sample": [str(v) for v in df.loc[hit].head(3).iloc[:, :4].astype(str).values.tolist()]})
        sample = values.head(8).tolist()
        return analytics.to_py({"ok": True, "sample": sample, "missing": int(values.isna().sum()),
                                "type": infer_type(values),
                                "total": float(values.sum()) if str(values.dtype).startswith(("int", "float")) else None})
    except Exception as exc:
        return {"ok": False, "error": f"Could not calculate: {exc}"}


@api_view(["POST"])
def report(request, pk, fmt):
    """Download a report as PDF or Excel. Body: {"report": {...spec...}, "filters": [...]}."""
    if fmt not in ("pdf", "xlsx"):
        return error("Format must be pdf or xlsx", status.HTTP_404_NOT_FOUND)
    ds = get_object_or_404(Dataset, pk=pk)
    body = request.data or {}
    spec = body.get("report") or {}
    try:
        p = store.prepared(ds)
        measures = _measure_map(ds, p.df.columns)
        content = reports.build(ds, p, spec, body.get("filters") or [], measures,
                                lambda m: _resolve(m, measures) if m else {"agg": "count"},
                                deps=lambda cols: _dependencies(ds, cols))
        buf = reports.to_pdf(content) if fmt == "pdf" else reports.to_xlsx(content)
    except Exception as exc:
        traceback.print_exc()
        return error(f"Could not build the report: {exc}")
    title = (spec.get("title") or ds.name).replace("%", " pct").replace("×", "x").replace("—", "-").replace("–", "-")
    safe = re.sub(r"\s+", " ", re.sub(r"[^A-Za-z0-9 _.()-]", " ", title)).strip() or "report"
    ctype = "application/pdf" if fmt == "pdf" else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    resp = HttpResponse(buf.getvalue(), content_type=ctype)
    resp["Content-Disposition"] = f'attachment; filename="{safe[:80]}.{fmt}"'
    resp["Access-Control-Expose-Headers"] = "Content-Disposition"
    return resp
