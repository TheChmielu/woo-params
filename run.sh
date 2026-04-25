#!/bin/bash
set -e
cd "$(dirname "$0")"

if [ ! -d ".venv" ]; then
    echo "Tworzenie środowiska wirtualnego..."
    python3 -m venv .venv
fi

source .venv/bin/activate

echo "Instalacja/weryfikacja zależności..."
pip install -q -r requirements.txt

echo "Uruchamianie serwera na http://localhost:5001"
echo "Naciśnij Ctrl+C aby zatrzymać."
echo ""

python app.py
