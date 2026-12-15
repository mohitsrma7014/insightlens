# InsightLens — Excel Root-Cause Analytics Dashboard

Upload any Excel/CSV file and get an interactive dashboard that explains **what is driving your numbers**.

- **Backend:** Django + Django REST Framework + pandas
- **Frontend:** React (Vite) + Recharts + three.js (3D)

## Features

| Tab | What it does |
|---|---|
| **Data quality** | Finds missing values, invalid entries (e.g. "120 pcs" in a number column), duplicate rows, inconsistent spellings ("Line 1" / "LINE-1"), outliers, and empty or single-value columns. You can fix each issue on its own, fix all issues of one type, or "Fix all recommended". Every step can be undone, and the original file is never changed. A warning banner appears on every tab while issues remain. |
| **Overview** | **Smart insights** (auto-found biggest driver, risky combination, 80/20, trend and anomaly, each linking to details), a **3D problem hot-spot map** (drag to rotate, click a bar to drill in, with an exact heatmap toggle), and animated KPI cards with sparklines. Also auto-built charts. Add, edit, duplicate, reorder and resize charts and KPIs. The layout is saved per file. |
| **Root cause** | Pick the "problem" (e.g. `Status = Rejected`, or a number like `Downtime`). It ranks the factors and groups that explain it, plus two-factor combinations. |
| **Pareto 80/20** | Finds the "vital few" categories that cause most of the total. |
| **Trends** | Day/week/month/quarter/year trends with a moving average, change %, peak and low. Compare by any category. |
| **Anomalies** | Flags unusual spikes and drops against a rolling baseline, and shows which factors changed in that period. |
| **Data & columns** | Column profile (type, missing %, distinct values), fixing wrongly detected types, and a searchable/sortable row table. |

Also included:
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

## Try it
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
  api/store.py       ← file ingest + in-memory cache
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
