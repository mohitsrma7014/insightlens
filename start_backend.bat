@echo off
cd /d "%~dp0backend"
if not exist venv (
  echo Creating virtual environment...
  python -m venv venv
)
call venv\Scripts\activate
echo Checking Python packages...
pip install -q -r requirements.txt
python manage.py migrate --noinput
python manage.py runserver
