# InsightLens — Excel Root-Cause Analytics Dashboard

Upload any Excel/CSV file and get an interactive dashboard that explains **what is driving your numbers**.

- **Backend:** Django + Django REST Framework + pandas
- **Frontend:** React (Vite) + Recharts + three.js (3D)

## Features

| Tab | What it does |
|---|---|
| **Data quality** | Finds missing values, invalid entries (e.g. "120 pcs" in a number column), duplicate rows, inconsistent spellings ("Line 1" / "LINE-1"), outliers, and empty or single-value columns. You can fix each issue on its own, fix all issues of one type, or "Fix all recommended". Every step can be undone, and the original file is never changed. A warning banner appears on every tab while issues remain. |
| **Metrics & rules** | Teach the dashboard your business logic. **Calculated columns** (e.g. `Total Rejection = [Casting Rej] + [Machining Rej]`), **measures** calculated correctly per group (e.g. `Rejection % = SUM([Total Rejection]) / SUM([Production Qty]) * 100`), conditions (`SUM(IF([Setup] = "Yes", 0, [Rejection]))`) and **rules** that remove rows. Production, sales and service data are detected automatically, with one-click suggested measures (Rejection %, Yield %, PPM, Margin %, Avg order value, SLA breach %…). Measures work everywhere: KPIs, charts, trends, Pareto, root cause and the 3D map. |
| **Overview** | **Smart insights** (auto-found biggest driver, risky combination, 80/20, trend and anomaly, each linking to details), a **3D problem hot-spot map** (drag to rotate, click a bar to drill in, with an exact heatmap toggle), and animated KPI cards with sparklines. Also auto-built charts. Add, edit, duplicate, reorder and resize charts and KPIs. The layout is saved per file. |
| **Root cause** | Pick the "problem" (e.g. `Status = Rejected`, or a number like `Downtime`). It ranks the factors and groups that explain it, plus two-factor combinations. |
| **Pareto 80/20** | Finds the "vital few" categories that cause most of the total. |
| **Trends** | Day/week/month/quarter/year trends with a moving average, change %, peak and low. Compare by any category. |
| **Anomalies** | Flags unusual spikes and drops against a rolling baseline, and shows which factors changed in that period. |
| **Tables** | Pivot-table builder: rows (incl. dates by day/week/month), optional columns, several values (measures), true totals for ratios, green/red colouring vs the overall, off-target flags, click a row to filter. Download each table as Excel, PDF or CSV. Quick-create suggestions. |
| **Reports** | Compose a report from sections — KPIs with targets, smart insights, any dashboard chart, saved tables, root cause, data quality and your own notes — and download it as a **PDF** (print-ready) or **Excel** workbook (summary sheet, one sheet per chart with a native editable Excel chart, one per table with colour scales; optional data sheet). Reports are saved. A **Report** button in the top bar downloads a full report in one click. |
| **Data & columns** | Column profile (type, missing %, distinct values), fixing wrongly detected types, and a searchable/sortable row table. |

Also included:
- **Saved views**: save the current filters under a name (★ Views in the filter bar) and re-apply them in one click
- **Targets** on measures (e.g. Rejection % ≤ 2): KPI cards show on/off target, charts draw a target line, tables flag cells that miss it
- Modern dark/light design with glass surfaces, animations and 3D effects (respects the OS "reduce motion" setting)
- Global filters (category / number range / date range / text) that apply to every tab
- Click any bar to drill down
- Export filtered rows as CSV
- Dark mode
- Multi-sheet Excel support
- Auto-detection of the header row, even with title rows above it

## Setup (Windows, first time)

Requires **Python 3.11+**, **Node.js 20+** and **Git**.

### 1. Backend
```cmd
cd backend
python -m venv venv
venv\Scripts\activate
pip install -r requirements.txt
python manage.py migrate
python manage.py runserver
```
Leave this window open. The API runs at http://127.0.0.1:8000/api/health/

### 2. Frontend (new terminal)
```cmd
cd frontend
npm install
npm run dev
```
Open **http://localhost:5173**

### Next time
Double-click `start_backend.bat` and `start_frontend.bat`, or run the two "runserver" and "npm run dev" commands.

## Formulas (Metrics & rules tab)
| Kind | Example | Meaning |
|---|---|---|
| Calculated column | `COALESCE([Rej A],0) + COALESCE([Rej B],0)` | Per-row value; empty cells count as 0 |
| Measure | `SUM([Total Rejection]) / SUM([Production Qty]) * 100` | True ratio per group (not an average of row %) |
| Measure with condition | `SUM(IF([Setup] = "Yes", 0, [Rejection]))` | Don't count setup rows |
| Measure | `COUNTIF([Status] = "Rejected") / COUNT() * 100` | Share of rows |
| Rule | `IN([Shift], "Trial", "Test")` | Remove these rows from every analysis |

Functions: `SUM AVG MEDIAN MIN MAX COUNT COUNTIF DISTINCT IF COALESCE ROUND ABS IN CONTAINS ISNULL YEAR MONTH DAY WEEKDAY`, operators `+ - * / = <> < > <= >= AND OR NOT`.

## Performance
- Excel is read with `python-calamine` (5–10× faster than openpyxl, automatic fallback).
- Prepared data and every analysis result are cached per data version, so tabs and repeated filters are instant.
- Tested: 200k-row Excel loads in ~4 s; 1M-row CSV in ~16 s; charts/KPIs then answer in well under 1 s.

## Try it
Upload `sample_data/sample_production_multi_rejection.xlsx` and open **Metrics & rules → Add all** to see business logic in action (3 rejection columns, setup rows).
Upload `sample_data/sample_messy_data.xlsx` to see the data quality checks and cleaning in action, or
upload `sample_data/sample_quality_data.xlsx` (clean). It is synthetic manufacturing data with planted causes:
- Supplier "Apex Metals" has a high rejection rate
- Machine M-08 on the Night shift has a very high rejection rate
- Week 27 has a spike on Line 3
- Rejections rise when furnace temperature is high

## Project structure
```
backend/
  api/analytics.py   ← all analysis logic (typing, filters, trends, pareto, drivers, anomalies)
  api/store.py       ← file ingest, data pipeline + caches
  api/formula.py     ← safe formula engine (calculated columns, measures, rules)
  api/suggest.py     ← detects production / sales / service data and suggests measures
  api/smart.py       ← smart insights, KPI sparklines, factor matrix
  api/views.py       ← REST endpoints
frontend/src/
  App.jsx            ← layout, dataset + filter state
  views/             ← one file per tab
  components/        ← charts, filter bar, sidebar, UI controls
  lib/               ← API client, palette, formatting, heuristics
```

## API (all analysis calls are POST with JSON `{filters: [...], ...}`)
- `GET/POST /api/datasets/` — list / upload (`multipart file`)
- `GET/PATCH/DELETE /api/datasets/<id>/` — details+profile / change sheet, column types, layout, cleaning steps
- `POST /api/datasets/<id>/<kind>/` where kind is `quality, overview, kpis, chart, trend, pareto, drivers, anomalies, rows, export`

## Notes
- Uploaded files are stored in `backend/media/`, which git ignores. **Never commit company data.**
- Root-cause results show *associations*, not proof. Confirm them with the process owners.
- To use a different backend URL, create `frontend/.env` with `VITE_API_URL=http://host:8000/api`.
