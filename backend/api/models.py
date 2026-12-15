from django.db import models


class Dataset(models.Model):
    name = models.CharField(max_length=255)
    file = models.FileField(upload_to="uploads/")
    sheet = models.CharField(max_length=255, blank=True, default="")
    sheets = models.JSONField(default=list, blank=True)
    column_types = models.JSONField(default=dict, blank=True)
    row_count = models.IntegerField(default=0)  # rows after cleaning
    raw_row_count = models.IntegerField(default=0)  # rows in the original file
    # Data-cleaning steps, replayed on the original data every time it loads (undoable)
    cleaning = models.JSONField(default=list, blank=True)
    column_count = models.IntegerField(default=0)
    # Business logic: calculated columns, measures and row rules (see api/formula.py)
    calc_columns = models.JSONField(default=list, blank=True)
    measures = models.JSONField(default=list, blank=True)
    rules = models.JSONField(default=list, blank=True)
    # Bumped on every change that affects data or results (not on layout changes) — used as cache key
    data_version = models.IntegerField(default=1)
    # Saved pivot tables, report definitions and named filter views (no effect on data)
    tables = models.JSONField(default=list, blank=True)
    reports = models.JSONField(default=list, blank=True)
    saved_views = models.JSONField(default=list, blank=True)
    # Saved custom charts / dashboard layout for this dataset
    layout = models.JSONField(default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return self.name
