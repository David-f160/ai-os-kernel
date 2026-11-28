#!/bin/bash

echo "🤖 AI OS Kernel - Starting..."
echo "==============================="

cd "$(dirname "$0")"

echo "🔍 Checking dependencies..."
if ! command -v node &> /dev/null; then
    echo "❌ Node.js not found! Please install Node.js first."
    exit 1
fi

echo "📦 Checking npm packages..."
if [ ! -d "node_modules" ]; then
    echo "Installing dependencies..."
    npm install
fi

echo "🚀 Starting AI OS Kernel..."

# Start the API server in the background
npm start &

# Give it a moment to start
sleep 2

# Open the dashboard
if command -v open &> /dev/null; then
    open http://localhost:3001/src/ui/dashboard.html
elif command -v xdg-open &> /dev/null; then
    xdg-open http://localhost:3001/src/ui/dashboard.html
elif command -v start &> /dev/null; then
    start http://localhost:3001/src/ui/dashboard.html
fi

echo "✅ AI OS Kernel running!"
echo "📊 Dashboard: http://localhost:3001/src/ui/dashboard.html"
echo "🔌 API: http://localhost:3000/api/"

wait