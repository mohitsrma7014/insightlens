import traceback

from django.http import HttpResponse

from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.decorators import api_view, parser_classes
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response

from . import analytics, cleaning, smart, store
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
        "layout": ds.layout,
        "created_at": ds.created_at.isoformat(),
        "updated_at": ds.updated_at.isoformat(),
    }
    if with_profile:
        df = store.load(ds)
        data["rows"] = len(df)
        data["columns"] = df.shape[1]
        data["profile"] = analytics.profile(df, ds.column_types)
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
    try:
        store.ingest(ds, request.data.get("sheet") or None)
    except Exception as exc:  # bad / unreadable file
        traceback.print_exc()
        store.delete_files(ds)
        ds.delete()
        return error(f"Could not read this file: {exc}")
    data = serialize(ds, with_profile=True)
    try:
        raw, df = store.load_both(ds)
        q = cleaning.quality(raw, df, ds.column_types, ds.cleaning)
        data["quality"] = {"issue_count": q["issue_count"], "high": q["high"], "score": q["score"]}
    except Exception:
        traceback.print_exc()
    return Response(data, status=status.HTTP_201_CREATED)


@api_view(["GET", "PATCH", "DELETE"])
def dataset_detail(request, pk):
    ds = get_object_or_404(Dataset, pk=pk)
    if request.method == "DELETE":
        store.delete_files(ds)
        ds.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    if request.method == "PATCH":
        body = request.data
        if "name" in body:
            ds.name = str(body["name"])[:255] or ds.name
        if "layout" in body and isinstance(body["layout"], list):
            ds.layout = body["layout"]
        if "column_types" in body and isinstance(body["column_types"], dict):
            types = dict(ds.column_types)
            for col, t in body["column_types"].items():
                if col in types and t in analytics.COLUMN_TYPES:
                    types[col] = t
            ds.column_types = types
        if "cleaning" in body and isinstance(body["cleaning"], list):
            ds.cleaning = [s for s in body["cleaning"] if isinstance(s, dict) and s.get("op")]
        if body.get("sheet") and body["sheet"] != ds.sheet:
            try:
                store.ingest(ds, body["sheet"])  # new sheet -> cleaning steps reset
            except Exception as exc:
                return error(f"Could not read sheet: {exc}")
        ds.save()
        store.invalidate(ds.id)
        try:
            store.sync_counts(ds)
        except Exception as exc:
            traceback.print_exc()
            return error(f"Could not apply changes: {exc}")
    return Response(serialize(ds, with_profile=True))


ANALYSES = {"quality", "summary", "matrix", "overview", "chart", "trend", "pareto", "drivers", "anomalies", "rows", "kpis", "export"}


@api_view(["POST"])
def analyze(request, pk, kind):
    if kind not in ANALYSES:
        return error("Unknown analysis", status.HTTP_404_NOT_FOUND)
    ds = get_object_or_404(Dataset, pk=pk)
    body = request.data or {}
    try:
        if kind == "quality":  # always on the whole (cleaned) dataset, ignores filters
            raw, full = store.load_both(ds)
            return Response(cleaning.quality(raw, full, ds.column_types, ds.cleaning))
        full = store.load(ds)
        df = analytics.apply_filters(full, body.get("filters") or [])
        types = ds.column_types
        metric = body.get("metric") or {"agg": "count"}

        if kind == "export":
            resp = HttpResponse(df.to_csv(index=False), content_type="text/csv; charset=utf-8")
            resp["Content-Disposition"] = 'attachment; filename="filtered_data.csv"'
            return resp
        if kind == "kpis":
            items = body.get("items") or []
            values = []
            for m in items:
                try:
                    values.append(analytics.total_metric(df, m))
                except Exception:
                    values.append(None)
            sparks = smart.sparklines(df, ds.column_types, items) if body.get("sparklines") else None
            return Response({"values": analytics.to_py(values), "sparks": sparks, "filtered_rows": len(df)})
        if kind == "summary":
            result = smart.summary(df, ds.column_types)
            result["filtered_rows"] = len(df)
            return Response(result)
        if kind == "matrix":
            return Response(smart.matrix(df, ds.column_types, body["x"], body["y"], target=body.get("target"),
                                         metric=body.get("metric")))
        if kind == "overview":
            result = analytics.overview(df, len(full), types)
        elif kind == "chart":
            result = analytics.chart(df, types, body["x"], metric, split=body.get("split"),
                                     limit=int(body.get("limit") or 12), freq=body.get("freq") or "auto",
                                     sort=body.get("sort") or "value")
        elif kind == "trend":
            result = analytics.trend(df, body["date"], metric, freq=body.get("freq") or "auto",
                                     split=body.get("split"))
        elif kind == "pareto":
            result = analytics.pareto(df, body["column"], metric, limit=int(body.get("limit") or 25))
        elif kind == "drivers":
            result = analytics.drivers(df, types, body.get("target") or {}, direction=body.get("direction") or "high",
                                       exclude=body.get("exclude") or [])
        elif kind == "anomalies":
            result = analytics.anomalies(df, types, body["date"], metric, freq=body.get("freq") or "auto",
                                         threshold=float(body.get("threshold") or 3.0),
                                         exclude=body.get("exclude") or [])
        else:
            result = analytics.rows_page(df, page=body.get("page") or 1, page_size=body.get("page_size") or 50,
                                         sort=body.get("sort"), desc=bool(body.get("desc")),
                                         search=body.get("search"))
        if isinstance(result, dict):
            result["filtered_rows"] = len(df)
        return Response(result)
    except KeyError as exc:
        return error(f"Missing parameter: {exc}")
    except Exception as exc:
        traceback.print_exc()
        return error(exc)
