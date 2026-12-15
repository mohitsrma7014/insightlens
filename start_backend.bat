@echo off
cd /d "%~dp0backend"
if not exist venv (
  echo Creating virtual environment...
  python -m venv venv
  call venv\Scripts\activate
  pip install -r requirements.txt
  python manage.py migrate
) else (
  call venv\Scripts\activate
)
python manage.py migrate --noinput >nul
python manage.py runserver
