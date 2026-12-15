"""Loads datasets from disk and keeps a small in-memory cache so every
analysis call doesn't re-read the Excel file."""

from collections import OrderedDict
from pathlib import Path
from threading import Lock

import pandas as pd
from django.conf import settings

from . import analytics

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
    dataset.column_count = raw.shape[1]
    dataset.save()
    invalidate(dataset.id)
    return dataset


def invalidate(dataset_id):
    with _LOCK:
        for key in [k for k in _CACHE if k[0] == dataset_id]:
            _CACHE.pop(key, None)


def load(dataset):
    """Return the typed DataFrame for a dataset (cached)."""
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
    with _LOCK:
        for k in [k for k in _CACHE if k[0] == dataset.id]:
            _CACHE.pop(k, None)
        _CACHE[key] = df
        while len(_CACHE) > _MAX_ITEMS:
            _CACHE.popitem(last=False)
    return df


def delete_files(dataset):
    invalidate(dataset.id)
    p = _raw_path(dataset.id)
    if p.exists():
        p.unlink()
    if dataset.file:
        dataset.file.delete(save=False)
