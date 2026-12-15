"""Loads datasets and keeps two caches:

1. DATA cache   — the prepared DataFrame per (dataset, data_version):
                  original file -> column types -> cleaning steps -> calculated columns -> rules
2. RESULT cache — finished analysis results per (dataset, data_version, request), so
                  re-opening a tab or repeating a filter is instant even on big files.

Anything that changes data or results bumps `data_version`, which makes old cache
entries unreachable (they age out of the LRU).
"""

import json
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path
from threading import Lock

import pandas as pd
from django.conf import settings

from . import analytics, cleaning
from .formula import Formula, FormulaError, infer_type

_DATA = OrderedDict()
_STAGE = OrderedDict()  # typed + cleaned data (before calculated columns / rules)
_RESULTS = OrderedDict()
_LOCK = Lock()
_MAX_DATA = 4
_MAX_RESULTS = 500


@dataclass
class Prepared:
    raw: pd.DataFrame
    df: pd.DataFrame
    types: dict
    errors: list = field(default_factory=list)  # problems in calculated columns / rules
    rule_counts: dict = field(default_factory=dict)  # rows removed per rule
    before_rules: pd.DataFrame = None  # data after calculated columns, before rules


def _raw_path(dataset_id):
    p = Path(settings.MEDIA_ROOT) / "cache"
    p.mkdir(parents=True, exist_ok=True)
    return p / f"dataset_{dataset_id}.pkl"


def bump(dataset):
    dataset.data_version = (dataset.data_version or 1) + 1


def ingest(dataset, sheet=None):
    """(Re)read the uploaded file, detect column types and save a fast copy."""
    path = dataset.file.path
    sheets = analytics.list_sheets(path)
    if sheet is None or sheet not in sheets:
        sheet = sheets[0]
    raw = analytics.read_table(path, sheet=None if sheet == "CSV" else sheet)
    if raw.empty:
        raise ValueError("This sheet has no data.")
    types = analytics.detect_types(raw)
    # Store numbers/dates already converted when *every* value converts cleanly.
    # (Columns with bad values stay as text so the Data quality tab can still show them.)
    for c, t in types.items():
        if t in ("numeric", "datetime") and not (pd.api.types.is_numeric_dtype(raw[c]) or
                                                  pd.api.types.is_datetime64_any_dtype(raw[c])):
            conv = analytics.convert_column(raw[c], t)
            if conv is not None and conv.notna().sum() == (~cleaning.blank_mask(raw[c])).sum():
                raw[c] = conv
    raw.to_pickle(_raw_path(dataset.id))

    dataset.sheet = sheet
    dataset.sheets = sheets
    dataset.column_types = types
    dataset.row_count = len(raw)
    dataset.raw_row_count = len(raw)
    dataset.column_count = raw.shape[1]
    dataset.cleaning = []
    bump(dataset)
    dataset.save()
    return dataset


def _apply_logic(dataset, df, types, errors, rule_counts, pre_rules=None):
    """Calculated columns (in order, each may use earlier ones), then row rules."""
    types = dict(types)
    for col in dataset.calc_columns or []:
        name, text = (col.get("name") or "").strip(), col.get("formula")
        if not name or col.get("enabled") is False:
            continue
        try:
            f = Formula(text, df.columns)
            values = f.eval_rows(df)
            df = df.assign(**{name: values})
            types[name] = col.get("type") or infer_type(values)
        except Exception as exc:  # keep going; report the problem
            errors.append({"kind": "column", "name": name, "error": str(exc)})
    if pre_rules is not None:
        pre_rules["df"] = df  # used to preview rules against all rows
    for rule in dataset.rules or []:
        if rule.get("enabled") is False:
            continue
        name = rule.get("name") or rule.get("formula")
        try:
            f = Formula(rule.get("formula"), df.columns)
            hit = f.eval_rows(df)
            hit = hit.fillna(False).astype(bool) if isinstance(hit, pd.Series) else pd.Series(bool(hit), index=df.index)
            rule_counts[name] = int(hit.sum())
            df = df[~hit]
        except Exception as exc:
            errors.append({"kind": "rule", "name": name, "error": str(exc)})
    return df, types


def prepared(dataset) -> Prepared:
    key = (dataset.id, dataset.data_version)
    with _LOCK:
        if key in _DATA:
            _DATA.move_to_end(key)
            return _DATA[key]
    path = _raw_path(dataset.id)
    if not path.exists():
        ingest(dataset, dataset.sheet or None)
        key = (dataset.id, dataset.data_version)
    skey = (dataset.id, json.dumps(dataset.column_types, sort_keys=True), json.dumps(dataset.cleaning, sort_keys=True),
            path.stat().st_mtime)
    with _LOCK:
        staged = _STAGE.get(skey)
    if staged is None:
        raw = pd.read_pickle(path)
        df = analytics.apply_types(raw, dataset.column_types)
        df = cleaning.apply_steps(raw, df, dataset.column_types, dataset.cleaning)
        with _LOCK:
            for k in [k for k in _STAGE if k[0] == dataset.id]:
                _STAGE.pop(k, None)
            _STAGE[skey] = (raw, df)
            while len(_STAGE) > _MAX_DATA:
                _STAGE.popitem(last=False)
    else:
        raw, df = staged
    errors, rule_counts = [], {}
    pre_rules = {}
    df, types = _apply_logic(dataset, df, dataset.column_types, errors, rule_counts, pre_rules)
    types = {c: t for c, t in types.items() if c in df.columns}
    p = Prepared(raw=raw, df=df, types=types, errors=errors, rule_counts=rule_counts, before_rules=pre_rules.get("df"))
    with _LOCK:
        for k in [k for k in _DATA if k[0] == dataset.id]:
            _DATA.pop(k, None)
        _DATA[key] = p
        while len(_DATA) > _MAX_DATA:
            _DATA.popitem(last=False)
    return p


# Backwards-compatible helpers
def load_both(dataset):
    p = prepared(dataset)
    return p.raw, p.df


def load(dataset):
    return prepared(dataset).df


def invalidate(dataset_id):
    with _LOCK:
        for k in [k for k in _DATA if k[0] == dataset_id]:
            _DATA.pop(k, None)
        for k in [k for k in _RESULTS if k[0] == dataset_id]:
            _RESULTS.pop(k, None)
        for k in [k for k in _STAGE if k[0] == dataset_id]:
            _STAGE.pop(k, None)


def sync_counts(dataset):
    """Store current row/column counts without changing anything else."""
    p = prepared(dataset)
    type(dataset).objects.filter(pk=dataset.pk).update(row_count=len(p.df), column_count=p.df.shape[1],
                                                       raw_row_count=len(p.raw))
    dataset.row_count, dataset.column_count, dataset.raw_row_count = len(p.df), p.df.shape[1], len(p.raw)


# ---------------------------------------------------------------- result cache
def result_key(dataset, kind, body):
    try:
        b = json.dumps(body, sort_keys=True, default=str)
    except TypeError:
        return None
    return (dataset.id, dataset.data_version, kind, b)


def get_result(key):
    if key is None:
        return None
    with _LOCK:
        if key in _RESULTS:
            _RESULTS.move_to_end(key)
            return _RESULTS[key]
    return None


def put_result(key, value):
    if key is None:
        return
    with _LOCK:
        _RESULTS[key] = value
        while len(_RESULTS) > _MAX_RESULTS:
            _RESULTS.popitem(last=False)


def delete_files(dataset):
    invalidate(dataset.id)
    p = _raw_path(dataset.id)
    if p.exists():
        p.unlink()
    if dataset.file:
        dataset.file.delete(save=False)
