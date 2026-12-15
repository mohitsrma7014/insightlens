"""Loads datasets from disk and keeps a small in-memory cache so every
analysis call doesn't re-read the Excel file."""

from collections import OrderedDict
from pathlib import Path
from threading import Lock

import pandas as pd
from django.conf import settings

from . import analytics, cleaning

_CACHE = OrderedDict()
_LOCK = Lock()
_MAX_ITEMS = 6


def _raw_path(dataset_id):
    p = Path(settings.MEDIA_ROOT) / "cache"
    p.mkdir(parents=True, exist_ok=True)
    return p / f"dataset_{dataset_id}.pkl"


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
    raw.to_pickle(_raw_path(dataset.id))

    dataset.sheet = sheet
    dataset.sheets = sheets
    dataset.column_types = types
    dataset.row_count = len(raw)
    dataset.raw_row_count = len(raw)
    dataset.cleaning = []
    dataset.column_count = raw.shape[1]
    dataset.save()
    invalidate(dataset.id)
    return dataset


def invalidate(dataset_id):
    with _LOCK:
        for key in [k for k in _CACHE if k[0] == dataset_id]:
            _CACHE.pop(key, None)


def load_both(dataset):
    """Return (raw, typed_and_cleaned) DataFrames for a dataset (cached)."""
    key = (dataset.id, dataset.updated_at.isoformat())
    with _LOCK:
        if key in _CACHE:
            _CACHE.move_to_end(key)
            return _CACHE[key]
    path = _raw_path(dataset.id)
    if not path.exists():
        ingest(dataset, dataset.sheet or None)
        key = (dataset.id, dataset.updated_at.isoformat())
    raw = pd.read_pickle(path)
    df = analytics.apply_types(raw, dataset.column_types)
    df = cleaning.apply_steps(raw, df, dataset.column_types, dataset.cleaning)
    with _LOCK:
        for k in [k for k in _CACHE if k[0] == dataset.id]:
            _CACHE.pop(k, None)
        _CACHE[key] = (raw, df)
        while len(_CACHE) > _MAX_ITEMS:
            _CACHE.popitem(last=False)
    return raw, df


def load(dataset):
    """Return the typed, cleaned DataFrame used by every analysis."""
    return load_both(dataset)[1]


def sync_counts(dataset):
    """Store current row/column counts without touching updated_at (keeps the cache valid)."""
    raw, df = load_both(dataset)
    type(dataset).objects.filter(pk=dataset.pk).update(row_count=len(df), column_count=df.shape[1],
                                                       raw_row_count=len(raw))
    dataset.row_count, dataset.column_count, dataset.raw_row_count = len(df), df.shape[1], len(raw)


def delete_files(dataset):
    invalidate(dataset.id)
    p = _raw_path(dataset.id)
    if p.exists():
        p.unlink()
    if dataset.file:
        dataset.file.delete(save=False)
