#!/bin/sh
# AI OS first-boot welcome banner (booted USB/ISO image).
#
# The booted image has no graphical desktop (see BOOT.md for why a
# kiosk browser is not in the image yet), so this banner is the
# first-boot UX: it prints the dashboard URL with this PC's actual
# LAN IP, whether the AI backend is mock/local/cloud, how to add a
# free API key, the trusted-network warning, and how to shut down.
# The builder installs it as /usr/local/bin/ai-os-welcome and runs it
# on tty1 before the auto-login shell (via ai-os-console), so it is
# also re-runnable any time: just type `ai-os-welcome`.
#
# POSIX sh + busybox applets only (ip, grep, sed, sleep) plus curl,
# which the image already ships. No jq: the two JSON fields we need
# are pulled out with sed, and every failure degrades to an honest
# "not answering yet" line instead of an error dump.
#
# Test hooks (never set on a real image): AI_OS_WELCOME_IPS,
# AI_OS_WELCOME_HEALTH_JSON, AI_OS_WELCOME_STATUS_JSON override the
# live probes so tests can check the wording without a network.

PORT="${AI_OS_PORT:-3000}"
WAIT_SECONDS=0
[ "$1" = "--wait" ] && WAIT_SECONDS=10

lan_ips() {
    if [ -n "${AI_OS_WELCOME_IPS+x}" ]; then
        echo "$AI_OS_WELCOME_IPS"
        return
    fi
    # IPv4 addresses on real interfaces (scope global excludes lo).
    ip -4 -o addr show scope global 2>/dev/null \
        | sed -n 's/.*inet \([0-9][0-9.]*\)\/.*/\1/p'
}

fetch() {
    # $1 = path; prints body or nothing. Short timeout: a banner must
    # never hang the console on a half-started service.
    curl -fsS --max-time 2 "http://127.0.0.1:${PORT}$1" 2>/dev/null
}

health_json() {
    if [ -n "$AI_OS_WELCOME_HEALTH_JSON" ]; then
        echo "$AI_OS_WELCOME_HEALTH_JSON"
    else
        fetch /api/health
    fi
}

status_json() {
    if [ -n "$AI_OS_WELCOME_STATUS_JSON" ]; then
        echo "$AI_OS_WELCOME_STATUS_JSON"
    else
        fetch /api/ai/status
    fi
}

json_string() {
    # $1 = json, $2 = key -> value or empty (flat string fields only)
    echo "$1" | sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" | head -n 1
}

# On tty1 the network/service may still be coming up when the shell
# spawns. Wait briefly (bounded) for an IP + a healthy service so the
# first banner a user sees has the real URL, not "still starting".
# Re-running ai-os-welcome by hand never waits.
IPS="$(lan_ips)"
HEALTH="$(health_json)"
if [ "$WAIT_SECONDS" -gt 0 ]; then
    waited=0
    while [ "$waited" -lt "$WAIT_SECONDS" ]; do
        case "$HEALTH" in *'"healthy"'*) [ -n "$IPS" ] && break ;; esac
        [ "$waited" -eq 0 ] && echo "AI OS is starting (network + dashboard)..."
        sleep 2
        waited=$((waited + 2))
        IPS="$(lan_ips)"
        HEALTH="$(health_json)"
    done
fi
STATUS="$(status_json)"
BACKEND="$(json_string "$STATUS" backend)"
CLOUD_PROVIDER="$(json_string "$STATUS" cloudProvider)"
case "$STATUS" in
    *'"cloudConfigured":true'*|*'"cloudConfigured": true'*) CLOUD_CONFIGURED=1 ;;
    *) CLOUD_CONFIGURED=0 ;;
esac

echo ""
echo "=============================================================="
echo "  AI OS is booted. This PC is the server; the dashboard is a"
echo "  web page you open from your phone or another computer."
echo "=============================================================="
echo ""
if [ -n "$IPS" ]; then
    echo "  Open the dashboard (same WiFi/network as this PC):"
    for ip in $IPS; do
        echo "      http://${ip}:${PORT}/"
    done
else
    echo "  No network address yet. Plug in a network cable (wired"
    echo "  ethernet connects by itself), wait a minute, then run:"
    echo "      ai-os-welcome"
    echo "  to see the dashboard address. WiFi joining on real"
    echo "  hardware is not verified yet - see BOOT.md."
fi
echo "  On this console you can check it with:"
echo "      curl http://localhost:${PORT}/api/health"
echo ""
case "$HEALTH" in
    *'"healthy"'*) echo "  Dashboard service: running." ;;
    *) echo "  Dashboard service: not answering yet - give it a minute,"
       echo "  then run ai-os-welcome again. If it stays down:"
       echo "      rc-service ai-os-kernel status"
       echo "      rc-service ai-os-kernel restart" ;;
esac
if [ "$CLOUD_CONFIGURED" -eq 1 ]; then
    echo "  AI backend: cloud key saved${CLOUD_PROVIDER:+ ($CLOUD_PROVIDER)} - chat rotates"
    echo "  through your keys/models, then falls back to local."
elif [ "$BACKEND" = "ollama" ]; then
    echo "  AI backend: local (Ollama) - real answers, on this PC."
elif [ "$BACKEND" = "cloud" ]; then
    echo "  AI backend: cloud - real answers via your saved key."
else
    echo "  AI backend: Demo AI (mock) - no real model yet, and the"
    echo "  replies say so. For real answers, add a FREE key (no"
    echo "  card, no subscription): open the dashboard above, scroll"
    echo "  to the API Keys widget, get a free key from"
    echo "  https://openrouter.ai/keys or https://console.groq.com/keys"
    echo "  and paste it in. It is stored encrypted on this PC only"
    echo "  and never shown again. (Or run Ollama on a PC and point"
    echo "  OLLAMA_HOST at it.)"
fi
echo ""
echo "  WARNING - trusted networks only: this console auto-logs in"
echo "  as root and the dashboard is reachable from your whole"
echo "  network until you set things up. First boot: run passwd to"
echo "  set your own root password, add your API key promptly, and"
echo "  do not leave this booted on a network you do not trust."
echo ""
echo "  Shut down safely:  poweroff      Restart:  reboot"
echo "  (Removing the USB stick and rebooting returns you to"
echo "  Windows exactly as before - nothing was installed.)"
echo "  Show this banner again any time:  ai-os-welcome"
echo ""
