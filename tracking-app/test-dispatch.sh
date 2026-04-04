#!/bin/bash
# Test script — positions drivers and fires dispatch
# Usage: ./test-dispatch.sh <customer_phone>

APP="https://tracking-app-jade-nine.vercel.app"
INTERNAL_API_KEY="324554f460f02c57f303356f1c564479b0889d10594a199e89eb36056b96e44c"
JOB_TOKEN="fc72fb24-4634-48d1-b912-3967c74493ca"
CUSTOMER_PHONE="${1:-+923359519916}"

# Customer location (Sacramento downtown — fixed reference)
CUSTOMER_LAT="38.5816"
CUSTOMER_LNG="-121.4944"

# Saleem ~3km north-east, Shahis ~4km north-west
SALEEM_LAT="38.6085"
SALEEM_LNG="-121.4899"
SHAHIS_LAT="38.6175"
SHAHIS_LNG="-121.4989"

echo "🔧 Setting up test dispatch..."
echo "   Customer: Umair Ashraf ($CUSTOMER_PHONE)"
echo "   Saleem:   $SALEEM_LAT, $SALEEM_LNG (~3km)"
echo "   Shahis:   $SHAHIS_LAT, $SHAHIS_LNG (~4km)"
echo ""

# ── 1. Login Saleem ────────────────────────────────────────────────────────────
echo "🔐 Logging in Saleem..."
SALEEM_RESP=$(curl -s -X POST "$APP/api/driver-login" \
  -H "Content-Type: application/json" \
  -d '{"driver_id":"+923110278856","pin":"8866"}')
SALEEM_TOKEN=$(echo "$SALEEM_RESP" | grep -o '"token":"[^"]*"' | cut -d'"' -f4)
if [ -z "$SALEEM_TOKEN" ]; then
  echo "❌ Saleem login failed: $SALEEM_RESP"; exit 1
fi
echo "✅ Saleem logged in"

# ── 2. Login Shahis ────────────────────────────────────────────────────────────
echo "🔐 Logging in Shahis..."
SHAHIS_RESP=$(curl -s -X POST "$APP/api/driver-login" \
  -H "Content-Type: application/json" \
  -d '{"driver_id":"+12097620044","pin":"786"}')
SHAHIS_TOKEN=$(echo "$SHAHIS_RESP" | grep -o '"token":"[^"]*"' | cut -d'"' -f4)
if [ -z "$SHAHIS_TOKEN" ]; then
  echo "❌ Shahis login failed: $SHAHIS_RESP"; exit 1
fi
echo "✅ Shahis logged in"

# ── 3. Set Saleem GPS (3km, available) ─────────────────────────────────────────
echo ""
echo "📍 Setting Saleem GPS (3km away)..."
SALEEM_GPS=$(curl -s -X POST "$APP/api/gps" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $SALEEM_TOKEN" \
  -d "{\"type\":\"status\",\"status\":\"available\",\"lat\":$SALEEM_LAT,\"lng\":$SALEEM_LNG}")
echo "   $SALEEM_GPS"

# ── 4. Set Shahis GPS (4km, available) ─────────────────────────────────────────
echo "📍 Setting Shahis GPS (4km away)..."
SHAHIS_GPS=$(curl -s -X POST "$APP/api/gps" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $SHAHIS_TOKEN" \
  -d "{\"type\":\"status\",\"status\":\"available\",\"lat\":$SHAHIS_LAT,\"lng\":$SHAHIS_LNG}")
echo "   $SHAHIS_GPS"

# ── 5. Wait a moment for DB writes ─────────────────────────────────────────────
sleep 1

# ── 6. Fire dispatch ──────────────────────────────────────────────────────────
echo ""
echo "🚀 Firing dispatch..."
DISPATCH_RESP=$(curl -s -X POST "$APP/api/dispatch" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $INTERNAL_API_KEY" \
  -d "{
    \"job_token\": \"$JOB_TOKEN\",
    \"call_id\": \"test-$(date +%s)\",
    \"customer_name\": \"Umair Ashraf\",
    \"customer_phone\": \"$CUSTOMER_PHONE\",
    \"issue_type\": \"Dead Fuel\",
    \"urgency\": 4,
    \"customer_lat\": $CUSTOMER_LAT,
    \"customer_lng\": $CUSTOMER_LNG,
    \"vehicle_required\": \"standard\"
  }")

echo ""
echo "📋 Dispatch result:"
echo "$DISPATCH_RESP"

# Check success
if echo "$DISPATCH_RESP" | grep -q '"ok":true'; then
  DRIVER=$(echo "$DISPATCH_RESP" | grep -o '"primary_driver":"[^"]*"' | cut -d'"' -f4)
  ETA=$(echo "$DISPATCH_RESP" | grep -o '"eta_minutes":[0-9]*' | cut -d':' -f2)
  echo ""
  echo "✅ SUCCESS! Offered to: $DRIVER | ETA: ${ETA} min"
  echo ""
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  echo "📱 Customer locate link:"
  echo "   $APP/locate?token=$JOB_TOKEN"
  echo ""
  echo "🗺  Customer tracking link:"
  echo "   $APP?token=$JOB_TOKEN"
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
else
  echo "❌ Dispatch failed — see result above"
fi
