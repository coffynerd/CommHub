#!/usr/bin/env bash
set -e

VERSION="1.4.2"
INSTALL_DIR="$HOME/StreamDeckNeo"
CURRENT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" &> /dev/null && pwd)"

echo "=============================================================="
echo "🚀 INSTALATOR ALL-IN-ONE: Stream Deck Neo v${VERSION} (Fedora) 🚀"
echo "=============================================================="

# 1. Przygotowanie katalogów i migracja konfiguracji
echo "[1/8] Tworzenie struktury katalogów w: $INSTALL_DIR"
mkdir -p "$INSTALL_DIR/templates"
mkdir -p "$INSTALL_DIR/assets/favicons"
mkdir -p "$INSTALL_DIR/assets/app_icons"
mkdir -p "$INSTALL_DIR/assets/steam_icons"
mkdir -p "$INSTALL_DIR/assets/custom_icons"
mkdir -p "$INSTALL_DIR/assets/commhub_avatars"
mkdir -p "$HOME/bin"
mkdir -p "$HOME/.config/systemd/user"
mkdir -p "$HOME/.config/autostart"
mkdir -p "$HOME/.local/share/applications"

if [ "$CURRENT_DIR" != "$INSTALL_DIR" ] && [ -f "$CURRENT_DIR/streamdeck_config.json" ] && [ ! -f "$INSTALL_DIR/streamdeck_config.json" ]; then
    echo "      -> Kopiowanie istniejącego streamdeck_config.json..."
    cp "$CURRENT_DIR/streamdeck_config.json" "$INSTALL_DIR/streamdeck_config.json"
fi

# 2. Wykrycie systemu i instalacja pakietów systemowych
echo "[2/8] Wykrywanie systemu i sprawdzanie pakietów systemowych..."
IS_STEAMOS=0
OS_ID=""
if [ -f /etc/os-release ]; then
    OS_ID="$(grep -E '^ID=' /etc/os-release | head -n1 | cut -d= -f2- | tr -d '"')"
fi
if [ "$OS_ID" = "steamos" ] || command -v steamos-readonly >/dev/null 2>&1; then
    IS_STEAMOS=1
fi

if [ "$IS_STEAMOS" -eq 1 ]; then
    echo "      -> Wykryto SteamOS / Steam Deck (tryb read-only rootfs — pomijam sudo dnf/pacman)."
    echo "      -> Wykryte narzędzia:"
    for t in python3 wpctl pactl curl playerctl spectacle ddcutil; do
        if command -v "$t" >/dev/null 2>&1; then echo "         [OK] $t"; else echo "         [--] $t (opcjonalne)"; fi
    done
elif command -v dnf >/dev/null 2>&1; then
    echo "      -> System DNF (Fedora): instalacja pakietów..."
    sudo dnf install -y \
        python3 python3-pip python3-devel gcc \
        hidapi hidapi-devel \
        xdotool ydotool wtype wmctrl \
        pulseaudio-utils wireplumber playerctl \
        ddcutil i2c-tools \
        dejavu-sans-fonts fontconfig curl
elif command -v apt-get >/dev/null 2>&1; then
    echo "      -> System APT (Debian/Ubuntu): instalacja pakietów..."
    sudo apt-get update && sudo apt-get install -y \
        python3 python3-venv python3-pip python3-dev gcc \
        libhidapi-hidraw0 libhidapi-dev \
        xdotool wtype wmctrl \
        pulseaudio-utils wireplumber playerctl \
        ddcutil i2c-tools \
        fonts-dejavu-core fontconfig curl || true
elif command -v pacman >/dev/null 2>&1; then
    echo "      -> System Pacman (Arch): instalacja pakietów..."
    sudo pacman -Sy --noconfirm --needed \
        python python-pip gcc hidapi \
        xdotool ydotool wtype wmctrl \
        libpulse wireplumber playerctl \
        ddcutil i2c-tools \
        ttf-dejavu fontconfig curl || true
else
    echo "      -> Nieznany menedżer pakietów — kontynuuję z istniejącym python3."
fi

# 3. Uprawnienia USB, I2C, uinput i firewall LAN (port 5000 dla mobilnego Stream Decka)
echo "[3/8] Konfiguracja reguł udev (USB, I2C, uinput) i portu LAN 5000..."
if [ "$IS_STEAMOS" -eq 1 ]; then
    if sudo -n true 2>/dev/null; then
        sudo tee /etc/udev/rules.d/99-streamdeck-ddcci.rules > /dev/null <<EOF
SUBSYSTEM=="usb", ATTRS{idVendor}=="0fd9", TAG+="uaccess"
SUBSYSTEM=="hidraw", ATTRS{idVendor}=="0fd9", TAG+="uaccess"
KERNEL=="i2c-[0-9]*", GROUP="i2c", MODE="0660", TAG+="uaccess"
KERNEL=="uinput", GROUP="input", MODE="0660", TAG+="uaccess"
EOF
        sudo udevadm control --reload-rules 2>/dev/null || true
        sudo udevadm trigger 2>/dev/null || true
    else
        echo "      -> SteamOS bez sudo: Mobilny Stream Deck (telefon/tablet) działa od razu bez root."
        echo "      -> Jeśli podepniesz fizyczny Stream Deck Neo przez dock USB, opcjonalnie dodaj regułę udev:"
        echo "         sudo sh -c 'echo \"SUBSYSTEM==\\\"hidraw\\\", ATTRS{idVendor}==\\\"0fd9\\\", TAG+=\\\"uaccess\\\"\" > /etc/udev/rules.d/99-streamdeck-ddcci.rules && udevadm control --reload-rules && udevadm trigger'"
    fi
else
    sudo modprobe i2c-dev || true
    sudo modprobe uinput || true
    echo "i2c-dev" | sudo tee /etc/modules-load.d/i2c-dev.conf > /dev/null
    echo "uinput" | sudo tee /etc/modules-load.d/uinput.conf > /dev/null

    sudo groupadd -f i2c
    sudo groupadd -f input
    sudo usermod -aG i2c,input "$USER"

    sudo tee /etc/udev/rules.d/99-streamdeck-ddcci.rules > /dev/null <<EOF
SUBSYSTEM=="usb", ATTRS{idVendor}=="0fd9", TAG+="uaccess"
SUBSYSTEM=="hidraw", ATTRS{idVendor}=="0fd9", TAG+="uaccess"
KERNEL=="i2c-[0-9]*", GROUP="i2c", MODE="0660", TAG+="uaccess"
KERNEL=="uinput", GROUP="input", MODE="0660", TAG+="uaccess"
EOF

    sudo udevadm control --reload-rules
    sudo udevadm trigger
    sudo chmod 666 /dev/i2c-* 2>/dev/null || true
    sudo chmod 666 /dev/uinput 2>/dev/null || true
    sudo rm -f /tmp/ddcutil_streamdeck*.lock 2>/dev/null || true

    if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
        echo "      -> Otwieram port TCP 5000 w firewalld (Mobilny Stream Deck w sieci LAN)..."
        sudo firewall-cmd --add-port=5000/tcp --permanent >/dev/null 2>&1 || true
        sudo firewall-cmd --reload >/dev/null 2>&1 || true
    fi
fi

# 4. Skrypt DDC/CI z autodetekcją magistral I2C
echo "[4/8] Generowanie skryptu ~/bin/monitor-brightness.sh..."
cat << 'EOF' > "$HOME/bin/monitor-brightness.sh"
#!/usr/bin/env bash
# Stream Deck Neo DDC/CI Controller v1.4.2
export PATH="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

TARGET="$1"
ACTION="$2"
VAL1="${3:-10}"
VAL2="${4:-85}"

LOCKFILE="/tmp/ddcutil_streamdeck_${UID}.lock"
exec 9>"$LOCKFILE"
flock -w 2.0 9 || exit 0

DETECTED_BUSES=($(ddcutil --syslog=NEVER detect --brief 2>/dev/null | grep -oE '/dev/i2c-[0-9]+' | sed 's/\/dev\/i2c-//'))
if [ "${#DETECTED_BUSES[@]}" -eq 0 ]; then
    DETECTED_BUSES=(8 9)
fi

case "$TARGET" in
    all) BUSES=("${DETECTED_BUSES[@]}") ;;
    [0-9]*)
        IDX=$((TARGET - 1))
        if [ "$IDX" -ge 0 ] && [ "$IDX" -lt "${#DETECTED_BUSES[@]}" ]; then
            BUSES=("${DETECTED_BUSES[$IDX]}")
        else
            echo "Błąd: brak monitora nr $TARGET" >&2; exit 1
        fi
        ;;
    *) echo "Błąd: nieznany cel '$TARGET'" >&2; exit 1 ;;
esac

for BUS in "${BUSES[@]}"; do
    case "$ACTION" in
        set)     ddcutil --syslog=NEVER --bus "$BUS" --noverify setvcp 10 "$VAL1" & ;;
        up)      ddcutil --syslog=NEVER --bus "$BUS" --noverify setvcp 10 + "$VAL1" & ;;
        down)    ddcutil --syslog=NEVER --bus "$BUS" --noverify setvcp 10 - "$VAL1" & ;;
        standby) ddcutil --syslog=NEVER --bus "$BUS" --noverify setvcp d6 0x04 & ;;
        input)   ddcutil --syslog=NEVER --bus "$BUS" --noverify setvcp 60 "$VAL1" & ;;
        toggle)
            CURR=$(ddcutil --syslog=NEVER --bus "$BUS" getvcp 10 --brief 2>/dev/null | awk '{print $4}')
            if [ -n "$CURR" ] && [ "$CURR" -gt "$VAL1" ]; then
                ddcutil --syslog=NEVER --bus "$BUS" --noverify setvcp 10 "$VAL1" &
            else
                ddcutil --syslog=NEVER --bus "$BUS" --noverify setvcp 10 "$VAL2" &
            fi
            ;;
        get) ddcutil --syslog=NEVER --bus "$BUS" getvcp 10 --brief 2>/dev/null | awk '{print $4}' ;;
        *)   echo "Błąd: nieznana akcja '$ACTION'" >&2; exit 1 ;;
    esac
done
wait
EOF
chmod +x "$HOME/bin/monitor-brightness.sh"

# 5. Generowanie app.py (v1.4.2)
echo "[5/8] Budowanie pliku aplikacji $INSTALL_DIR/app.py (v${VERSION})..."
cat << 'EOF' > "$INSTALL_DIR/app.py"
import os
import sys
import re
import json
import time
import io
import math
import signal
import logging
import subprocess
import threading
import hashlib
import hmac
import secrets
import socket
import shutil
from collections import OrderedDict
from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from datetime import datetime
import urllib.request
from urllib.parse import urlparse
import psutil

APP_VERSION = "1.4.2"
CURRENT_SCRIPT_PATH = os.path.abspath(__file__)

def kill_other_instances():
    my_pid = os.getpid()
    for proc in psutil.process_iter(['pid', 'cmdline']):
        try:
            pid = proc.info['pid']
            cmdline = proc.info.get('cmdline') or []
            if pid != my_pid and any(os.path.abspath(arg) == CURRENT_SCRIPT_PATH for arg in cmdline if arg.endswith('.py')):
                os.kill(pid, signal.SIGTERM)
        except Exception:
            pass
    time.sleep(0.3)

if "INVOCATION_ID" not in os.environ:
    kill_other_instances()

from flask import Flask, request, jsonify, render_template, send_file, Response, make_response, redirect
from PIL import Image, ImageDraw, ImageFont, ImageOps

try:
    from StreamDeck.DeviceManager import DeviceManager
    from StreamDeck.ImageHelpers import PILHelper
    try:
        from StreamDeck.Transport.Transport import TransportError
    except ImportError:
        TransportError = OSError
    HAS_STREAMDECK_HW = True
except Exception:
    DeviceManager = None
    PILHelper = None
    TransportError = OSError
    HAS_STREAMDECK_HW = False

try:
    import qrcode
    HAS_QRCODE = True
except Exception:
    HAS_QRCODE = False

try:
    import pynvml
    HAS_PYNVML = True
except ImportError:
    HAS_PYNVML = False

try:
    import obsws_python as obsws
    HAS_OBSWS = True
except ImportError:
    HAS_OBSWS = False

app = Flask(__name__)
logging.getLogger('werkzeug').setLevel(logging.WARNING)
deck = None
deck_lock = threading.Lock()
ddc_lock = threading.Lock()
cache_lock = threading.Lock()
obs_lock = threading.RLock()
commhub_lock = threading.RLock()
config_lock = threading.RLock()
media_lock = threading.Lock()
media_in_flight = set()
media_failed_until = {}
media_executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix="media")
preview_png_cache = OrderedDict()

deck_wake_event = threading.Event()
deck_cmd_lock = threading.Lock()
deck_pending_force = False
deck_pending_brightness = None
deck_pending_flash_key = None

BASE_DIR = os.path.dirname(CURRENT_SCRIPT_PATH)
CONFIG_FILE = os.path.join(BASE_DIR, "streamdeck_config.json")
ASSETS_DIR = os.path.join(BASE_DIR, "assets")
FAVICON_DIR = os.path.join(ASSETS_DIR, "favicons")
APP_ICON_DIR = os.path.join(ASSETS_DIR, "app_icons")
STEAM_DIR = os.path.join(ASSETS_DIR, "steam_icons")
CUSTOM_ICON_DIR = os.path.join(ASSETS_DIR, "custom_icons")
COMMHUB_AVATAR_DIR = os.path.join(ASSETS_DIR, "commhub_avatars")
FONT_PATH = os.path.join(ASSETS_DIR, "Roboto-Regular.ttf")

DCONF_EXT_PATH = "/org/gnome/shell/extensions/display-brightness-ddcutil/"

total_pages = 3
current_page = 0
current_theme = "white"
custom_accent = ""
current_icon_pack = "classic"
infobar_mode = "clock_page"
infobar_text = ""
infobar_notify_enabled = True
infobar_notify_duration = 12
main_font_size = 32
sub_font_size = 14
deck_brightness = 50
last_cpu_percent = 0
last_ram_percent = 0

obs_config = {"host": "127.0.0.1", "port": 4455, "password": ""}
obs_client = None
obs_state = {
    "connected": False,
    "error": "",
    "recording": False,
    "streaming": False,
    "scene": "",
    "scenes": [],
    "inputs": [],
    "mutes": {},
    "replay_flash_until": 0.0
}

discord_state = {"muted": False, "deafened": False}
audio_state = {"mic_muted": False, "sink_type": "speaker", "sink_name": "Audio"}

commhub_config = {"host": "127.0.0.1", "port": 17321}
commhub_state = {
    "connected": False,
    "error": "",
    "dnd": False,
    "window_visible": False,
    "active_service": "messenger",
    "total_unread": 0,
    "services": [],
    "notifications": [],
    "chats": [],
    "discord": {},
    "incoming_call": None,
    "last_update": 0.0
}
commhub_seen_seeded = False
commhub_seen_notif_ids = set()
commhub_prev_chat_unreads = {}
commhub_infobar_alert = {
    "service": "",
    "chatName": "",
    "body": "",
    "until": 0.0,
    "sticky": False,
    "ts": 0.0
}

button_configs = {}
folders = {}
active_folder = None
folder_pages = {}
_UNSET = object()
render_ctx = threading.local()

mobile_config = {
    "enabled": True,
    "port": 5000,
    "public_host": "",
    "password_hash": "",
    "password_display": "",
    "tokens": []
}
mobile_profiles = {}
mobile_clock_states = {}
mobile_gpu_states = {}
mobile_mon_states = {}
mobile_preview_cache = OrderedDict()

FOLDER_ICON_PRESETS = {
    "folder":    "📁 Domyślny folder",
    "discord":   "🎮 Logo Discord",
    "messenger": "📘 Logo Messenger",
    "whatsapp":  "📗 Logo WhatsApp",
    "teams":     "🟣 Logo MS Teams",
    "telegram":  "✈️ Logo Telegram",
    "instagram": "📸 Logo Instagram",
    "obs":       "🎥 Logo OBS / Stream",
    "audio":     "🎧 Logo Audio / Media",
    "games":     "🕹️ Logo Gry"
}
recording_processes = {}
clock_states = {}
gpu_states = {}
mon_states = {}
key_state_cache = {}
infobar_last_sig = None
infobar_supported = True

THEMES = {
    "white":      {"label": "Biały (Klasyczny)",                  "fg": "#ffffff", "bg": "#090b12", "card": "#1b2030", "muted": "#58627a", "alert": "#ff4d5a", "accent2": "#38bdf8", "rgb": (210, 225, 255)},
    "catppuccin": {"label": "Catppuccin Mocha (Lawendowy)",       "fg": "#c4b5fd", "bg": "#18142b", "card": "#2b2447", "muted": "#6d5d9e", "alert": "#ff6b9c", "accent2": "#f472b6", "rgb": (196, 181, 253)},
    "cyberpunk":  {"label": "Cyberpunk 2077 (Żółto-Czerwony)",    "fg": "#fcee09", "bg": "#110408", "card": "#240810", "muted": "#99152c", "alert": "#ff003c", "accent2": "#ff1e3c", "rgb": (252, 238, 9)},
    "synthwave":  {"label": "Synthwave '84 (Neon Cyjan/Róż)",     "fg": "#00f6ff", "bg": "#1f093d", "card": "#341063", "muted": "#a8249c", "alert": "#ff2a85", "accent2": "#ff2a85", "rgb": (0, 246, 255)},
    "discord":    {"label": "Discord Blurple (Niebiesko-Fiol.)",  "fg": "#8c9eff", "bg": "#161936", "card": "#282e66", "muted": "#5865f2", "alert": "#ff4757", "accent2": "#57f287", "rgb": (88, 101, 242)},
    "teams":      {"label": "MS Teams (Indygo / Fiolet)",         "fg": "#a8adff", "bg": "#1a173d", "card": "#2e2968", "muted": "#6264a7", "alert": "#ff4f5e", "accent2": "#38bdf8", "rgb": (123, 131, 235)},
    "matrix":     {"label": "Matrix (Neonowy Zielony)",           "fg": "#00ff4c", "bg": "#031606", "card": "#0a2e10", "muted": "#198033", "alert": "#ff003c", "accent2": "#69ff94", "rgb": (0, 255, 76)},
    "emerald":    {"label": "Szmaragd / WhatsApp (Zieleń)",       "fg": "#2eff84", "bg": "#062417", "card": "#0e422b", "muted": "#1e8255", "alert": "#ff5c5c", "accent2": "#00e5ff", "rgb": (46, 255, 132)},
    "nord":       {"label": "Nord (Arktyczny Niebieski)",         "fg": "#7dd3fc", "bg": "#1c2838", "card": "#2b3d54", "muted": "#54769c", "alert": "#f87171", "accent2": "#a5f3fc", "rgb": (125, 211, 252)},
    "tokyo":      {"label": "Tokyo Night (Głęboki Granat)",       "fg": "#60a5fa", "bg": "#111936", "card": "#1e2c5c", "muted": "#4361b8", "alert": "#ff5c8a", "accent2": "#c084fc", "rgb": (96, 165, 250)},
    "dracula":    {"label": "Dracula (Różowo-Fioletowy)",         "fg": "#ff66cc", "bg": "#211630", "card": "#36234f", "muted": "#8a4fa8", "alert": "#ff4d5a", "accent2": "#bd93f9", "rgb": (255, 102, 204)},
    "crimson":    {"label": "Karmazyn / Gaming Red (Czerwień)",   "fg": "#ff335c", "bg": "#26070d", "card": "#450f1a", "muted": "#9e243d", "alert": "#ffb703", "accent2": "#ffb703", "rgb": (255, 51, 92)},
    "gruvbox":    {"label": "Gruvbox Warm (Bursztynowy Retro)",   "fg": "#ffcc33", "bg": "#261b12", "card": "#402d1d", "muted": "#996828", "alert": "#ff4d36", "accent2": "#fe8019", "rgb": (255, 204, 51)},
    "ubuntu":     {"label": "Ubuntu (Pomarańczowo-Śliwkowy)",     "fg": "#ff6b2b", "bg": "#330a26", "card": "#541340", "muted": "#9e3078", "alert": "#ff3344", "accent2": "#ffb84d", "rgb": (255, 107, 43)},
    "oled":       {"label": "Czysty OLED (Czerń + Cyjan)",        "fg": "#00e5ff", "bg": "#000000", "card": "#0d1624", "muted": "#1d6080", "alert": "#ff3b5c", "accent2": "#38bdf8", "rgb": (0, 229, 255)},
    "sunset":     {"label": "Zachód Słońca (Koral / Złoto)",      "fg": "#ff7b54", "bg": "#290c1f", "card": "#4a1736", "muted": "#b83b6e", "alert": "#ff2e63", "accent2": "#ffd166", "rgb": (255, 123, 84)},
    "electric":   {"label": "Elektryczny Kobalt (Błękit / Neon)", "fg": "#00d4ff", "bg": "#071836", "card": "#0f2e63", "muted": "#1e6ec7", "alert": "#ff477e", "accent2": "#a855f7", "rgb": (0, 212, 255)},
    "toxic":      {"label": "Toksyczna Limonka (Limonka / Fiolet)","fg": "#b8ff00","bg": "#111f06", "card": "#213b0c", "muted": "#679c16", "alert": "#ff2a85", "accent2": "#e879f9", "rgb": (184, 255, 0)}
}

ICON_PACKS = {
    "classic": "Klasyczny (Wektor / Linie)",
    "filled":  "Nowoczesny (Karty + Paski + Pełne)",
    "gauges":  "Kokpit HUD (Pierścienie / Zegary)",
    "pixel":   "Retro 8-bit (Pixel Art)",
    "minimal": "Studio / Minimal (Konsoleta LED)",
    "neon":    "Neon Glow (Świecące Ramki)",
    "glass":   "Glassmorphism (Gradient + Połysk)",
    "cyber":   "Cyber HUD (Ścięte Kafelki)",
    "badge":   "Medaliony (Okrągłe Emblematy)",
    "bold":    "Bold Pop (Grube Kontury + Pasek)",
    "cyberpunk": "Cyberpunk 2077 (Night City / Glitch HUD)"
}

INFOBAR_MODES = {
    "clock_page":  "🕒 Zegar + Data + Kropki stron",
    "clock_comms": "💬 Zegar + Komunikatory (MSG / WA / TEAMS / DC)",
    "clock_stats": "⚡ Zegar + CPU / GPU",
    "stats":       "📊 Telemetria (CPU / RAM / GPU)",
    "obs_discord": "🎥 Status OBS / Discord + Zegar",
    "custom":      "📝 Własny tekst + Zegar",
    "off":         "⬛ Wyłączony (Czarny)"
}

for d in [ASSETS_DIR, FAVICON_DIR, APP_ICON_DIR, STEAM_DIR, CUSTOM_ICON_DIR, COMMHUB_AVATAR_DIR]:
    if not os.path.exists(d):
        os.makedirs(d)

def invalidate_cache(key=None):
    global infobar_last_sig
    with cache_lock:
        if key is None:
            key_state_cache.clear()
            infobar_last_sig = None
            preview_png_cache.clear()
        else:
            key_state_cache.pop(key, None)
            for p_k in [ck for ck in preview_png_cache if ck[0] == "key"]:
                preview_png_cache.pop(p_k, None)

def request_deck_refresh(force=False, brightness=None, flash_key=None):
    global deck_pending_force, deck_pending_brightness, deck_pending_flash_key
    if force:
        invalidate_cache()
    with deck_cmd_lock:
        if force:
            deck_pending_force = True
        if brightness is not None:
            deck_pending_brightness = max(5, min(100, int(brightness)))
        if flash_key is not None:
            deck_pending_flash_key = int(flash_key)
    deck_wake_event.set()

# =========================================================================
# CACHE CZCIONEK (ZERO-NETWORK / FAST LOOKUP)
# =========================================================================
def _is_valid_font_file(path):
    if not path or not os.path.isfile(path) or os.path.getsize(path) <= 1024:
        return False
    try:
        ImageFont.truetype(path, 16)
        return True
    except Exception:
        return False

def _resolve_font_path():
    if FONT_PATH and os.path.isfile(FONT_PATH) and not _is_valid_font_file(FONT_PATH):
        try:
            os.remove(FONT_PATH)
        except Exception:
            pass
    if _is_valid_font_file(FONT_PATH):
        return FONT_PATH
    try:
        out = subprocess.check_output(['fc-match', '-f', '%{file}', 'sans-serif'], text=True, stderr=subprocess.DEVNULL, timeout=1.5).strip()
        if _is_valid_font_file(out):
            return out
    except Exception:
        pass
    candidates = [
        "/usr/share/fonts/google-noto-vf/NotoSans[wght].ttf",
        "/usr/share/fonts/google-noto/NotoSans-Regular.ttf",
        "/usr/share/fonts/noto/NotoSans-Regular.ttf",
        "/usr/share/fonts/TTF/NotoSans-Regular.ttf",
        "/usr/share/fonts/adwaita-sans-fonts/AdwaitaSans-Regular.ttf",
        "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans.ttf",
        "/usr/share/fonts/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/TTF/DejaVuSans.ttf",
        "/usr/share/fonts/liberation-sans/LiberationSans-Regular.ttf",
    ]
    for p in candidates:
        if _is_valid_font_file(p):
            return p
    return ""

RESOLVED_FONT_PATH = _resolve_font_path()

@lru_cache(maxsize=32)
def get_font(size):
    size = max(8, min(72, int(size)))
    if RESOLVED_FONT_PATH and os.path.isfile(RESOLVED_FONT_PATH):
        try:
            return ImageFont.truetype(RESOLVED_FONT_PATH, size)
        except Exception:
            pass
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()

# =========================================================================
# INTEGRACJA OBS STUDIO (WEBSOCKET V5)
# =========================================================================
def make_empty_page():
    return {k: {"command": "", "image_path": "", "label": ""} for k in range(8)}

def make_new_folder_pages():
    pages = {0: make_empty_page()}
    pages[0][0] = {"command": "FOLDER:BACK", "image_path": "", "label": ""}
    return pages

def slugify_folder_id(name):
    raw = (name or "").strip().lower()
    tr_map = str.maketrans("ąćęłńóśźż ", "acelnoszz_")
    raw = raw.translate(tr_map)
    slug = "".join(c for c in raw if c.isalnum() or c in "_-")[:24].strip("_-")
    if not slug or slug == "back":
        slug = "folder"
    candidate = slug
    idx = 2
    while candidate in folders or candidate == "back":
        candidate = f"{slug[:20]}_{idx}"
        idx += 1
    return candidate

def count_folder_back_buttons(folder_id, exclude_page=None, exclude_key=None):
    f_obj = folders.get(folder_id)
    if not f_obj:
        return 0
    cnt = 0
    for p_idx, p_dict in f_obj.get("pages", {}).items():
        if exclude_page is not None and exclude_key is None and int(p_idx) == int(exclude_page):
            continue
        for k_idx, k_cfg in p_dict.items():
            if exclude_page is not None and exclude_key is not None and int(p_idx) == int(exclude_page) and int(k_idx) == int(exclude_key):
                continue
            if str(k_cfg.get("command", "")).strip() == "FOLDER:BACK":
                cnt += 1
    return cnt

def ensure_folder_has_back_button(folder_id):
    f_obj = folders.get(folder_id)
    if not f_obj:
        return
    raw_pages = f_obj.get("pages") or {}
    norm_pages = {}
    for p_key, keys_dict in raw_pages.items():
        if str(p_key).isdigit() and isinstance(keys_dict, dict):
            pi = int(p_key)
            norm_pages[pi] = {}
            for k_idx in range(8):
                raw_k = keys_dict.get(k_idx) if k_idx in keys_dict else keys_dict.get(str(k_idx), {})
                if not isinstance(raw_k, dict):
                    raw_k = {}
                norm_pages[pi][k_idx] = {
                    "command": str(raw_k.get("command", "")),
                    "image_path": str(raw_k.get("image_path", "")),
                    "label": str(raw_k.get("label", ""))
                }
    if not norm_pages:
        norm_pages = {0: make_empty_page()}
    else:
        reindexed = {}
        for new_i, old_i in enumerate(sorted(norm_pages.keys())):
            reindexed[new_i] = norm_pages[old_i]
        norm_pages = reindexed
    f_obj["pages"] = norm_pages
    if count_folder_back_buttons(folder_id) == 0:
        placed = False
        for k_idx in range(8):
            if not norm_pages[0][k_idx].get("command"):
                norm_pages[0][k_idx] = {"command": "FOLDER:BACK", "image_path": "", "label": ""}
                placed = True
                break
        if not placed:
            norm_pages[0][0] = {"command": "FOLDER:BACK", "image_path": "", "label": ""}

def get_scope_pages(folder_id=_UNSET):
    fid = active_folder if folder_id is _UNSET else folder_id
    if fid and fid in folders:
        return folders[fid]["pages"]
    return button_configs

@contextmanager
def render_context(theme=None, custom_accent=None, icon_pack=None, folder=_UNSET, page=None, total_pages=None, infobar_mode=None, infobar_text=None):
    prev = getattr(render_ctx, "override", None)
    ov = dict(prev) if prev else {}
    if theme is not None: ov["theme"] = theme
    if custom_accent is not None: ov["custom_accent"] = custom_accent
    if icon_pack is not None: ov["icon_pack"] = icon_pack
    if folder is not _UNSET: ov["folder"] = folder
    if page is not None: ov["page"] = page
    if total_pages is not None: ov["total_pages"] = total_pages
    if infobar_mode is not None: ov["infobar_mode"] = infobar_mode
    if infobar_text is not None: ov["infobar_text"] = infobar_text
    render_ctx.override = ov
    try:
        yield
    finally:
        render_ctx.override = prev

def _ctx_folder():
    ov = getattr(render_ctx, "override", None)
    if ov and "folder" in ov:
        return ov["folder"]
    return active_folder

def get_active_pages():
    return get_scope_pages(_ctx_folder())

def get_active_page_idx():
    ov = getattr(render_ctx, "override", None)
    if ov and "page" in ov:
        return int(ov["page"])
    fid = _ctx_folder()
    if fid and fid in folders:
        pages = folders[fid]["pages"]
        p = int(folder_pages.get(fid, 0))
        if p not in pages:
            p = 0
            folder_pages[fid] = 0
        return p
    return current_page

def set_active_page_idx(p):
    global current_page
    pages = get_active_pages()
    t = max(1, len(pages))
    clamped = int(p) % t
    if active_folder and active_folder in folders:
        folder_pages[active_folder] = clamped
    else:
        current_page = clamped
    return clamped

def get_active_total_pages():
    ov = getattr(render_ctx, "override", None)
    if ov and "total_pages" in ov:
        return max(1, int(ov["total_pages"]))
    return max(1, len(get_active_pages()))

def sanitize_hex_color(val):
    s = str(val or "").strip().lower()
    if re.fullmatch(r"#[0-9a-f]{6}", s):
        return s
    return ""

def hex_to_rgb(hex_col, fallback=(200, 210, 255)):
    raw = str(hex_col or "").strip().lower()
    if raw == "white":
        return (255, 255, 255)
    if raw == "black":
        return (0, 0, 0)
    s = sanitize_hex_color(raw)
    if not s:
        return fallback
    return (int(s[1:3], 16), int(s[3:5], 16), int(s[5:7], 16))

def blend_hex(c1, c2, t):
    r1, g1, b1 = hex_to_rgb(c1, (0, 0, 0))
    r2, g2, b2 = hex_to_rgb(c2, (255, 255, 255))
    tt = max(0.0, min(1.0, float(t)))
    r = int(round(r1 + (r2 - r1) * tt))
    g = int(round(g1 + (g2 - g1) * tt))
    b = int(round(b1 + (b2 - b1) * tt))
    return f"#{r:02x}{g:02x}{b:02x}"

def get_effective_theme(folder_id=_UNSET):
    ov = getattr(render_ctx, "override", None)
    if folder_id is _UNSET and ov and ov.get("theme") in THEMES:
        return ov["theme"]
    fid = _ctx_folder() if folder_id is _UNSET else folder_id
    if fid and fid in folders:
        ft = folders[fid].get("theme", "")
        if ft in THEMES:
            return ft
    return current_theme if current_theme in THEMES else "white"

def get_effective_custom_accent(folder_id=_UNSET):
    ov = getattr(render_ctx, "override", None)
    if folder_id is _UNSET and ov and "custom_accent" in ov and ov["custom_accent"] is not None:
        return sanitize_hex_color(ov["custom_accent"])
    fid = _ctx_folder() if folder_id is _UNSET else folder_id
    if fid and fid in folders:
        fa = sanitize_hex_color(folders[fid].get("custom_accent", ""))
        if fa:
            return fa
    return sanitize_hex_color(custom_accent)

def get_effective_theme_dict(folder_id=_UNSET):
    base = dict(THEMES.get(get_effective_theme(folder_id), THEMES["white"]))
    base.setdefault("accent2", base["fg"])
    acc = get_effective_custom_accent(folder_id)
    if acc:
        base["fg"] = acc
        base["rgb"] = hex_to_rgb(acc, base.get("rgb", (200, 210, 255)))
        base["card"] = blend_hex(base["bg"], acc, 0.22)
        base["muted"] = blend_hex(base["bg"], acc, 0.55)
        base["accent2"] = blend_hex(acc, "#ffffff", 0.25)
    return base

def get_effective_icon_pack(folder_id=_UNSET):
    ov = getattr(render_ctx, "override", None)
    if folder_id is _UNSET and ov and ov.get("icon_pack") in ICON_PACKS:
        return ov["icon_pack"]
    fid = _ctx_folder() if folder_id is _UNSET else folder_id
    if fid and fid in folders:
        fp = folders[fid].get("icon_pack", "")
        if fp in ICON_PACKS:
            return fp
    return current_icon_pack

def get_effective_infobar_mode(folder_id=_UNSET):
    ov = getattr(render_ctx, "override", None)
    if folder_id is _UNSET and ov and ov.get("infobar_mode") in INFOBAR_MODES:
        return ov["infobar_mode"]
    fid = _ctx_folder() if folder_id is _UNSET else folder_id
    if fid and fid in folders:
        fm = folders[fid].get("infobar_mode", "")
        if fm in INFOBAR_MODES:
            return fm
    return infobar_mode

def get_effective_infobar_text(folder_id=_UNSET):
    ov = getattr(render_ctx, "override", None)
    if folder_id is _UNSET and ov and "infobar_text" in ov and ov["infobar_text"] is not None:
        txt_ov = str(ov["infobar_text"]).strip()
        if txt_ov:
            return txt_ov
        if ov.get("infobar_mode") == "custom":
            return ""
    fid = _ctx_folder() if folder_id is _UNSET else folder_id
    if fid and fid in folders:
        f_obj = folders[fid]
        ft = str(f_obj.get("infobar_text", "") or "").strip()
        if ft:
            return ft
        if f_obj.get("infobar_mode") == "custom":
            return f"📁 {f_obj.get('name', fid)}"
    return infobar_text

def iter_all_button_configs():
    for p_cfg in button_configs.values():
        for k_cfg in p_cfg.values():
            yield k_cfg
    for f_obj in folders.values():
        for p_cfg in f_obj.get("pages", {}).values():
            for k_cfg in p_cfg.values():
                yield k_cfg

def get_locked_back_keys(folder_id, page_idx):
    if not folder_id or folder_id not in folders:
        return set()
    if count_folder_back_buttons(folder_id) != 1:
        return set()
    pages = folders[folder_id].get("pages", {})
    p_dict = pages.get(page_idx, {})
    return {k for k, cfg in p_dict.items() if str(cfg.get("command", "")).strip() == "FOLDER:BACK"}

def has_any_obs_buttons():
    for k_cfg in iter_all_button_configs():
        if k_cfg.get("command", "").startswith("OBS:"):
            return True
    if get_effective_infobar_mode() == "obs_discord":
        return True
    return any(f.get("infobar_mode") == "obs_discord" for f in folders.values())

def get_configured_obs_mute_sources():
    sources = set()
    for k_cfg in iter_all_button_configs():
        cmd = k_cfg.get("command", "")
        if cmd.startswith("OBS:MUTE:") and len(cmd) > 9:
            sources.add(cmd[9:].strip())
    return sources

def obs_disconnect(err_msg=""):
    global obs_client
    if obs_client is not None:
        try: obs_client.disconnect()
        except Exception: pass
        obs_client = None
    obs_state["connected"] = False
    if err_msg:
        obs_state["error"] = err_msg

def obs_fetch_metadata(cl):
    try:
        sl = cl.get_scene_list()
        raw_scenes = getattr(sl, "scenes", []) or []
        obs_state["scenes"] = [s.get("sceneName", "") for s in raw_scenes if isinstance(s, dict) and s.get("sceneName")]
    except Exception:
        pass
    try:
        il = cl.get_input_list()
        raw_inputs = getattr(il, "inputs", []) or []
        obs_state["inputs"] = [i.get("inputName", "") for i in raw_inputs if isinstance(i, dict) and i.get("inputName")]
    except Exception:
        pass

def obs_ensure_connected():
    global obs_client
    if not HAS_OBSWS:
        obs_state["error"] = "Brak biblioteki obsws-python."
        return None
    if obs_client is not None:
        return obs_client

    host = obs_config.get("host", "127.0.0.1").strip() or "127.0.0.1"
    port = int(obs_config.get("port", 4455))
    pwd = obs_config.get("password", "")

    try:
        cl = obsws.ReqClient(host=host, port=port, password=pwd, timeout=3)
        obs_client = cl
        obs_state["connected"] = True
        obs_state["error"] = ""
        obs_fetch_metadata(cl)
        print(f"[OBS] ✅ Połączono z OBS WebSocket ({host}:{port}).")
        return obs_client
    except Exception as e:
        obs_state["connected"] = False
        msg = str(e)
        low = msg.lower()
        is_lan = host not in ("127.0.0.1", "localhost", "::1")
        if "refused" in low or "errno 111" in low:
            extra = " Jeśli OBS działa na tym samym komputerze, zmień Host na 127.0.0.1." if is_lan else ""
            obs_state["error"] = f"Odmowa połączenia na {host}:{port} — sprawdź czy OBS jest włączony i aktywowano Serwer WebSocket.{extra}"
        elif "timed out" in low or "timeout" in low or "no route" in low or "unreachable" in low:
            extra = " Zapora Fedory (firewalld) blokuje port 4455 na adresie LAN — zmień Host na 127.0.0.1 lub otwórz port 4455/tcp." if is_lan else ""
            obs_state["error"] = f"Przekroczono czas połączenia z {host}:{port}.{extra}"
        elif "auth" in low or "password" in low or "4009" in low or "failed to identify" in low:
            obs_state["error"] = "Błędne hasło WebSocket — skopiuj hasło z OBS (Narzędzia → Ustawienia serwera WebSocket → Pokaż informacje o połączeniu)."
        else:
            obs_state["error"] = f"Błąd połączenia ({host}:{port}): {msg[:140]}"
        return None

def obs_monitor_thread():
    meta_counter = 0
    while True:
        if not HAS_OBSWS:
            time.sleep(5.0)
            continue
        connected_now = False
        with obs_lock:
            if obs_client is not None or has_any_obs_buttons():
                cl = obs_ensure_connected()
                if cl is not None:
                    try:
                        rec = cl.get_record_status()
                        obs_state["recording"] = bool(getattr(rec, "output_active", False))
                        st = cl.get_stream_status()
                        obs_state["streaming"] = bool(getattr(st, "output_active", False))
                        sc = cl.get_current_program_scene()
                        obs_state["scene"] = getattr(sc, "current_program_scene_name", getattr(sc, "scene_name", ""))
                        for src in get_configured_obs_mute_sources():
                            try:
                                m = cl.get_input_mute(src)
                                obs_state["mutes"][src] = bool(getattr(m, "input_muted", False))
                            except Exception: pass
                        meta_counter += 1
                        if meta_counter % 10 == 0:
                            obs_fetch_metadata(cl)
                        connected_now = True
                    except Exception:
                        obs_disconnect("Rozłączono z OBS.")
        time.sleep(1.5 if connected_now else 5.0)

def run_obs_action(command):
    if not HAS_OBSWS: return
    with obs_lock:
        cl = obs_ensure_connected()
        if cl is None: return
        try:
            if command == "OBS:RECORD":
                cl.toggle_record()
                obs_state["recording"] = not obs_state["recording"]
            elif command == "OBS:STREAM":
                cl.toggle_stream()
                obs_state["streaming"] = not obs_state["streaming"]
            elif command == "OBS:REPLAY":
                cl.save_replay_buffer()
                obs_state["replay_flash_until"] = time.time() + 2.0
            elif command.startswith("OBS:SCENE:"):
                scene_name = command[10:].strip()
                if scene_name:
                    cl.set_current_program_scene(scene_name)
                    obs_state["scene"] = scene_name
            elif command.startswith("OBS:MUTE:"):
                src_name = command[9:].strip()
                if src_name:
                    cl.toggle_input_mute(src_name)
                    obs_state["mutes"][src_name] = not obs_state["mutes"].get(src_name, False)
        except Exception as e:
            print(f"[OBS BŁĄD] {command}: {e}")
            obs_disconnect(str(e)[:100])

# =========================================================================
# INTEGRACJA COMMHUB (MESSENGER / WHATSAPP / POWIADOMIENIA HTTP API)
# =========================================================================
COMMHUB_COLORS = {
    "messenger": "#0084FF",
    "whatsapp":  "#25D366",
    "teams":     "#6264A7",
    "telegram":  "#26A5E4",
    "discord":   "#5865F2",
    "instagram": "#E1306C"
}

def commhub_base_url():
    host = (commhub_config.get("host", "127.0.0.1") or "127.0.0.1").strip()
    try:
        port = int(commhub_config.get("port", 17321))
    except Exception:
        port = 17321
    return f"http://{host}:{port}"

def get_commhub_service_color(svc_id):
    with commhub_lock:
        for s in commhub_state.get("services", []):
            if s.get("id") == svc_id and s.get("color"):
                return s["color"]
    return COMMHUB_COLORS.get(svc_id, "#89b4fa")

def download_image_async(cache_key, urls, dest_path, fail_ttl=300.0, timeout=2.5, max_bytes=4 * 1024 * 1024):
    if dest_path and os.path.isfile(dest_path) and os.path.getsize(dest_path) > 0:
        return dest_path
    url_list = [u for u in (urls or []) if u and str(u).startswith(("http://", "https://"))]
    if not url_list or not dest_path:
        return None
    now = time.time()
    with media_lock:
        if cache_key in media_failed_until:
            if now < media_failed_until[cache_key]:
                return None
            media_failed_until.pop(cache_key, None)
        if cache_key in media_in_flight:
            return None
        media_in_flight.add(cache_key)

    def _worker():
        tmp_path = f"{dest_path}.tmp.{threading.get_ident()}"
        succeeded = False
        try:
            for u in url_list:
                try:
                    req = urllib.request.Request(u, headers={'User-Agent': 'Mozilla/5.0'})
                    with urllib.request.urlopen(req, timeout=timeout) as r:
                        raw = r.read(max_bytes + 1)
                    if not raw or len(raw) > max_bytes:
                        continue
                    im = Image.open(io.BytesIO(raw)).convert("RGBA")
                    im.thumbnail((256, 256), Image.Resampling.LANCZOS)
                    im.save(tmp_path, format="PNG")
                    if os.path.isfile(tmp_path) and os.path.getsize(tmp_path) > 0:
                        os.replace(tmp_path, dest_path)
                        succeeded = True
                        break
                except Exception:
                    if os.path.exists(tmp_path):
                        try: os.remove(tmp_path)
                        except Exception: pass
        finally:
            if os.path.exists(tmp_path):
                try: os.remove(tmp_path)
                except Exception: pass
            with media_lock:
                media_in_flight.discard(cache_key)
                if succeeded:
                    media_failed_until.pop(cache_key, None)
                else:
                    media_failed_until[cache_key] = time.time() + fail_ttl
            if succeeded:
                invalidate_cache()
                request_deck_refresh(force=False)

    try:
        media_executor.submit(_worker)
    except Exception:
        with media_lock:
            media_in_flight.discard(cache_key)
    return None

def clear_media_failure_for(img_path):
    if img_path and str(img_path).startswith(("http://", "https://")):
        with media_lock:
            media_failed_until.pop(f"custom:{img_path}", None)

def get_commhub_avatar_path(avatar_key, avatar_url=None):
    if not avatar_key:
        return None
    safe_key = "".join(c for c in str(avatar_key) if c.isalnum() or c in "_-")
    if not safe_key:
        return None
    local_path = os.path.join(COMMHUB_AVATAR_DIR, f"{safe_key}.png")
    return download_image_async(f"av:{safe_key}", [avatar_url] if avatar_url else [], local_path, fail_ttl=120.0, timeout=1.5)

def find_commhub_chat_match(svc_id, chat_name):
    svc_id = (svc_id or "").strip().lower()
    q_low = (chat_name or "").strip().lower()
    if not svc_id or not q_low:
        return ("", 0, None, None)
    with commhub_lock:
        notifs = list(commhub_state.get("notifications", []))
        chats = list(commhub_state.get("chats", []))

    best_id = ""
    best_unread = 0
    best_av_key = None
    best_av_url = None
    best_score = 0

    def _score(candidate):
        c = (candidate or "").strip().lower()
        if not c:
            return 0
        if c == q_low:
            return 3
        if c.startswith(q_low) or q_low.startswith(c):
            return 2
        if q_low in c or c in q_low:
            return 1
        return 0

    for c_item in chats:
        if (c_item.get("service") or "").lower() != svc_id:
            continue
        sc = _score(c_item.get("chatName"))
        if sc <= 0:
            continue
        u_cnt = int(c_item.get("unreadCount", 0) or 0)
        if sc > best_score:
            best_score = sc
            best_id = c_item.get("chatId", "") or best_id
            best_unread = max(best_unread, u_cnt)
            if c_item.get("avatarKey") or c_item.get("avatarUrl"):
                best_av_key = c_item.get("avatarKey")
                best_av_url = c_item.get("avatarUrl")
        elif sc == best_score:
            best_unread = max(best_unread, u_cnt)
            if not best_av_key and (c_item.get("avatarKey") or c_item.get("avatarUrl")):
                best_av_key = c_item.get("avatarKey")
                best_av_url = c_item.get("avatarUrl")

    for n_item in notifs:
        if (n_item.get("service") or "").lower() != svc_id:
            continue
        sc = _score(n_item.get("chatName") or n_item.get("title"))
        if sc <= 0:
            continue
        u_cnt = 1 if n_item.get("unread") else 0
        if sc >= best_score:
            if sc > best_score:
                best_score = sc
            if not best_id and n_item.get("chatId"):
                best_id = n_item.get("chatId")
            best_unread = max(best_unread, u_cnt)
            if not best_av_key and (n_item.get("avatarKey") or n_item.get("avatarUrl")):
                best_av_key = n_item.get("avatarKey")
                best_av_url = n_item.get("avatarUrl")

    return (best_id, best_unread, best_av_key, best_av_url)

def get_commhub_ordered_slots():
    with commhub_lock:
        notifs = list(commhub_state.get("notifications", []))
        chats = list(commhub_state.get("chats", []))
    ordered = []
    seen = set()

    def _add(item, kind):
        svc = item.get("service", "")
        cid = item.get("chatId", "")
        cname = item.get("chatName") or item.get("title") or ""
        dedup_key = (svc, (cid or cname).strip().lower())
        if not svc or not (cid or cname) or dedup_key in seen:
            return
        seen.add(dedup_key)
        ordered.append({
            "kind": kind,
            "id": item.get("id", ""),
            "service": svc,
            "chatId": cid,
            "chatName": cname,
            "body": item.get("body") or item.get("preview") or "",
            "unread": bool(item.get("unread", False)) or int(item.get("unreadCount", 0) or 0) > 0,
            "unreadCount": int(item.get("unreadCount", 1 if item.get("unread") else 0) or 0),
            "avatarKey": item.get("avatarKey"),
            "avatarUrl": item.get("avatarUrl")
        })

    unread_chats = sorted(
        [c for c in chats if int(c.get("unreadCount", 0) or 0) > 0],
        key=lambda c: int(c.get("listIndex", 9999) if c.get("listIndex") is not None else 9999)
    )
    read_chats = sorted(
        [c for c in chats if int(c.get("unreadCount", 0) or 0) <= 0],
        key=lambda c: int(c.get("listIndex", 9999) if c.get("listIndex") is not None else 9999)
    )

    for n in notifs:
        if n.get("unread"):
            _add(n, "notification")
    for c in unread_chats:
        _add(c, "chat")
    for n in notifs:
        if not n.get("unread"):
            _add(n, "notification")
    for c in read_chats:
        _add(c, "chat")
    return ordered

def is_commhub_alert_active():
    with commhub_lock:
        if not infobar_notify_enabled:
            return False
        if not commhub_infobar_alert["chatName"] and not commhub_infobar_alert["service"]:
            return False
        if commhub_infobar_alert["sticky"]:
            return commhub_state["total_unread"] > 0
        return time.time() < commhub_infobar_alert["until"]

def clear_commhub_alert():
    with commhub_lock:
        commhub_infobar_alert["service"] = ""
        commhub_infobar_alert["chatName"] = ""
        commhub_infobar_alert["body"] = ""
        commhub_infobar_alert["until"] = 0.0
        commhub_infobar_alert["sticky"] = False
        commhub_infobar_alert["ts"] = 0.0

def trigger_commhub_alert(service_id, chat_name, body="", duration=None):
    dur = infobar_notify_duration if duration is None else int(duration)
    now_t = time.time()
    with commhub_lock:
        commhub_infobar_alert["service"] = str(service_id or "messenger").lower()
        commhub_infobar_alert["chatName"] = str(chat_name or "").strip() or commhub_infobar_alert["service"].capitalize()
        commhub_infobar_alert["body"] = str(body or "").strip()
        commhub_infobar_alert["sticky"] = (dur == 0)
        commhub_infobar_alert["until"] = 0.0 if dur == 0 else (now_t + max(3, dur))
        commhub_infobar_alert["ts"] = now_t

def refresh_commhub_keys_and_infobar():
    request_deck_refresh(force=False)

def get_active_incoming_call():
    with commhub_lock:
        c = commhub_state.get("incoming_call")
        return dict(c) if isinstance(c, dict) and c.get("callerName") is not None else None

def unmute_system_mic():
    """Explicitly unmutes system default microphone (never toggles)."""
    ok = False
    try:
        r = subprocess.run(['wpctl', 'set-mute', '@DEFAULT_AUDIO_SOURCE@', '0'], stderr=subprocess.DEVNULL, timeout=1.5)
        ok = (r.returncode == 0)
    except Exception:
        ok = False
    if not ok:
        try:
            subprocess.run(['pactl', 'set-source-mute', '@DEFAULT_SOURCE@', '0'], stderr=subprocess.DEVNULL, timeout=1.5)
            ok = True
        except Exception:
            pass
    try:
        refresh_audio_state()
        refresh_discord_state()
    except Exception:
        pass
    return ok

def handle_incoming_call_action(action):
    act = str(action or "").strip().lower()
    if act not in ("accept", "reject"):
        return {"ok": False, "error": "Unsupported call action"}
    call = get_active_incoming_call()
    svc = str((call or {}).get("service") or "").strip().lower()
    unmuted = False
    api_res = {}
    try:
        api_res = commhub_post("/api/call/action", {"action": act, "service": svc})
    except Exception as e:
        api_res = {"ok": False, "error": str(e)}
    # CRITICAL RULE: when accepting a call, unmute microphone (EXCEPT MS Teams)
    if act == "accept" and svc != "teams":
        unmuted = unmute_system_mic()
    with commhub_lock:
        commhub_state["incoming_call"] = None
    request_deck_refresh(force=True)
    return {
        "ok": True,
        "action": act,
        "service": svc,
        "mic_unmuted": unmuted,
        "commhub": api_res
    }

def commhub_fetch_state():
    global commhub_seen_seeded
    url = f"{commhub_base_url()}/api/state"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "StreamDeckNeo/1.4"})
        with urllib.request.urlopen(req, timeout=1.5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        new_notifs = data.get("notifications", []) or []
        new_chats = data.get("chats", []) or []
        new_dnd = bool(data.get("dnd", False))
        new_total = int(data.get("totalUnread", 0) or 0)
        new_discord = data.get("discord", {}) or {}
        raw_call = data.get("incomingCall")
        new_call = raw_call if isinstance(raw_call, dict) and raw_call.get("id") else None

        alert_candidate = None
        state_changed = False
        call_changed = False
        with commhub_lock:
            prev_dc = commhub_state.get("discord", {}) or {}
            prev_dc_vcs = prev_dc.get("voiceChannels", []) or []
            prev_call = commhub_state.get("incoming_call")
            prev_call_sig = (prev_call.get("id"), prev_call.get("service"), prev_call.get("callerName")) if isinstance(prev_call, dict) else None
            prev_sig = (
                commhub_state["connected"],
                commhub_state["dnd"],
                commhub_state["total_unread"],
                len(commhub_state["notifications"]),
                commhub_state["notifications"][0].get("id") if commhub_state["notifications"] else None,
                tuple((c.get("service"), c.get("chatName"), c.get("unreadCount"), c.get("avatarKey")) for c in commhub_state["chats"][:25]),
                prev_call_sig,
                (
                    prev_dc.get("inVoice"), prev_dc.get("voiceChannelId"), prev_dc.get("muted"),
                    prev_dc.get("deafened"), prev_dc.get("camera"), prev_dc.get("streaming"),
                    prev_dc.get("detectedGame"), prev_dc.get("currentGuildId"),
                    (prev_dc.get("currentAccount") or {}).get("name") if isinstance(prev_dc.get("currentAccount"), dict) else None,
                    (len(prev_dc_vcs), tuple((v.get("id"), v.get("usersCount", 0)) for v in prev_dc_vcs[:20]))
                )
            )
            commhub_state["connected"] = True
            commhub_state["error"] = ""
            commhub_state["dnd"] = new_dnd
            commhub_state["window_visible"] = bool(data.get("windowVisible", False))
            commhub_state["active_service"] = str(data.get("activeService", "messenger"))
            commhub_state["total_unread"] = new_total
            commhub_state["services"] = data.get("services", []) or []
            commhub_state["notifications"] = new_notifs
            commhub_state["chats"] = new_chats
            commhub_state["discord"] = new_discord
            commhub_state["incoming_call"] = new_call
            commhub_state["last_update"] = time.time()

            new_dc_vcs = new_discord.get("voiceChannels", []) or []
            new_call_sig = (new_call.get("id"), new_call.get("service"), new_call.get("callerName")) if isinstance(new_call, dict) else None
            call_changed = (prev_call_sig != new_call_sig)
            curr_sig = (
                True,
                new_dnd,
                new_total,
                len(new_notifs),
                new_notifs[0].get("id") if new_notifs else None,
                tuple((c.get("service"), c.get("chatName"), c.get("unreadCount"), c.get("avatarKey")) for c in new_chats[:25]),
                new_call_sig,
                (
                    new_discord.get("inVoice"), new_discord.get("voiceChannelId"), new_discord.get("muted"),
                    new_discord.get("deafened"), new_discord.get("camera"), new_discord.get("streaming"),
                    new_discord.get("detectedGame"), new_discord.get("currentGuildId"),
                    (new_discord.get("currentAccount") or {}).get("name") if isinstance(new_discord.get("currentAccount"), dict) else None,
                    (len(new_dc_vcs), tuple((v.get("id"), v.get("usersCount", 0)) for v in new_dc_vcs[:20]))
                )
            )
            state_changed = (prev_sig != curr_sig)

            if not commhub_seen_seeded:
                for n in new_notifs:
                    if n.get("id"):
                        commhub_seen_notif_ids.add(n["id"])
                for c in new_chats:
                    ck = (c.get("service", ""), (c.get("chatId") or c.get("chatName") or "").lower())
                    commhub_prev_chat_unreads[ck] = int(c.get("unreadCount", 0) or 0)
                commhub_seen_seeded = True
            else:
                for n in new_notifs:
                    nid = n.get("id")
                    if nid and nid not in commhub_seen_notif_ids:
                        commhub_seen_notif_ids.add(nid)
                        if n.get("unread") and alert_candidate is None:
                            alert_candidate = (n.get("service", "messenger"), n.get("chatName") or n.get("title") or "", n.get("body", ""))
                for c in new_chats:
                    ck = (c.get("service", ""), (c.get("chatId") or c.get("chatName") or "").lower())
                    cnt = int(c.get("unreadCount", 0) or 0)
                    prev_cnt = commhub_prev_chat_unreads.get(ck, 0)
                    if cnt > prev_cnt and alert_candidate is None:
                        alert_candidate = (c.get("service", "messenger"), c.get("chatName") or "", c.get("preview", ""))
                    commhub_prev_chat_unreads[ck] = cnt

            if commhub_infobar_alert["sticky"] and new_total == 0:
                commhub_infobar_alert["service"] = ""
                commhub_infobar_alert["chatName"] = ""
                commhub_infobar_alert["body"] = ""
                commhub_infobar_alert["sticky"] = False

        if alert_candidate and infobar_notify_enabled and not new_dnd:
            trigger_commhub_alert(alert_candidate[0], alert_candidate[1], alert_candidate[2])
            state_changed = True

        for item in new_notifs[:10]:
            if item.get("avatarKey") and item.get("avatarUrl"):
                get_commhub_avatar_path(item["avatarKey"], item["avatarUrl"])
        for item in new_chats[:15]:
            if item.get("avatarKey") and item.get("avatarUrl"):
                get_commhub_avatar_path(item["avatarKey"], item["avatarUrl"])

        if call_changed:
            request_deck_refresh(force=True)
        elif state_changed:
            refresh_commhub_keys_and_infobar()
        return True
    except Exception as e:
        with commhub_lock:
            commhub_state["connected"] = False
            commhub_state["incoming_call"] = None
            commhub_state["error"] = f"Brak połączenia z CommHub ({commhub_base_url()}): {str(e)[:100]}"
        return False

def commhub_post(endpoint, payload=None):
    url = f"{commhub_base_url()}{endpoint}"
    body = json.dumps(payload or {}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json", "User-Agent": "StreamDeckNeo/1.3"},
        method="POST"
    )
    with urllib.request.urlopen(req, timeout=2.5) as resp:
        return json.loads(resp.read().decode("utf-8"))

def commhub_monitor_thread():
    while True:
        ok = commhub_fetch_state()
        time.sleep(1.0 if ok else 4.0)

def parse_discord_target(raw_str):
    s = str(raw_str or "").strip()
    if "|" in s:
        id_part, label_part = s.split("|", 1)
        return id_part.strip(), label_part.strip()
    return "", s

def run_commhub_action(command):
    try:
        if command == "COMM:INBOX":
            clear_commhub_alert()
            commhub_post("/api/open/latest", {})
        elif command == "COMM:TOGGLE":
            commhub_post("/api/window", {"action": "toggle"})
        elif command == "COMM:MARK_READ":
            clear_commhub_alert()
            commhub_post("/api/notifications/read-all", {})
        elif command.startswith("COMM:MARK_READ:"):
            svc = command[15:].strip().lower()
            clear_commhub_alert()
            commhub_post("/api/notifications/read-all", {"service": svc} if svc else {})
        elif command == "COMM:DND":
            res = commhub_post("/api/dnd", {"enabled": "toggle"})
            with commhub_lock:
                commhub_state["dnd"] = bool(res.get("dnd", not commhub_state["dnd"]))
            if commhub_state["dnd"]:
                clear_commhub_alert()
        elif command.startswith("COMM:SERVICE:"):
            svc = command[13:].strip().lower()
            if svc:
                clear_commhub_alert()
                commhub_post("/api/open/service", {"service": svc, "openUnread": True})
        elif command.startswith("COMM:SLOT:"):
            clear_commhub_alert()
            try:
                slot_idx = max(1, int(command[10:].strip())) - 1
            except ValueError:
                slot_idx = 0
            slots = get_commhub_ordered_slots()
            if 0 <= slot_idx < len(slots):
                item = slots[slot_idx]
                if item["kind"] == "notification" and item.get("id"):
                    commhub_post("/api/open/notification", {"id": item["id"]})
                else:
                    commhub_post("/api/open/chat", {
                        "service": item["service"],
                        "chatId": item["chatId"],
                        "chatName": item["chatName"]
                    })
            else:
                commhub_post("/api/open/latest", {})
        elif command.startswith("COMM:CHAT:"):
            clear_commhub_alert()
            rest = command[10:].strip()
            if ":" in rest:
                svc, chat_name = rest.split(":", 1)
                svc = svc.strip().lower()
                chat_name = chat_name.strip()
                if svc and chat_name:
                    chat_id, _, _, _ = find_commhub_chat_match(svc, chat_name)
                    commhub_post("/api/open/chat", {"service": svc, "chatId": chat_id, "chatName": chat_name})
                elif svc:
                    commhub_post("/api/open/service", {"service": svc, "openUnread": False})
        elif command.startswith("COMM:TEAMS:"):
            act = command[11:].strip().lower()
            if act in ("mute", "camera", "hand", "leave"):
                commhub_post("/api/teams/action", {"action": act})
        elif command.startswith("COMM:DISCORD:"):
            rest = command[13:].strip()
            act = rest.lower()
            if act in ("share_game", "share_window", "stop_share", "mute", "deafen", "camera", "leave"):
                commhub_post("/api/discord/action", {"action": act})
            elif rest.upper().startswith("JOIN:"):
                id_part, ch_name = parse_discord_target(rest[5:])
                guild_id, channel_id = ("", "")
                if "/" in id_part:
                    guild_id, channel_id = [x.strip() for x in id_part.split("/", 1)]
                elif id_part:
                    channel_id = id_part
                commhub_post("/api/discord/action", {
                    "action": "join_voice",
                    "guildId": guild_id,
                    "channelId": channel_id,
                    "channelName": ch_name
                })
            elif rest.upper().startswith("CALL:"):
                chat_id, chat_name = parse_discord_target(rest[5:])
                if not chat_id and chat_name:
                    chat_id, _, _, _ = find_commhub_chat_match("discord", chat_name)
                commhub_post("/api/discord/action", {
                    "action": "call_contact",
                    "chatId": chat_id,
                    "chatName": chat_name
                })
            elif rest.upper().startswith("SERVER:"):
                guild_id, guild_name = parse_discord_target(rest[7:])
                commhub_post("/api/discord/action", {
                    "action": "open_server",
                    "guildId": guild_id,
                    "guildName": guild_name
                })
            elif rest.upper() == "ACCOUNT" or rest.upper().startswith("ACCOUNT:"):
                acc_name = rest[8:].strip() if len(rest) > 8 else ""
                commhub_post("/api/discord/action", {
                    "action": "switch_account",
                    "accountName": acc_name
                })
            elif rest.upper().startswith("SHARE_SOURCE:"):
                src_id, _ = parse_discord_target(rest[13:])
                if src_id:
                    commhub_post("/api/discord/action", {
                        "action": "share_source",
                        "sourceId": src_id
                    })
        commhub_fetch_state()
    except Exception as e:
        print(f"[COMMHUB BŁĄD] {command}: {e}")

# =========================================================================
# DISCORD & AUDIO (PIPEWIRE / WPCTL)
# =========================================================================
def find_discord_pactl_streams(kind="sink-inputs"):
    matches = []
    try:
        out = subprocess.check_output(["pactl", "list", kind], text=True, stderr=subprocess.DEVNULL, timeout=1.5)
        prefix = "Sink Input #" if kind == "sink-inputs" else "Source Output #"
        for blk in out.split(prefix)[1:]:
            first_line = blk.splitlines()[0].strip()
            if not first_line.isdigit(): continue
            low = blk.lower()
            if any(k in low for k in ["discord", "vesktop", "webrtc voiceengine", "armcord", "legcord"]):
                matches.append((first_line, "mute: yes" in low))
    except Exception:
        pass
    return matches

def refresh_discord_state():
    sinks = find_discord_pactl_streams("sink-inputs")
    if sinks: discord_state["deafened"] = all(m for _, m in sinks)
    sources = find_discord_pactl_streams("source-outputs")
    if sources: discord_state["muted"] = all(m for _, m in sources) or audio_state["mic_muted"]
    else: discord_state["muted"] = audio_state["mic_muted"]

def run_discord_action(command):
    if command == "DISCORD:MUTE":
        sources = find_discord_pactl_streams("source-outputs")
        if sources:
            new_mute = not all(m for _, m in sources)
            val = "1" if new_mute else "0"
            for sid, _ in sources:
                subprocess.run(["pactl", "set-source-output-mute", sid, val], stderr=subprocess.DEVNULL, timeout=1.5)
            discord_state["muted"] = new_mute
        else:
            try: subprocess.run(['wpctl', 'set-mute', '@DEFAULT_AUDIO_SOURCE@', 'toggle'], stderr=subprocess.DEVNULL, timeout=1.5)
            except Exception: subprocess.run(['pactl', 'set-source-mute', '@DEFAULT_SOURCE@', 'toggle'], stderr=subprocess.DEVNULL, timeout=1.5)
            refresh_audio_state()
            discord_state["muted"] = audio_state["mic_muted"]
    elif command == "DISCORD:DEAFEN":
        new_deaf = not discord_state["deafened"]
        val = "1" if new_deaf else "0"
        for sid, _ in find_discord_pactl_streams("sink-inputs"):
            subprocess.run(["pactl", "set-sink-input-mute", sid, val], stderr=subprocess.DEVNULL, timeout=1.5)
        sources = find_discord_pactl_streams("source-outputs")
        if sources:
            for sid, _ in sources:
                subprocess.run(["pactl", "set-source-output-mute", sid, val], stderr=subprocess.DEVNULL, timeout=1.5)
        else:
            try: subprocess.run(['wpctl', 'set-mute', '@DEFAULT_AUDIO_SOURCE@', val], stderr=subprocess.DEVNULL, timeout=1.5)
            except Exception: subprocess.run(['pactl', 'set-source-mute', '@DEFAULT_SOURCE@', val], stderr=subprocess.DEVNULL, timeout=1.5)
            refresh_audio_state()
        discord_state["deafened"] = new_deaf
        discord_state["muted"] = new_deaf
    elif command == "DISCORD:OPEN":
        script = """
        if flatpak info com.discordapp.Discord >/dev/null 2>&1; then flatpak run com.discordapp.Discord & disown
        elif flatpak info dev.vencord.Vesktop >/dev/null 2>&1; then flatpak run dev.vencord.Vesktop & disown
        elif command -v discord >/dev/null 2>&1; then discord & disown
        elif command -v vesktop >/dev/null 2>&1; then vesktop & disown
        else xdg-open https://discord.com/app & disown
        fi
        """
        subprocess.Popen(script, shell=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    elif command.startswith("DISCORD:KEY:"):
        send_key_macro(command[12:].strip())

def get_wpctl_sinks():
    sinks = []
    try:
        out = subprocess.check_output(["wpctl", "status"], text=True, stderr=subprocess.DEVNULL, timeout=1.5)
        in_audio, in_sinks = False, False
        for line in out.splitlines():
            if line.startswith("Audio"): in_audio = True; continue
            if in_audio and re.match(r"^[A-Z]", line): break
            if in_audio and "Sinks:" in line: in_sinks = True; continue
            if in_sinks:
                if any(sec in line for sec in ["Sources:", "Filters:", "Streams:", "Devices:"]) or not line.strip(" │├└─"):
                    in_sinks = False; continue
                m = re.search(r"(\*)?\s*(\d+)\.\s+(.+?)(?:\s+\[vol:|\s*$)", line)
                if m: sinks.append({"id": m.group(2), "name": m.group(3).strip(), "default": bool(m.group(1))})
    except Exception: pass
    return sinks

def detect_sink_type(name):
    n = name.lower()
    return "headphones" if any(k in n for k in ["headphone", "headset", "słuchawk", "ear", "buds", "airpods", "arctis", "hyperx", "razer", "steelseries", "bluetooth", "sony", "wh-", "wf-", "jabra", "logitech", "usb audio"]) else "speaker"

def refresh_audio_state():
    try:
        vol_out = subprocess.check_output(['wpctl', 'get-volume', '@DEFAULT_AUDIO_SOURCE@'], text=True, stderr=subprocess.DEVNULL, timeout=1.0)
        audio_state["mic_muted"] = "MUTED" in vol_out
    except Exception: pass
    for s in get_wpctl_sinks():
        if s["default"]:
            audio_state["sink_name"] = s["name"]
            audio_state["sink_type"] = detect_sink_type(s["name"])
            break

def switch_audio_sink():
    sinks = get_wpctl_sinks()
    if len(sinks) >= 2:
        curr_idx = next((i for i, s in enumerate(sinks) if s["default"]), 0)
        nxt = sinks[(curr_idx + 1) % len(sinks)]
        subprocess.run(["wpctl", "set-default", nxt["id"]], stderr=subprocess.DEVNULL, timeout=1.5)
        audio_state["sink_name"] = nxt["name"]
        audio_state["sink_type"] = detect_sink_type(nxt["name"])
        return
    script = "default_sink=$(pactl get-default-sink); next_sink=$(pactl list short sinks | awk '{print $2}' | grep -v \"^$default_sink$\" | head -n 1); [ -n \"$next_sink\" ] && pactl set-default-sink \"$next_sink\""
    subprocess.run(script, shell=True, timeout=1.5)
    refresh_audio_state()

# =========================================================================
# DDC/CI (MONITORY)
# =========================================================================
last_mon_stats = [
    {"id": 1, "name": "MON 1", "model": "Monitor 1", "bus": 8, "val": 85},
    {"id": 2, "name": "MON 2", "model": "Monitor 2", "bus": 9, "val": 85}
]
last_mon_action_time = 0
reload_timer = None

def detect_ddc_monitors():
    global last_mon_stats
    ddc_bin = shutil.which("ddcutil") or "/usr/bin/ddcutil"
    if not os.path.exists(ddc_bin): return
    detected = []
    try:
        with ddc_lock:
            res = subprocess.run([ddc_bin, "--syslog=NEVER", "detect", "--brief"], capture_output=True, text=True, timeout=6.0)
        if res.returncode == 0:
            idx = 1
            for b in re.split(r"Display\s+\d+", res.stdout)[1:]:
                bus_m = re.search(r"/dev/i2c-(\d+)", b)
                if bus_m:
                    bus_num = int(bus_m.group(1))
                    mon_m = re.search(r"Monitor:\s*(.+)", b)
                    model = mon_m.group(1).strip() if mon_m else f"Monitor {idx}"
                    prev_val = next((m["val"] for m in last_mon_stats if m["bus"] == bus_num), 85)
                    detected.append({"id": idx, "name": f"MON {idx}", "model": model, "bus": bus_num, "val": prev_val})
                    idx += 1
    except Exception: pass
    if detected: last_mon_stats = detected

def setup_gnome_extension_integration():
    try:
        subprocess.run(["dconf", "write", f"{DCONF_EXT_PATH}step-change-keyboard", "10.0"], stderr=subprocess.DEVNULL, timeout=2.0)
        subprocess.run(["dconf", "write", f"{DCONF_EXT_PATH}increase-brightness-shortcut", "['XF86MonBrightnessUp']"], stderr=subprocess.DEVNULL, timeout=2.0)
        subprocess.run(["dconf", "write", f"{DCONF_EXT_PATH}decrease-brightness-shortcut", "['XF86MonBrightnessDown']"], stderr=subprocess.DEVNULL, timeout=2.0)
    except Exception: pass

setup_gnome_extension_integration()

def show_gnome_osd(level_percent, label_text=""):
    try:
        lvl = max(0.0, min(1.0, float(level_percent) / 100.0))
        payload = f"{{'icon': <'display-brightness-symbolic'>, 'level': <{lvl:.2f}>, 'label': <'{label_text}'>}}" if label_text else f"{{'icon': <'display-brightness-symbolic'>, 'level': <{lvl:.2f}>}}"
        subprocess.Popen(["gdbus", "call", "--session", "--dest", "org.gnome.Shell", "--object-path", "/org/gnome/Shell", "--method", "org.gnome.Shell.ShowOSD", payload], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception: pass

def trigger_extension_slider_reload():
    def _do_reload():
        try:
            res = subprocess.run(["dconf", "read", f"{DCONF_EXT_PATH}step-change-keyboard"], capture_output=True, text=True, timeout=2.0)
            curr = res.stdout.strip() or "10.0"
            subprocess.run(["dconf", "write", f"{DCONF_EXT_PATH}step-change-keyboard", "10.01"], stderr=subprocess.DEVNULL, timeout=2.0)
            time.sleep(0.1)
            subprocess.run(["dconf", "write", f"{DCONF_EXT_PATH}step-change-keyboard", curr], stderr=subprocess.DEVNULL, timeout=2.0)
        except Exception: pass
    global reload_timer
    if reload_timer:
        try: reload_timer.cancel()
        except Exception: pass
    reload_timer = threading.Timer(0.6, _do_reload)
    reload_timer.daemon = True
    reload_timer.start()

def run_ddc_command(target, action, val1="10", val2="85"):
    ddc_bin = shutil.which("ddcutil") or "/usr/bin/ddcutil"
    if target == "all": target_mons = list(last_mon_stats)
    else:
        try:
            t_idx = int(target) - 1
            target_mons = [last_mon_stats[t_idx]] if 0 <= t_idx < len(last_mon_stats) else []
        except ValueError: target_mons = list(last_mon_stats)
    if not target_mons: return

    osd_val, target_vals = None, {}
    if action in ["set", "up", "down", "toggle"]:
        try: v1, v2 = int(val1), int(val2)
        except ValueError: v1, v2 = 10, 85
        for m in target_mons:
            if action == "set": m["val"] = max(0, min(100, v1))
            elif action == "up": m["val"] = max(0, min(100, m["val"] + v1))
            elif action == "down": m["val"] = max(0, min(100, m["val"] - v1))
            elif action == "toggle": m["val"] = v1 if m["val"] > v1 else v2
            target_vals[m["bus"]] = m["val"]
            osd_val = m["val"]
        if osd_val is not None:
            show_gnome_osd(osd_val, "" if target == "all" else target_mons[0]["name"])

    with ddc_lock:
        procs = []
        for m in target_mons:
            b_str = str(m["bus"])
            if action in ["set", "toggle"]: cmd = [ddc_bin, "--syslog=NEVER", "--bus", b_str, "--noverify", "setvcp", "10", str(target_vals[m["bus"]])]
            elif action == "up": cmd = [ddc_bin, "--syslog=NEVER", "--bus", b_str, "--noverify", "setvcp", "10", "+", str(val1)]
            elif action == "down": cmd = [ddc_bin, "--syslog=NEVER", "--bus", b_str, "--noverify", "setvcp", "10", "-", str(val1)]
            elif action == "standby": cmd = [ddc_bin, "--syslog=NEVER", "--bus", b_str, "--noverify", "setvcp", "d6", "0x04"]
            elif action == "input": cmd = [ddc_bin, "--syslog=NEVER", "--bus", b_str, "--noverify", "setvcp", "60", str(val1)]
            else: continue
            try: procs.append(subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
            except Exception: pass
        for p in procs:
            try: p.communicate(timeout=3.0)
            except Exception: pass

    if action in ["set", "up", "down", "toggle"]:
        trigger_extension_slider_reload()

# =========================================================================
# MAKRA WAYLAND
# =========================================================================
EVDEV_KEYS = {
    "esc": 1, "escape": 1, "1": 2, "2": 3, "3": 4, "4": 5, "5": 6, "6": 7, "7": 8, "8": 9, "9": 10, "0": 11,
    "minus": 12, "equal": 13, "backspace": 14, "tab": 15,
    "q": 16, "w": 17, "e": 18, "r": 19, "t": 20, "y": 21, "u": 22, "i": 23, "o": 24, "p": 25,
    "enter": 28, "return": 28, "ctrl": 29, "control": 29, "lctrl": 29,
    "a": 30, "s": 31, "d": 32, "f": 33, "g": 34, "h": 35, "j": 36, "k": 37, "l": 38,
    "shift": 42, "lshift": 42, "z": 44, "x": 45, "c": 46, "v": 47, "b": 48, "n": 49, "m": 50,
    "alt": 56, "lalt": 56, "space": 57, "capslock": 58,
    "f1": 59, "f2": 60, "f3": 61, "f4": 62, "f5": 63, "f6": 64, "f7": 65, "f8": 66, "f9": 67, "f10": 68,
    "f11": 87, "f12": 88, "print": 99, "sysrq": 99, "home": 102, "up": 103, "pageup": 104,
    "left": 105, "right": 106, "end": 107, "down": 108, "pagedown": 109, "insert": 110, "delete": 111,
    "super": 125, "meta": 125, "win": 125
}

def send_text_macro(text):
    try:
        if shutil.which("wtype"):
            if subprocess.run(["wtype", "--", text], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=2.0).returncode == 0: return
        if shutil.which("ydotool"):
            if subprocess.run(["ydotool", "type", "--", text], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=2.0).returncode == 0: return
    except Exception:
        pass
    subprocess.Popen(["xdotool", "type", "--delay", "10", text], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

def send_key_macro(combo_str):
    parts = [p.strip().lower() for p in combo_str.split("+") if p.strip()]
    try:
        if shutil.which("ydotool") and parts and all(p in EVDEV_KEYS for p in parts):
            codes = [EVDEV_KEYS[p] for p in parts]
            seq = [f"{c}:1" for c in codes] + [f"{c}:0" for c in reversed(codes)]
            if subprocess.run(["ydotool", "key"] + seq, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=2.0).returncode == 0: return
    except Exception:
        pass
    subprocess.Popen(["xdotool", "key", combo_str.strip()], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

# =========================================================================
# WĄTKI TŁA (GPU, DDC, AUDIO+DISCORD, OBS)
# =========================================================================
last_gpu_stats = [{"name": "GPU", "util": 0, "vram_used": 0, "vram_total": 100, "color": "#88c0d0"}]

def gpu_monitor_thread():
    global last_gpu_stats
    nvml_ready = False
    if HAS_PYNVML:
        try:
            pynvml.nvmlInit()
            nvml_ready = True
        except Exception: pass
    while True:
        try:
            gpus, nvidia_found = [], False
            if nvml_ready:
                try:
                    for i in range(pynvml.nvmlDeviceGetCount()):
                        h = pynvml.nvmlDeviceGetHandleByIndex(i)
                        u = int(pynvml.nvmlDeviceGetUtilizationRates(h).gpu)
                        m = pynvml.nvmlDeviceGetMemoryInfo(h)
                        gpus.append({"name": "NVIDIA", "util": u, "vram_used": int(m.used // (1024*1024)), "vram_total": max(1, int(m.total // (1024*1024))), "color": "#76b900"})
                        nvidia_found = True
                except Exception: pass
            if not nvidia_found:
                smi = shutil.which("nvidia-smi") or "/usr/bin/nvidia-smi"
                if os.path.exists(smi):
                    try:
                        r = subprocess.run([smi, "--query-gpu=name,utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=2.0)
                        if r.returncode == 0:
                            for line in r.stdout.strip().split('\n'):
                                p = [x.strip() for x in line.split(',')]
                                if len(p) >= 4:
                                    gpus.append({"name": "NVIDIA", "util": int(p[1]) if p[1].isdigit() else 0, "vram_used": int(p[2]) if p[2].isdigit() else 0, "vram_total": max(1, int(p[3]) if p[3].isdigit() else 100), "color": "#76b900"})
                                    nvidia_found = True
                    except Exception: pass
            if os.path.exists('/sys/class/drm'):
                for card in os.listdir('/sys/class/drm'):
                    if card.startswith('card') and '-' not in card:
                        dev_dir = os.path.join('/sys/class/drm', card, 'device')
                        vp = os.path.join(dev_dir, 'vendor')
                        if not os.path.exists(vp): continue
                        with open(vp, 'r') as f: vid = f.read().strip().lower()
                        if vid == "0x10de":
                            if nvidia_found: continue
                            name, color = "NVIDIA", "#76b900"
                        elif vid == "0x1002": name, color = "AMD", "#ed1c24"
                        elif vid == "0x8086": name, color = "INTEL", "#0071c5"
                        else: continue
                        util = 0
                        up = os.path.join(dev_dir, 'gpu_busy_percent')
                        if os.path.exists(up):
                            try:
                                with open(up) as f: util = int(f.read().strip())
                            except Exception: pass
                        vu, vt = 0, 100
                        mu, mt = os.path.join(dev_dir, 'mem_info_vram_used'), os.path.join(dev_dir, 'mem_info_vram_total')
                        if os.path.exists(mu) and os.path.exists(mt):
                            try:
                                with open(mu) as f: vu = int(f.read().strip()) // (1024*1024)
                                with open(mt) as f: vt = max(1, int(f.read().strip()) // (1024*1024))
                            except Exception: pass
                        gpus.append({"name": name, "util": util, "vram_used": vu, "vram_total": vt, "color": color})
            if not gpus: gpus.append({"name": "GPU", "util": 0, "vram_used": 0, "vram_total": 100, "color": "#88c0d0"})
            gpus.sort(key=lambda x: 0 if x["name"] == "NVIDIA" else (1 if x["name"] == "AMD" else 2))
            last_gpu_stats = gpus
        except Exception: pass
        time.sleep(1.5)

def refresh_hw_brightness():
    ddc = shutil.which("ddcutil") or "/usr/bin/ddcutil"
    if not os.path.exists(ddc): return
    with ddc_lock:
        for m in last_mon_stats:
            try:
                res = subprocess.run([ddc, "--syslog=NEVER", "--bus", str(m["bus"]), "getvcp", "10", "--brief"], capture_output=True, text=True, timeout=1.5)
                parts = res.stdout.strip().split()
                if len(parts) >= 4 and parts[3].isdigit(): m["val"] = int(parts[3])
            except Exception: pass

def monitor_brightness_thread():
    time.sleep(1.5)
    detect_ddc_monitors()
    refresh_hw_brightness()
    while True:
        time.sleep(15.0)
        try:
            pages = get_active_pages()
            p_idx = get_active_page_idx()
            has_bri = any(pages.get(p_idx, {}).get(k, {}).get("command") == "WIDGET:BRIGHTNESS" for k in range(8))
            if has_bri and (time.time() - last_mon_action_time > 5.0):
                refresh_hw_brightness()
        except Exception: pass

def audio_and_discord_thread():
    while True:
        try:
            refresh_audio_state()
            refresh_discord_state()
        except Exception: pass
        time.sleep(2.0)

def apply_deck_brightness(level):
    global deck
    if not deck: return
    try:
        with deck_lock: deck.set_brightness(max(5, min(100, int(level))))
    except Exception: pass

def apply_touchpoint_colors(d, flash_key=None):
    """Podświetla boczne przyciski dotykowe (8 i 9) w Stream Deck Neo.
    Podczas połączenia przychodzącego: 8 = zielony (Odbierz), 9 = czerwony (Odrzuć).
    """
    if not d or not hasattr(d, 'set_key_color'): return
    call = get_active_incoming_call()
    theme = get_effective_theme_dict()
    r, g, b = theme.get("rgb", (200, 210, 255))
    try:
        with deck_lock:
            if call:
                d.set_key_color(8, 255, 255, 255) if flash_key == 8 else d.set_key_color(8, 0, 255, 64)
                d.set_key_color(9, 255, 255, 255) if flash_key == 9 else d.set_key_color(9, 255, 25, 45)
            else:
                for tk in (8, 9):
                    if flash_key == tk:
                        d.set_key_color(tk, 255, 255, 255)
                    else:
                        d.set_key_color(tk, r, g, b)
    except Exception:
        pass

def cpu_monitor_thread():
    global last_cpu_percent, last_ram_percent
    try:
        psutil.cpu_percent(interval=None, percpu=True)
    except Exception:
        pass
    while True:
        try:
            per_core = psutil.cpu_percent(interval=1.0, percpu=True)
            if per_core:
                last_cpu_percent = int(round(sum(per_core) / len(per_core)))
            else:
                last_cpu_percent = int(round(psutil.cpu_percent(interval=None)))
            last_ram_percent = int(round(psutil.virtual_memory().percent))
        except Exception:
            time.sleep(1.0)

threading.Thread(target=cpu_monitor_thread, daemon=True).start()
threading.Thread(target=gpu_monitor_thread, daemon=True).start()
threading.Thread(target=monitor_brightness_thread, daemon=True).start()
threading.Thread(target=audio_and_discord_thread, daemon=True).start()
threading.Thread(target=obs_monitor_thread, daemon=True).start()
threading.Thread(target=commhub_monitor_thread, daemon=True).start()

# =========================================================================
# IKONY ZEWNETRZNE & KONFIGURACJA
# =========================================================================
def find_system_app_icon(app_name):
    app_clean = "".join(c for c in app_name.lower().strip() if c.isalnum() or c in "._-")
    if not app_clean:
        return None
    local_path = os.path.join(APP_ICON_DIR, f"{app_clean}.png")
    if os.path.isfile(local_path) and os.path.getsize(local_path) > 0:
        return local_path
    cache_key = f"appicon:{app_clean}"
    now = time.time()
    with media_lock:
        if cache_key in media_failed_until:
            if now < media_failed_until[cache_key]:
                return None
            media_failed_until.pop(cache_key, None)
        if cache_key in media_in_flight:
            return None
        media_in_flight.add(cache_key)

    def _worker():
        tmp_path = f"{local_path}.tmp.{threading.get_ident()}"
        succeeded = False
        try:
            q = app_name.lower().strip().replace("'", "").replace('"', '')
            cmd = (
                f"find /usr/share/icons /var/lib/flatpak/exports/share/icons "
                f"~/.local/share/icons ~/.local/share/flatpak/exports/share/icons "
                f"-type f -iname '*{q}*.png' 2>/dev/null | grep -iE '128|256|64|512' | head -n 1"
            )
            icon_file = subprocess.check_output(cmd, shell=True, text=True, timeout=3.0).strip()
            if not icon_file:
                cmd2 = (
                    f"find /usr/share/icons /var/lib/flatpak/exports/share/icons "
                    f"~/.local/share/icons ~/.local/share/flatpak/exports/share/icons "
                    f"-type f -iname '*{q}*.png' 2>/dev/null | head -n 1"
                )
                icon_file = subprocess.check_output(cmd2, shell=True, text=True, timeout=3.0).strip()
            if icon_file and os.path.isfile(icon_file):
                im = Image.open(icon_file).convert("RGBA")
                im.thumbnail((128, 128), Image.Resampling.LANCZOS)
                im.save(tmp_path, format="PNG")
                os.replace(tmp_path, local_path)
                succeeded = True
        except Exception:
            pass
        finally:
            if os.path.exists(tmp_path):
                try: os.remove(tmp_path)
                except Exception: pass
            with media_lock:
                media_in_flight.discard(cache_key)
                if succeeded:
                    media_failed_until.pop(cache_key, None)
                else:
                    media_failed_until[cache_key] = time.time() + 600.0
            if succeeded:
                invalidate_cache()
                request_deck_refresh(force=False)

    try:
        media_executor.submit(_worker)
    except Exception:
        with media_lock:
            media_in_flight.discard(cache_key)
    return None

def get_steam_image(app_id):
    safe_id = "".join(c for c in str(app_id) if c.isdigit())
    if not safe_id:
        return None
    local_path = os.path.join(STEAM_DIR, f"steam_{safe_id}.png")
    legacy_jpg = os.path.join(STEAM_DIR, f"steam_{safe_id}.jpg")
    if os.path.isfile(legacy_jpg) and os.path.getsize(legacy_jpg) > 0:
        return legacy_jpg
    url = f"https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/{safe_id}/header.jpg"
    return download_image_async(f"steam:{safe_id}", [url], local_path, fail_ttl=600.0, timeout=2.5)

def get_favicon_path(url):
    try:
        p = urlparse(url)
        domain = p.netloc if p.netloc else p.path
        if not domain:
            return None
        dc = "".join(c for c in domain if c.isalnum() or c in "._-").strip()
        if not dc:
            return None
        lp = os.path.join(FAVICON_DIR, f"fav_{dc}.png")
        urls = [
            f"https://www.google.com/s2/favicons?domain={domain}&sz=64",
            f"https://icons.duckduckgo.com/ip3/{domain}.ico"
        ]
        return download_image_async(f"fav:{dc}", urls, lp, fail_ttl=600.0, timeout=2.5)
    except Exception:
        return None

def get_custom_image_path(img_path):
    if not img_path:
        return None
    s = str(img_path).strip()
    if s.startswith(("http://", "https://")):
        lp = os.path.join(CUSTOM_ICON_DIR, f"{hashlib.md5(s.encode('utf-8')).hexdigest()}.png")
        return download_image_async(f"custom:{s}", [s], lp, fail_ttl=300.0, timeout=3.0)
    if os.path.isfile(s) and os.path.getsize(s) > 0:
        return s
    return None

# =========================================================================
# MOBILNY STREAM DECK — PROFILE, HASŁO JEDNORAZOWE, QR SVG
# =========================================================================
def hash_mobile_password(plain, salt=None):
    s = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", str(plain).encode("utf-8"), s.encode("utf-8"), 120000).hex()
    return f"{s}${dk}"

def verify_mobile_password(plain, stored_hash):
    if not stored_hash or "$" not in stored_hash:
        return False
    salt, expected = stored_hash.split("$", 1)
    candidate = hashlib.pbkdf2_hmac("sha256", str(plain or "").encode("utf-8"), salt.encode("utf-8"), 120000).hex()
    return hmac.compare_digest(candidate, expected)

def get_lan_ip():
    custom_host = str(mobile_config.get("public_host", "") or "").strip()
    if custom_host:
        return custom_host
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(0.3)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        if ip and not ip.startswith("127."):
            return ip
    except Exception:
        pass
    try:
        ip = socket.gethostbyname(socket.gethostname())
        if ip and not ip.startswith("127."):
            return ip
    except Exception:
        pass
    return "127.0.0.1"

def get_mobile_url():
    ip = get_lan_ip()
    port = int(mobile_config.get("port", 5000) or 5000)
    return f"http://{ip}:{port}/mobile"

def issue_mobile_token(user_agent=""):
    raw_token = secrets.token_urlsafe(32)
    tok_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    with config_lock:
        tokens = mobile_config.setdefault("tokens", [])
        tokens.append({
            "hash": tok_hash,
            "ua": str(user_agent or "")[:80],
            "created": int(time.time())
        })
        if len(tokens) > 25:
            mobile_config["tokens"] = tokens[-25:]
    save_config()
    return raw_token

def is_valid_mobile_token(raw_token):
    if not raw_token:
        return False
    tok_hash = hashlib.sha256(str(raw_token).encode("utf-8")).hexdigest()
    with config_lock:
        for entry in mobile_config.get("tokens", []):
            h = entry.get("hash", "") if isinstance(entry, dict) else ""
            if h and hmac.compare_digest(h, tok_hash):
                return True
    return False

def revoke_mobile_token(raw_token):
    if not raw_token:
        return
    tok_hash = hashlib.sha256(str(raw_token).encode("utf-8")).hexdigest()
    with config_lock:
        mobile_config["tokens"] = [
            e for e in mobile_config.get("tokens", [])
            if isinstance(e, dict) and e.get("hash") != tok_hash
        ]
    save_config()

def is_local_request():
    addr = str(request.remote_addr or "")
    return addr in ("127.0.0.1", "::1", "::ffff:127.0.0.1")

def generate_qr_svg(data_url):
    if HAS_QRCODE:
        qr = qrcode.QRCode(version=None, error_correction=qrcode.constants.ERROR_CORRECT_M, box_size=1, border=2)
        qr.add_data(data_url)
        qr.make(fit=True)
        matrix = qr.get_matrix()
        size = len(matrix)
        rects = []
        for y, row in enumerate(matrix):
            for x, val in enumerate(row):
                if val:
                    rects.append(f'<rect x="{x}" y="{y}" width="1" height="1"/>')
        return (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" '
            f'shape-rendering="crispEdges" style="background:#ffffff;border-radius:10px;">'
            f'<rect width="{size}" height="{size}" fill="#ffffff"/>'
            f'<g fill="#11111b">{"".join(rects)}</g></svg>'
        )
    safe_url = str(data_url).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 220">'
        '<rect width="220" height="220" rx="12" fill="#1e1e2e" stroke="#45475a"/>'
        '<text x="110" y="96" text-anchor="middle" fill="#cdd6f4" font-size="13" font-family="sans-serif">Brak pakietu qrcode</text>'
        f'<text x="110" y="122" text-anchor="middle" fill="#89b4fa" font-size="10" font-family="monospace">{safe_url[:32]}</text>'
        '<text x="110" y="148" text-anchor="middle" fill="#a6adc8" font-size="10" font-family="sans-serif">pip install qrcode</text>'
        '</svg>'
    )

def slugify_mobile_profile_id(name):
    raw = (name or "").strip().lower()
    tr_map = str.maketrans("ąćęłńóśźż ", "acelnoszz_")
    raw = raw.translate(tr_map)
    slug = "".join(c for c in raw if c.isalnum() or c in "_-")[:24].strip("_-")
    return slug or f"profil_{int(time.time())}"

def make_empty_mobile_page(count):
    return {k: {"command": "", "image_path": "", "label": ""} for k in range(max(1, int(count)))}

def normalize_mobile_profile(pid, pdata):
    p = pdata if isinstance(pdata, dict) else {}
    cols = max(2, min(8, int(p.get("cols", 4) or 4)))
    rows = max(2, min(6, int(p.get("rows", 2) or 2)))
    total_keys = cols * rows
    dtype = "tablet" if str(p.get("device_type", "phone")).lower() == "tablet" else "phone"
    theme_val = str(p.get("theme", "") or "")
    if theme_val not in THEMES: theme_val = ""
    pack_val = str(p.get("icon_pack", "") or "")
    if pack_val not in ICON_PACKS: pack_val = ""
    ib_mode_val = str(p.get("infobar_mode", "") or "")
    if ib_mode_val not in INFOBAR_MODES: ib_mode_val = ""
    ib_text_val = str(p.get("infobar_text", "") or "")[:32]
    raw_pages = p.get("pages") if isinstance(p.get("pages"), dict) else {}
    pages = {}
    for pk, pv in raw_pages.items():
        if not str(pk).isdigit() or not isinstance(pv, dict):
            continue
        pidx = int(pk)
        pdict = {}
        for k in range(total_keys):
            kv = pv.get(str(k)) if str(k) in pv else pv.get(k)
            if isinstance(kv, dict):
                pdict[k] = {
                    "command": str(kv.get("command", "") or ""),
                    "image_path": str(kv.get("image_path", "") or ""),
                    "label": str(kv.get("label", "") or "")
                }
            else:
                pdict[k] = {"command": "", "image_path": "", "label": ""}
        pages[pidx] = pdict
    if not pages:
        pages[0] = make_empty_mobile_page(total_keys)
    return {
        "id": pid,
        "name": str(p.get("name", pid.capitalize()))[:32] or pid.capitalize(),
        "device_type": dtype,
        "cols": cols,
        "rows": rows,
        "mirror_hardware": bool(p.get("mirror_hardware", False)),
        "theme": theme_val,
        "icon_pack": pack_val,
        "show_infobar": bool(p.get("show_infobar", True)),
        "infobar_mode": ib_mode_val,
        "infobar_text": ib_text_val,
        "pages": pages
    }

def _build_seeded_mobile_page(cols, rows, extras):
    total = cols * rows
    page0 = make_empty_mobile_page(total)
    hw0 = button_configs.get(0, {})
    for k in range(min(8, total)):
        src = hw0.get(k)
        if isinstance(src, dict):
            page0[k] = {
                "command": str(src.get("command", "") or ""),
                "image_path": str(src.get("image_path", "") or ""),
                "label": str(src.get("label", "") or "")
            }
    for offset, cmd in enumerate(extras):
        idx = 8 + offset
        if idx < total and not page0[idx]["command"]:
            page0[idx] = {"command": cmd, "image_path": "", "label": ""}
    return page0

def ensure_default_mobile_profiles():
    global mobile_profiles
    if not mobile_profiles:
        mobile_profiles = {
            "mirror": normalize_mobile_profile("mirror", {
                "name": "Kopia Stream Deck Neo (4×2)",
                "device_type": "phone",
                "cols": 4,
                "rows": 2,
                "mirror_hardware": True,
                "show_infobar": True,
                "pages": {0: make_empty_mobile_page(8)}
            }),
            "phone": normalize_mobile_profile("phone", {
                "name": "Telefon (3×4)",
                "device_type": "phone",
                "cols": 3,
                "rows": 4,
                "mirror_hardware": False,
                "show_infobar": True,
                "pages": {0: _build_seeded_mobile_page(3, 4, ["WIDGET:CLOCK", "WIDGET:CPU", "WIDGET:MIC", "COMM:INBOX"])}
            }),
            "tablet": normalize_mobile_profile("tablet", {
                "name": "Tablet (5×3)",
                "device_type": "tablet",
                "cols": 5,
                "rows": 3,
                "mirror_hardware": False,
                "show_infobar": True,
                "pages": {0: _build_seeded_mobile_page(5, 3, ["WIDGET:CLOCK", "WIDGET:CPU", "WIDGET:RAM", "WIDGET:MIC", "COMM:INBOX", "MEDIA:PLAYPAUSE", "SYS:AUDIO"])}
            })
        }

def _ensure_mobile_password():
    if not mobile_config.get("password_hash"):
        pin = f"{secrets.randbelow(900000) + 100000}"
        mobile_config["password_display"] = pin
        mobile_config["password_hash"] = hash_mobile_password(pin)

def load_config():
    global button_configs, folders, active_folder, folder_pages, total_pages, current_theme, custom_accent, current_icon_pack, infobar_mode, infobar_text, infobar_notify_enabled, infobar_notify_duration, main_font_size, sub_font_size, deck_brightness, obs_config, commhub_config, mobile_config, mobile_profiles
    with config_lock:
        _load_config_unlocked()

def _load_config_unlocked():
    global button_configs, folders, active_folder, folder_pages, total_pages, current_theme, custom_accent, current_icon_pack, infobar_mode, infobar_text, infobar_notify_enabled, infobar_notify_duration, main_font_size, sub_font_size, deck_brightness, obs_config, commhub_config, mobile_config, mobile_profiles
    folders = {}
    active_folder = None
    folder_pages = {}
    mobile_profiles = {}
    if os.path.exists(CONFIG_FILE):
        try:
            with open(CONFIG_FILE, 'r', encoding='utf-8') as f:
                raw = json.load(f)
                main_font_size = int(raw.get("main_font_size", 32))
                sub_font_size = int(raw.get("sub_font_size", 14))
                loaded_bri = int(raw.get("deck_brightness", 50))
                deck_brightness = max(15, min(100, loaded_bri)) if loaded_bri < 5 else min(100, loaded_bri)
                current_theme = raw.get("theme", "white")
                if current_theme not in THEMES: current_theme = "white"
                custom_accent = sanitize_hex_color(raw.get("custom_accent", ""))
                current_icon_pack = raw.get("icon_pack", "classic")
                if current_icon_pack not in ICON_PACKS: current_icon_pack = "classic"
                infobar_mode = raw.get("infobar_mode", "clock_page")
                if infobar_mode not in INFOBAR_MODES: infobar_mode = "clock_page"
                infobar_text = str(raw.get("infobar_text", ""))
                infobar_notify_enabled = bool(raw.get("infobar_notify_enabled", True))
                try:
                    infobar_notify_duration = max(0, min(120, int(raw.get("infobar_notify_duration", 12))))
                except Exception:
                    infobar_notify_duration = 12
                if isinstance(raw.get("obs"), dict):
                    obs_config["host"] = str(raw["obs"].get("host", "127.0.0.1"))
                    obs_config["port"] = int(raw["obs"].get("port", 4455))
                    obs_config["password"] = str(raw["obs"].get("password", ""))
                if isinstance(raw.get("commhub"), dict):
                    commhub_config["host"] = str(raw["commhub"].get("host", "127.0.0.1"))
                    commhub_config["port"] = int(raw["commhub"].get("port", 17321))
                if isinstance(raw.get("mobile"), dict):
                    mc = raw["mobile"]
                    mobile_config["enabled"] = bool(mc.get("enabled", True))
                    try:
                        mobile_config["port"] = max(1024, min(65535, int(mc.get("port", 5000))))
                    except Exception:
                        mobile_config["port"] = 5000
                    mobile_config["public_host"] = str(mc.get("public_host", "") or "").strip()
                    mobile_config["password_hash"] = str(mc.get("password_hash", "") or "")
                    mobile_config["password_display"] = str(mc.get("password_display", "") or "")
                    raw_toks = mc.get("tokens")
                    mobile_config["tokens"] = [t for t in raw_toks if isinstance(t, dict) and t.get("hash")] if isinstance(raw_toks, list) else []
                raw_mprofs = raw.get("mobile_profiles")
                if isinstance(raw_mprofs, dict):
                    for pid, pdata in raw_mprofs.items():
                        safe_pid = slugify_mobile_profile_id(pid)
                        if safe_pid and isinstance(pdata, dict):
                            mobile_profiles[safe_pid] = normalize_mobile_profile(safe_pid, pdata)
                raw_folders = raw.get("folders")
                if isinstance(raw_folders, dict):
                    for fid, f_data in raw_folders.items():
                        if not isinstance(f_data, dict):
                            continue
                        safe_fid = str(fid).strip().lower()
                        if not safe_fid or safe_fid == "back":
                            continue
                        ft = str(f_data.get("theme", "") or "")
                        if ft not in THEMES: ft = ""
                        fp = str(f_data.get("icon_pack", "") or "")
                        if fp not in ICON_PACKS: fp = ""
                        fm = str(f_data.get("infobar_mode", "") or "")
                        if fm not in INFOBAR_MODES: fm = ""
                        ipreset = str(f_data.get("icon_preset", "folder") or "folder")
                        if ipreset not in FOLDER_ICON_PRESETS: ipreset = "folder"
                        folders[safe_fid] = {
                            "name": str(f_data.get("name", safe_fid.capitalize()))[:24] or safe_fid.capitalize(),
                            "icon_preset": ipreset,
                            "theme": ft,
                            "custom_accent": sanitize_hex_color(f_data.get("custom_accent", "")),
                            "icon_pack": fp,
                            "infobar_mode": fm,
                            "infobar_text": str(f_data.get("infobar_text", "") or "")[:32],
                            "pages": f_data.get("pages") if isinstance(f_data.get("pages"), dict) else {}
                        }
                        ensure_folder_has_back_button(safe_fid)
                pages_raw = raw["pages"] if "pages" in raw else raw
                button_configs = {int(p): {int(k): v for k, v in keys.items()} for p, keys in pages_raw.items() if str(p).isdigit()}
                for p in button_configs:
                    for k in range(8):
                        if k not in button_configs[p]:
                            button_configs[p][k] = {"command": "", "image_path": "", "label": ""}
                        button_configs[p][k].setdefault("label", "")
                        button_configs[p][k].setdefault("image_path", "")
                        button_configs[p][k].setdefault("command", "")
                if button_configs:
                    total_pages = len(button_configs)
                    _ensure_mobile_password()
                    ensure_default_mobile_profiles()
                    return
        except Exception as e:
            print(f"[CFG] Błąd odczytu: {e}")

    total_pages = 3
    current_theme = "white"
    custom_accent = ""
    current_icon_pack = "classic"
    infobar_mode = "clock_page"
    infobar_text = ""
    infobar_notify_enabled = True
    infobar_notify_duration = 12
    deck_brightness = 50
    button_configs = {p: {k: {"command": "", "image_path": "", "label": ""} for k in range(8)} for p in range(total_pages)}
    _ensure_mobile_password()
    ensure_default_mobile_profiles()

def save_config():
    with config_lock:
        tmp_path = f"{CONFIG_FILE}.tmp.{os.getpid()}"
        try:
            payload = {
                "version": APP_VERSION,
                "theme": current_theme,
                "custom_accent": custom_accent,
                "icon_pack": current_icon_pack,
                "infobar_mode": infobar_mode,
                "infobar_text": infobar_text,
                "infobar_notify_enabled": infobar_notify_enabled,
                "infobar_notify_duration": infobar_notify_duration,
                "main_font_size": main_font_size,
                "sub_font_size": sub_font_size,
                "deck_brightness": deck_brightness,
                "obs": obs_config,
                "commhub": commhub_config,
                "mobile": mobile_config,
                "mobile_profiles": mobile_profiles,
                "folders": folders,
                "pages": button_configs
            }
            with open(tmp_path, 'w', encoding='utf-8') as f:
                json.dump(payload, f, indent=4, ensure_ascii=False)
                f.flush()
            os.replace(tmp_path, CONFIG_FILE)
        except Exception as e:
            print(f"[CFG] Błąd zapisu: {e}")
            if os.path.exists(tmp_path):
                try: os.remove(tmp_path)
                except Exception: pass

# =========================================================================
# DOLNY EKRANIK (INFOBAR 248x58) — RENDEROWANIE + WYSYŁANIE SET_SCREEN_IMAGE
# =========================================================================
def get_infobar_signature():
    now = datetime.now()
    eff_mode = get_effective_infobar_mode()
    eff_text = get_effective_infobar_text()
    eff_theme = get_effective_theme()
    eff_accent = get_effective_custom_accent()
    eff_pack = get_effective_icon_pack()
    eff_page = get_active_page_idx()
    eff_total = get_active_total_pages()
    f_name = folders[active_folder]["name"] if (active_folder and active_folder in folders) else ""
    cpu_v = last_cpu_percent if eff_mode in ("stats", "clock_stats") else 0
    ram_v = last_ram_percent if eff_mode == "stats" else 0
    gpu_v = last_gpu_stats[0]["util"] if (last_gpu_stats and eff_mode in ("stats", "clock_stats")) else 0
    alert_on = is_commhub_alert_active()
    call = get_active_incoming_call()
    call_sig = (call.get("id"), call.get("service"), call.get("callerName"), call.get("callType")) if call else None
    with commhub_lock:
        ch_conn = commhub_state["connected"]
        ch_unread = commhub_state["total_unread"]
        ch_dnd = commhub_state["dnd"]
        ch_svcs = tuple((s.get("id"), int(s.get("unreadCount", 0) or 0)) for s in commhub_state.get("services", []))
        ch_top = commhub_state["notifications"][0].get("chatName", "") if commhub_state["notifications"] else ""
        alert_sig = (commhub_infobar_alert["service"], commhub_infobar_alert["chatName"], commhub_infobar_alert["ts"]) if alert_on else None
    return (
        _ctx_folder(), f_name,
        eff_mode, eff_text, infobar_notify_enabled, eff_theme, eff_accent, eff_pack,
        eff_page, eff_total,
        now.strftime("%H:%M"), now.strftime("%d.%m.%Y"),
        cpu_v, ram_v, gpu_v,
        obs_state["connected"], obs_state["recording"], obs_state["streaming"], obs_state["scene"],
        audio_state["mic_muted"], discord_state["muted"], discord_state["deafened"],
        ch_conn, ch_unread, ch_dnd, ch_svcs, ch_top, alert_on, alert_sig, call_sig
    )

def draw_page_dots(draw, w, y, theme):
    t_pages = get_active_total_pages()
    p_idx = get_active_page_idx()
    dots = min(t_pages, 10)
    if dots <= 1:
        return
    r = 3
    gap = 12
    total_w = (dots - 1) * gap
    sx = w // 2 - total_w // 2
    for i in range(dots):
        cx = sx + i * gap
        if i == p_idx:
            draw.rounded_rectangle([cx - 6, y - r, cx + 6, y + r], radius=3, fill=theme["fg"])
        else:
            draw.ellipse([cx - r, y - r, cx + r, y + r], fill=theme["muted"])

def draw_commhub_service_logo(draw, svc_id, cx, cy, r, dim=False):
    svc = (svc_id or "").strip().lower()
    col = "#585b70" if dim else get_commhub_service_color(svc)
    if svc == "messenger":
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=col)
        draw.polygon([
            (cx - int(r * 0.56), cy + int(r * 0.48)),
            (cx - int(r * 0.66), cy + int(r * 1.00)),
            (cx - int(r * 0.06), cy + int(r * 0.72))
        ], fill=col)
        bolt = [
            (cx - int(r * 0.48), cy + int(r * 0.16)),
            (cx - int(r * 0.05), cy - int(r * 0.40)),
            (cx + int(r * 0.06), cy - int(r * 0.04)),
            (cx + int(r * 0.48), cy - int(r * 0.16)),
            (cx + int(r * 0.05), cy + int(r * 0.40)),
            (cx - int(r * 0.06), cy + int(r * 0.04))
        ]
        draw.polygon(bolt, fill="white")
    elif svc == "whatsapp":
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=col)
        draw.polygon([
            (cx - int(r * 0.62), cy + int(r * 0.44)),
            (cx - int(r * 0.94), cy + int(r * 0.96)),
            (cx - int(r * 0.14), cy + int(r * 0.78))
        ], fill=col)
        ring_r = max(4, int(r * 0.72))
        draw.ellipse([cx - ring_r, cy - ring_r, cx + ring_r, cy + ring_r], outline="white", width=max(2, int(r * 0.14)))
        draw.polygon([
            (cx - int(r * 0.48), cy + int(r * 0.34)),
            (cx - int(r * 0.68), cy + int(r * 0.72)),
            (cx - int(r * 0.18), cy + int(r * 0.56))
        ], fill="white")
        inner_r = max(3, int(r * 0.56))
        draw.ellipse([cx - inner_r, cy - inner_r, cx + inner_r, cy + inner_r], fill=col)
        hr = max(3, int(r * 0.44))
        draw.arc([cx - hr, cy - hr, cx + hr, cy + hr], 25, 230, fill="white", width=max(2, int(r * 0.18)))
        draw.ellipse([cx - int(r * 0.38), cy - int(r * 0.34), cx - int(r * 0.12), cy - int(r * 0.08)], fill="white")
        draw.ellipse([cx + int(r * 0.10), cy + int(r * 0.10), cx + int(r * 0.36), cy + int(r * 0.36)], fill="white")
    elif svc == "telegram":
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=col)
        draw.polygon([
            (cx - int(r * 0.62), cy + int(r * 0.04)),
            (cx + int(r * 0.52), cy - int(r * 0.44)),
            (cx + int(r * 0.24), cy + int(r * 0.48)),
            (cx - int(r * 0.14), cy + int(r * 0.16))
        ], fill="white")
        draw.polygon([
            (cx - int(r * 0.16), cy + int(r * 0.16)),
            (cx + int(r * 0.42), cy - int(r * 0.32)),
            (cx - int(r * 0.02), cy + int(r * 0.34))
        ], fill="#585b70" if dim else "#d2e9f7")
    elif svc == "discord":
        # Charakterystyczna główka Clyde z zaokrąglonymi uszami i wcięciem u dołu
        pad = max(3, int(r * 0.92))
        draw.rounded_rectangle([cx - r, cy - int(r * 0.85), cx + r, cy + int(r * 0.85)], radius=max(4, int(r * 0.38)), fill=col)
        draw.polygon([
            (cx - int(pad * 0.82), cy + int(pad * 0.44)),
            (cx - int(pad * 0.66), cy - int(pad * 0.48)),
            (cx - int(pad * 0.34), cy - int(pad * 0.60)),
            (cx - int(pad * 0.22), cy - int(pad * 0.46)),
            (cx + int(pad * 0.22), cy - int(pad * 0.46)),
            (cx + int(pad * 0.34), cy - int(pad * 0.60)),
            (cx + int(pad * 0.66), cy - int(pad * 0.48)),
            (cx + int(pad * 0.82), cy + int(pad * 0.44)),
            (cx + int(pad * 0.46), cy + int(pad * 0.60)),
            (cx + int(pad * 0.30), cy + int(pad * 0.42)),
            (cx - int(pad * 0.30), cy + int(pad * 0.42)),
            (cx - int(pad * 0.46), cy + int(pad * 0.60))
        ], fill="white")
        er = max(2, int(r * 0.17))
        draw.ellipse([cx - int(r * 0.32) - er, cy + int(r * 0.02) - er, cx - int(r * 0.32) + er, cy + int(r * 0.02) + er], fill=col)
        draw.ellipse([cx + int(r * 0.32) - er, cy + int(r * 0.02) - er, cx + int(r * 0.32) + er, cy + int(r * 0.02) + er], fill=col)
    elif svc == "instagram":
        draw.rounded_rectangle([cx - r, cy - r, cx + r, cy + r], radius=max(5, int(r * 0.45)), fill=col)
        br = max(4, int(r * 0.68))
        draw.rounded_rectangle([cx - br, cy - br, cx + br, cy + br], radius=max(3, int(r * 0.30)), outline="white", width=max(2, int(r * 0.14)))
        ir = max(3, int(r * 0.34))
        draw.ellipse([cx - ir, cy - ir, cx + ir, cy + ir], outline="white", width=max(2, int(r * 0.14)))
        fr = max(1, int(r * 0.10))
        draw.ellipse([cx + int(r * 0.38) - fr, cy - int(r * 0.38) - fr, cx + int(r * 0.38) + fr, cy - int(r * 0.38) + fr], fill="white")
    elif svc == "teams":
        sec_col = "#585b70" if dim else "#7B83EB"
        back_col = "#45475a" if dim else "#5059C9"
        # Druga osoba po prawej (ciemniejsza)
        draw.ellipse([cx + int(r * 0.30), cy - int(r * 0.62), cx + int(r * 0.80), cy - int(r * 0.12)], fill=back_col)
        draw.rounded_rectangle([cx + int(r * 0.14), cy - int(r * 0.04), cx + int(r * 0.92), cy + int(r * 0.72)], radius=max(3, int(r * 0.28)), fill=back_col)
        # Główna osoba na środku-prawo (jaśniejsza)
        draw.ellipse([cx - int(r * 0.04), cy - int(r * 0.82), cx + int(r * 0.56), cy - int(r * 0.22)], fill=sec_col)
        draw.rounded_rectangle([cx - int(r * 0.18), cy - int(r * 0.14), cx + int(r * 0.72), cy + int(r * 0.80)], radius=max(3, int(r * 0.32)), fill=sec_col)
        # Kafelek z literą T po lewej
        draw.rounded_rectangle([cx - int(r * 0.92), cy - int(r * 0.52), cx + int(r * 0.26), cy + int(r * 0.66)], radius=max(3, int(r * 0.25)), fill=col, outline="#181825", width=1)
        draw.text((cx - int(r * 0.33), cy + int(r * 0.07)), "T", font=get_font(max(12, int(r * 0.95))), fill="white", anchor="mm")
    else:
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=col)
        draw.text((cx, cy), (svc[:2] or "?").upper(), font=get_font(max(10, int(r * 0.85))), fill="white", anchor="mm")

def render_infobar_pil(size=(248, 58)):
    eff_theme = get_effective_theme()
    eff_pack = get_effective_icon_pack()
    eff_mode = get_effective_infobar_mode()
    eff_text = get_effective_infobar_text()
    eff_page = get_active_page_idx()
    eff_total = get_active_total_pages()
    ctx_f = _ctx_folder()
    in_folder = bool(ctx_f and ctx_f in folders)
    folder_obj = folders.get(ctx_f) if in_folder else None

    theme = get_effective_theme_dict()
    fg, bg, card, muted, alert = theme["fg"], theme["bg"], theme["card"], theme["muted"], theme["alert"]
    w, h = size
    image = Image.new("RGB", (w, h), "black" if eff_mode == "off" else bg)
    draw = ImageDraw.Draw(image)
    now = datetime.now()

    call = get_active_incoming_call()
    if call:
        c_svc = str(call.get("service") or "discord").lower()
        c_name = str(call.get("callerName") or call.get("serviceName") or "Połączenie")
        draw.rectangle([0, 0, w, h], fill="#11131d")
        draw.rounded_rectangle([1, 1, w - 2, h - 2], radius=10, fill="#181b28", outline="#22c55e", width=2)
        draw.rounded_rectangle([4, 6, 62, h - 7], radius=8, fill="#16a34a")
        draw.text((33, 21), "◀", font=get_font(12), fill="white", anchor="mm")
        draw.text((33, 38), "ODBIERZ", font=get_font(10), fill="white", anchor="mm")
        draw.rounded_rectangle([w - 63, 6, w - 5, h - 7], radius=8, fill="#dc2626")
        draw.text((w - 34, 21), "▶", font=get_font(12), fill="white", anchor="mm")
        draw.text((w - 34, 38), "ODRZUĆ", font=get_font(10), fill="white", anchor="mm")
        draw_commhub_service_logo(draw, c_svc, 80, h // 2, 11)
        draw.text((139, 20), c_name[:11], font=get_font(13), fill="white", anchor="mm")
        sub_c = "Wideo..." if call.get("callType") == "video" else "Dzwoni..."
        draw.text((139, 39), sub_c, font=get_font(10), fill="#86efac", anchor="mm")
        return image

    if eff_mode == "off":
        return image

    if is_commhub_alert_active():
        with commhub_lock:
            a_svc = commhub_infobar_alert["service"] or "messenger"
            a_name = commhub_infobar_alert["chatName"] or a_svc.capitalize()
            a_body = commhub_infobar_alert["body"] or ""
            a_total = commhub_state["total_unread"]
        svc_col = get_commhub_service_color(a_svc)
        draw.rounded_rectangle([2, 2, w - 3, h - 3], radius=10, fill=card, outline=svc_col, width=2)
        draw.rounded_rectangle([4, 8, 9, h - 9], radius=2, fill=svc_col)
        draw_commhub_service_logo(draw, a_svc, 30, h // 2 - 2, 16)
        max_name_len = 16 if a_total > 1 else 19
        draw.text((54, 18), a_name[:max_name_len], font=get_font(15), fill="white", anchor="lm")
        sub_txt = (a_body[:24] if a_body else f"{a_svc.capitalize()} • nowa wiadomość")
        draw.text((54, 38), sub_txt, font=get_font(11), fill=fg if eff_theme != "white" else "#bac2de", anchor="lm")
        if a_total > 1:
            cnt_s = str(min(99, a_total))
            draw.rounded_rectangle([w - 30, 6, w - 6, 24], radius=7, fill="#ff3b30")
            draw.text((w - 18, 15), cnt_s, font=get_font(10), fill="white", anchor="mm")
        return image

    acc2 = theme.get("accent2", fg)
    if eff_pack == "classic":
        draw.rounded_rectangle([2, 2, w - 3, h - 3], radius=8, outline=blend_hex(muted, fg, 0.35), width=2)
    elif eff_pack in ("filled", "minimal"):
        draw.rounded_rectangle([2, 2, w - 3, h - 3], radius=10, fill=card, outline=blend_hex(muted, fg, 0.45), width=2)
    elif eff_pack == "pixel":
        draw.rectangle([2, 2, w - 3, h - 3], outline=blend_hex(muted, fg, 0.45), width=2)
        for cx, cy in [(4, 4), (w - 8, 4), (4, h - 8), (w - 8, h - 8)]:
            draw.rectangle([cx, cy, cx + 3, cy + 3], fill=fg)
    elif eff_pack == "gauges":
        draw.rounded_rectangle([2, 2, w - 3, h - 3], radius=14, outline=muted, width=2)
        draw.line([4, h // 2 - 8, 4, h // 2 + 8], fill=fg, width=3)
        draw.line([w - 5, h // 2 - 8, w - 5, h // 2 + 8], fill=acc2, width=3)
    elif eff_pack == "neon":
        draw.rounded_rectangle([1, 1, w - 2, h - 2], radius=10, outline=blend_hex(bg, fg, 0.38), width=4)
        draw.rounded_rectangle([3, 3, w - 4, h - 4], radius=9, outline=fg, width=1)
    elif eff_pack == "glass":
        for yy in range(3, h - 3):
            frac = (yy - 3) / max(1, h - 7)
            col_row = blend_hex(blend_hex(card, fg, 0.38), bg, frac)
            draw.line([4, yy, w - 5, yy], fill=col_row)
        draw.rectangle([6, 4, w - 7, max(8, int(h * 0.30))], fill=blend_hex(card, "#ffffff", 0.16))
        draw.rounded_rectangle([2, 2, w - 3, h - 3], radius=10, outline=fg, width=2)
    elif eff_pack == "cyber":
        cut = 9
        poly = [(cut, 2), (w - cut - 1, 2), (w - 2, cut), (w - 2, h - cut - 1), (w - cut - 1, h - 2), (cut, h - 2), (2, h - cut - 1), (2, cut)]
        draw.polygon(poly, fill=card, outline=fg)
        draw.line([cut + 4, 4, cut + 22, 4], fill=acc2, width=2)
        draw.line([w - cut - 22, h - 4, w - cut - 4, h - 4], fill=acc2, width=2)
    elif eff_pack == "badge":
        draw.rounded_rectangle([2, 2, w - 3, h - 3], radius=18, fill=blend_hex(card, fg, 0.25), outline=fg, width=2)
    elif eff_pack == "bold":
        draw.rounded_rectangle([2, 2, w - 3, h - 3], radius=8, fill=card, outline=fg, width=3)
        draw.rectangle([5, 4, w - 6, 7], fill=fg)
    elif eff_pack == "cyberpunk":
        cut = 11
        poly = [(2, 2), (w - cut - 1, 2), (w - 2, cut), (w - 2, h - 2), (cut, h - 2), (2, h - cut - 1)]
        draw.polygon(poly, fill=card)
        scan_c = blend_hex(card, bg, 0.45)
        for yy in range(6, h - 5, 4):
            lx = 4 if yy < h - cut - 1 else 4 + (yy - (h - cut - 1))
            rx = w - 5 if yy > cut else w - 5 - (cut - yy)
            if rx > lx:
                draw.line([lx, yy, rx, yy], fill=scan_c, width=1)
        ghost = [(px + 2, py + 1) for px, py in poly]
        draw.line(ghost + [ghost[0]], fill=acc2, width=1)
        draw.line(poly + [poly[0]], fill=fg, width=2)
        draw.line([6, 6, 12, 18], fill=acc2, width=3)
        draw.line([12, 6, 18, 18], fill=fg, width=2)
        draw.line([w - 18, h - 6, w - 12, h - 18], fill=acc2, width=3)
        draw.line([w - 12, h - 6, w - 6, h - 18], fill=fg, width=2)

    if eff_mode == "clock_page":
        draw.text((w // 2, 19), now.strftime("%H:%M"), font=get_font(26), fill=fg, anchor="mm")
        draw.text((28, 19), now.strftime("%d.%m"), font=get_font(12), fill=muted if eff_theme == "white" else fg, anchor="mm")
        if obs_state["connected"] and obs_state["streaming"]:
            draw.rounded_rectangle([w - 58, 10, w - 10, 28], radius=5, fill="#ff3b30")
            draw.text((w - 34, 19), "LIVE", font=get_font(11), fill="white", anchor="mm")
        elif obs_state["connected"] and obs_state["recording"]:
            draw.rounded_rectangle([w - 58, 10, w - 10, 28], radius=5, fill="#ff3b30")
            draw.text((w - 34, 19), "REC", font=get_font(11), fill="white", anchor="mm")
        elif audio_state["mic_muted"]:
            draw.rounded_rectangle([w - 58, 10, w - 10, 28], radius=5, fill=alert)
            draw.text((w - 34, 19), "MUTE", font=get_font(11), fill="white", anchor="mm")
        elif commhub_state["connected"] and commhub_state["total_unread"] > 0:
            cnt_txt = f"MSG {min(99, commhub_state['total_unread'])}"
            top_svc = None
            with commhub_lock:
                for n in commhub_state.get("notifications", []):
                    if n.get("unread") and n.get("service"):
                        top_svc = n["service"]
                        break
            pill_col = get_commhub_service_color(top_svc) if top_svc else "#0084FF"
            draw.rounded_rectangle([w - 64, 10, w - 8, 28], radius=5, fill=pill_col)
            draw.text((w - 36, 19), cnt_txt, font=get_font(11), fill="white", anchor="mm")
        elif folder_obj:
            f_badge = folder_obj["name"][:8]
            draw.rounded_rectangle([w - 72, 10, w - 8, 28], radius=5, fill=card, outline=fg, width=1)
            draw.text((w - 40, 19), f_badge, font=get_font(10), fill=fg, anchor="mm")
        else:
            draw.text((w - 28, 19), f"P{eff_page + 1}/{eff_total}", font=get_font(12), fill=muted if eff_theme == "white" else fg, anchor="mm")
        if folder_obj and eff_total <= 1:
            draw.text((w // 2, h - 10), f"FOLDER: {folder_obj['name'][:18]}", font=get_font(10), fill=fg, anchor="mm")
        else:
            draw_page_dots(draw, w, h - 10, theme)

    elif eff_mode == "clock_comms":
        with commhub_lock:
            ch_conn = commhub_state["connected"]
            ch_dnd = commhub_state["dnd"]
            svcs_list = commhub_state.get("services", [])
            svc_map = {s.get("id"): s for s in svcs_list}
            top_sender = ""
            for n in commhub_state.get("notifications", []):
                if n.get("unread"):
                    top_sender = n.get("chatName") or ""
                    break
        draw.text((40, 22), now.strftime("%H:%M"), font=get_font(22), fill=fg, anchor="mm")
        draw.line([80, 8, 80, 38], fill=muted, width=1)
        if not ch_conn:
            draw.text((164, 22), "COMMHUB OFF", font=get_font(12), fill=muted, anchor="mm")
        else:
            candidates = [
                ("messenger", "M", "MSG", "#0084FF"),
                ("whatsapp", "W", "WA", "#25D366"),
                ("teams", "T", "TMS", "#6264A7"),
                ("discord", "D", "DC", "#5865F2"),
            ]
            active_pills = []
            for sid, short_l, long_l, col_hex in candidates:
                s_obj = svc_map.get(sid)
                if s_obj and s_obj.get("enabled", True):
                    active_pills.append((short_l, long_l, int(s_obj.get("unreadCount", 0) or 0), col_hex))
            if not active_pills:
                active_pills = [("M", "MSG", 0, "#0084FF"), ("W", "WA", 0, "#25D366")]

            n_pills = len(active_pills)
            area_x1, area_x2 = 86, 244
            gap = 4
            pill_w = (area_x2 - area_x1 - gap * (n_pills - 1)) // n_pills
            for idx_p, (short_l, long_l, cnt, active_col) in enumerate(active_pills):
                x1 = area_x1 + idx_p * (pill_w + gap)
                x2 = x1 + pill_w
                lbl = long_l if n_pills <= 2 else short_l
                c_col = active_col if cnt > 0 else muted
                draw.rounded_rectangle([x1, 8, x2, 34], radius=6, fill=c_col if cnt > 0 else card, outline=c_col, width=1)
                draw.text(((x1 + x2) // 2, 21), f"{lbl} {cnt}", font=get_font(12 if n_pills <= 2 else 10), fill="white" if cnt > 0 else fg, anchor="mm")
            if ch_dnd:
                draw.text((40, 42), "DND", font=get_font(9), fill=alert, anchor="mm")
            elif top_sender:
                draw.text((165, 41), top_sender[:16], font=get_font(9), fill=fg, anchor="mm")
        draw_page_dots(draw, w, h - 7, theme)

    elif eff_mode == "clock_stats":
        cpu_v = last_cpu_percent
        gpu = last_gpu_stats[0] if last_gpu_stats else {"name": "GPU", "util": 0, "color": fg}
        draw.text((54, 22), now.strftime("%H:%M"), font=get_font(24), fill=fg, anchor="mm")
        draw.line([108, 10, 108, 38], fill=muted, width=1)
        draw.text((146, 15), "CPU", font=get_font(10), fill=muted if eff_theme == "white" else fg, anchor="mm")
        draw.text((146, 30), f"{cpu_v}%", font=get_font(15), fill=alert if cpu_v > 85 else fg, anchor="mm")
        draw.text((208, 15), gpu["name"][:4], font=get_font(10), fill=gpu["color"], anchor="mm")
        draw.text((208, 30), f"{int(gpu['util'])}%", font=get_font(15), fill=gpu["color"], anchor="mm")
        draw_page_dots(draw, w, h - 9, theme)

    elif eff_mode == "stats":
        cpu_v = last_cpu_percent
        ram_v = last_ram_percent
        gpu = last_gpu_stats[0] if last_gpu_stats else {"name": "GPU", "util": 0, "color": "#76b900"}
        items = [
            ("CPU", cpu_v, alert if cpu_v > 85 else fg),
            ("RAM", ram_v, alert if ram_v > 85 else "#89b4fa"),
            (gpu["name"][:4], int(gpu["util"]), gpu["color"])
        ]
        col_w = w // 3
        for idx, (lbl, val, col) in enumerate(items):
            cx = idx * col_w + col_w // 2
            draw.text((cx, 13), f"{lbl} {val}%", font=get_font(12), fill=col, anchor="mm")
            bx1, bx2 = idx * col_w + 10, (idx + 1) * col_w - 10
            draw.rounded_rectangle([bx1, 26, bx2, 34], radius=3, fill=bg if eff_pack in ("filled", "minimal") else muted)
            fw = int((bx2 - bx1) * max(0, min(100, val)) / 100.0)
            if fw > 2:
                draw.rounded_rectangle([bx1, 26, bx1 + fw, 34], radius=3, fill=col)
        draw_page_dots(draw, w, h - 9, theme)

    elif eff_mode == "obs_discord":
        draw.text((40, 22), now.strftime("%H:%M"), font=get_font(18), fill=fg, anchor="mm")
        draw.line([80, 10, 80, 38], fill=muted, width=1)
        if obs_state["connected"]:
            if obs_state["streaming"]: obs_txt, obs_col = "OBS LIVE", "#ff3b30"
            elif obs_state["recording"]: obs_txt, obs_col = "OBS REC", "#ff3b30"
            else: obs_txt, obs_col = (obs_state["scene"][:10] or "OBS OK"), "#a6e3a1"
        else:
            obs_txt, obs_col = "OBS OFF", muted
        draw.text((134, 22), obs_txt, font=get_font(13), fill=obs_col, anchor="mm")
        dc_txt = "DEAF" if discord_state["deafened"] else ("MUTE" if discord_state["muted"] else "MIC ON")
        dc_col = alert if (discord_state["deafened"] or discord_state["muted"]) else "#5865F2"
        draw.text((212, 22), dc_txt, font=get_font(12), fill=dc_col, anchor="mm")
        draw_page_dots(draw, w, h - 9, theme)

    elif eff_mode == "custom":
        txt = (eff_text.strip() or (f"📁 {folder_obj['name']}" if folder_obj else f"Stream Deck Neo v{APP_VERSION}"))[:22]
        draw.text((38, 21), now.strftime("%H:%M"), font=get_font(16), fill=fg, anchor="mm")
        draw.line([74, 10, 74, 34], fill=muted, width=1)
        draw.text((158, 21), txt, font=get_font(14), fill=fg, anchor="mm")
        draw_page_dots(draw, w, h - 9, theme)

    return image

def update_infobar_image(d, force=False):
    global deck, infobar_last_sig, infobar_supported
    if not d or not infobar_supported:
        return
    if not hasattr(d, "set_screen_image"):
        infobar_supported = False
        return

    sig = get_infobar_signature()
    if not force:
        with cache_lock:
            if infobar_last_sig == sig:
                return

    try:
        fmt = d.screen_image_format() if hasattr(d, "screen_image_format") else {}
        size = fmt.get("size", (248, 58))
        if not size or size[0] <= 0 or size[1] <= 0:
            infobar_supported = False
            return

        img = render_infobar_pil(size=size)
        if hasattr(PILHelper, "to_native_screen_format"):
            native_img = PILHelper.to_native_screen_format(d, img)
        else:
            buf = io.BytesIO()
            img.rotate(180).save(buf, format="JPEG", quality=95)
            native_img = buf.getvalue()
    except Exception as e:
        print(f"[INFOBAR] Błąd renderowania paska: {e}")
        return

    try:
        with deck_lock:
            d.set_screen_image(native_img)
        with cache_lock:
            infobar_last_sig = sig
    except (TransportError, OSError) as e:
        print(f"[USB] Utracono połączenie USB podczas odświeżania Infobaru: {e}")
        try:
            with deck_lock: d.close()
        except Exception: pass
        deck = None
        invalidate_cache()
    except Exception as e:
        print(f"[INFOBAR] Urządzenie odrzuciło aktualizację ekranu ({e}) — pomijam bez restartu.")
        infobar_supported = False

# =========================================================================
# SILNIK 5 ZESTAWÓW IKON (CLASSIC / FILLED / GAUGES / PIXEL / MINIMAL)
# =========================================================================
PIXEL_SPRITES = {
    "mic": ["....111....", "...11111...", "...11111...", "...11111...", "...11111...", ".1..111..1.", ".1.......1.", "..1111111..", ".....1.....", ".....1.....", "...11111..."],
    "speaker": ["......11...", ".....111..1", "..111111...", "..111111.1.", "..111111..1", "..111111.1.", "..111111...", ".....111..1", "......11..."],
    "headphones": ["...11111...", "..1.....1..", ".1.......1.", ".1.......1.", "111.....111", "111.....111", "111.....111", "111.....111", ".11.....11."],
    "sun": [".....1.....", ".1...1...1.", "..1.111.1..", "...11111...", "11.11111.11", "...11111...", "..1.111.1..", ".1...1...1.", ".....1....."],
    "moon": ["....1111...", "..1111.....", ".1111......", ".111.......", ".111.......", ".111.......", ".1111......", "..1111.....", "....1111..."],
    "playpause": ["1.......1.1", "11......1.1", "111.....1.1", "1111....1.1", "11111...1.1", "1111....1.1", "111.....1.1", "11......1.1", "1.......1.1"],
    "lock": ["...11111...", "..1.....1..", "..1.....1..", ".111111111.", ".111111111.", ".1111.1111.", ".1111.1111.", ".111111111.", ".111111111."],
    "camera": ["...11111...", ".111111111.", ".11.....11.", ".11.111.11.", ".11.1.1.11.", ".11.111.11.", ".11.....11.", ".111111111."],
    "discord": ["..11...11..", ".111111111.", "11111111111", "111.111.111", "11111111111", "11111111111", ".111...111.", "..1.....1.."],
    "rec": ["...11111...", "..1111111..", ".111111111.", ".111111111.", ".111111111.", ".111111111.", ".111111111.", "..1111111..", "...11111..."],
    "stream": ["..1111111..", ".1.......1.", "1..11111..1", "..1.....1..", "....111....", "....111....", "....111...."],
    "replay": ["...11111...", "..1.....1..", ".1......111", ".1.......1.", ".1.........", ".1.......1.", "..1.....1..", "...11111..."],
    "scene": ["11111111111", "1.1.1.1.1.1", "11111111111", "1.........1", "1..11111..1", "1.........1", "11111111111"],
    "monitor": ["11111111111", "1.........1", "1..1...1..1", "1...1.1...1", "1....1....1", "1...1.1...1", "1..1...1..1", "1.........1", "11111111111", "....111....", "..1111111.."],
    "input": ["11111111111", "1.........1", "1....1....1", "1.111111..1", "1....1....1", "1.........1", "11111111111"],
    "sleep": ["11111......", "...1.......", "..1...1111.", ".1......1..", "11111..1...", "......1111."],
    "text": ["11111111111", "1.........1", "1.1111111.1", "1.........1", "1.11111...1", "1.........1", "11111111111"],
    "key": [".111111111.", "1.........1", "1.11.1.11.1", "1.1.11.1..1", "1.........1", ".111111111."],
    "terminal": ["11111111111", "1.........1", "1.1.......1", "1..1......1", "1...1.....1", "1..1......1", "1.1..1111.1", "1.........1", "11111111111"],
    "vol_up": ["....11.....", "....11.....", "....11.....", "1111111111.", "1111111111.", "....11.....", "....11.....", "....11....."],
    "vol_down": ["...........", "...........", "...........", "1111111111.", "1111111111.", "...........", "..........."],
    "chat": ["..1111111..", ".1.......1.", "1..1.1.1..1", "1.........1", ".1.......1.", "..111.111..", ".11........"],
    "bell": ["....111....", "...11111...", "...11111...", "..1111111..", ".111111111.", "11111111111", "....111...."],
    "folder": ["11111......", "11111111111", "1.........1", "1.........1", "1.........1", "1.........1", "11111111111"],
    "back": ["....11.....", "..111......", "1111111111.", "..111....1.", "....11...1.", ".........1.", "..11111111."],
    "check": [".........11", "........111", ".......111.", "11....111..", "111..111...", ".111111....", "..1111....."],
    "messenger": ["..1111111..", ".1111.1111.", "111.111.111", "11.11111.11", "111.111.111", ".1111.1111.", "..1111111..", ".11........"],
    "whatsapp": ["..1111111..", ".1.......1.", "1..11.....1", "1..1.1....1", "1...111...1", ".1....11.1.", "..1111111..", ".11........"],
    "teams": ["111111..11.", "11..11.1111", "11..11..11.", "111111.1111", "111111.1111", ".......1111"],
    "telegram": ["........11.", "......1111.", "....111.11.", "11111..11..", "...11.11...", "....111...."],
    "instagram": [".111111111.", "1.......1.1", "1..11111..1", "1..1...1..1", "1..11111..1", "1.........1", ".111111111."],
    "hand": ["..1.1.1.1..", "..1.1.1.1..", ".11.1.1.11.", ".111111111.", ".111111111.", "..1111111..", "...11111..."],
    "hangup": ["..1111111..", ".111111111.", "111.....111", "11.......11"],
    "gamepad": [".111111111.", "11.1...1.11", "1.111.1.1.1", "11.1...1.11", "111.....111", "11.......11"],
    "window_share": ["11111111111", "1.1.......1", "11111111111", "1....1....1", "1...111...1", "1....1....1", "11111111111"]
}

def draw_pixel_sprite(draw, name, cx, cy, scale, color, strike_color=None):
    rows = PIXEL_SPRITES.get(name)
    if not rows: return
    h_px, w_px = len(rows) * scale, len(rows[0]) * scale
    x0, y0 = int(cx - w_px // 2), int(cy - h_px // 2)
    for r_i, row in enumerate(rows):
        for c_i, ch in enumerate(row):
            if ch == '1':
                draw.rectangle([x0 + c_i * scale, y0 + r_i * scale, x0 + (c_i + 1) * scale - 1, y0 + (r_i + 1) * scale - 1], fill=color)
    if strike_color:
        for i in range(max(len(rows), len(rows[0]))):
            draw.rectangle([x0 + i * scale, y0 + i * scale, x0 + (i + 1) * scale - 1, y0 + (i + 1) * scale - 1], fill=strike_color)

def draw_sun_icon(draw, cx, cy, r_core, r_in, r_out, color, width=2, filled=False):
    if filled: draw.ellipse([cx - r_core, cy - r_core, cx + r_core, cy + r_core], fill=color)
    else: draw.ellipse([cx - r_core, cy - r_core, cx + r_core, cy + r_core], outline=color, width=width)
    for angle_deg in range(0, 360, 45):
        rad = math.radians(angle_deg)
        draw.line([cx + r_in * math.cos(rad), cy + r_in * math.sin(rad), cx + r_out * math.cos(rad), cy + r_out * math.sin(rad)], fill=color, width=width)

def draw_moon_icon(draw, cx, cy, r, color, bg_color):
    draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=color)
    offset = int(r * 0.45)
    draw.ellipse([cx - r + offset, cy - r - int(offset * 0.3), cx + r + offset, cy + r - int(offset * 0.3)], fill=bg_color)

def draw_pack_backdrop(draw, w, h, theme, accent_color=None, led_color=None):
    pack = get_effective_icon_pack()
    acc = accent_color or theme["fg"]
    acc2 = theme.get("accent2", theme["fg"])
    bg, card, muted, fg = theme["bg"], theme["card"], theme["muted"], theme["fg"]
    if pack == "classic":
        draw.rounded_rectangle([4, 4, w - 5, h - 5], radius=12, outline=blend_hex(muted, acc, 0.40), width=2)
        draw.rectangle([18, 4, w - 19, 6], fill=acc)
    elif pack == "filled":
        draw.rounded_rectangle([4, 4, w - 5, h - 5], radius=14, fill=card, outline=acc, width=2)
        draw.line([14, 7, w - 15, 7], fill=blend_hex(card, "#ffffff", 0.14), width=1)
    elif pack == "gauges":
        draw.ellipse([5, 5, w - 6, h - 6], outline=muted, width=2)
        draw.arc([5, 5, w - 6, h - 6], 210, 330, fill=acc, width=3)
        draw.arc([5, 5, w - 6, h - 6], 45, 135, fill=acc2, width=2)
    elif pack == "pixel":
        draw.rectangle([3, 3, w - 4, h - 4], outline=blend_hex(muted, acc, 0.45), width=2)
        draw.rectangle([5, 5, w - 6, h - 6], outline=blend_hex(bg, card, 0.65), width=1)
        for cx, cy in [(5, 5), (w - 9, 5), (5, h - 9), (w - 9, h - 9)]:
            draw.rectangle([cx, cy, cx + 3, cy + 3], fill=acc)
    elif pack == "minimal":
        draw.rounded_rectangle([4, 4, w - 5, h - 5], radius=10, fill=card, outline=muted, width=1)
        draw.rectangle([12, 6, w - 26, 10], fill=acc)
        lc = led_color or acc
        draw.ellipse([w - 20, 7, w - 7, 20], fill=blend_hex(card, lc, 0.35))
        draw.ellipse([w - 18, 9, w - 9, 18], fill=lc)
    elif pack == "neon":
        draw.rounded_rectangle([3, 3, w - 4, h - 4], radius=14, outline=blend_hex(bg, acc, 0.32), width=6)
        draw.rounded_rectangle([4, 4, w - 5, h - 5], radius=13, outline=blend_hex(bg, acc, 0.68), width=3)
        draw.rounded_rectangle([5, 5, w - 6, h - 6], radius=12, outline=acc, width=1)
        br = 10
        for sx, sy, dx, dy in [(6, 6, 1, 1), (w - 7, 6, -1, 1), (6, h - 7, 1, -1), (w - 7, h - 7, -1, -1)]:
            draw.line([sx, sy, sx + dx * br, sy], fill=fg, width=2)
            draw.line([sx, sy, sx, sy + dy * br], fill=fg, width=2)
    elif pack == "glass":
        top_c = blend_hex(card, acc, 0.40)
        for yy in range(6, h - 6):
            frac = (yy - 6) / max(1, h - 13)
            row_c = blend_hex(top_c, card, frac * 1.4) if frac < 0.55 else blend_hex(card, bg, (frac - 0.55) / 0.45)
            draw.line([7, yy, w - 8, yy], fill=row_c)
        draw.rounded_rectangle([8, 6, w - 9, max(12, int(h * 0.30))], radius=8, fill=blend_hex(card, "#ffffff", 0.16))
        draw.rounded_rectangle([4, 4, w - 5, h - 5], radius=14, outline=acc, width=2)
        draw.line([18, h - 7, w - 19, h - 7], fill=acc2, width=2)
    elif pack == "cyber":
        cut = 13
        poly = [(cut, 4), (w - cut - 1, 4), (w - 5, cut), (w - 5, h - cut - 1), (w - cut - 1, h - 5), (cut, h - 5), (4, h - cut - 1), (4, cut)]
        draw.polygon(poly, fill=card, outline=acc)
        dot_c = blend_hex(card, muted, 0.65)
        for gx in range(16, w - 12, 16):
            for gy in range(16, h - 12, 16):
                draw.rectangle([gx, gy, gx + 1, gy + 1], fill=dot_c)
        draw.line([cut + 1, 5, w - cut - 2, 5], fill=blend_hex(card, acc, 0.65), width=1)
        draw.rectangle([w - cut - 14, 8, w - cut - 8, 11], fill=acc2)
        draw.rectangle([w - cut - 6, 8, w - cut - 1, 11], fill=acc)
    elif pack == "badge":
        draw.rounded_rectangle([8, 6, w - 9, h - 10], radius=24, fill=blend_hex(card, acc, 0.30), outline=acc, width=3)
        draw.rounded_rectangle([12, 10, w - 13, h - 14], radius=20, outline=blend_hex(card, acc, 0.55), width=1)
    elif pack == "bold":
        draw.rounded_rectangle([4, 4, w - 5, h - 5], radius=10, fill=card, outline=acc, width=3)
        draw.rectangle([5, 5, w - 6, 13], fill=acc)
        draw.rectangle([5, h - 10, w - 6, h - 6], fill=blend_hex(bg, acc, 0.35))
    elif pack == "cyberpunk":
        cut = 15
        poly = [(4, 4), (w - cut - 1, 4), (w - 5, cut), (w - 5, h - 5), (cut, h - 5), (4, h - cut - 1)]
        draw.polygon(poly, fill=card)
        scan_c = blend_hex(card, bg, 0.45)
        for yy in range(8, h - 7, 4):
            lx = 6 if yy < h - cut - 1 else 6 + (yy - (h - cut - 1))
            rx = w - 7 if yy > cut else w - 7 - (cut - yy)
            if rx > lx:
                draw.line([lx, yy, rx, yy], fill=scan_c, width=1)
        ghost = [(px + 2, py + 1) for px, py in poly]
        draw.line(ghost + [ghost[0]], fill=acc2, width=1)
        draw.line(poly + [poly[0]], fill=acc, width=2)
        draw.rectangle([5, 5, 26, 10], fill=acc2)
        draw.polygon([(w - 15, h - 6), (w - 6, h - 6), (w - 6, h - 15)], fill=acc2)
        draw.line([w - cut - 11, 7, w - cut - 6, 13], fill=acc, width=2)
        draw.line([w - cut - 5, 7, w - cut, 13], fill=acc, width=2)

def draw_meter_widget(draw, w, h, val_pct, title, value_color, theme, extra_icon=None):
    pack = get_effective_icon_pack()
    fg, bg, card, muted = theme["fg"], theme["bg"], theme["card"], theme["muted"]
    acc2 = theme.get("accent2", value_color)
    pct = max(0, min(100, int(val_pct)))

    if pack == "classic":
        draw_pack_backdrop(draw, w, h, theme, accent_color=value_color)
        if extra_icon == "sun":
            draw_sun_icon(draw, w // 2, int(h * 0.22), 4, 7, 10, value_color, width=2)
            draw.text((w // 2, int(h * 0.54)), f"{pct}%", font=get_font(int(main_font_size * 0.85)), fill=value_color, anchor="mm")
            draw.text((w // 2, int(h * 0.82)), title, font=get_font(sub_font_size), fill=fg, anchor="mm")
        else:
            draw.text((w // 2, h // 2 - 8), f"{pct}%", font=get_font(main_font_size), fill=value_color, anchor="mm")
            draw.text((w // 2, h // 2 + 20), title, font=get_font(sub_font_size), fill=fg, anchor="mm")
    elif pack == "filled":
        draw_pack_backdrop(draw, w, h, theme, accent_color=value_color)
        draw.text((w // 2, int(h * 0.22)), title, font=get_font(max(10, sub_font_size - 1)), fill=fg, anchor="mm")
        draw.text((w // 2, int(h * 0.52)), f"{pct}%", font=get_font(int(main_font_size * 0.85)), fill=value_color, anchor="mm")
        bx1, bx2, by1, by2 = 12, w - 12, h - 18, h - 10
        draw.rounded_rectangle([bx1, by1, bx2, by2], radius=4, fill=bg)
        fill_w = int((bx2 - bx1) * pct / 100.0)
        if fill_w > 2: draw.rounded_rectangle([bx1, by1, bx1 + fill_w, by2], radius=4, fill=value_color)
    elif pack == "gauges":
        bbox = [8, 8, w - 9, h - 9]
        draw.arc(bbox, 135, 45, fill=muted, width=7)
        if pct > 0:
            end_deg = (135 + max(3, int(270 * pct / 100.0))) % 360
            draw.arc(bbox, 135, end_deg, fill=value_color, width=7)
        draw.text((w // 2, h // 2 - 2), f"{pct}%", font=get_font(int(main_font_size * 0.72)), fill=value_color, anchor="mm")
        draw.text((w // 2, h - 14), title, font=get_font(max(10, sub_font_size - 2)), fill=fg, anchor="mm")
    elif pack == "pixel":
        draw_pack_backdrop(draw, w, h, theme, accent_color=value_color)
        draw.text((w // 2, int(h * 0.24)), title, font=get_font(max(10, sub_font_size - 1)), fill=fg, anchor="mm")
        draw.text((w // 2, int(h * 0.52)), f"{pct}%", font=get_font(int(main_font_size * 0.78)), fill=value_color, anchor="mm")
        blocks, bw, gap = 8, 7, 2
        lit = int(round(pct / 100.0 * blocks))
        sx = (w - (blocks * bw + (blocks - 1) * gap)) // 2
        for i in range(blocks):
            draw.rectangle([sx + i * (bw + gap), h - 18, sx + i * (bw + gap) + bw - 1, h - 10], fill=value_color if i < lit else muted)
    elif pack == "minimal":
        draw_pack_backdrop(draw, w, h, theme, accent_color=value_color, led_color=value_color)
        draw.text((w // 2, int(h * 0.44)), f"{pct}%", font=get_font(int(main_font_size * 0.9)), fill=value_color, anchor="mm")
        draw.text((w // 2, int(h * 0.78)), title, font=get_font(sub_font_size), fill=fg, anchor="mm")
    elif pack == "neon":
        draw_pack_backdrop(draw, w, h, theme, accent_color=value_color)
        draw.text((w // 2, int(h * 0.25)), title, font=get_font(max(10, sub_font_size - 2)), fill=fg, anchor="mm")
        draw.text((w // 2, int(h * 0.52)), f"{pct}%", font=get_font(int(main_font_size * 0.80)), fill=value_color, anchor="mm")
        segs, sw, gap = 6, 9, 3
        lit = int(round(pct / 100.0 * segs))
        sx = (w - (segs * sw + (segs - 1) * gap)) // 2
        for i in range(segs):
            sc = value_color if i < lit else blend_hex(bg, value_color, 0.22)
            draw.rounded_rectangle([sx + i * (sw + gap), h - 20, sx + i * (sw + gap) + sw - 1, h - 12], radius=2, fill=sc)
    elif pack == "glass":
        draw_pack_backdrop(draw, w, h, theme, accent_color=value_color)
        draw.text((w // 2, int(h * 0.24)), title, font=get_font(max(10, sub_font_size - 1)), fill="white", anchor="mm")
        draw.text((w // 2, int(h * 0.52)), f"{pct}%", font=get_font(int(main_font_size * 0.82)), fill=value_color, anchor="mm")
        bx1, bx2, by1, by2 = 14, w - 14, h - 20, h - 11
        draw.rounded_rectangle([bx1, by1, bx2, by2], radius=4, fill=blend_hex(bg, card, 0.45), outline=blend_hex(card, "#ffffff", 0.25), width=1)
        fill_w = int((bx2 - bx1) * pct / 100.0)
        if fill_w > 3:
            draw.rounded_rectangle([bx1, by1, bx1 + fill_w, by2], radius=4, fill=value_color)
            draw.line([bx1 + 2, by1 + 2, bx1 + fill_w - 2, by1 + 2], fill=blend_hex(value_color, "#ffffff", 0.45), width=1)
    elif pack == "cyber":
        draw_pack_backdrop(draw, w, h, theme, accent_color=value_color)
        draw.text((w // 2, int(h * 0.25)), title, font=get_font(max(10, sub_font_size - 2)), fill=acc2, anchor="mm")
        draw.text((w // 2, int(h * 0.53)), f"{pct}%", font=get_font(int(main_font_size * 0.78)), fill=value_color, anchor="mm")
        segs, sw, gap = 7, 7, 2
        lit = int(round(pct / 100.0 * segs))
        sx = (w - (segs * sw + (segs - 1) * gap)) // 2
        for i in range(segs):
            sc = (acc2 if i >= segs - 2 else value_color) if i < lit else blend_hex(card, muted, 0.5)
            draw.rectangle([sx + i * (sw + gap), h - 19, sx + i * (sw + gap) + sw - 1, h - 12], fill=sc)
    elif pack == "badge":
        draw_pack_backdrop(draw, w, h, theme, accent_color=value_color)
        bbox = [16, 12, w - 17, h - 22]
        draw.arc(bbox, 135, 45, fill=blend_hex(card, muted, 0.55), width=6)
        if pct > 0:
            end_deg = (135 + max(4, int(270 * pct / 100.0))) % 360
            draw.arc(bbox, 135, end_deg, fill=value_color, width=6)
        draw.text((w // 2, int(h * 0.45)), f"{pct}%", font=get_font(int(main_font_size * 0.65)), fill="white", anchor="mm")
        draw.rounded_rectangle([18, h - 22, w - 18, h - 6], radius=6, fill=value_color)
        draw.text((w // 2, h - 14), title[:8], font=get_font(10), fill="#0b0b0e", anchor="mm")
    elif pack == "bold":
        draw.rounded_rectangle([4, 4, w - 5, h - 5], radius=10, fill=card, outline=value_color, width=3)
        draw.rectangle([5, 5, w - 6, 22], fill=value_color)
        draw.text((w // 2, 13), title[:9], font=get_font(11), fill="#0b0b0e", anchor="mm")
        draw.text((w // 2, int(h * 0.53)), f"{pct}%", font=get_font(int(main_font_size * 0.88)), fill=fg, anchor="mm")
        bx1, bx2, by1, by2 = 10, w - 10, h - 17, h - 9
        draw.rectangle([bx1, by1, bx2, by2], fill=blend_hex(bg, value_color, 0.28))
        fill_w = int((bx2 - bx1) * pct / 100.0)
        if fill_w > 2:
            draw.rectangle([bx1, by1, bx1 + fill_w, by2], fill=value_color)
    elif pack == "cyberpunk":
        draw_pack_backdrop(draw, w, h, theme, accent_color=value_color)
        draw.polygon([(5, 5), (56, 5), (50, 20), (5, 20)], fill=acc2)
        draw.text((28, 12), title[:7], font=get_font(10), fill="#ffffff", anchor="mm")
        pct_txt = f"{pct}%"
        pct_font = get_font(int(main_font_size * 0.84))
        draw.text((w // 2 + 2, int(h * 0.52) + 1), pct_txt, font=pct_font, fill=acc2, anchor="mm")
        draw.text((w // 2, int(h * 0.52)), pct_txt, font=pct_font, fill=value_color, anchor="mm")
        segs, sw, gap, slant = 8, 6, 3, 3
        lit = int(round(pct / 100.0 * segs))
        sx = (w - (segs * sw + (segs - 1) * gap)) // 2
        y_top, y_bot = h - 20, h - 11
        for i in range(segs):
            x0 = sx + i * (sw + gap)
            seg_poly = [(x0 + slant, y_top), (x0 + sw + slant, y_top), (x0 + sw, y_bot), (x0, y_bot)]
            sc = (acc2 if i >= segs - 2 else value_color) if i < lit else blend_hex(card, muted, 0.55)
            draw.polygon(seg_poly, fill=sc)

def draw_minimal_button(draw, w, h, theme, big_text, sub_text, accent_color, led_color=None):
    draw_pack_backdrop(draw, w, h, theme, accent_color=accent_color, led_color=led_color or accent_color)
    draw.text((w // 2, int(h * 0.46)), big_text, font=get_font(int(main_font_size * 0.62)), fill=accent_color, anchor="mm")
    if sub_text:
        draw.text((w // 2, int(h * 0.78)), sub_text, font=get_font(max(10, sub_font_size - 1)), fill=theme["fg"], anchor="mm")

def normalize_mon_cmd(widget_type):
    if widget_type.startswith("MON:"): return widget_type
    if "monitor-brightness.sh" in widget_type:
        parts = widget_type.strip().split()
        try:
            idx = next(i for i, p in enumerate(parts) if "monitor-brightness.sh" in p)
            args = parts[idx + 1:]
            if len(args) >= 2: return "MON:" + ":".join(args)
        except Exception: pass
    return widget_type

def get_key_render_signature(page, key_idx, config):
    raw_cmd = config.get("command", "")
    cmd = normalize_mon_cmd(raw_cmd)
    ctx_f = _ctx_folder()
    scope_prefix = f"F:{ctx_f}" if ctx_f else "R"
    dyn_val, state_key = None, f"{scope_prefix}_{page}_{key_idx}"

    if cmd == "WIDGET:CLOCK":
        mode = clock_states.get(state_key, "time")
        now = datetime.now()
        dyn_val = (mode, now.strftime("%H:%M") if mode == "time" else now.strftime("%d.%m.%Y"))
    elif cmd == "WIDGET:CPU": dyn_val = last_cpu_percent
    elif cmd == "WIDGET:RAM": dyn_val = last_ram_percent
    elif cmd in ["WIDGET:GPU", "WIDGET:VRAM"]:
        idx = gpu_states.get(state_key, 0)
        gpu = last_gpu_stats[idx % len(last_gpu_stats)]
        if cmd == "WIDGET:GPU": dyn_val = (idx % len(last_gpu_stats), gpu["name"], gpu["util"], gpu["color"])
        else:
            pct = int((gpu["vram_used"] / gpu["vram_total"]) * 100) if gpu["vram_total"] > 0 else 0
            dyn_val = (idx % len(last_gpu_stats), gpu["name"], pct, gpu["color"])
    elif cmd == "WIDGET:BRIGHTNESS":
        idx = mon_states.get(state_key, 0)
        mon = last_mon_stats[idx % len(last_mon_stats)]
        dyn_val = (idx % len(last_mon_stats), mon["name"], mon["val"])
    elif cmd == "WIDGET:MIC": dyn_val = audio_state["mic_muted"]
    elif cmd == "SYS:AUDIO": dyn_val = audio_state["sink_type"]
    elif cmd.startswith("SYS:RECORD:"): dyn_val = cmd in recording_processes
    elif cmd.startswith("OBS:"):
        if cmd == "OBS:RECORD": dyn_val = (obs_state["connected"], obs_state["recording"])
        elif cmd == "OBS:STREAM": dyn_val = (obs_state["connected"], obs_state["streaming"])
        elif cmd == "OBS:REPLAY": dyn_val = (obs_state["connected"], time.time() < obs_state["replay_flash_until"])
        elif cmd.startswith("OBS:SCENE:"): dyn_val = (obs_state["connected"], obs_state["scene"] == cmd[10:].strip())
        elif cmd.startswith("OBS:MUTE:"): dyn_val = (obs_state["connected"], obs_state["mutes"].get(cmd[9:].strip(), False))
    elif cmd == "DISCORD:MUTE": dyn_val = discord_state["muted"]
    elif cmd == "DISCORD:DEAFEN": dyn_val = discord_state["deafened"]
    elif cmd.startswith("FOLDER:"):
        fid = cmd[7:].strip()
        if fid in folders:
            f_obj = folders[fid]
            dyn_val = (f_obj.get("name", ""), f_obj.get("icon_preset", "folder"))
        else:
            dyn_val = (fid, "")
    elif cmd.startswith("COMM:"):
        with commhub_lock:
            ch_conn = commhub_state["connected"]
            ch_dnd = commhub_state["dnd"]
            ch_vis = commhub_state["window_visible"]
            ch_total = commhub_state["total_unread"]
            ch_svcs = tuple((s.get("id"), int(s.get("unreadCount", 0) or 0)) for s in commhub_state.get("services", []))
            dc_info = commhub_state.get("discord", {}) or {}
            dc_vcs = dc_info.get("voiceChannels", []) or []
            dc_sig = (
                dc_info.get("inVoice"), dc_info.get("voiceChannel"), dc_info.get("voiceChannelId"),
                dc_info.get("muted"), dc_info.get("deafened"), dc_info.get("camera"),
                dc_info.get("streaming"), dc_info.get("streamingSource"), dc_info.get("detectedGame"),
                dc_info.get("currentGuildId"),
                (dc_info.get("currentAccount") or {}).get("name") if isinstance(dc_info.get("currentAccount"), dict) else None,
                tuple((v.get("id"), v.get("usersCount", 0)) for v in dc_vcs[:20])
            )
        slots = get_commhub_ordered_slots()
        slot_sig = tuple((sl["service"], sl["chatName"], sl["unreadCount"], sl.get("avatarKey")) for sl in slots[:8])
        chat_sig = None
        if cmd.startswith("COMM:CHAT:"):
            rest = cmd[10:].strip()
            svc_id, c_name = (rest.split(":", 1) + [""])[:2] if ":" in rest else ("messenger", rest)
            _, u_cnt, av_k, _ = find_commhub_chat_match(svc_id, c_name)
            chat_sig = (svc_id.strip().lower(), c_name.strip().lower(), u_cnt, av_k)
        dyn_val = (ch_conn, ch_dnd, ch_vis, ch_total, ch_svcs, slot_sig, chat_sig, dc_sig)

    return (active_folder, page, raw_cmd, config.get("image_path", ""), config.get("label", ""), get_effective_theme(), get_effective_custom_accent(), get_effective_icon_pack(), main_font_size, sub_font_size, dyn_val)

def draw_commhub_unread_badge(draw, w, count, fill_col="#ff3b30"):
    if not count or int(count) <= 0:
        return
    txt = str(count) if int(count) <= 99 else "99+"
    bw = 22 if len(txt) == 1 else (28 if len(txt) == 2 else 34)
    x2, y1 = w - 6, 6
    x1, y2 = x2 - bw, 25
    draw.rounded_rectangle([x1, y1, x2, y2], radius=9, fill=fill_col, outline="#11111b", width=2)
    draw.text(((x1 + x2) // 2, (y1 + y2) // 2), txt, font=get_font(11), fill="white", anchor="mm")

def draw_commhub_avatar(image, draw, cx, cy, r, avatar_path, fallback_name, ring_color):
    x1, y1, x2, y2 = cx - r, cy - r, cx + r, cy + r
    if avatar_path and os.path.exists(avatar_path):
        try:
            av = ImageOps.fit(Image.open(avatar_path).convert("RGBA"), (2 * r, 2 * r), Image.Resampling.LANCZOS)
            mask = Image.new("L", (2 * r, 2 * r), 0)
            ImageDraw.Draw(mask).ellipse([0, 0, 2 * r - 1, 2 * r - 1], fill=255)
            image.paste(av, (x1, y1), mask)
            draw.ellipse([x1 - 1, y1 - 1, x2 + 1, y2 + 1], outline=ring_color, width=3)
            return
        except Exception:
            pass
    draw.ellipse([x1, y1, x2, y2], fill=ring_color)
    initials = "".join([p[0] for p in (fallback_name or "?").split()[:2]]).upper() or "?"
    draw.text((cx, cy), initials[:2], font=get_font(max(13, int(r * 0.9))), fill="white", anchor="mm")

def draw_teams_corner_badge(draw, color="#6264A7", dim=False):
    col = "#585b70" if dim else color
    draw.rounded_rectangle([8, 8, 25, 25], radius=5, fill=col)
    draw.text((16, 16), "T", font=get_font(11), fill="white", anchor="mm")

def draw_microphone_icon(draw, cx, cy, r, color, filled=False, muted=False, alert_color="#ff5555"):
    cw = max(5, int(r * 0.42))
    ch = max(8, int(r * 0.68))
    draw.rounded_rectangle(
        [cx - cw, cy - ch, cx + cw, cy + int(ch * 0.35)],
        radius=cw,
        fill=color if filled else None,
        outline=color,
        width=3
    )
    cr = max(7, int(r * 0.68))
    draw.arc([cx - cr, cy - int(cr * 0.55), cx + cr, cy + int(cr * 0.72)], 0, 180, fill=color, width=3)
    draw.line([cx, cy + int(cr * 0.72), cx, cy + int(r * 0.98)], fill=color, width=3)
    draw.line([cx - int(r * 0.44), cy + int(r * 0.98), cx + int(r * 0.44), cy + int(r * 0.98)], fill=color, width=3)
    if muted:
        draw.line([cx - int(r * 0.95), cy - int(r * 0.85), cx + int(r * 0.95), cy + int(r * 0.92)], fill=alert_color, width=4)

def draw_camera_icon(draw, cx, cy, r, color, bg_color="#11111b", filled=False):
    bw = max(10, int(r * 0.78))
    bh = max(7, int(r * 0.58))
    x1, x2 = cx - int(bw * 1.15), cx + int(bw * 0.58)
    y1, y2 = cy - bh, cy + bh
    draw.rounded_rectangle([x1, y1, x2, y2], radius=5, fill=color if filled else None, outline=color, width=3)
    draw.polygon([
        (x2 + 2, cy - int(bh * 0.42)),
        (cx + int(bw * 1.22), cy - int(bh * 0.82)),
        (cx + int(bw * 1.22), cy + int(bh * 0.82)),
        (x2 + 2, cy + int(bh * 0.42))
    ], fill=color)
    lr = max(3, int(bh * 0.45))
    lcx = (x1 + x2) // 2
    draw.ellipse([lcx - lr, cy - lr, lcx + lr, cy + lr], outline=bg_color if filled else color, width=2)

def draw_raised_hand_icon(draw, cx, cy, r, color, outline_only=False):
    fill_c = None if outline_only else color
    # 4 palce u góry
    finger_specs = [
        (-0.56, -0.82, 0.12),
        (-0.20, -1.00, 0.13),
        ( 0.18, -0.95, 0.13),
        ( 0.54, -0.74, 0.12),
    ]
    for fx_off, fy_top, fw in finger_specs:
        fx = cx + int(r * fx_off)
        half_w = max(2, int(r * fw))
        draw.rounded_rectangle(
            [fx - half_w, cy + int(r * fy_top), fx + half_w, cy + int(r * 0.15)],
            radius=half_w,
            fill=color
        )
    # Dłoń (śródręcze)
    draw.rounded_rectangle(
        [cx - int(r * 0.68), cy - int(r * 0.08), cx + int(r * 0.68), cy + int(r * 0.84)],
        radius=max(4, int(r * 0.34)),
        fill=color
    )
    # Odchylony kciuk po lewej
    draw.polygon([
        (cx - int(r * 0.60), cy + int(r * 0.48)),
        (cx - int(r * 1.02), cy + int(r * 0.02)),
        (cx - int(r * 0.82), cy - int(r * 0.14)),
        (cx - int(r * 0.44), cy + int(r * 0.20))
    ], fill=color)
    # Drobne promienie akcentujące podniesioną dłoń
    draw.line([(cx - int(r * 0.82), cy - int(r * 0.70)), (cx - int(r * 1.02), cy - int(r * 0.88))], fill=color, width=2)
    draw.line([(cx + int(r * 0.82), cy - int(r * 0.66)), (cx + int(r * 1.02), cy - int(r * 0.84))], fill=color, width=2)

def draw_hangup_phone_icon(draw, cx, cy, r, color):
    # Wyraźna czerwona słuchawka skierowana w dół (klasyczna ikona rozłączania)
    draw.arc([cx - int(r * 1.08), cy - int(r * 0.42), cx + int(r * 1.08), cy + int(r * 0.88)], 190, 350, fill=color, width=max(5, int(r * 0.28)))
    # Lewe i prawe ucho słuchawki
    draw.rounded_rectangle([cx - int(r * 1.12), cy - int(r * 0.02), cx - int(r * 0.56), cy + int(r * 0.36)], radius=4, fill=color)
    draw.rounded_rectangle([cx + int(r * 0.56), cy - int(r * 0.02), cx + int(r * 1.12), cy + int(r * 0.36)], radius=4, fill=color)

def draw_gamepad_icon(draw, cx, cy, r, color, bg_color="#11111b", filled=False):
    bw = int(r * 1.15)
    bh = int(r * 0.66)
    draw.rounded_rectangle([cx - bw, cy - bh, cx + bw, cy + bh], radius=max(8, int(r * 0.52)), fill=color if filled else None, outline=color, width=3)
    det_col = bg_color if filled else color
    # Krzyżak po lewej
    dx = cx - int(bw * 0.48)
    draw.line([dx - int(r * 0.24), cy, dx + int(r * 0.24), cy], fill=det_col, width=2)
    draw.line([dx, cy - int(r * 0.24), dx, cy + int(r * 0.24)], fill=det_col, width=2)
    # Przyciski po prawej
    bx = cx + int(bw * 0.44)
    br = max(2, int(r * 0.11))
    draw.ellipse([bx - br, cy - int(r * 0.24) - br, bx + br, cy - int(r * 0.24) + br], fill=det_col)
    draw.ellipse([bx + int(r * 0.22) - br, cy - br, bx + int(r * 0.22) + br, cy + br], fill=det_col)
    draw.ellipse([bx - int(r * 0.22) - br, cy - br, bx - int(r * 0.22) + br, cy + br], fill=det_col)
    draw.ellipse([bx - br, cy + int(r * 0.24) - br, bx + br, cy + int(r * 0.24) + br], fill=det_col)

def render_widget_pil(widget_type, key_idx, page, size=(96, 96)):
    theme = get_effective_theme_dict()
    fg, bg, card, muted, alert = theme["fg"], theme["bg"], theme["card"], theme["muted"], theme["alert"]
    acc2 = theme.get("accent2", fg)
    pack = get_effective_icon_pack()
    is_filled_pack = pack in ("filled", "glass", "badge", "bold", "cyberpunk")
    image = Image.new("RGB", size, bg)
    draw = ImageDraw.Draw(image)
    w, h = size
    widget_type = normalize_mon_cmd(widget_type)
    ctx_f = _ctx_folder()
    scope_prefix = f"F:{ctx_f}" if ctx_f else "R"
    state_key = f"{scope_prefix}_{page}_{key_idx}"

    if widget_type == "FOLDER:BACK":
        c = "#f9e2af"
        if pack == "minimal":
            draw_minimal_button(draw, w, h, theme, "<--", "POWRÓT", c, led_color=c)
        elif pack == "pixel":
            draw_pack_backdrop(draw, w, h, theme, accent_color=c)
            draw_pixel_sprite(draw, "back", w // 2, int(h * 0.38), 4, c)
            draw.text((w // 2, int(h * 0.80)), "POWRÓT", font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
        else:
            draw_pack_backdrop(draw, w, h, theme, accent_color=c)
            draw.polygon([
                (w * 0.22, h * 0.36),
                (w * 0.42, h * 0.22),
                (w * 0.42, h * 0.31),
                (w * 0.72, h * 0.31),
                (w * 0.72, h * 0.56),
                (w * 0.50, h * 0.56),
                (w * 0.50, h * 0.46),
                (w * 0.62, h * 0.46),
                (w * 0.62, h * 0.41),
                (w * 0.42, h * 0.41),
                (w * 0.42, h * 0.50)
            ], fill=c)
            draw.text((w // 2, int(h * 0.80)), "POWRÓT", font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
        return image

    if widget_type.startswith("FOLDER:"):
        fid = widget_type[7:].strip()
        f_obj = folders.get(fid, {})
        f_name = (f_obj.get("name") or fid or "Folder")[:11]
        preset = f_obj.get("icon_preset", "folder")
        if preset in ("discord", "messenger", "whatsapp", "teams", "telegram", "instagram"):
            svc_col = COMMHUB_COLORS.get(preset, "#89b4fa")
            if pack == "minimal":
                glyph = {"discord": "DC", "messenger": "MSG", "whatsapp": "WA", "teams": "TMS", "telegram": "TG", "instagram": "IG"}.get(preset, "DIR")
                draw_minimal_button(draw, w, h, theme, glyph, f_name, svc_col, led_color=svc_col)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=svc_col)
                draw_pixel_sprite(draw, preset if preset in PIXEL_SPRITES else "chat", w // 2, int(h * 0.38), 4, svc_col)
                draw.text((w // 2, int(h * 0.80)), f_name, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=svc_col)
                draw_commhub_service_logo(draw, preset, w // 2, int(h * 0.39), int(w * 0.22), dim=False)
                draw.rounded_rectangle([w - 18, 8, w - 8, 16], radius=2, fill="#f9e2af")
                draw.text((w // 2, int(h * 0.81)), f_name, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
            return image
        if preset == "obs":
            c = "#a6e3a1"
            if pack == "minimal":
                draw_minimal_button(draw, w, h, theme, "OBS", f_name, c, led_color=c)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_pixel_sprite(draw, "scene", w // 2, int(h * 0.38), 4, c)
                draw.text((w // 2, int(h * 0.80)), f_name, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw.ellipse([w * 0.30, h * 0.16, w * 0.70, h * 0.56], fill=c if is_filled_pack else None, outline=c, width=3)
                draw.text((w // 2, int(h * 0.80)), f_name, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
            return image
        if preset == "audio":
            c = "#89b4fa"
            if pack == "minimal":
                draw_minimal_button(draw, w, h, theme, "AUD", f_name, c, led_color=c)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_pixel_sprite(draw, "headphones", w // 2, int(h * 0.38), 4, c)
                draw.text((w // 2, int(h * 0.80)), f_name, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw.arc([w * 0.24, h * 0.14, w * 0.76, h * 0.58], 180, 0, fill=c, width=3)
                draw.rectangle([w * 0.18, h * 0.36, w * 0.30, h * 0.58], fill=c)
                draw.rectangle([w * 0.70, h * 0.36, w * 0.82, h * 0.58], fill=c)
                draw.text((w // 2, int(h * 0.80)), f_name, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
            return image
        if preset == "games":
            c = "#cba6f7"
            if pack == "minimal":
                draw_minimal_button(draw, w, h, theme, "GAM", f_name, c, led_color=c)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_pixel_sprite(draw, "gamepad", w // 2, int(h * 0.38), 4, c)
                draw.text((w // 2, int(h * 0.80)), f_name, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_gamepad_icon(draw, w // 2, int(h * 0.40), int(w * 0.25), c, bg_color=card if is_filled_pack else bg, filled=(is_filled_pack))
                draw.text((w // 2, int(h * 0.80)), f_name, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
            return image

        c = "#f9e2af"
        if pack == "minimal":
            draw_minimal_button(draw, w, h, theme, "DIR", f_name, c, led_color=c)
        elif pack == "pixel":
            draw_pack_backdrop(draw, w, h, theme, accent_color=c)
            draw_pixel_sprite(draw, "folder", w // 2, int(h * 0.38), 4, c)
            draw.text((w // 2, int(h * 0.80)), f_name, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
        else:
            draw_pack_backdrop(draw, w, h, theme, accent_color=c)
            draw.rounded_rectangle([w * 0.18, h * 0.18, w * 0.46, h * 0.32], radius=4, fill=c)
            draw.rounded_rectangle([w * 0.18, h * 0.25, w * 0.82, h * 0.62], radius=7, fill=c if is_filled_pack else card, outline=c, width=3)
            draw.text((w // 2, int(h * 0.80)), f_name, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
        return image

    if widget_type == "WIDGET:CLOCK":
        mode = clock_states.get(state_key, "time")
        now = datetime.now()
        if pack == "gauges":
            draw.ellipse([6, 6, w - 7, h - 7], outline=muted, width=4)
            draw.arc([6, 6, w - 7, h - 7], -90, (int(now.minute * 6) - 90) % 360, fill=fg, width=4)
        elif pack == "badge":
            draw_pack_backdrop(draw, w, h, theme, accent_color=fg)
            draw.ellipse([14, 10, w - 15, h - 14], outline=blend_hex(card, fg, 0.7), width=2)
        elif pack == "bold":
            draw.rounded_rectangle([4, 4, w - 5, h - 5], radius=10, fill=card, outline=fg, width=3)
            draw.rectangle([5, 5, w - 6, 20], fill=fg)
            draw.text((w // 2, 12), "CZAS" if mode == "time" else "DATA", font=get_font(10), fill="#0b0b0e", anchor="mm")
        elif pack == "cyberpunk":
            draw_pack_backdrop(draw, w, h, theme, accent_color=fg)
            draw.polygon([(5, 5), (46, 5), (40, 19), (5, 19)], fill=acc2)
            draw.text((23, 12), "TIME" if mode == "time" else "DATE", font=get_font(10), fill="#ffffff", anchor="mm")
            bx1, bx2, by1, by2 = 16, w - 16, h - 15, h - 10
            draw.rectangle([bx1, by1, bx2, by2], fill=blend_hex(card, muted, 0.55))
            min_w = int((bx2 - bx1) * (now.minute / 59.0))
            if min_w > 2:
                draw.rectangle([bx1, by1, bx1 + min_w, by2], fill=fg)
                draw.rectangle([bx1 + max(0, min_w - 5), by1, bx1 + min_w, by2], fill=acc2)
        else:
            draw_pack_backdrop(draw, w, h, theme, accent_color=fg, led_color="#a6e3a1")
        time_y = int(h * 0.56) if pack == "bold" else (int(h * 0.53) if pack == "cyberpunk" else h // 2)
        if mode == "time":
            t_txt = now.strftime("%H:%M")
            t_font = get_font(int(main_font_size * (0.82 if pack in ("gauges", "badge") else 0.92)))
            if pack == "cyberpunk":
                draw.text((w // 2 + 2, time_y + 1), t_txt, font=t_font, fill=acc2, anchor="mm")
            draw.text((w // 2, time_y), t_txt, font=t_font, fill=fg, anchor="mm")
        else:
            d_txt, y_txt = now.strftime("%d.%m"), now.strftime("%Y")
            d_font = get_font(int(main_font_size * 0.68))
            y_font = get_font(sub_font_size)
            if pack == "cyberpunk":
                draw.text((w // 2 + 2, time_y - 7), d_txt, font=d_font, fill=acc2, anchor="mm")
                draw.text((w // 2 + 1, time_y + 15), y_txt, font=y_font, fill=acc2, anchor="mm")
            draw.text((w // 2, time_y - 8), d_txt, font=d_font, fill=fg, anchor="mm")
            draw.text((w // 2, time_y + 14), y_txt, font=y_font, fill=acc2, anchor="mm")
        return image

    if widget_type == "WIDGET:CPU":
        val = last_cpu_percent
        draw_meter_widget(draw, w, h, val, "CPU", alert if val > 85 else fg, theme)
        return image
    if widget_type == "WIDGET:RAM":
        val = last_ram_percent
        draw_meter_widget(draw, w, h, val, "RAM", alert if val > 85 else fg, theme)
        return image
    if widget_type in ["WIDGET:GPU", "WIDGET:VRAM"]:
        idx = gpu_states.get(state_key, 0)
        gpu = last_gpu_stats[idx % len(last_gpu_stats)]
        sfx = f" {idx % len(last_gpu_stats) + 1}" if len(last_gpu_stats) > 1 else ""
        if widget_type == "WIDGET:GPU":
            draw_meter_widget(draw, w, h, gpu["util"], gpu["name"] + sfx, gpu["color"], theme)
        else:
            val = int((gpu["vram_used"] / gpu["vram_total"]) * 100) if gpu["vram_total"] > 0 else 0
            draw_meter_widget(draw, w, h, val, "VRAM" + sfx, gpu["color"], theme)
        return image
    if widget_type == "WIDGET:BRIGHTNESS":
        idx = mon_states.get(state_key, 0)
        mon = last_mon_stats[idx % len(last_mon_stats)]
        draw_meter_widget(draw, w, h, mon["val"], mon["name"], "#f9e2af", theme, extra_icon="sun")
        return image

    if widget_type.startswith("OBS:"):
        conn, dim = obs_state["connected"], "#585b70"
        if widget_type == "OBS:RECORD":
            active = conn and obs_state["recording"]
            c = "#ff3b30" if active else (fg if conn else dim)
            if pack == "minimal": draw_minimal_button(draw, w, h, theme, "REC" if active else "OBS", "NAGRYWA" if active else "NAGRAJ", c, led_color="#ff3b30" if active else dim)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_pixel_sprite(draw, "rec", w // 2, int(h * 0.38), 4, c)
                draw.text((w // 2, int(h * 0.80)), "OBS REC", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw.ellipse([w * 0.30, h * 0.16, w * 0.70, h * 0.56], fill=c if (active or is_filled_pack) else None, outline=c, width=3)
                if active: draw.ellipse([w * 0.40, h * 0.26, w * 0.60, h * 0.46], fill="white")
                draw.text((w // 2, int(h * 0.78)), "OBS REC", font=get_font(sub_font_size), fill=c, anchor="mm")
            return image
        if widget_type == "OBS:STREAM":
            active = conn and obs_state["streaming"]
            c = "#ff3b30" if active else (fg if conn else dim)
            if pack == "minimal": draw_minimal_button(draw, w, h, theme, "LIVE" if active else "STRM", "ON AIR" if active else "OFFLINE", c, led_color="#ff3b30" if active else dim)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_pixel_sprite(draw, "stream", w // 2, int(h * 0.38), 4, c)
                draw.text((w // 2, int(h * 0.80)), "LIVE" if active else "STREAM", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw.arc([w * 0.20, h * 0.14, w * 0.80, h * 0.60], 200, 340, fill=c, width=3)
                draw.arc([w * 0.32, h * 0.24, w * 0.68, h * 0.52], 200, 340, fill=c, width=3)
                draw.ellipse([w * 0.44, h * 0.38, w * 0.56, h * 0.50], fill=c)
                draw.text((w // 2, int(h * 0.78)), "LIVE" if active else "STREAM", font=get_font(sub_font_size), fill=c, anchor="mm")
            return image
        if widget_type == "OBS:REPLAY":
            flashed = time.time() < obs_state["replay_flash_until"]
            c = "#a6e3a1" if flashed else ("#89b4fa" if conn else dim)
            if pack == "minimal": draw_minimal_button(draw, w, h, theme, "CLIP", "ZAPISANO" if flashed else "REPLAY", c)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_pixel_sprite(draw, "replay", w // 2, int(h * 0.38), 4, c)
                draw.text((w // 2, int(h * 0.80)), "OK!" if flashed else "REPLAY", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw.arc([w * 0.28, h * 0.16, w * 0.72, h * 0.58], 40, 320, fill=c, width=3)
                draw.polygon([(w * 0.68, h * 0.20), (w * 0.76, h * 0.32), (w * 0.60, h * 0.30)], fill=c)
                draw.text((w // 2, int(h * 0.78)), "ZAPISANO" if flashed else "REPLAY", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
            return image
        if widget_type.startswith("OBS:SCENE:"):
            sc_name = widget_type[10:].strip()
            active = conn and (obs_state["scene"] == sc_name)
            c = "#a6e3a1" if active else ("#89b4fa" if conn else dim)
            if pack == "minimal": draw_minimal_button(draw, w, h, theme, "SCN", sc_name[:10], c, led_color="#a6e3a1" if active else dim)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_pixel_sprite(draw, "scene", w // 2, int(h * 0.38), 4, c)
                draw.text((w // 2, int(h * 0.80)), sc_name[:10], font=get_font(sub_font_size - 1), fill=fg if conn else dim, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw.rectangle([w * 0.16, h * 0.18, w * 0.84, h * 0.54], fill=c if (is_filled_pack and active) else None, outline=c, width=3 if active else 2)
                draw.text((w // 2, int(h * 0.36)), "OBS", font=get_font(15), fill=bg if (is_filled_pack and active) else c, anchor="mm")
                draw.text((w // 2, int(h * 0.78)), sc_name[:10], font=get_font(sub_font_size - 1), fill=fg if conn else dim, anchor="mm")
            return image
        if widget_type.startswith("OBS:MUTE:"):
            src_name = widget_type[9:].strip()
            is_m = obs_state["mutes"].get(src_name, False)
            c = alert if is_m else ("#a6e3a1" if conn else dim)
            if pack == "minimal": draw_minimal_button(draw, w, h, theme, "MUTE" if is_m else "ON", src_name[:10], c)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_pixel_sprite(draw, "mic", w // 2, int(h * 0.38), 4, c, strike_color=alert if is_m else None)
                draw.text((w // 2, int(h * 0.80)), src_name[:10], font=get_font(sub_font_size - 1), fill=c, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw.rounded_rectangle([w * 0.40, h * 0.16, w * 0.60, h * 0.48], radius=6, fill=c if is_filled_pack else None, outline=c, width=3)
                draw.line([w * 0.50, h * 0.48, w * 0.50, h * 0.62], fill=c, width=3)
                if is_m: draw.line([w * 0.25, h * 0.14, w * 0.75, h * 0.62], fill=alert, width=4)
                draw.text((w // 2, int(h * 0.80)), src_name[:10], font=get_font(sub_font_size - 1), fill=c, anchor="mm")
            return image

    if widget_type.startswith("COMM:"):
        dim = "#585b70"
        with commhub_lock:
            ch_conn = commhub_state["connected"]
            ch_dnd = commhub_state["dnd"]
            ch_vis = commhub_state["window_visible"]
            ch_total = commhub_state["total_unread"]
            ch_svcs = {s.get("id"): s for s in commhub_state.get("services", [])}
            ch_notifs = list(commhub_state.get("notifications", []))
            ch_chats = list(commhub_state.get("chats", []))
            dc_info = dict(commhub_state.get("discord", {}) or {})
        slots = get_commhub_ordered_slots()

        if widget_type == "COMM:INBOX":
            c = "#ff3b30" if ch_total > 0 else ("#0084FF" if ch_conn else dim)
            latest_name = ""
            for n in ch_notifs:
                if n.get("unread") and n.get("chatName"):
                    latest_name = n["chatName"][:10]
                    break
            sub_lbl = latest_name if latest_name else ("CZATY" if ch_conn else "OFFLINE")
            if pack == "minimal":
                draw_minimal_button(draw, w, h, theme, str(ch_total) if ch_total > 0 else "MSG", sub_lbl, c, led_color=c)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_pixel_sprite(draw, "chat", w // 2, int(h * 0.40), 4, c)
                draw.text((w // 2, int(h * 0.80)), sub_lbl, font=get_font(sub_font_size - 1), fill=fg if ch_conn else dim, anchor="mm")
                draw_commhub_unread_badge(draw, w, ch_total)
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw.rounded_rectangle([w * 0.32, h * 0.14, w * 0.82, h * 0.48], radius=8, fill=muted, outline=c, width=2)
                is_solid = (is_filled_pack or ch_total > 0)
                draw.rounded_rectangle([w * 0.18, h * 0.24, w * 0.72, h * 0.58], radius=9, fill=c if is_solid else bg, outline=c, width=3)
                draw.polygon([(w * 0.28, h * 0.57), (w * 0.22, h * 0.68), (w * 0.40, h * 0.57)], fill=c)
                dot_c = "white" if is_solid else c
                for dx in (0.33, 0.45, 0.57):
                    draw.ellipse([w * dx - 3, h * 0.41 - 3, w * dx + 3, h * 0.41 + 3], fill=dot_c)
                draw.text((w // 2, int(h * 0.81)), sub_lbl, font=get_font(sub_font_size - 1), fill=fg if ch_conn else dim, anchor="mm")
                draw_commhub_unread_badge(draw, w, ch_total)
            return image

        if widget_type.startswith("COMM:SERVICE:"):
            svc_id = widget_type[13:].strip().lower()
            svc_obj = ch_svcs.get(svc_id, {})
            cnt = int(svc_obj.get("unreadCount", 0) or 0)
            svc_name = svc_obj.get("name") or svc_id.capitalize()
            svc_col = get_commhub_service_color(svc_id) if ch_conn else dim
            glyph = {"messenger": "M", "whatsapp": "WA", "teams": "T", "discord": "DC", "telegram": "TG", "instagram": "IG"}.get(svc_id, svc_name[:2].upper())
            if pack == "minimal":
                draw_minimal_button(draw, w, h, theme, glyph, svc_name[:10], svc_col, led_color="#ff3b30" if cnt > 0 else svc_col)
                draw_commhub_unread_badge(draw, w, cnt)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=svc_col)
                draw_pixel_sprite(draw, svc_id if svc_id in PIXEL_SPRITES else "chat", w // 2, int(h * 0.38), 4, svc_col)
                draw.text((w // 2, int(h * 0.80)), svc_name[:10], font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
                draw_commhub_unread_badge(draw, w, cnt)
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=svc_col)
                draw_commhub_service_logo(draw, svc_id, w // 2, int(h * 0.39), int(w * 0.22), dim=not ch_conn)
                draw.text((w // 2, int(h * 0.81)), svc_name[:10], font=get_font(sub_font_size - 1), fill=fg if ch_conn else dim, anchor="mm")
                draw_commhub_unread_badge(draw, w, cnt)
            return image

        if widget_type.startswith("COMM:DISCORD:"):
            raw_rest = widget_type[13:].strip()
            act = raw_rest.lower()
            blurple = "#5865F2"
            dc_live = bool(dc_info.get("streaming"))
            dc_game = dc_info.get("detectedGame") or ""
            dc_src = dc_info.get("streamingSource") or ""
            dc_in_voice = bool(dc_info.get("inVoice"))
            dc_vc_name = str(dc_info.get("voiceChannel") or "")
            dc_vc_id = str(dc_info.get("voiceChannelId") or "")
            dc_guild_id = str(dc_info.get("currentGuildId") or "")
            dc_account = dc_info.get("currentAccount") if isinstance(dc_info.get("currentAccount"), dict) else {}
            dc_vcs = dc_info.get("voiceChannels", []) or []
            dc_contacts = dc_info.get("contacts", []) or []
            dc_muted = bool(dc_info.get("muted"))
            dc_deaf = bool(dc_info.get("deafened"))
            dc_cam = bool(dc_info.get("camera"))

            if raw_rest.upper().startswith("JOIN:"):
                id_part, ch_label = parse_discord_target(raw_rest[5:])
                _, channel_id = (id_part.split("/", 1) + [""])[:2] if "/" in id_part else ("", id_part)
                disp_name = (ch_label or dc_vc_name or "GŁOS")[:10]
                is_here = dc_in_voice and (
                    (channel_id and dc_vc_id and dc_vc_id == channel_id) or
                    (ch_label and dc_vc_name and ch_label.lower() in dc_vc_name.lower())
                )
                users_cnt = 0
                for vc in dc_vcs:
                    if (channel_id and str(vc.get("id")) == channel_id) or (ch_label and str(vc.get("name", "")).lower() == ch_label.lower()):
                        users_cnt = int(vc.get("usersCount", 0) or 0)
                        break
                c = "#2eff84" if is_here else (blurple if ch_conn else dim)
                if pack == "minimal":
                    draw_minimal_button(draw, w, h, theme, "ON" if is_here else "JOIN", disp_name, c, led_color=c)
                elif pack == "pixel":
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw_pixel_sprite(draw, "speaker", w // 2, int(h * 0.38), 4, c)
                    draw.text((w // 2, int(h * 0.80)), disp_name, font=get_font(sub_font_size - 1), fill=c if is_here else fg, anchor="mm")
                else:
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    cx, cy = w // 2 - 4, int(h * 0.39)
                    draw.polygon([(cx - 14, cy - 6), (cx - 6, cy - 6), (cx + 4, cy - 15), (cx + 4, cy + 15), (cx - 6, cy + 6), (cx - 14, cy + 6)], fill=c)
                    draw.arc([cx - 2, cy - 10, cx + 14, cy + 10], 300, 60, fill=c, width=3)
                    draw.arc([cx + 1, cy - 16, cx + 22, cy + 16], 300, 60, fill=c, width=2)
                    draw.text((w // 2, int(h * 0.80)), "LIVE" if is_here and not ch_label else disp_name, font=get_font(sub_font_size - 1), fill=c if is_here else (fg if ch_conn else dim), anchor="mm")
                if users_cnt > 0:
                    draw_commhub_unread_badge(draw, w, users_cnt, fill_col="#2eff84" if is_here else "#5865F2")
                elif is_here:
                    draw.ellipse([w - 18, 8, w - 8, 18], fill="#2eff84", outline="#11111b", width=2)
                return image

            if raw_rest.upper().startswith("CALL:"):
                chat_id, chat_label = parse_discord_target(raw_rest[5:])
                disp_name = (chat_label or "DM CALL")[:10]
                av_path = None
                for ct in (ch_chats + dc_contacts):
                    if (chat_id and str(ct.get("chatId")) == chat_id) or (chat_label and str(ct.get("chatName") or ct.get("name") or "").lower() == chat_label.lower()):
                        av_path = get_commhub_avatar_path(ct.get("avatarKey"), ct.get("avatarUrl"))
                        break
                c = "#2eff84" if ch_conn else dim
                draw_pack_backdrop(draw, w, h, theme, accent_color=blurple)
                if av_path:
                    draw_commhub_avatar(image, draw, w // 2, int(h * 0.39), int(w * 0.22), av_path, disp_name, c)
                    draw.ellipse([w - 24, 8, w - 8, 24], fill="#2eff84", outline="#11111b", width=2)
                elif pack == "minimal":
                    draw_minimal_button(draw, w, h, theme, "CALL", disp_name, c, led_color=c)
                    return image
                else:
                    draw.arc([w * 0.28, h * 0.16, w * 0.72, h * 0.58], 130, 310, fill=c, width=6)
                    draw.ellipse([w * 0.26, h * 0.14, w * 0.42, h * 0.30], fill=c)
                    draw.ellipse([w * 0.58, h * 0.44, w * 0.74, h * 0.60], fill=c)
                draw.text((w // 2, int(h * 0.81)), disp_name, font=get_font(sub_font_size - 1), fill=fg if ch_conn else dim, anchor="mm")
                return image

            if raw_rest.upper().startswith("SERVER:"):
                guild_id, srv_label = parse_discord_target(raw_rest[7:])
                disp_name = (srv_label or "SERWER")[:10]
                is_cur = bool(guild_id and dc_guild_id == guild_id)
                c = "#a6e3a1" if is_cur else (blurple if ch_conn else dim)
                if pack == "minimal":
                    draw_minimal_button(draw, w, h, theme, "SRV", disp_name, c, led_color=c)
                elif pack == "pixel":
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw_pixel_sprite(draw, "discord", w // 2, int(h * 0.38), 4, c)
                    draw.text((w // 2, int(h * 0.80)), disp_name, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
                else:
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw_commhub_service_logo(draw, "discord", w // 2, int(h * 0.39), int(w * 0.22), dim=not ch_conn)
                    if is_cur:
                        draw.ellipse([w - 18, 8, w - 8, 18], fill="#2eff84", outline="#11111b", width=2)
                    draw.text((w // 2, int(h * 0.80)), disp_name, font=get_font(sub_font_size - 1), fill=c if is_cur else (fg if ch_conn else dim), anchor="mm")
                return image

            if raw_rest.upper() == "ACCOUNT" or raw_rest.upper().startswith("ACCOUNT:"):
                target_acc = raw_rest[8:].strip() if len(raw_rest) > 8 else ""
                disp_name = (target_acc or dc_account.get("name") or "KONTO DC")[:10]
                c = blurple if ch_conn else dim
                if pack == "minimal":
                    draw_minimal_button(draw, w, h, theme, "ACC", disp_name, c, led_color=c)
                else:
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw.ellipse([w * 0.36, h * 0.14, w * 0.64, h * 0.42], fill=c)
                    draw.pieslice([w * 0.22, h * 0.40, w * 0.78, h * 0.82], 180, 0, fill=c)
                    draw.text((w // 2, int(h * 0.81)), disp_name, font=get_font(sub_font_size - 1), fill=fg if ch_conn else dim, anchor="mm")
                return image

            if raw_rest.upper().startswith("SHARE_SOURCE:"):
                _, src_label = parse_discord_target(raw_rest[13:])
                disp_name = (src_label or "STREAM")[:10]
                is_str_this = bool(dc_live and src_label and dc_src and src_label.lower() in dc_src.lower())
                c = "#ff3b30" if is_str_this else (blurple if ch_conn else dim)
                if pack == "minimal":
                    draw_minimal_button(draw, w, h, theme, "LIVE" if is_str_this else "OKNO", disp_name, c, led_color=c)
                elif pack == "pixel":
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw_pixel_sprite(draw, "stream" if is_str_this else "window_share", w // 2, int(h * 0.38), 4, c)
                    draw.text((w // 2, int(h * 0.80)), disp_name, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
                else:
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw.rounded_rectangle([w * 0.18, h * 0.16, w * 0.82, h * 0.58], radius=6, fill=c if (is_filled_pack or is_str_this) else None, outline=c, width=3)
                    line_c = "white" if (is_filled_pack or is_str_this) else c
                    draw.line([w * 0.18, h * 0.28, w * 0.82, h * 0.28], fill=line_c, width=2)
                    draw.line([w * 0.50, h * 0.50, w * 0.50, h * 0.34], fill=line_c, width=3)
                    draw.polygon([(w * 0.50, h * 0.31), (w * 0.40, h * 0.42), (w * 0.60, h * 0.42)], fill=line_c)
                    draw.text((w // 2, int(h * 0.80)), "LIVE" if is_str_this and not src_label else disp_name, font=get_font(sub_font_size - 1), fill=c if is_str_this else fg, anchor="mm")
                return image

            if act == "share_game":
                if dc_live:
                    c, big_l, sub_l = "#ff3b30", "LIVE", (dc_src or dc_game or "STREAM")[:10]
                elif dc_game:
                    c, big_l, sub_l = "#a6e3a1", "GRA", dc_game[:10]
                else:
                    c, big_l, sub_l = (blurple if ch_conn else dim), "GRA", ("BRAK GRY" if ch_conn else "OFFLINE")
                if pack == "minimal":
                    draw_minimal_button(draw, w, h, theme, big_l, sub_l, c, led_color=c)
                elif pack == "pixel":
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw_pixel_sprite(draw, "stream" if dc_live else "gamepad", w // 2, int(h * 0.38), 4, c)
                    draw.text((w // 2, int(h * 0.80)), sub_l, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
                else:
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw_gamepad_icon(draw, w // 2, int(h * 0.44), int(w * 0.24), c, bg_color=card if is_filled_pack else bg, filled=(is_filled_pack or dc_live))
                    if dc_live:
                        draw.arc([w * 0.34, h * 0.08, w * 0.66, h * 0.26], 210, 330, fill="#ff3b30", width=2)
                    draw.text((w // 2, int(h * 0.80)), sub_l, font=get_font(sub_font_size - 1), fill=fg if ch_conn else dim, anchor="mm")
                return image

            if act == "share_window":
                c = "#ff3b30" if dc_live else (blurple if ch_conn else dim)
                sub_l = (dc_src[:10] if dc_live and dc_src else ("STOP" if dc_live else "UDOST.OKNO"))
                if pack == "minimal":
                    draw_minimal_button(draw, w, h, theme, "LIVE" if dc_live else "OKNO", sub_l, c, led_color=c)
                elif pack == "pixel":
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw_pixel_sprite(draw, "window_share", w // 2, int(h * 0.38), 4, c)
                    draw.text((w // 2, int(h * 0.80)), sub_l, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
                else:
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw.rounded_rectangle([w * 0.18, h * 0.16, w * 0.82, h * 0.58], radius=6, fill=c if (is_filled_pack or dc_live) else None, outline=c, width=3)
                    line_c = "white" if (is_filled_pack or dc_live) else c
                    draw.line([w * 0.18, h * 0.28, w * 0.82, h * 0.28], fill=line_c, width=2)
                    draw.line([w * 0.50, h * 0.50, w * 0.50, h * 0.34], fill=line_c, width=3)
                    draw.polygon([(w * 0.50, h * 0.31), (w * 0.40, h * 0.42), (w * 0.60, h * 0.42)], fill=line_c)
                    draw.text((w // 2, int(h * 0.80)), sub_l, font=get_font(sub_font_size - 1), fill=fg if ch_conn else dim, anchor="mm")
                return image

            if act == "stop_share":
                c = "#ff3b30" if dc_live else (blurple if ch_conn else dim)
                if pack == "minimal":
                    draw_minimal_button(draw, w, h, theme, "STOP", "STREAM", c, led_color=c)
                elif pack == "pixel":
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw_pixel_sprite(draw, "stream", w // 2, int(h * 0.38), 4, c, strike_color="#ff3b30")
                    draw.text((w // 2, int(h * 0.80)), "STOP STRM", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
                else:
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw.rounded_rectangle([w * 0.18, h * 0.16, w * 0.82, h * 0.56], radius=6, outline=c, width=3)
                    draw.rounded_rectangle([w * 0.38, h * 0.26, w * 0.62, h * 0.46], radius=3, fill=c)
                    draw.line([w * 0.24, h * 0.14, w * 0.76, h * 0.58], fill="#ff3b30", width=3)
                    draw.text((w // 2, int(h * 0.80)), "STOP STRM", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
                return image

            if act == "mute":
                c = alert if dc_muted else (blurple if ch_conn else dim)
                if pack == "minimal":
                    draw_minimal_button(draw, w, h, theme, "MUTE" if dc_muted else "MIC", "DISCORD", c, led_color=c)
                elif pack == "pixel":
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw_pixel_sprite(draw, "mic", w // 2, int(h * 0.38), 4, c, strike_color=alert if dc_muted else None)
                    draw.text((w // 2, int(h * 0.80)), "DC MUTE" if dc_muted else "DC MIC", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
                else:
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw_microphone_icon(draw, w // 2, int(h * 0.38), int(w * 0.21), c, filled=(is_filled_pack), muted=dc_muted, alert_color=alert)
                    draw.text((w // 2, int(h * 0.81)), "DC MUTE" if dc_muted else "DC MIC", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
                return image

            if act == "deafen":
                c = alert if dc_deaf else (blurple if ch_conn else dim)
                if pack == "minimal":
                    draw_minimal_button(draw, w, h, theme, "DEAF" if dc_deaf else "HEAR", "DISCORD", c, led_color=c)
                elif pack == "pixel":
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw_pixel_sprite(draw, "headphones", w // 2, int(h * 0.38), 4, c, strike_color=alert if dc_deaf else None)
                    draw.text((w // 2, int(h * 0.80)), "DC DEAF" if dc_deaf else "DC AUDIO", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
                else:
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw.arc([w * 0.24, h * 0.14, w * 0.76, h * 0.60], 180, 0, fill=c, width=3)
                    draw.rectangle([w * 0.18, h * 0.38, w * 0.30, h * 0.58], fill=c)
                    draw.rectangle([w * 0.70, h * 0.38, w * 0.82, h * 0.58], fill=c)
                    if dc_deaf: draw.line([w * 0.20, h * 0.14, w * 0.80, h * 0.64], fill=alert, width=4)
                    draw.text((w // 2, int(h * 0.80)), "DC DEAF" if dc_deaf else "DC AUDIO", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
                return image

            if act == "camera":
                c = "#a6e3a1" if dc_cam else (blurple if ch_conn else dim)
                if pack == "minimal":
                    draw_minimal_button(draw, w, h, theme, "CAM", "ON" if dc_cam else "OFF", c, led_color=c)
                elif pack == "pixel":
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw_pixel_sprite(draw, "camera", w // 2, int(h * 0.38), 4, c)
                    draw.text((w // 2, int(h * 0.80)), "DC CAM", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
                else:
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw_camera_icon(draw, w // 2, int(h * 0.40), int(w * 0.23), c, bg_color=card if is_filled_pack else bg, filled=(is_filled_pack or dc_cam))
                    draw.text((w // 2, int(h * 0.80)), "DC CAM", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
                return image

            if act == "leave":
                c = "#ff3b30" if (dc_in_voice or ch_conn) else dim
                if pack == "minimal":
                    draw_minimal_button(draw, w, h, theme, "END", "VOICE", c, led_color=c)
                elif pack == "pixel":
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw_pixel_sprite(draw, "hangup", w // 2, int(h * 0.38), 4, c)
                    draw.text((w // 2, int(h * 0.80)), "ROZŁĄCZ", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
                else:
                    draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                    draw_hangup_phone_icon(draw, w // 2, int(h * 0.40), int(w * 0.24), c)
                    draw.text((w // 2, int(h * 0.80)), "ROZŁĄCZ", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
                return image

        if widget_type.startswith("COMM:TEAMS:"):
            act = widget_type[11:].strip().lower()
            teams_violet = "#7B83EB"
            if act == "leave":
                t_col, sub_l = ("#ff3b30" if ch_conn else dim), "OPUŚĆ"
            elif act == "hand":
                t_col, sub_l = ("#f9e2af" if ch_conn else dim), "RĘKA"
            elif act == "camera":
                t_col, sub_l = (teams_violet if ch_conn else dim), "KAMERA"
            else:
                t_col, sub_l = (teams_violet if ch_conn else dim), "MIKROFON"

            if pack == "minimal":
                min_map = {"mute": "MIC", "camera": "CAM", "hand": "HAND", "leave": "END"}
                draw_minimal_button(draw, w, h, theme, min_map.get(act, "TMS"), f"TEAMS {sub_l[:4]}", t_col, led_color=t_col)
                return image
            if pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=t_col)
                sprite_k = {"mute": "mic", "camera": "camera", "hand": "hand", "leave": "hangup"}.get(act, "teams")
                draw_pixel_sprite(draw, sprite_k, w // 2, int(h * 0.38), 4, t_col)
                draw.text((w // 2, int(h * 0.80)), sub_l, font=get_font(sub_font_size - 1), fill=fg if ch_conn else dim, anchor="mm")
                return image

            draw_pack_backdrop(draw, w, h, theme, accent_color=t_col)
            if act == "mute":
                draw_microphone_icon(draw, w // 2, int(h * 0.39), int(w * 0.21), t_col, filled=(is_filled_pack))
            elif act == "camera":
                draw_camera_icon(draw, w // 2, int(h * 0.40), int(w * 0.22), t_col, bg_color=card if is_filled_pack else bg, filled=(is_filled_pack))
            elif act == "hand":
                draw_raised_hand_icon(draw, w // 2, int(h * 0.41), int(w * 0.22), t_col)
            elif act == "leave":
                draw.rounded_rectangle([w * 0.16, h * 0.20, w * 0.84, h * 0.58], radius=12, fill="#ff3b30" if is_filled_pack else None, outline=t_col, width=3)
                draw_hangup_phone_icon(draw, w // 2, int(h * 0.38), int(w * 0.21), "white" if is_filled_pack else t_col)
            else:
                draw_commhub_service_logo(draw, "teams", w // 2, int(h * 0.39), int(w * 0.22), dim=not ch_conn)
            draw_teams_corner_badge(draw, color="#6264A7", dim=not ch_conn)
            draw.text((w // 2, int(h * 0.81)), sub_l, font=get_font(sub_font_size - 1), fill=t_col if act == "leave" else (fg if ch_conn else dim), anchor="mm")
            return image

        if widget_type.startswith("COMM:SLOT:"):
            try:
                slot_num = max(1, int(widget_type[10:].strip()))
            except ValueError:
                slot_num = 1
            item = slots[slot_num - 1] if (0 <= slot_num - 1 < len(slots)) else None
            if not item:
                draw_pack_backdrop(draw, w, h, theme, accent_color=dim)
                draw.text((w // 2, int(h * 0.42)), f"#{slot_num}", font=get_font(20), fill=dim, anchor="mm")
                draw.text((w // 2, int(h * 0.78)), "BRAK", font=get_font(sub_font_size - 1), fill=dim, anchor="mm")
                return image
            svc_col = get_commhub_service_color(item["service"])
            av_path = get_commhub_avatar_path(item.get("avatarKey"), item.get("avatarUrl"))
            draw_pack_backdrop(draw, w, h, theme, accent_color=svc_col)
            draw_commhub_avatar(image, draw, w // 2, int(h * 0.38), int(w * 0.23), av_path, item["chatName"], svc_col)
            draw_commhub_service_logo(draw, item["service"], w // 2 + int(w * 0.18), int(h * 0.38) + int(w * 0.15), 9)
            draw.text((w // 2, int(h * 0.80)), item["chatName"][:10], font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
            if item.get("unread"):
                draw_commhub_unread_badge(draw, w, max(1, int(item.get("unreadCount", 1) or 1)))
            return image

        if widget_type.startswith("COMM:CHAT:"):
            rest = widget_type[10:].strip()
            svc_id, chat_name = (rest.split(":", 1) + [""])[:2] if ":" in rest else ("messenger", rest)
            svc_id = svc_id.strip().lower()
            chat_name = chat_name.strip() or svc_id.capitalize()
            svc_col = get_commhub_service_color(svc_id)
            _, unread_cnt, av_key, av_url = find_commhub_chat_match(svc_id, chat_name)
            av_path = get_commhub_avatar_path(av_key, av_url)
            draw_pack_backdrop(draw, w, h, theme, accent_color=svc_col)
            draw_commhub_avatar(image, draw, w // 2, int(h * 0.38), int(w * 0.23), av_path, chat_name, svc_col)
            draw_commhub_service_logo(draw, svc_id, w // 2 + int(w * 0.18), int(h * 0.38) + int(w * 0.15), 9)
            draw.text((w // 2, int(h * 0.80)), chat_name[:10], font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
            draw_commhub_unread_badge(draw, w, unread_cnt)
            return image

        if widget_type == "COMM:TOGGLE":
            c = "#a6e3a1" if ch_vis else ("#89b4fa" if ch_conn else dim)
            if pack == "minimal":
                draw_minimal_button(draw, w, h, theme, "HUB", "UKRYJ" if ch_vis else "POKAŻ", c, led_color=c)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_pixel_sprite(draw, "chat", w // 2, int(h * 0.38), 4, c)
                draw.text((w // 2, int(h * 0.80)), "COMMHUB", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw.rounded_rectangle([w * 0.18, h * 0.16, w * 0.82, h * 0.58], radius=7, fill=bg if is_filled_pack else None, outline=c, width=3)
                draw.line([w * 0.34, h * 0.16, w * 0.34, h * 0.58], fill=c, width=2)
                for cy_r, col_r in [(0.26, "#0084FF"), (0.37, "#25D366"), (0.48, "#5865F2")]:
                    draw.ellipse([w * 0.23, h * cy_r - 2, w * 0.29, h * cy_r + 4], fill=col_r)
                    draw.line([w * 0.42, h * cy_r + 1, w * 0.72, h * cy_r + 1], fill=c, width=2)
                draw.text((w // 2, int(h * 0.80)), "WIDOCZNY" if ch_vis else "W TLE", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
            draw_commhub_unread_badge(draw, w, ch_total)
            return image

        if widget_type == "COMM:MARK_READ" or widget_type.startswith("COMM:MARK_READ:"):
            svc_id = widget_type[15:].strip().lower() if widget_type.startswith("COMM:MARK_READ:") else ""
            if svc_id:
                svc_obj = ch_svcs.get(svc_id, {})
                cnt = int(svc_obj.get("unreadCount", 0) or 0)
                sub_lbl = f"{svc_id[:7].upper()} ✓"
            else:
                cnt = ch_total
                sub_lbl = "PRZECZYT."
            c = "#a6e3a1" if (ch_conn and cnt > 0) else ("#89b4fa" if ch_conn else dim)
            if pack == "minimal":
                draw_minimal_button(draw, w, h, theme, "✓", sub_lbl if cnt > 0 else "CZYSTO", c, led_color=c)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_pixel_sprite(draw, "check", w // 2, int(h * 0.38), 4, c)
                draw.text((w // 2, int(h * 0.80)), sub_lbl, font=get_font(sub_font_size - 1), fill=fg if ch_conn else dim, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                cx, cy, r = w // 2, int(h * 0.38), int(w * 0.21)
                draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=c if (is_filled_pack or cnt > 0) else None, outline=c, width=3)
                chk_col = "#11111b" if (is_filled_pack or cnt > 0) else c
                draw.line([(cx - int(r * 0.48), cy + int(r * 0.05)), (cx - int(r * 0.12), cy + int(r * 0.42)), (cx + int(r * 0.52), cy - int(r * 0.36))], fill=chk_col, width=4)
                draw.text((w // 2, int(h * 0.80)), sub_lbl, font=get_font(sub_font_size - 1), fill=fg if ch_conn else dim, anchor="mm")
            draw_commhub_unread_badge(draw, w, cnt)
            return image

        if widget_type == "COMM:DND":
            c = alert if ch_dnd else ("#a6e3a1" if ch_conn else dim)
            if pack == "minimal":
                draw_minimal_button(draw, w, h, theme, "DND" if ch_dnd else "ALRT", "CISZA" if ch_dnd else "AKTYWNE", c, led_color=c)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_pixel_sprite(draw, "bell", w // 2, int(h * 0.38), 4, c, strike_color=alert if ch_dnd else None)
                draw.text((w // 2, int(h * 0.80)), "DND ON" if ch_dnd else "POWIAD.", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw.arc([w * 0.30, h * 0.16, w * 0.70, h * 0.52], 180, 0, fill=c, width=3)
                draw.line([w * 0.26, h * 0.52, w * 0.74, h * 0.52], fill=c, width=3)
                draw.ellipse([w * 0.45, h * 0.54, w * 0.55, h * 0.63], fill=c)
                if ch_dnd:
                    draw.line([w * 0.24, h * 0.14, w * 0.76, h * 0.64], fill=alert, width=4)
                draw.text((w // 2, int(h * 0.80)), "DND ON" if ch_dnd else "POWIAD.", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
            return image

    if widget_type.startswith("DISCORD:"):
        blurple = "#5865F2"
        if widget_type == "DISCORD:MUTE":
            is_m = discord_state["muted"]
            c = alert if is_m else blurple
            if pack == "minimal": draw_minimal_button(draw, w, h, theme, "MUTE" if is_m else "MIC", "DISCORD", c)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_pixel_sprite(draw, "mic", w // 2, int(h * 0.38), 4, c, strike_color=alert if is_m else None)
                draw.text((w // 2, int(h * 0.82)), "DC MUTE" if is_m else "DC MIC", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_microphone_icon(draw, w // 2, int(h * 0.38), int(w * 0.21), c, filled=(is_filled_pack), muted=is_m, alert_color=alert)
                draw.text((w // 2, int(h * 0.82)), "DC MUTE" if is_m else "DC MIC", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
            return image
        if widget_type == "DISCORD:DEAFEN":
            deaf = discord_state["deafened"]
            c = alert if deaf else blurple
            if pack == "minimal": draw_minimal_button(draw, w, h, theme, "DEAF" if deaf else "HEAR", "DISCORD", c)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_pixel_sprite(draw, "headphones", w // 2, int(h * 0.38), 4, c, strike_color=alert if deaf else None)
                draw.text((w // 2, int(h * 0.82)), "DEAFEN" if deaf else "DC AUDIO", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw.arc([w * 0.22, h * 0.14, w * 0.78, h * 0.62], 180, 0, fill=c, width=3)
                draw.rectangle([w * 0.18, h * 0.38, w * 0.30, h * 0.60], fill=c)
                draw.rectangle([w * 0.70, h * 0.38, w * 0.82, h * 0.60], fill=c)
                if deaf: draw.line([w * 0.20, h * 0.14, w * 0.80, h * 0.64], fill=alert, width=4)
                draw.text((w // 2, int(h * 0.82)), "DEAFEN" if deaf else "DC AUDIO", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
            return image
        if widget_type == "DISCORD:OPEN":
            if pack == "minimal": draw_minimal_button(draw, w, h, theme, "DC", "OPEN", blurple)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=blurple)
                draw_pixel_sprite(draw, "discord", w // 2, int(h * 0.40), 4, blurple)
                draw.text((w // 2, int(h * 0.80)), "DISCORD", font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=blurple)
                draw_commhub_service_logo(draw, "discord", w // 2, int(h * 0.39), int(w * 0.22), dim=False)
                draw.text((w // 2, int(h * 0.80)), "DISCORD", font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
            return image
        if widget_type.startswith("DISCORD:KEY:"):
            draw_minimal_button(draw, w, h, theme, "DC KEY", widget_type[12:22], blurple)
            return image

    if widget_type.startswith("MON:"):
        parts = widget_type.split(":")
        target = parts[1] if len(parts) > 1 else "all"
        action = parts[2] if len(parts) > 2 else "toggle"
        val1 = parts[3] if len(parts) > 3 else ("20" if action == "toggle" else "10")
        bri_color, t_label = "#f9e2af", ("EKRANY" if target == "all" else f"MON {target}")
        if action in ("up", "down"):
            sign = "+" if action == "up" else "-"
            if pack == "minimal": draw_minimal_button(draw, w, h, theme, f"BRI {sign}", t_label, bri_color)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=bri_color)
                draw_pixel_sprite(draw, "sun", int(w * 0.36), int(h * 0.38), 3, bri_color)
                draw.text((int(w * 0.74), int(h * 0.38)), sign, font=get_font(26), fill=fg, anchor="mm")
                draw.text((w // 2, int(h * 0.80)), t_label, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=bri_color)
                draw_sun_icon(draw, int(w * 0.36), int(h * 0.38), 6 if action == "up" else 5, 10 if action == "up" else 8, 14 if action == "up" else 11, bri_color, width=2, filled=(is_filled_pack))
                px, py = int(w * 0.72), int(h * 0.38)
                draw.line([px - 8, py, px + 8, py], fill=fg, width=3)
                if action == "up": draw.line([px, py - 8, px, py + 8], fill=fg, width=3)
                draw.text((w // 2, int(h * 0.78)), f"{t_label} {sign}", font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
            return image
        if action == "toggle":
            lbl = "DZIEŃ/NOC" if target == "all" else f"M{target} D/N"
            if pack == "minimal": draw_minimal_button(draw, w, h, theme, "D / N", t_label, bri_color)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=bri_color)
                draw_pixel_sprite(draw, "sun", int(w * 0.30), int(h * 0.38), 3, bri_color)
                draw_pixel_sprite(draw, "moon", int(w * 0.70), int(h * 0.38), 3, "#89b4fa")
                draw.text((w // 2, int(h * 0.80)), lbl, font=get_font(sub_font_size - 2), fill=fg, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=bri_color)
                draw_sun_icon(draw, int(w * 0.30), int(h * 0.36), 5, 8, 11, bri_color, width=2, filled=(is_filled_pack))
                draw.line([int(w * 0.46), int(h * 0.52), int(w * 0.54), int(h * 0.22)], fill=fg, width=2)
                draw_moon_icon(draw, int(w * 0.70), int(h * 0.36), 9, "#89b4fa", card if is_filled_pack else bg)
                draw.text((w // 2, int(h * 0.78)), lbl, font=get_font(int(sub_font_size * 0.9)), fill=fg, anchor="mm")
            return image
        if action == "set":
            try: v_num = int(val1)
            except ValueError: v_num = 50
            c = bri_color if v_num >= 50 else "#89b4fa"
            if pack == "minimal": draw_minimal_button(draw, w, h, theme, f"{val1}%", "DZIEŃ" if v_num >= 50 else "NOC", c)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                draw_pixel_sprite(draw, "sun" if v_num >= 50 else "moon", w // 2, int(h * 0.38), 4, c)
                draw.text((w // 2, int(h * 0.80)), f"{val1}%", font=get_font(sub_font_size), fill=fg, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=c)
                if v_num >= 50: draw_sun_icon(draw, w // 2, int(h * 0.36), 7, 11, 16, c, width=2, filled=(is_filled_pack))
                else: draw_moon_icon(draw, w // 2, int(h * 0.36), 12, c, card if is_filled_pack else bg)
                draw.text((w // 2, int(h * 0.78)), f"{val1}%", font=get_font(int(sub_font_size * 1.1)), fill=fg, anchor="mm")
            return image
        if action == "standby":
            if pack == "minimal": draw_minimal_button(draw, w, h, theme, "OFF", "EKRANY", alert)
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color=alert)
                draw_pixel_sprite(draw, "monitor", w // 2, int(h * 0.40), 4, alert)
                draw.text((w // 2, int(h * 0.82)), "WYGAŚ", font=get_font(sub_font_size - 1), fill=alert, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color=alert)
                draw.rectangle([w * 0.22, h * 0.16, w * 0.78, h * 0.52], outline=alert, width=2)
                draw.line([w * 0.40, h * 0.58, w * 0.60, h * 0.58], fill=alert, width=2)
                draw.line([w * 0.50, h * 0.52, w * 0.50, h * 0.58], fill=alert, width=2)
                draw.line([w * 0.42, h * 0.26, w * 0.58, h * 0.42], fill=alert, width=2)
                draw.line([w * 0.58, h * 0.26, w * 0.42, h * 0.42], fill=alert, width=2)
                draw.text((w // 2, int(h * 0.78)), "WYGAŚ", font=get_font(sub_font_size), fill=alert, anchor="mm")
            return image
        if action == "input":
            in_lbl = {"0x0f": "DP-1", "0x11": "HDMI 1", "0x12": "HDMI 2"}.get(val1.lower(), val1.upper())
            if pack == "minimal": draw_minimal_button(draw, w, h, theme, in_lbl, t_label, "#89b4fa")
            elif pack == "pixel":
                draw_pack_backdrop(draw, w, h, theme, accent_color="#89b4fa")
                draw_pixel_sprite(draw, "input", w // 2, int(h * 0.36), 4, "#89b4fa")
                draw.text((w // 2, int(h * 0.78)), f"{t_label} {in_lbl}", font=get_font(max(10, sub_font_size - 3)), fill=fg, anchor="mm")
            else:
                draw_pack_backdrop(draw, w, h, theme, accent_color="#89b4fa")
                draw.rectangle([w * 0.18, h * 0.18, w * 0.82, h * 0.52], outline="#89b4fa", width=2)
                draw.text((w // 2, int(h * 0.35)), in_lbl, font=get_font(int(sub_font_size * 0.95)), fill="#89b4fa", anchor="mm")
                draw.text((w // 2, int(h * 0.78)), t_label, font=get_font(sub_font_size), fill=fg, anchor="mm")
            return image

    if widget_type == "WIDGET:MIC":
        is_m = audio_state["mic_muted"]
        c = alert if is_m else "#a6e3a1"
        if pack == "minimal": draw_minimal_button(draw, w, h, theme, "MUTE" if is_m else "MIC", "SYSTEM", c)
        elif pack == "pixel":
            draw_pack_backdrop(draw, w, h, theme, accent_color=c)
            draw_pixel_sprite(draw, "mic", w // 2, int(h * 0.40), 4, fg if not is_m else alert, strike_color=alert if is_m else None)
            draw.text((w // 2, int(h * 0.82)), "MUTE" if is_m else "ON", font=get_font(sub_font_size - 1), fill=c, anchor="mm")
        else:
            draw_pack_backdrop(draw, w, h, theme, accent_color=c)
            draw.rounded_rectangle([w * 0.40, h * 0.18, w * 0.60, h * 0.56], radius=8, fill=fg if is_filled_pack else None, outline=fg, width=3)
            draw.line([w * 0.50, h * 0.56, w * 0.50, h * 0.74], fill=fg, width=3)
            if is_m:
                draw.line([w * 0.25, h * 0.15, w * 0.75, h * 0.78], fill=alert, width=4)
                draw.text((w // 2, h - 10), "MUTE", font=get_font(11), fill=alert, anchor="mm")
            else:
                draw.text((w // 2, h - 10), "ON", font=get_font(11), fill="#a6e3a1", anchor="mm")
        return image

    if widget_type == "SYS:AUDIO":
        is_hp = audio_state["sink_type"] == "headphones"
        c, lbl = ("#89b4fa", "SŁUCH.") if is_hp else ("#a6e3a1", "GŁOŚN.")
        if pack == "minimal": draw_minimal_button(draw, w, h, theme, "HP" if is_hp else "SPK", lbl, c)
        elif pack == "pixel":
            draw_pack_backdrop(draw, w, h, theme, accent_color=c)
            draw_pixel_sprite(draw, "headphones" if is_hp else "speaker", w // 2, int(h * 0.40), 4, c)
            draw.text((w // 2, int(h * 0.82)), lbl, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
        else:
            draw_pack_backdrop(draw, w, h, theme, accent_color=c)
            if is_hp:
                draw.arc([w * 0.22, h * 0.16, w * 0.78, h * 0.66], 180, 0, fill=c, width=3)
                draw.rectangle([w * 0.18, h * 0.40, w * 0.30, h * 0.64], fill=c)
                draw.rectangle([w * 0.70, h * 0.40, w * 0.82, h * 0.64], fill=c)
            else:
                draw.polygon([(w * 0.24, h * 0.34), (w * 0.24, h * 0.54), (w * 0.44, h * 0.66), (w * 0.44, h * 0.22)], fill=c)
                draw.arc([w * 0.38, h * 0.26, w * 0.66, h * 0.62], 315, 45, fill=c, width=2)
                draw.arc([w * 0.32, h * 0.18, w * 0.78, h * 0.70], 315, 45, fill=c, width=2)
            draw.text((w // 2, int(h * 0.82)), lbl, font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
        return image

    if widget_type == "MEDIA:PLAYPAUSE":
        if pack == "minimal": draw_minimal_button(draw, w, h, theme, "PLAY", "PAUSE", fg)
        elif pack == "pixel":
            draw_pack_backdrop(draw, w, h, theme, accent_color=fg)
            draw_pixel_sprite(draw, "playpause", w // 2, h // 2, 4, fg)
        else:
            draw_pack_backdrop(draw, w, h, theme, accent_color=fg)
            draw.polygon([(w * 0.28, h * 0.3), (w * 0.28, h * 0.7), (w * 0.58, h * 0.5)], fill=fg)
            draw.rectangle([w * 0.64, h * 0.3, w * 0.72, h * 0.7], fill=fg)
            draw.rectangle([w * 0.79, h * 0.3, w * 0.87, h * 0.7], fill=fg)
        return image

    if widget_type in ("MEDIA:VOLUP", "MEDIA:VOLDOWN"):
        up = widget_type == "MEDIA:VOLUP"
        if pack == "minimal": draw_minimal_button(draw, w, h, theme, "VOL +" if up else "VOL -", "AUDIO", fg)
        elif pack == "pixel":
            draw_pack_backdrop(draw, w, h, theme, accent_color=fg)
            draw_pixel_sprite(draw, "vol_up" if up else "vol_down", w // 2, int(h * 0.40), 4, fg)
            draw.text((w // 2, int(h * 0.80)), "VOL +" if up else "VOL -", font=get_font(sub_font_size - 1), fill=fg, anchor="mm")
        else:
            draw_pack_backdrop(draw, w, h, theme, accent_color=fg)
            draw.text((w // 2, h // 2), "VOL +" if up else "VOL -", font=get_font(int(main_font_size * 0.75)), fill=fg, anchor="mm")
        return image

    if widget_type == "SYS:LOCK":
        if pack == "minimal": draw_minimal_button(draw, w, h, theme, "LOCK", "SYSTEM", fg)
        elif pack == "pixel":
            draw_pack_backdrop(draw, w, h, theme, accent_color=fg)
            draw_pixel_sprite(draw, "lock", w // 2, h // 2, 4, fg)
        else:
            draw_pack_backdrop(draw, w, h, theme, accent_color=fg)
            draw.rounded_rectangle([w * 0.30, h * 0.46, w * 0.70, h * 0.78], radius=4, fill=fg if is_filled_pack else None, outline=fg, width=3)
            draw.arc([w * 0.35, h * 0.22, w * 0.65, h * 0.56], 180, 0, fill=fg, width=3)
            draw.ellipse([w * 0.45, h * 0.56, w * 0.55, h * 0.66], fill=bg if is_filled_pack else fg)
        return image

    if widget_type == "SYS:SLEEP":
        if pack == "minimal": draw_minimal_button(draw, w, h, theme, "SLEEP", "SUSPEND", "#89b4fa")
        elif pack == "pixel":
            draw_pack_backdrop(draw, w, h, theme, accent_color="#89b4fa")
            draw_pixel_sprite(draw, "sleep", w // 2, h // 2, 4, "#89b4fa")
        else:
            draw_pack_backdrop(draw, w, h, theme, accent_color="#89b4fa")
            draw.text((w // 2, h // 2), "Zzz", font=get_font(main_font_size), fill=fg, anchor="mm")
        return image

    if widget_type.startswith("SYS:SCREENSHOT:"):
        if pack == "minimal": draw_minimal_button(draw, w, h, theme, "SHOT", "SCREEN", fg)
        elif pack == "pixel":
            draw_pack_backdrop(draw, w, h, theme, accent_color=fg)
            draw_pixel_sprite(draw, "camera", w // 2, h // 2, 4, fg)
        else:
            draw_pack_backdrop(draw, w, h, theme, accent_color=fg)
            draw.rounded_rectangle([w * 0.24, h * 0.30, w * 0.76, h * 0.62], radius=4, fill=fg if is_filled_pack else None, outline=fg, width=3)
            draw.rectangle([w * 0.38, h * 0.20, w * 0.62, h * 0.30], fill=fg if is_filled_pack else None, outline=fg, width=3)
            draw.ellipse([w * 0.40, h * 0.36, w * 0.60, h * 0.56], fill=bg if is_filled_pack else None, outline=bg if is_filled_pack else fg, width=2)
        return image

    if widget_type.startswith("SYS:RECORD:"):
        is_rec = widget_type in recording_processes
        c = alert if is_rec else fg
        if pack == "minimal": draw_minimal_button(draw, w, h, theme, "REC", "GNOME", c, led_color=alert if is_rec else muted)
        elif pack == "pixel":
            draw_pack_backdrop(draw, w, h, theme, accent_color=c)
            draw_pixel_sprite(draw, "rec", w // 2, int(h * 0.38), 4, c)
            draw.text((w // 2, int(h * 0.80)), "REC", font=get_font(sub_font_size), fill=c, anchor="mm")
        else:
            draw_pack_backdrop(draw, w, h, theme, accent_color=c)
            draw.ellipse([w * 0.35, h * 0.24, w * 0.65, h * 0.54], fill=c)
            draw.text((w // 2, h * 0.76), "REC", font=get_font(sub_font_size), fill=c, anchor="mm")
        return image

    if widget_type.startswith("URL:"):
        draw_pack_backdrop(draw, w, h, theme)
        url_val = widget_type[4:]
        fp = get_favicon_path(url_val)
        if fp and os.path.exists(fp):
            try:
                fi = Image.open(fp).convert("RGBA")
                fi.thumbnail((w - 28, h - 28), Image.Resampling.LANCZOS)
                image.paste(fi, ((w - fi.size[0]) // 2, (h - fi.size[1]) // 2), fi)
                return image
            except Exception: pass
        letter = urlparse(url_val if url_val.startswith("http") else "http://" + url_val).netloc[:1].upper()
        draw.text((w // 2, h // 2), letter or "U", font=get_font(28), fill=fg, anchor="mm")
        return image

    if widget_type.startswith("APP:"):
        draw_pack_backdrop(draw, w, h, theme)
        app_name = widget_type[4:]
        ip = find_system_app_icon(app_name)
        if ip and os.path.exists(ip):
            try:
                ai = Image.open(ip).convert("RGBA")
                ai.thumbnail((w - 24, h - 24), Image.Resampling.LANCZOS)
                image.paste(ai, ((w - ai.size[0]) // 2, (h - ai.size[1]) // 2), ai)
                return image
            except Exception: pass
        draw.text((w // 2, h // 2), app_name[:4].upper(), font=get_font(18), fill=fg, anchor="mm")
        return image

    if widget_type.startswith("STEAM:"):
        sp = get_steam_image(widget_type[6:])
        if sp and os.path.exists(sp):
            try:
                image.paste(ImageOps.fit(Image.open(sp).convert("RGBA"), (w, h), Image.Resampling.LANCZOS), (0, 0))
                return image
            except Exception: pass
        draw_pack_backdrop(draw, w, h, theme, accent_color=fg)
        draw.text((w // 2, h // 2), "STEAM", font=get_font(15), fill=fg, anchor="mm")
        return image

    if widget_type.startswith("TEXT:"):
        if pack == "minimal": draw_minimal_button(draw, w, h, theme, "TXT", "MACRO", fg)
        elif pack == "pixel":
            draw_pack_backdrop(draw, w, h, theme, accent_color=fg)
            draw_pixel_sprite(draw, "text", w // 2, h // 2, 4, fg)
        else:
            draw_pack_backdrop(draw, w, h, theme, accent_color=fg)
            draw.rectangle([w * 0.14, h * 0.28, w * 0.86, h * 0.72], outline=fg, width=2)
            draw.line([w * 0.24, h * 0.42, w * 0.76, h * 0.42], fill=fg, width=2)
            draw.line([w * 0.24, h * 0.56, w * 0.62, h * 0.56], fill=fg, width=2)
        return image

    if widget_type.startswith("KEY:"):
        if pack == "minimal": draw_minimal_button(draw, w, h, theme, "KEY", widget_type[4:12].upper(), fg)
        elif pack == "pixel":
            draw_pack_backdrop(draw, w, h, theme, accent_color=fg)
            draw_pixel_sprite(draw, "key", w // 2, h // 2, 4, fg)
        else:
            draw_pack_backdrop(draw, w, h, theme, accent_color=fg)
            draw.rectangle([w * 0.16, h * 0.28, w * 0.84, h * 0.72], outline=fg, width=2)
            draw.text((w // 2, h // 2), "KEY", font=get_font(16), fill=fg, anchor="mm")
        return image

    if widget_type:
        if pack == "minimal": draw_minimal_button(draw, w, h, theme, ">_", "BASH", "#a6e3a1")
        elif pack == "pixel":
            draw_pack_backdrop(draw, w, h, theme, accent_color="#a6e3a1")
            draw_pixel_sprite(draw, "terminal", w // 2, h // 2, 4, "#a6e3a1")
        else:
            draw_pack_backdrop(draw, w, h, theme, accent_color="#a6e3a1")
            draw.rectangle([w * 0.16, h * 0.26, w * 0.84, h * 0.74], outline="#a6e3a1", width=2)
            draw.text((w // 2, h // 2), ">_", font=get_font(22), fill="#a6e3a1", anchor="mm")

    return image

def render_key_pil(page, key_idx, config, size=(96, 96)):
    cmd, img_path_raw, label = config.get("command", ""), config.get("image_path", ""), config.get("label", "")
    valid_img_path = get_custom_image_path(img_path_raw)
    if valid_img_path:
        try: base_img = ImageOps.fit(Image.open(valid_img_path).convert("RGBA"), size, Image.Resampling.LANCZOS).convert("RGB")
        except Exception: base_img = Image.new("RGB", size, "black")
    elif cmd:
        base_img = render_widget_pil(cmd, key_idx, page, size=size)
    else:
        base_img = Image.new("RGB", size, "#11111b")

    if label:
        w, h = base_img.size
        overlay = Image.new('RGBA', base_img.size, (0, 0, 0, 0))
        overlay_draw = ImageDraw.Draw(overlay)
        bar_height = 24
        overlay_draw.rectangle([0, h - bar_height, w, h], fill=(0, 0, 0, 165))
        display_label = label[:14] + ("..." if len(label) > 14 else "")
        overlay_draw.text((w // 2, h - (bar_height // 2)), display_label, font=get_font(sub_font_size), fill="white", anchor="mm")
        base_img = Image.alpha_composite(base_img.convert("RGBA"), overlay)
    return base_img.convert("RGB")

def update_key_image(d, key, config, force=False):
    global deck
    if not d or key >= 8: return
    p_idx = get_active_page_idx()
    sig = get_key_render_signature(p_idx, key, config)
    if not force:
        with cache_lock:
            if key_state_cache.get(key) == sig: return
    try:
        size = d.key_image_format()['size']
        native_img = PILHelper.to_native_key_format(d, render_key_pil(p_idx, key, config, size=size))
    except Exception as e:
        print(f"[IMG] Błąd renderowania przycisku {key}: {e}")
        return
    try:
        with deck_lock: d.set_key_image(key, native_img)
        with cache_lock: key_state_cache[key] = sig
    except (TransportError, OSError) as e:
        print(f"[USB] Utracono połączenie USB: {e}")
        try:
            with deck_lock: d.close()
        except Exception: pass
        deck = None
        invalidate_cache()

def refresh_all_keys(d, force=False):
    if not d: return
    if force: invalidate_cache()
    pages = get_active_pages()
    p_idx = get_active_page_idx()
    p_dict = pages.get(p_idx, make_empty_page())
    for key in range(8):
        update_key_image(d, key, p_dict.get(key, {"command": "", "image_path": "", "label": ""}), force=force)
    update_infobar_image(d, force=force)
    apply_touchpoint_colors(d)

# =========================================================================
# PĘTLA ŻYCIA STREAM DECKA I OBSŁUGA KLIKNIĘĆ
# =========================================================================
def streamdeck_lifecycle_loop():
    global deck, infobar_supported, deck_pending_force, deck_pending_brightness, deck_pending_flash_key
    if not HAS_STREAMDECK_HW:
        print("[SYS] Brak biblioteki python-streamdeck — tryb Mobilnego Stream Decka (WWW/QR) działa normalnie.")
        while True:
            time.sleep(10.0)
    last_tp_call_active = False
    logged_missing_hw = False
    while True:
        if deck is None:
            try:
                sd = DeviceManager().enumerate()
                if sd:
                    d = sd[0]
                    d.open()
                    time.sleep(0.4)
                    try: d.set_brightness(max(5, min(100, deck_brightness)))
                    except Exception: pass
                    d.set_key_callback(key_change_callback)
                    deck = d
                    infobar_supported = True
                    logged_missing_hw = False
                    last_tp_call_active = bool(get_active_incoming_call())
                    invalidate_cache()
                    with deck_cmd_lock:
                        deck_pending_force = False
                        deck_pending_brightness = None
                        deck_pending_flash_key = None
                        deck_wake_event.clear()
                    print(f"[SYS] ✅ Połączono ze Stream Deck Neo v{APP_VERSION}! Infobar: {get_effective_infobar_mode()}, Zestaw ikon: {get_effective_icon_pack()}")
                    refresh_all_keys(deck, force=True)
                elif not logged_missing_hw:
                    print("[SYS] Nie wykryto fizycznego Stream Deck Neo (USB) — oczekuję w tle; tryb mobilny WWW/QR jest aktywny.")
                    logged_missing_hw = True
            except Exception as e:
                if not logged_missing_hw:
                    print(f"[SYS] Oczekiwanie na Stream Deck USB: {e}")
                    logged_missing_hw = True
                deck = None
            deck_wake_event.wait(timeout=2.0)
            deck_wake_event.clear()
        else:
            try:
                with deck_cmd_lock:
                    do_force = deck_pending_force
                    req_brightness = deck_pending_brightness
                    req_flash = deck_pending_flash_key
                    deck_pending_force = False
                    deck_pending_brightness = None
                    deck_pending_flash_key = None
                    deck_wake_event.clear()

                call_now_active = bool(get_active_incoming_call())
                if call_now_active != last_tp_call_active:
                    last_tp_call_active = call_now_active
                    apply_touchpoint_colors(deck)

                if req_brightness is not None:
                    apply_deck_brightness(req_brightness)

                if req_flash is not None:
                    apply_touchpoint_colors(deck, flash_key=req_flash)
                    refresh_all_keys(deck, force=True)
                    time.sleep(0.15)
                    apply_touchpoint_colors(deck)
                elif do_force:
                    refresh_all_keys(deck, force=True)
                else:
                    pages = get_active_pages()
                    p_idx = get_active_page_idx()
                    p_dict = pages.get(p_idx, {})
                    for key in range(8):
                        if deck is None: break
                        k_cfg = p_dict.get(key, {})
                        update_key_image(deck, key, k_cfg, force=False)
                    if deck is not None:
                        update_infobar_image(deck, force=False)
            except (TransportError, OSError) as e:
                print(f"[USB] Błąd połączenia w pętli głównej: {e}")
                try:
                    with deck_lock:
                        if deck: deck.close()
                except Exception: pass
                deck = None
                invalidate_cache()
            except Exception as e:
                print(f"[SYS] Błąd odświeżania ekranu: {e}")
            deck_wake_event.wait(timeout=1.0)

def execute_button_command(command):
    global last_mon_action_time
    if command.startswith("MON:"):
        parts = command.split(":")
        target = parts[1] if len(parts) > 1 else "all"
        action = parts[2] if len(parts) > 2 else "toggle"
        val1 = parts[3] if len(parts) > 3 else ("20" if action == "toggle" else "10")
        val2 = parts[4] if len(parts) > 4 else "85"
        last_mon_action_time = time.time()
        run_ddc_command(target, action, val1, val2)
        request_deck_refresh(force=True)
    elif command.startswith("OBS:"):
        run_obs_action(command)
        request_deck_refresh(force=True)
    elif command.startswith("DISCORD:"):
        run_discord_action(command)
        request_deck_refresh(force=True)
    elif command.startswith("COMM:"):
        run_commhub_action(command)
        request_deck_refresh(force=True)
    elif command == "WIDGET:MIC":
        try: subprocess.run(['wpctl', 'set-mute', '@DEFAULT_AUDIO_SOURCE@', 'toggle'], stderr=subprocess.DEVNULL, timeout=1.5)
        except Exception: subprocess.run(['pactl', 'set-source-mute', '@DEFAULT_SOURCE@', 'toggle'], stderr=subprocess.DEVNULL, timeout=1.5)
        refresh_audio_state(); refresh_discord_state()
        request_deck_refresh(force=True)
    elif command == "MEDIA:PLAYPAUSE": subprocess.Popen('playerctl -i GSConnect play-pause', shell=True, stderr=subprocess.DEVNULL)
    elif command == "MEDIA:VOLUP":
        try: subprocess.run(['wpctl', 'set-volume', '@DEFAULT_AUDIO_SINK@', '5%+'], stderr=subprocess.DEVNULL, timeout=1.5)
        except Exception: subprocess.run(['pactl', 'set-sink-volume', '@DEFAULT_SINK@', '+5%'], stderr=subprocess.DEVNULL, timeout=1.5)
    elif command == "MEDIA:VOLDOWN":
        try: subprocess.run(['wpctl', 'set-volume', '@DEFAULT_AUDIO_SINK@', '5%-'], stderr=subprocess.DEVNULL, timeout=1.5)
        except Exception: subprocess.run(['pactl', 'set-sink-volume', '@DEFAULT_SINK@', '-5%'], stderr=subprocess.DEVNULL, timeout=1.5)
    elif command == "SYS:AUDIO":
        switch_audio_sink()
        request_deck_refresh(force=True)
    elif command == "SYS:LOCK": subprocess.Popen(["loginctl", "lock-session"])
    elif command == "SYS:SLEEP": subprocess.Popen(["systemctl", "suspend"])
    elif command.startswith("SYS:SCREENSHOT:"):
        if shutil.which("spectacle") and not shutil.which("ydotool") and not shutil.which("xdotool"):
            subprocess.Popen(["spectacle", "-b", "-c"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            send_key_macro("print")
    elif command.startswith("SYS:RECORD:"):
        if command in recording_processes: del recording_processes[command]
        else: recording_processes[command] = True
        request_deck_refresh(force=True)
        send_key_macro("ctrl+alt+shift+r")
    elif command.startswith("URL:"):
        u = command[4:]
        if not u.startswith(("http://", "https://")): u = "https://" + u
        subprocess.Popen(["xdg-open", u], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    elif command.startswith("APP:"):
        app_val = command[4:].strip().lower()
        script = f"""
        desktop_file=$(find /usr/share/applications ~/.local/share/applications /var/lib/flatpak/exports/share/applications ~/.local/share/flatpak/exports/share/applications -iname "*{app_val}*.desktop" -type f 2>/dev/null | head -n 1)
        if [ -n "$desktop_file" ]; then filename=$(basename -- "$desktop_file"); gtk-launch "${{filename%.*}}" & disown
        else flatpak_id=$(flatpak list --app --columns=application 2>/dev/null | grep -i "{app_val}" | head -n 1)
             if [ -n "$flatpak_id" ]; then flatpak run "$flatpak_id" & disown; else {app_val} & disown; fi
        fi
        """
        subprocess.Popen(script, shell=True)
    elif command.startswith("STEAM:"): subprocess.Popen(["xdg-open", f"steam://rungameid/{command[6:].strip()}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    elif command.startswith("TEXT:"): send_text_macro(command[5:])
    elif command.startswith("KEY:"): send_key_macro(command[4:])
    elif command and not command.startswith(("WIDGET:", "MEDIA:", "SYS:", "URL:", "APP:", "KEY:", "STEAM:", "TEXT:", "MON:", "OBS:", "DISCORD:", "COMM:", "FOLDER:")):
        subprocess.Popen(command, shell=True)

def trigger_key_logic(page, key):
    global active_folder, last_mon_action_time
    if key in (8, 9):
        if get_active_incoming_call():
            act = "accept" if key == 8 else "reject"
            threading.Thread(target=handle_incoming_call_action, args=(act,), daemon=True).start()
            request_deck_refresh(force=True, flash_key=key)
            return
        pages = get_active_pages()
        t_pages = max(1, len(pages))
        cur_p = get_active_page_idx()
        new_p = (cur_p - 1) % t_pages if key == 8 else (cur_p + 1) % t_pages
        set_active_page_idx(new_p)
        request_deck_refresh(force=True, flash_key=key)
        return
    pages = get_active_pages()
    if key >= 8 or page not in pages: return

    raw_cmd = pages[page][key].get("command", "")
    cmd = normalize_mon_cmd(raw_cmd)
    scope_prefix = f"F:{active_folder}" if active_folder else "R"
    state_key = f"{scope_prefix}_{page}_{key}"

    if cmd == "FOLDER:BACK":
        active_folder = None
        request_deck_refresh(force=True)
        return
    if cmd.startswith("FOLDER:"):
        fid = cmd[7:].strip()
        if fid in folders:
            active_folder = fid
            folder_pages.setdefault(fid, 0)
            request_deck_refresh(force=True)
        return

    if cmd == "WIDGET:CLOCK":
        clock_states[state_key] = "date" if clock_states.get(state_key, "time") == "time" else "time"
        request_deck_refresh(force=True)
        return
    if cmd in ["WIDGET:GPU", "WIDGET:VRAM"]:
        gpu_states[state_key] = gpu_states.get(state_key, 0) + 1
        request_deck_refresh(force=True)
        return
    if cmd == "WIDGET:BRIGHTNESS":
        mon_states[state_key] = mon_states.get(state_key, 0) + 1
        request_deck_refresh(force=True)
        return

    threading.Thread(target=execute_button_command, args=(cmd,), daemon=True).start()

def key_change_callback(d, key, state):
    if state: trigger_key_logic(get_active_page_idx(), key)

# =========================================================================
# ENDPOINTY FLASK (Desktop 127.0.0.1 + Mobilny Stream Deck /mobile)
# =========================================================================
@app.before_request
def enforce_lan_access_control():
    if is_local_request():
        return None
    p = request.path or "/"
    if p == "/":
        return redirect("/mobile")
    if p in ("/mobile", "/mobile/", "/api/mobile/status", "/api/mobile/auth", "/api/mobile/logout"):
        return None
    if p.startswith("/api/mobile/"):
        tok = request.cookies.get("sd_mobile_token", "")
        if not is_valid_mobile_token(tok):
            return jsonify({"ok": False, "error": "Unauthorized"}), 401
        return None
    return jsonify({"status": "forbidden", "error": "Desktop admin is localhost-only"}), 403

@app.route('/')
def index():
    active_pages = get_active_pages()
    cur_p = get_active_page_idx()
    t_pages = get_active_total_pages()
    f_obj = folders.get(active_folder) if (active_folder and active_folder in folders) else None
    locked_back = get_locked_back_keys(active_folder, cur_p)
    return render_template(
        'index.html',
        version=APP_VERSION,
        configs=active_pages,
        current_page=cur_p,
        total_pages=t_pages,
        folders=folders,
        active_folder=active_folder,
        active_folder_obj=f_obj,
        folder_icon_presets=FOLDER_ICON_PRESETS,
        locked_back_keys=locked_back,
        theme=current_theme,
        themes=THEMES,
        custom_accent=custom_accent,
        effective_theme=get_effective_theme(),
        effective_custom_accent=get_effective_custom_accent(),
        icon_pack=current_icon_pack,
        effective_icon_pack=get_effective_icon_pack(),
        icon_packs=ICON_PACKS,
        infobar_mode=infobar_mode,
        effective_infobar_mode=get_effective_infobar_mode(),
        infobar_modes=INFOBAR_MODES,
        infobar_text=infobar_text,
        effective_infobar_text=get_effective_infobar_text(),
        infobar_notify_enabled=infobar_notify_enabled,
        infobar_notify_duration=infobar_notify_duration,
        main_font_size=main_font_size,
        sub_font_size=sub_font_size,
        deck_brightness=deck_brightness,
        monitors=last_mon_stats,
        obs_config=obs_config,
        obs_state=obs_state,
        commhub_config=commhub_config,
        commhub_state=commhub_state,
        mobile_config=mobile_config,
        mobile_profiles=mobile_profiles,
        mobile_url=get_mobile_url(),
        lan_ip=get_lan_ip(),
        mobile_token_count=len(mobile_config.get("tokens", [])),
        has_qrcode=HAS_QRCODE
    )

@app.route('/key_preview/<int:page>/<int:key>')
def key_preview(page, key):
    pages = get_active_pages()
    cfg = pages.get(page, {}).get(key, {"command": "", "image_path": "", "label": ""})
    cache_key = ("key", get_key_render_signature(page, key, cfg))
    with cache_lock:
        cached = preview_png_cache.get(cache_key)
        if cached is not None:
            preview_png_cache.move_to_end(cache_key)
            return Response(cached, mimetype='image/png', headers={'Cache-Control': 'no-store'})
    buf = io.BytesIO()
    render_key_pil(page, key, cfg, size=(96, 96)).save(buf, format="PNG")
    png_bytes = buf.getvalue()
    with cache_lock:
        preview_png_cache[cache_key] = png_bytes
        if len(preview_png_cache) > 96:
            preview_png_cache.popitem(last=False)
    return Response(png_bytes, mimetype='image/png', headers={'Cache-Control': 'no-store'})

@app.route('/infobar_preview')
def infobar_preview():
    cache_key = ("infobar", get_infobar_signature())
    with cache_lock:
        cached = preview_png_cache.get(cache_key)
        if cached is not None:
            preview_png_cache.move_to_end(cache_key)
            return Response(cached, mimetype='image/png', headers={'Cache-Control': 'no-store'})
    buf = io.BytesIO()
    render_infobar_pil(size=(248, 58)).save(buf, format="PNG")
    png_bytes = buf.getvalue()
    with cache_lock:
        preview_png_cache[cache_key] = png_bytes
        if len(preview_png_cache) > 96:
            preview_png_cache.popitem(last=False)
    return Response(png_bytes, mimetype='image/png', headers={'Cache-Control': 'no-store'})

@app.route('/set_infobar', methods=['POST'])
def set_infobar():
    global infobar_mode, infobar_text, infobar_notify_enabled, infobar_notify_duration, infobar_supported
    data = request.json or {}
    mode = data.get("mode", "clock_page")
    if mode in INFOBAR_MODES:
        infobar_mode = mode
    infobar_text = str(data.get("text", ""))[:32]
    if "notify_enabled" in data:
        infobar_notify_enabled = bool(data["notify_enabled"])
        if not infobar_notify_enabled:
            clear_commhub_alert()
    if "notify_duration" in data:
        try:
            infobar_notify_duration = max(0, min(120, int(data["notify_duration"])))
        except Exception:
            pass
    infobar_supported = True
    save_config()
    request_deck_refresh(force=True)
    return jsonify({"status": "sukces"})

@app.route('/test_infobar_notify', methods=['POST'])
def test_infobar_notify():
    data = request.json or {}
    svc = str(data.get("service", "messenger")).lower()
    chat_name = str(data.get("chat_name", "Anna Kowalska"))
    body = str(data.get("body", "Hej, masz chwilę? (Test)"))
    trigger_commhub_alert(svc, chat_name, body, duration=6)
    request_deck_refresh(force=True)
    return jsonify({"status": "sukces"})

@app.route('/set_key', methods=['POST'])
def set_key():
    data = request.json or {}
    p, k = int(data['page']), int(data['key'])
    pages = get_active_pages()
    if p not in pages or not (0 <= k < 8):
        return jsonify({"status": "error", "message": "Nieprawidłowa strona lub numer przycisku."}), 400
    old_cmd = str(pages[p][k].get('command', '')).strip()
    new_cmd = str(data.get('command', '')).strip()
    if active_folder and active_folder in folders and old_cmd == "FOLDER:BACK" and new_cmd != "FOLDER:BACK":
        if count_folder_back_buttons(active_folder, exclude_page=p, exclude_key=k) == 0:
            return jsonify({
                "status": "error",
                "message": "Nie można usunąć jedynego przycisku powrotu (FOLDER:BACK). Możesz go przenieść w inne miejsce, przeciągając kafelek w podglądzie u góry."
            }), 400
    img_path = data.get('image_path', '')
    clear_media_failure_for(img_path)
    pages[p][k] = {
        "command": data.get('command', ''),
        "image_path": img_path,
        "label": data.get('label', '')
    }
    save_config()
    if p == get_active_page_idx():
        request_deck_refresh(force=True)
    return jsonify({"status": "sukces"})

@app.route('/swap_keys', methods=['POST'])
def swap_keys():
    data = request.json or {}
    p, src, dst = int(data['page']), int(data['src']), int(data['dst'])
    pages = get_active_pages()
    if p in pages and 0 <= src < 8 and 0 <= dst < 8 and src != dst:
        pages[p][src], pages[p][dst] = pages[p][dst], pages[p][src]
        save_config()
        if p == get_active_page_idx():
            request_deck_refresh(force=True)
    return jsonify({"status": "sukces"})

@app.route('/trigger_key', methods=['POST'])
def trigger_key_route():
    data = request.json or {}
    p = int(data.get('page', get_active_page_idx()))
    trigger_key_logic(p, int(data['key']))
    time.sleep(0.05)
    return jsonify({
        "status": "sukces",
        "active_folder": active_folder,
        "current_page": get_active_page_idx()
    })

@app.route('/set_deck_brightness', methods=['POST'])
def set_deck_brightness_route():
    global deck_brightness
    try:
        deck_brightness = max(5, min(100, int(request.json.get('brightness', 50))))
        request_deck_refresh(brightness=deck_brightness)
        save_config()
    except Exception: pass
    return jsonify({"status": "sukces", "brightness": deck_brightness})

@app.route('/set_obs_config', methods=['POST'])
def set_obs_config():
    data = request.json
    with obs_lock:
        obs_config["host"] = str(data.get("host", "127.0.0.1")).strip() or "127.0.0.1"
        try: obs_config["port"] = int(data.get("port", 4455))
        except ValueError: obs_config["port"] = 4455
        obs_config["password"] = str(data.get("password", ""))
        obs_disconnect()
        obs_ensure_connected()
    save_config()
    request_deck_refresh(force=True)
    return jsonify({
        "status": "sukces",
        "connected": obs_state["connected"],
        "error": obs_state["error"],
        "scenes": obs_state["scenes"],
        "inputs": obs_state["inputs"]
    })

@app.route('/set_commhub_config', methods=['POST'])
def set_commhub_config():
    data = request.json or {}
    commhub_config["host"] = str(data.get("host", "127.0.0.1")).strip() or "127.0.0.1"
    try:
        commhub_config["port"] = int(data.get("port", 17321))
    except ValueError:
        commhub_config["port"] = 17321
    save_config()
    commhub_fetch_state()
    request_deck_refresh(force=True)
    with commhub_lock:
        snap = dict(commhub_state)
    return jsonify({"status": "sukces", **snap})

@app.route('/commhub_status')
def commhub_status_route():
    with commhub_lock:
        snap = dict(commhub_state)
    return jsonify(snap)

@app.route('/commhub_call_action', methods=['POST'])
def commhub_call_action_route():
    data = request.json or {}
    res = handle_incoming_call_action(data.get("action", ""))
    return jsonify(res), (200 if res.get("ok") else 400)

@app.route('/commhub_call_test', methods=['POST'])
def commhub_call_test_route():
    data = request.json or {}
    svc = str(data.get("service", "discord")).strip().lower()
    caller = str(data.get("callerName", "Jan Testowy")).strip() or "Jan Testowy"
    dur = int(data.get("durationSec", 15) or 15)
    try:
        res = commhub_post("/api/call/test", {"service": svc, "callerName": caller, "durationSec": dur})
        commhub_fetch_state()
        return jsonify({"status": "sukces", **res})
    except Exception as e:
        return jsonify({"status": "error", "message": f"Brak połączenia z CommHub: {e}"}), 502

@app.route('/commhub_discord_catalog')
def commhub_discord_catalog_route():
    url = f"{commhub_base_url()}/api/discord/catalog"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "StreamDeckNeo/1.3"})
        with urllib.request.urlopen(req, timeout=2.0) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        return jsonify(data)
    except Exception:
        with commhub_lock:
            dc = dict(commhub_state.get("discord", {}) or {})
        return jsonify({
            "ok": bool(commhub_state.get("connected")),
            "currentAccount": dc.get("currentAccount"),
            "currentGuildId": dc.get("currentGuildId", ""),
            "currentGuildName": dc.get("currentGuildName", ""),
            "inVoice": bool(dc.get("inVoice")),
            "voiceChannel": dc.get("voiceChannel", ""),
            "voiceChannelId": dc.get("voiceChannelId", ""),
            "servers": dc.get("servers", []) or [],
            "voiceChannels": dc.get("voiceChannels", []) or [],
            "contacts": dc.get("contacts", []) or []
        })

@app.route('/commhub_discord_windows')
def commhub_discord_windows_route():
    url = f"{commhub_base_url()}/api/discord/windows"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "StreamDeckNeo/1.3"})
        with urllib.request.urlopen(req, timeout=3.0) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        return jsonify(data)
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)[:120], "windows": [], "screens": [], "detectedGame": None})

@app.route('/commhub_discord_scan', methods=['POST'])
def commhub_discord_scan_route():
    data = request.json or {}
    guild_id = str(data.get("guildId", "") or "").strip()
    guild_name = str(data.get("guildName", "") or "").strip()
    try:
        commhub_post("/api/discord/action", {
            "action": "scan_server",
            "guildId": guild_id,
            "guildName": guild_name
        })
        time.sleep(0.85)
        commhub_fetch_state()
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)[:120]}), 502
    return commhub_discord_catalog_route()

@app.route('/set_theme', methods=['POST'])
def set_theme():
    global current_theme, custom_accent
    data = request.json or {}
    t = str(data.get('theme', current_theme) or 'white')
    if t in THEMES:
        current_theme = t
    if 'custom_accent' in data:
        custom_accent = sanitize_hex_color(data.get('custom_accent', ''))
    save_config(); request_deck_refresh(force=True)
    return jsonify({"status": "sukces", "theme": current_theme, "custom_accent": custom_accent})

@app.route('/set_icon_pack', methods=['POST'])
def set_icon_pack():
    global current_icon_pack
    pack = request.json.get('icon_pack', 'classic')
    if pack in ICON_PACKS:
        current_icon_pack = pack
        save_config()
        request_deck_refresh(force=True)
    return jsonify({"status": "sukces", "icon_pack": current_icon_pack})

@app.route('/change_page', methods=['POST'])
def change_page():
    data = request.json or {}
    set_active_page_idx(int(data.get('page', 0)))
    request_deck_refresh(force=True)
    return jsonify({"status": "sukces", "current_page": get_active_page_idx()})

@app.route('/add_page', methods=['POST'])
def add_page():
    global total_pages
    pages = get_active_pages()
    new_idx = len(pages)
    pages[new_idx] = make_empty_page()
    if not active_folder:
        total_pages = len(button_configs)
    save_config()
    request_deck_refresh(force=True)
    return jsonify({"status": "sukces"})

@app.route('/delete_page', methods=['POST'])
def delete_page():
    global total_pages
    pages = get_active_pages()
    if len(pages) <= 1:
        return jsonify({"status": "error", "message": "Nie można usunąć ostatniej karty!"}), 400
    data = request.json or {}
    p_del = int(data.get('page', get_active_page_idx()))
    if active_folder and active_folder in folders:
        if count_folder_back_buttons(active_folder, exclude_page=p_del) == 0:
            return jsonify({
                "status": "error",
                "message": "Nie można usunąć karty zawierającej jedyny przycisk powrotu (FOLDER:BACK). Przenieś go najpierw lub utwórz drugi."
            }), 400
    new_c, idx = {}, 0
    for p in sorted(pages.keys()):
        if p == p_del:
            continue
        new_c[idx] = pages[p]
        idx += 1
    if active_folder and active_folder in folders:
        folders[active_folder]["pages"] = new_c
        cur_p = int(folder_pages.get(active_folder, 0))
        if cur_p >= len(new_c):
            folder_pages[active_folder] = max(0, len(new_c) - 1)
    else:
        button_configs.clear()
        button_configs.update(new_c)
        total_pages = len(button_configs)
        set_active_page_idx(min(current_page, total_pages - 1))
    save_config()
    request_deck_refresh(force=True)
    return jsonify({"status": "sukces"})

@app.route('/create_folder', methods=['POST'])
def create_folder_route():
    data = request.json or {}
    raw_name = str(data.get("name", "")).strip()
    if not raw_name:
        return jsonify({"status": "error", "message": "Podaj nazwę folderu."}), 400
    fid = slugify_folder_id(raw_name)
    preset = str(data.get("icon_preset", "folder") or "folder")
    if preset not in FOLDER_ICON_PRESETS:
        preset = "folder"
    ft = str(data.get("theme", "") or "")
    if ft not in THEMES:
        ft = ""
    fp = str(data.get("icon_pack", "") or "")
    if fp not in ICON_PACKS:
        fp = ""
    fm = str(data.get("infobar_mode", "") or "")
    if fm not in INFOBAR_MODES:
        fm = ""
    folders[fid] = {
        "name": raw_name[:24],
        "icon_preset": preset,
        "theme": ft,
        "custom_accent": sanitize_hex_color(data.get("custom_accent", "")),
        "icon_pack": fp,
        "infobar_mode": fm,
        "infobar_text": str(data.get("infobar_text", "") or "")[:32],
        "pages": make_new_folder_pages()
    }
    save_config()
    return jsonify({"status": "sukces", "folder_id": fid})

@app.route('/update_folder', methods=['POST'])
def update_folder_route():
    data = request.json or {}
    fid = str(data.get("folder_id") or active_folder or "").strip()
    if fid not in folders:
        return jsonify({"status": "error", "message": "Nie znaleziono folderu."}), 404
    f_obj = folders[fid]
    if "name" in data and str(data["name"]).strip():
        f_obj["name"] = str(data["name"]).strip()[:24]
    if "icon_preset" in data:
        ip = str(data["icon_preset"] or "folder")
        if ip in FOLDER_ICON_PRESETS:
            f_obj["icon_preset"] = ip
    if "theme" in data:
        ft = str(data["theme"] or "")
        f_obj["theme"] = ft if ft in THEMES else ""
    if "custom_accent" in data:
        f_obj["custom_accent"] = sanitize_hex_color(data["custom_accent"])
    if "icon_pack" in data:
        fp = str(data["icon_pack"] or "")
        f_obj["icon_pack"] = fp if fp in ICON_PACKS else ""
    if "infobar_mode" in data:
        fm = str(data["infobar_mode"] or "")
        f_obj["infobar_mode"] = fm if fm in INFOBAR_MODES else ""
    if "infobar_text" in data:
        f_obj["infobar_text"] = str(data["infobar_text"] or "")[:32]
    save_config()
    request_deck_refresh(force=(active_folder == fid))
    return jsonify({"status": "sukces"})

@app.route('/delete_folder', methods=['POST'])
def delete_folder_route():
    global active_folder
    data = request.json or {}
    fid = str(data.get("folder_id", "")).strip()
    if fid not in folders:
        return jsonify({"status": "error", "message": "Nie znaleziono folderu."}), 404
    del folders[fid]
    folder_pages.pop(fid, None)
    if active_folder == fid:
        active_folder = None
    save_config()
    request_deck_refresh(force=True)
    return jsonify({"status": "sukces"})

@app.route('/enter_folder', methods=['POST'])
def enter_folder_route():
    global active_folder
    data = request.json or {}
    fid = data.get("folder_id")
    if not fid:
        active_folder = None
    else:
        fid_s = str(fid).strip()
        if fid_s not in folders:
            return jsonify({"status": "error", "message": "Nie znaleziono folderu."}), 404
        active_folder = fid_s
        folder_pages.setdefault(fid_s, 0)
    request_deck_refresh(force=True)
    return jsonify({"status": "sukces", "active_folder": active_folder})

@app.route('/set_widget_sizes', methods=['POST'])
def set_widget_sizes():
    global main_font_size, sub_font_size
    try:
        main_font_size = int(request.json.get('main_font_size', 32))
        sub_font_size = int(request.json.get('sub_font_size', 14))
        save_config(); request_deck_refresh(force=True)
    except Exception: pass
    return jsonify({"status": "sukces"})

@app.route('/export_config')
def export_config():
    save_config()
    with open(CONFIG_FILE, 'r', encoding='utf-8') as f: data = f.read()
    return Response(data, mimetype="application/json", headers={"Content-Disposition": "attachment;filename=streamdeck_config.json"})

@app.route('/import_config', methods=['POST'])
def import_config():
    try:
        raw = request.json
        if not isinstance(raw, dict) or "pages" not in raw:
            return jsonify({"status": "error", "message": "Nieprawidłowy format JSON."})
        with config_lock:
            tmp_path = f"{CONFIG_FILE}.tmp.{os.getpid()}"
            with open(tmp_path, 'w', encoding='utf-8') as f:
                json.dump(raw, f, indent=4, ensure_ascii=False)
                f.flush()
            os.replace(tmp_path, CONFIG_FILE)
        load_config()
        request_deck_refresh(force=True, brightness=deck_brightness)
        return jsonify({"status": "sukces"})
    except Exception as e:
        return jsonify({"status": "error", "message": str(e)})

# =========================================================================
# MOBILNY STREAM DECK — ENDPOINTY ADMINISTRACYJNE I KLIENCKIE
# =========================================================================
def _get_mobile_profile_pages(prof, folder_id=None):
    if folder_id and folder_id in folders:
        return folders[folder_id]["pages"], 4, 2, 8
    if prof.get("mirror_hardware"):
        return button_configs, 4, 2, 8
    cols = int(prof.get("cols", 4))
    rows = int(prof.get("rows", 2))
    return prof.get("pages", {0: make_empty_mobile_page(cols * rows)}), cols, rows, cols * rows

def _resolve_mobile_infobar_overrides(prof, fid):
    if fid and fid in folders:
        f_mode = folders[fid].get("infobar_mode", "")
        if f_mode in INFOBAR_MODES:
            return None, None
    if not prof:
        return None, None
    pm = str(prof.get("infobar_mode", "") or "")
    if pm not in INFOBAR_MODES:
        return None, None
    pt = str(prof.get("infobar_text", "") or "").strip()[:32]
    return pm, (pt if (pm == "custom" or pt) else None)

def _serialize_mobile_profile_meta(p):
    return {
        "id": p["id"],
        "name": p["name"],
        "device_type": p["device_type"],
        "cols": p["cols"],
        "rows": p["rows"],
        "mirror_hardware": bool(p.get("mirror_hardware", False)),
        "theme": p.get("theme", ""),
        "icon_pack": p.get("icon_pack", ""),
        "show_infobar": bool(p.get("show_infobar", True)),
        "infobar_mode": p.get("infobar_mode", ""),
        "infobar_text": p.get("infobar_text", ""),
        "page_count": len(button_configs) if p.get("mirror_hardware") else len(p.get("pages", {}))
    }

@app.route('/mobile/qr.svg')
def mobile_qr_svg():
    svg = generate_qr_svg(get_mobile_url())
    return Response(svg, mimetype='image/svg+xml', headers={'Cache-Control': 'no-store'})

@app.route('/set_mobile_config', methods=['POST'])
def set_mobile_config():
    data = request.json or {}
    if "enabled" in data:
        mobile_config["enabled"] = bool(data["enabled"])
    if "public_host" in data:
        mobile_config["public_host"] = str(data.get("public_host", "") or "").strip()[:80]
    if data.get("regenerate_password"):
        pin = f"{secrets.randbelow(900000) + 100000}"
        mobile_config["password_display"] = pin
        mobile_config["password_hash"] = hash_mobile_password(pin)
    elif data.get("password"):
        pw = str(data["password"]).strip()
        if len(pw) >= 3:
            mobile_config["password_display"] = pw[:32]
            mobile_config["password_hash"] = hash_mobile_password(pw[:32])
    if data.get("revoke_tokens"):
        with config_lock:
            mobile_config["tokens"] = []
    save_config()
    return jsonify({
        "status": "sukces",
        "mobile_url": get_mobile_url(),
        "password_display": mobile_config.get("password_display", ""),
        "token_count": len(mobile_config.get("tokens", [])),
        "enabled": mobile_config.get("enabled", True),
        "public_host": mobile_config.get("public_host", "")
    })

@app.route('/mobile_profile/save', methods=['POST'])
def mobile_profile_save():
    data = request.json or {}
    name = str(data.get("name", "") or "").strip()
    if not name:
        return jsonify({"status": "error", "message": "Podaj nazwę profilu."}), 400
    raw_id = str(data.get("id", "") or "").strip()
    pid = slugify_mobile_profile_id(raw_id or name)
    existing = mobile_profiles.get(pid)
    cols = max(2, min(8, int(data.get("cols", existing["cols"] if existing else 4) or 4)))
    rows = max(2, min(6, int(data.get("rows", existing["rows"] if existing else 2) or 2)))
    old_pages = existing.get("pages", {}) if existing else {}
    merged = {
        "name": name,
        "device_type": data.get("device_type", existing["device_type"] if existing else "phone"),
        "cols": cols,
        "rows": rows,
        "mirror_hardware": bool(data.get("mirror_hardware", False)),
        "theme": str(data.get("theme", "") or ""),
        "icon_pack": str(data.get("icon_pack", "") or ""),
        "show_infobar": bool(data.get("show_infobar", True)),
        "infobar_mode": str(data.get("infobar_mode", "") or ""),
        "infobar_text": str(data.get("infobar_text", "") or "")[:32],
        "pages": old_pages
    }
    mobile_profiles[pid] = normalize_mobile_profile(pid, merged)
    save_config()
    return jsonify({
        "status": "sukces",
        "profile_id": pid,
        "profile": _serialize_mobile_profile_meta(mobile_profiles[pid]),
        "profiles": {k: _serialize_mobile_profile_meta(v) for k, v in mobile_profiles.items()}
    })

@app.route('/mobile_profile/delete', methods=['POST'])
def mobile_profile_delete():
    data = request.json or {}
    pid = str(data.get("id", "") or "").strip()
    if pid not in mobile_profiles:
        return jsonify({"status": "error", "message": "Nie znaleziono profilu."}), 404
    if len(mobile_profiles) <= 1:
        return jsonify({"status": "error", "message": "Musi pozostać co najmniej 1 profil mobilny."}), 400
    del mobile_profiles[pid]
    save_config()
    return jsonify({"status": "sukces"})

@app.route('/mobile_profile/set_key', methods=['POST'])
def mobile_profile_set_key():
    data = request.json or {}
    pid = str(data.get("profile_id", "") or "").strip()
    if pid not in mobile_profiles:
        return jsonify({"status": "error", "message": "Nieznany profil."}), 404
    prof = mobile_profiles[pid]
    if prof.get("mirror_hardware"):
        return jsonify({"status": "error", "message": "Ten profil jest kopią sprzętu — edytuj przyciski w głównym widoku."}), 400
    p_idx = int(data.get("page", 0) or 0)
    k_idx = int(data.get("key", 0) or 0)
    max_k = prof["cols"] * prof["rows"]
    if k_idx < 0 or k_idx >= max_k:
        return jsonify({"status": "error", "message": "Nieprawidłowy numer przycisku."}), 400
    pages = prof["pages"]
    if p_idx not in pages:
        pages[p_idx] = make_empty_mobile_page(max_k)
    cmd = str(data.get("command", "") or "").strip()
    img = str(data.get("image_path", "") or "").strip()
    lbl = str(data.get("label", "") or "").strip()
    clear_media_failure_for(img)
    pages[p_idx][k_idx] = {"command": cmd, "image_path": img, "label": lbl}
    save_config()
    with cache_lock:
        mobile_preview_cache.clear()
    return jsonify({"status": "sukces"})

@app.route('/mobile_profile/swap_keys', methods=['POST'])
def mobile_profile_swap_keys():
    data = request.json or {}
    pid = str(data.get("profile_id", "") or "").strip()
    if pid not in mobile_profiles:
        return jsonify({"status": "error", "message": "Nieznany profil."}), 404
    prof = mobile_profiles[pid]
    if prof.get("mirror_hardware"):
        return jsonify({"status": "error", "message": "Ten profil jest kopią sprzętu — zamieniaj kafelki w głównym widoku."}), 400
    try:
        p_idx = int(data.get("page", 0) or 0)
        src = int(data.get("src", -1))
        dst = int(data.get("dst", -1))
    except Exception:
        return jsonify({"status": "error", "message": "Nieprawidłowe parametry."}), 400
    max_k = prof["cols"] * prof["rows"]
    pages = prof["pages"]
    if p_idx in pages and 0 <= src < max_k and 0 <= dst < max_k and src != dst:
        pages[p_idx][src], pages[p_idx][dst] = pages[p_idx][dst], pages[p_idx][src]
        save_config()
        with cache_lock:
            mobile_preview_cache.clear()
    return jsonify({"status": "sukces"})

@app.route('/mobile_profile/page', methods=['POST'])
def mobile_profile_page_action():
    data = request.json or {}
    pid = str(data.get("profile_id", "") or "").strip()
    act = str(data.get("action", "add") or "add").lower()
    if pid not in mobile_profiles:
        return jsonify({"status": "error", "message": "Nieznany profil."}), 404
    prof = mobile_profiles[pid]
    if prof.get("mirror_hardware"):
        return jsonify({"status": "error", "message": "Profil lustrzany korzysta ze stron fizycznego Stream Decka."}), 400
    max_k = prof["cols"] * prof["rows"]
    pages = prof["pages"]
    if act == "add":
        new_idx = (max(pages.keys()) + 1) if pages else 0
        pages[new_idx] = make_empty_mobile_page(max_k)
        save_config()
        return jsonify({"status": "sukces", "page": new_idx, "page_count": len(pages)})
    if act == "delete":
        p_idx = int(data.get("page", 0) or 0)
        if len(pages) <= 1:
            return jsonify({"status": "error", "message": "Profil musi mieć co najmniej 1 stronę."}), 400
        if p_idx in pages:
            del pages[p_idx]
            reindexed = {i: pages[k] for i, k in enumerate(sorted(pages.keys()))}
            prof["pages"] = reindexed
            save_config()
        return jsonify({"status": "sukces", "page": 0, "page_count": len(prof["pages"])})
    return jsonify({"status": "error", "message": "Nieznana akcja."}), 400

@app.route('/mobile_profile/copy_hardware', methods=['POST'])
def mobile_profile_copy_hardware():
    data = request.json or {}
    pid = str(data.get("profile_id", "") or "").strip()
    if pid not in mobile_profiles:
        return jsonify({"status": "error", "message": "Nieznany profil."}), 404
    prof = mobile_profiles[pid]
    max_k = prof["cols"] * prof["rows"]
    new_pages = {}
    for p_idx in sorted(button_configs.keys()):
        pdict = make_empty_mobile_page(max_k)
        for k in range(min(8, max_k)):
            src = button_configs[p_idx].get(k, {})
            pdict[k] = {
                "command": str(src.get("command", "") or ""),
                "image_path": str(src.get("image_path", "") or ""),
                "label": str(src.get("label", "") or "")
            }
        new_pages[p_idx] = pdict
    prof["pages"] = new_pages or {0: make_empty_mobile_page(max_k)}
    save_config()
    with cache_lock:
        mobile_preview_cache.clear()
    return jsonify({"status": "sukces", "page_count": len(prof["pages"])})

@app.route('/mobile_profile/data/<profile_id>')
def mobile_profile_data(profile_id):
    if profile_id not in mobile_profiles:
        return jsonify({"status": "error", "message": "Nieznany profil."}), 404
    prof = mobile_profiles[profile_id]
    ser_pages = {str(p): {str(k): v for k, v in pdict.items()} for p, pdict in prof["pages"].items()}
    return jsonify({
        "status": "sukces",
        "profile": {**_serialize_mobile_profile_meta(prof), "pages": ser_pages}
    })

@app.route('/mobile_profile/key_preview/<profile_id>/<int:page>/<int:key>')
def mobile_profile_key_preview(profile_id, page, key):
    return api_mobile_key_img(profile_id, page, key)

@app.route('/mobile')
@app.route('/mobile/')
def mobile_page():
    return render_template('mobile.html', version=APP_VERSION)

@app.route('/api/mobile/status')
def api_mobile_status():
    tok = request.cookies.get("sd_mobile_token", "")
    authed = is_local_request() or is_valid_mobile_token(tok)
    plist = [_serialize_mobile_profile_meta(p) for p in mobile_profiles.values()]
    return jsonify({
        "ok": True,
        "authenticated": authed,
        "hostName": socket.gethostname(),
        "version": APP_VERSION,
        "profiles": plist
    })

@app.route('/api/mobile/auth', methods=['POST'])
def api_mobile_auth():
    data = request.json or {}
    pw = str(data.get("password", "") or "")
    if not verify_mobile_password(pw, mobile_config.get("password_hash", "")):
        return jsonify({"ok": False, "error": "Nieprawidłowe hasło"}), 401
    tok = issue_mobile_token(request.headers.get("User-Agent", ""))
    resp = make_response(jsonify({"ok": True, "authenticated": True}))
    resp.set_cookie("sd_mobile_token", tok, max_age=365 * 86400, httponly=True, samesite="Lax")
    return resp

@app.route('/api/mobile/logout', methods=['POST'])
def api_mobile_logout():
    tok = request.cookies.get("sd_mobile_token", "")
    if tok:
        revoke_mobile_token(tok)
    resp = make_response(jsonify({"ok": True, "authenticated": False}))
    resp.delete_cookie("sd_mobile_token")
    return resp

@app.route('/api/mobile/state')
def api_mobile_state():
    pid = str(request.args.get("profile", "") or "")
    if pid not in mobile_profiles:
        pid = next(iter(mobile_profiles.keys()), "")
    if not pid:
        return jsonify({"ok": False, "error": "Brak profili mobilnych"}), 404
    prof = mobile_profiles[pid]
    fid = str(request.args.get("folder", "") or "").strip() or None
    if fid and fid not in folders:
        fid = None
    pages, cols, rows, total_keys = _get_mobile_profile_pages(prof, folder_id=fid)
    t_pages = max(1, len(pages))
    try:
        p_idx = int(request.args.get("page", 0) or 0)
    except Exception:
        p_idx = 0
    if p_idx not in pages:
        p_idx = sorted(pages.keys())[0] if pages else 0
    p_dict = pages.get(p_idx, {})
    eff_theme = prof.get("theme") or None
    eff_pack = prof.get("icon_pack") or None
    eff_ib_mode, eff_ib_text = _resolve_mobile_infobar_overrides(prof, fid)

    with render_context(theme=eff_theme, icon_pack=eff_pack, folder=fid, page=p_idx, total_pages=t_pages, infobar_mode=eff_ib_mode, infobar_text=eff_ib_text):
        td = get_effective_theme_dict()
        actual_ib_mode = get_effective_infobar_mode()
        keys_out = []
        for k in range(total_keys):
            kcfg = p_dict.get(k, {"command": "", "image_path": "", "label": ""})
            sig_obj = get_key_render_signature(p_idx, k, kcfg)
            sig_hash = hashlib.md5(repr(sig_obj).encode("utf-8")).hexdigest()[:10]
            cmd_str = str(kcfg.get("command", "") or "")
            keys_out.append({
                "key": k,
                "sig": sig_hash,
                "label": str(kcfg.get("label", "") or ""),
                "is_folder": cmd_str.startswith("FOLDER:"),
                "empty": not bool(cmd_str or kcfg.get("image_path"))
            })
        ib_sig = hashlib.md5(repr(get_infobar_signature()).encode("utf-8")).hexdigest()[:10]

    call = get_active_incoming_call()
    return jsonify({
        "ok": True,
        "profile": _serialize_mobile_profile_meta(prof),
        "cols": cols,
        "rows": rows,
        "current_page": p_idx,
        "total_pages": t_pages,
        "folder": fid or "",
        "folder_name": folders[fid]["name"] if fid else "",
        "show_infobar": bool(prof.get("show_infobar", True)),
        "effective_infobar_mode": actual_ib_mode,
        "keys": keys_out,
        "infobar_sig": ib_sig,
        "incoming_call": call,
        "theme_colors": {"bg": td["bg"], "card": td["card"], "fg": td["fg"], "accent2": td.get("accent2", td["fg"]), "alert": td["alert"]}
    })

@app.route('/api/mobile/key_img/<profile_id>/<int:page>/<int:key>')
def api_mobile_key_img(profile_id, page, key):
    if profile_id not in mobile_profiles:
        return jsonify({"ok": False, "error": "Unknown profile"}), 404
    prof = mobile_profiles[profile_id]
    fid = str(request.args.get("folder", "") or "").strip() or None
    if fid and fid not in folders:
        fid = None
    pages, cols, rows, total_keys = _get_mobile_profile_pages(prof, folder_id=fid)
    if key < 0 or key >= total_keys:
        return jsonify({"ok": False, "error": "Invalid key"}), 404
    kcfg = pages.get(page, {}).get(key, {"command": "", "image_path": "", "label": ""})
    eff_theme = prof.get("theme") or None
    eff_pack = prof.get("icon_pack") or None
    t_pages = max(1, len(pages))
    with render_context(theme=eff_theme, icon_pack=eff_pack, folder=fid, page=page, total_pages=t_pages):
        sig = ("mkey", profile_id, fid or "", eff_theme or "", eff_pack or "", get_key_render_signature(page, key, kcfg))
        with cache_lock:
            cached = mobile_preview_cache.get(sig)
            if cached is not None:
                mobile_preview_cache.move_to_end(sig)
                return Response(cached, mimetype='image/png', headers={'Cache-Control': 'no-store'})
        buf = io.BytesIO()
        render_key_pil(page, key, kcfg, size=(128, 128)).save(buf, format="PNG")
        png_bytes = buf.getvalue()
    with cache_lock:
        mobile_preview_cache[sig] = png_bytes
        if len(mobile_preview_cache) > 160:
            mobile_preview_cache.popitem(last=False)
    return Response(png_bytes, mimetype='image/png', headers={'Cache-Control': 'no-store'})

@app.route('/api/mobile/infobar_preview')
def api_mobile_infobar_preview():
    pid = str(request.args.get("profile", "") or "")
    prof = mobile_profiles.get(pid) if pid in mobile_profiles else None
    fid = str(request.args.get("folder", "") or "").strip() or None
    if fid and fid not in folders:
        fid = None
    try:
        p_idx = int(request.args.get("page", 0) or 0)
    except Exception:
        p_idx = 0
    if prof:
        pages, _, _, _ = _get_mobile_profile_pages(prof, folder_id=fid)
        eff_theme = prof.get("theme") or None
        eff_pack = prof.get("icon_pack") or None
        eff_ib_mode, eff_ib_text = _resolve_mobile_infobar_overrides(prof, fid)
        t_pages = max(1, len(pages))
    else:
        eff_theme, eff_pack, eff_ib_mode, eff_ib_text, t_pages = None, None, None, None, get_active_total_pages()
    with render_context(theme=eff_theme, icon_pack=eff_pack, folder=fid, page=p_idx, total_pages=t_pages, infobar_mode=eff_ib_mode, infobar_text=eff_ib_text):
        buf = io.BytesIO()
        render_infobar_pil(size=(248, 58)).save(buf, format="PNG")
        png_bytes = buf.getvalue()
    return Response(png_bytes, mimetype='image/png', headers={'Cache-Control': 'no-store'})

@app.route('/api/mobile/trigger', methods=['POST'])
def api_mobile_trigger():
    data = request.json or {}
    pid = str(data.get("profile_id", "") or "")
    if pid not in mobile_profiles:
        return jsonify({"ok": False, "error": "Unknown profile"}), 404
    prof = mobile_profiles[pid]
    fid = str(data.get("folder", "") or "").strip() or None
    if fid and fid not in folders:
        fid = None
    pages, cols, rows, total_keys = _get_mobile_profile_pages(prof, folder_id=fid)
    try:
        p_idx = int(data.get("page", 0) or 0)
        k_idx = int(data.get("key", 0) or 0)
    except Exception:
        return jsonify({"ok": False, "error": "Bad params"}), 400
    if k_idx < 0 or k_idx >= total_keys:
        return jsonify({"ok": False, "error": "Invalid key"}), 400
    raw_cmd = pages.get(p_idx, {}).get(k_idx, {}).get("command", "")
    cmd = normalize_mon_cmd(raw_cmd)
    if cmd == "FOLDER:BACK":
        return jsonify({"ok": True, "next_folder": "", "next_page": 0})
    if cmd.startswith("FOLDER:"):
        target_f = cmd[7:].strip()
        if target_f in folders:
            return jsonify({"ok": True, "next_folder": target_f, "next_page": 0})
        return jsonify({"ok": False, "error": "Folder not found"}), 404
    scope_prefix = f"F:{fid}" if fid else "R"
    state_key = f"{scope_prefix}_{p_idx}_{k_idx}"
    if cmd == "WIDGET:CLOCK":
        clock_states[state_key] = "date" if clock_states.get(state_key, "time") == "time" else "time"
        return jsonify({"ok": True})
    if cmd in ("WIDGET:GPU", "WIDGET:VRAM"):
        gpu_states[state_key] = gpu_states.get(state_key, 0) + 1
        return jsonify({"ok": True})
    if cmd == "WIDGET:BRIGHTNESS":
        mon_states[state_key] = mon_states.get(state_key, 0) + 1
        return jsonify({"ok": True})
    threading.Thread(target=execute_button_command, args=(cmd,), daemon=True).start()
    return jsonify({"ok": True})

@app.route('/api/mobile/call_action', methods=['POST'])
def api_mobile_call_action():
    data = request.json or {}
    res = handle_incoming_call_action(data.get("action", ""))
    return jsonify(res), (200 if res.get("ok") else 400)

@app.route('/restart', methods=['POST'])
def restart_app():
    def do_restart():
        time.sleep(0.3)
        try:
            with deck_lock:
                if deck: deck.close()
        except Exception: pass
        if "INVOCATION_ID" in os.environ:
            subprocess.Popen(["systemctl", "--user", "restart", "streamdeck-neo.service"], start_new_session=True)
        else:
            os.execv(sys.executable, [sys.executable, CURRENT_SCRIPT_PATH])
    threading.Thread(target=do_restart, daemon=True).start()
    return jsonify({"status": "sukces"})

if __name__ == '__main__':
    load_config()
    threading.Thread(target=streamdeck_lifecycle_loop, daemon=True).start()
    bind_host = "0.0.0.0" if mobile_config.get("enabled", True) else "127.0.0.1"
    bind_port = int(mobile_config.get("port", 5000) or 5000)
    print(f"[WEB] Panel Desktop: http://127.0.0.1:{bind_port} | Mobilny Stream Deck: {get_mobile_url()}")
    app.run(host=bind_host, port=bind_port, threaded=True, use_reloader=False)
EOF

# 6. Generowanie UI (templates/index.html - v1.4.2)
echo "[6/8] Budowanie interfejsu WWW $INSTALL_DIR/templates/index.html (v${VERSION})..."
cat << 'EOF' > "$INSTALL_DIR/templates/index.html"
<!DOCTYPE html>
<html lang="pl">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Stream Deck Neo - Konfigurator v{{ version }}</title>
    <style>
        :root { --bg-dark: #1e1e2e; --bg-panel: #313244; --border: #45475a; --accent: #89b4fa; --accent-hover: #74c7ec; --text: #cdd6f4; --success: #a6e3a1; --alert: #ff5555; --warning: #fab387; }
        body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: var(--bg-dark); color: var(--text); padding: 20px; margin: 0; }
        .container { max-width: 1200px; margin: 0 auto; }
        .header-bar { display: flex; align-items: center; justify-content: space-between; margin-bottom: 18px; flex-wrap: wrap; gap: 12px; }
        .header-title { font-size: 1.45rem; font-weight: bold; display: flex; align-items: center; gap: 10px; }
        .version-badge { background: var(--accent); color: #11111b; padding: 3px 10px; border-radius: 20px; font-size: 0.85rem; font-weight: bold; }
        .header-actions { display: flex; gap: 10px; flex-wrap: wrap; }

        .top-bar { display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 18px; }
        .panel { background: var(--bg-panel); padding: 16px; border-radius: 14px; flex: 1; min-width: 230px; border: 1px solid var(--border); box-shadow: 0 4px 6px rgba(0,0,0,0.12); }
        .panel h3 { margin: 0 0 10px 0; color: var(--success); font-size: 1.02rem; }

        .btn { padding: 9px 14px; background: var(--border); border: none; color: white; border-radius: 8px; cursor: pointer; font-weight: bold; font-size: 0.86rem; transition: all 0.2s ease; }
        .btn:hover { background: #585b70; transform: translateY(-1px); }
        .btn.active { background: var(--accent); color: #11111b; box-shadow: 0 0 10px rgba(137, 180, 250, 0.4); }
        .btn-add { background: var(--success); color: #11111b; }
        .btn-delete { background: var(--alert); color: white; }
        .btn-restart { background: var(--warning); color: #11111b; }
        .btn-secondary { background: #45475a; color: var(--text); }

        .page-buttons { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }

        .obs-status { font-size: 0.78rem; padding: 2px 8px; border-radius: 12px; font-weight: bold; margin-left: 6px; }
        .obs-on { background: rgba(166, 227, 161, 0.2); color: var(--success); }
        .obs-off { background: rgba(255, 85, 85, 0.2); color: var(--alert); }
        .obs-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: flex-end; }
        .obs-row .input-group { flex: 1; min-width: 110px; margin-bottom: 0; }
        .obs-help { font-size: 0.8rem; color: #bac2de; margin-top: 10px; background: #181825; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--border); line-height: 1.45; }
        .obs-err { color: var(--alert); font-size: 0.82rem; margin-top: 8px; font-weight: 600; background: rgba(255,85,85,0.1); padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(255,85,85,0.35); }
        .obs-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
        .chip { background: #242535; border: 1px solid var(--accent); color: var(--accent); font-size: 0.76rem; padding: 3px 8px; border-radius: 6px; cursor: pointer; }
        .chip:hover { background: var(--accent); color: #11111b; }

        .virtual-deck-panel { background: #181825; border: 1px solid var(--accent); margin-bottom: 24px; }
        .virtual-deck-panel h3 { color: var(--accent); display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
        .virtual-deck-hint { font-size: 0.8rem; color: #a6adc8; font-weight: normal; }
        .vdeck-grid { display: grid; grid-template-columns: repeat(4, 116px); gap: 16px; justify-content: center; padding: 10px 0; }
        .vkey { position: relative; width: 116px; height: 116px; background: #11111b; border: 2px solid var(--border); border-radius: 16px; overflow: hidden; cursor: grab; transition: transform 0.15s ease, border-color 0.15s ease; display: flex; align-items: center; justify-content: center; }
        .vkey:hover { border-color: var(--accent); transform: scale(1.03); }
        .vkey.drag-over { border-color: var(--success); box-shadow: 0 0 14px rgba(166, 227, 161, 0.5); transform: scale(1.05); }
        .vkey img { width: 100%; height: 100%; object-fit: cover; pointer-events: none; }
        .vkey-badge { position: absolute; top: 5px; left: 6px; background: rgba(17,17,27,0.8); color: #cdd6f4; font-size: 0.72rem; font-weight: bold; padding: 2px 6px; border-radius: 6px; }
        .vkey-test { position: absolute; top: 5px; right: 5px; background: rgba(137,180,250,0.9); color: #11111b; border: none; border-radius: 6px; font-size: 0.72rem; font-weight: bold; padding: 2px 6px; cursor: pointer; }
        .vkey-test:hover { background: var(--success); }

        /* Podgląd dolnego ekraniku Infobar + Touch Points */
        .infobar-row { display: flex; align-items: center; justify-content: center; gap: 18px; margin-top: 12px; padding-top: 12px; border-top: 1px dashed var(--border); flex-wrap: wrap; }
        .touch-point { width: 34px; height: 34px; border-radius: 50%; background: #11111b; border: 2px solid var(--accent); color: var(--accent); font-weight: bold; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: all 0.15s ease; }
        .touch-point:hover { background: var(--accent); color: #11111b; transform: scale(1.08); }
        .touch-point.call-accept { border-color: #22c55e; background: #16a34a; color: #ffffff; box-shadow: 0 0 14px rgba(34, 197, 94, 0.75); }
        .touch-point.call-reject { border-color: #ef4444; background: #dc2626; color: #ffffff; box-shadow: 0 0 14px rgba(239, 68, 68, 0.75); }
        .mob-layout { display: grid; grid-template-columns: 230px 1fr; gap: 16px; align-items: start; }
        @media (max-width: 780px) { .mob-layout { grid-template-columns: 1fr; } }
        .mob-qr-box { background: #181825; border: 1px solid var(--border); border-radius: 12px; padding: 12px; text-align: center; }
        .mob-qr-box img { width: 186px; height: 186px; display: block; margin: 0 auto 8px auto; border-radius: 10px; background: #fff; }
        .mob-url { font-family: monospace; font-size: 0.78rem; color: var(--accent); word-break: break-all; margin: 4px 0 8px 0; cursor: pointer; }
        .mob-prof-list { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; }
        .mob-prof-chip { background: #1e1e2e; border: 1px solid var(--border); color: var(--text); border-radius: 10px; padding: 7px 12px; font-size: 0.82rem; font-weight: bold; cursor: pointer; }
        .mob-prof-chip.active { border-color: var(--accent); background: rgba(137, 180, 250, 0.16); color: #fff; }
        .mob-editor-grid { display: grid; gap: 6px; margin-top: 10px; max-width: 560px; }
        .mob-ed-key { position: relative; aspect-ratio: 1 / 1; background: #11111b; border: 2px solid var(--border); border-radius: 10px; overflow: hidden; cursor: grab; transition: transform 0.1s ease, border-color 0.12s ease; }
        .mob-ed-key.selected { border-color: var(--accent); box-shadow: 0 0 0 2px rgba(137, 180, 250, 0.35); }
        .mob-ed-key.drag-over { border-color: var(--success); border-style: dashed; transform: scale(1.04); }
        .mob-ed-key img { width: 100%; height: 100%; object-fit: cover; display: block; pointer-events: none; }
        .mob-ed-badge { position: absolute; left: 4px; top: 3px; font-size: 0.65rem; font-weight: 800; background: rgba(0,0,0,0.68); color: #fff; padding: 1px 4px; border-radius: 4px; }
        .infobar-screen { width: 248px; height: 58px; border-radius: 12px; overflow: hidden; border: 2px solid var(--border); background: #000; box-shadow: 0 0 12px rgba(0,0,0,0.45); }
        .infobar-screen img { width: 100%; height: 100%; display: block; }
        .infobar-controls { display: flex; gap: 10px; align-items: center; justify-content: center; margin-top: 12px; flex-wrap: wrap; }
        .infobar-controls select { width: auto; min-width: 240px; }
        .infobar-controls input[type="text"] { width: 220px; }

        .slider-row { display: flex; align-items: center; gap: 12px; margin-top: 6px; }
        input[type="range"] { flex: 1; accent-color: var(--accent); cursor: pointer; }
        .size-row { display: flex; gap: 10px; }
        .size-row .input-group { flex: 1; margin-bottom: 8px; }

        select { width: 100%; padding: 9px; background: #11111b; color: white; border: 1px solid var(--border); border-radius: 8px; font-weight: bold; cursor: pointer; outline: none; }
        select:focus { border-color: var(--accent); }

        .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 18px; }
        .card { background: var(--bg-panel); padding: 18px; border-radius: 14px; border: 1px solid var(--border); transition: all 0.2s ease; }
        .card.highlight { border-color: var(--accent); box-shadow: 0 0 14px rgba(137, 180, 250, 0.35); }
        .card h4 { margin: 0 0 12px 0; color: var(--accent); text-align: center; font-size: 1.05rem; }

        .input-group { margin-bottom: 10px; }
        label { font-size: 0.82rem; color: #bac2de; font-weight: 600; display: block; margin-bottom: 4px; }
        input[type="text"], input[type="number"], input[type="password"] { width: 100%; box-sizing: border-box; padding: 9px; background: #181825; color: var(--text); border: 1px solid var(--border); border-radius: 8px; outline: none; }
        input:focus { border-color: var(--accent); }
        .dropdown-group { background: #242535; padding: 9px; border-radius: 8px; border: 1px dashed var(--border); margin-bottom: 12px; }

        button.save { width: 100%; padding: 10px; background: var(--accent); color: #11111b; border: none; font-weight: bold; border-radius: 8px; cursor: pointer; transition: all 0.2s ease; }
        button.save:hover { background: var(--accent-hover); }

        .mon-info { font-size: 0.78rem; color: #a6adc8; margin-top: 8px; }
        .folder-bar { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
        .folder-create-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-top: 10px; padding-top: 10px; border-top: 1px dashed var(--border); }
        .folder-settings-box { margin-top: 12px; padding: 12px; border-radius: 10px; background: #181825; border: 1px solid var(--accent); }
        .folder-settings-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; margin-top: 8px; }
        .scope-pill { background: rgba(137, 180, 250, 0.18); color: var(--accent); border: 1px solid var(--accent); padding: 2px 10px; border-radius: 999px; font-size: 0.8rem; font-weight: bold; }
        .theme-swatches { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
        .theme-swatch { position: relative; width: 28px; height: 26px; border-radius: 7px; border: 2px solid var(--border); cursor: pointer; display: inline-flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; padding: 0; transition: transform 0.12s ease, border-color 0.12s ease; }
        .theme-swatch:hover { transform: scale(1.12); }
        .theme-swatch.active { border-color: #ffffff; box-shadow: 0 0 9px rgba(255,255,255,0.55); transform: scale(1.12); }
        .theme-swatch-dot { width: 10px; height: 10px; border-radius: 50%; display: block; }
        .theme-swatch-bar { width: 14px; height: 3px; border-radius: 2px; display: block; }
        .pack-chips { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; }
        .pack-chip { background: #181825; color: var(--text); border: 1px solid var(--border); border-radius: 7px; padding: 4px 8px; font-size: 0.72rem; font-weight: 600; cursor: pointer; transition: all 0.12s ease; }
        .pack-chip:hover { border-color: var(--accent); color: #ffffff; }
        .pack-chip.active { background: var(--accent); color: #11111b; border-color: var(--accent); }
        .dc-modal-backdrop { position: fixed; inset: 0; background: rgba(10, 10, 18, 0.78); backdrop-filter: blur(4px); z-index: 9999; display: none; align-items: center; justify-content: center; padding: 18px; }
        .dc-modal-backdrop.open { display: flex; }
        .dc-modal { background: #1e1e2e; border: 2px solid #5865F2; border-radius: 16px; width: 100%; max-width: 780px; max-height: 86vh; display: flex; flex-direction: column; overflow: hidden; box-shadow: 0 20px 60px rgba(0, 0, 0, 0.6); }
        .dc-modal-hdr { padding: 14px 18px; background: #181825; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
        .dc-modal-title { font-weight: bold; font-size: 1.05rem; color: #8c9eff; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .dc-scan-bar { padding: 10px 18px; background: #161622; border-bottom: 1px solid var(--border); display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
        .dc-scan-bar select { flex: 1; min-width: 190px; width: auto; }
        .dc-tabs { display: flex; gap: 6px; padding: 10px 18px 0 18px; background: #1e1e2e; flex-wrap: wrap; }
        .dc-tab { background: #262738; color: var(--text); border: 1px solid var(--border); border-radius: 8px 8px 0 0; padding: 7px 12px; font-size: 0.82rem; font-weight: bold; cursor: pointer; }
        .dc-tab.active { background: #5865F2; color: #ffffff; border-color: #5865F2; }
        .dc-modal-body { padding: 14px 18px 18px 18px; overflow-y: auto; border-top: 1px solid var(--border); flex: 1; }
        .dc-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
        .dc-item { background: #252638; border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; }
        .dc-item.active-item { border-color: #2eff84; background: #1c2e28; }
        .dc-item-title { font-weight: bold; font-size: 0.9rem; color: #ffffff; display: flex; align-items: center; justify-content: space-between; gap: 6px; }
        .dc-item-sub { font-size: 0.76rem; color: #a6adc8; word-break: break-word; }
        .dc-item-actions { display: flex; gap: 6px; margin-top: 4px; flex-wrap: wrap; }
        .dc-item-btn { flex: 1; background: #5865F2; color: #ffffff; border: none; border-radius: 7px; padding: 6px 8px; font-size: 0.76rem; font-weight: bold; cursor: pointer; }
        .dc-item-btn:hover { background: #4752c4; }
        .dc-item-btn.alt { background: #3b3d54; color: var(--text); }
        .dc-item-btn.alt:hover { background: #4e506d; }
        .dc-item-btn.green { background: #25a85a; color: #0b0b0e; }
        .dc-empty { color: #a6adc8; font-size: 0.85rem; padding: 20px; text-align: center; background: #181825; border-radius: 10px; border: 1px dashed var(--border); }
        .dc-pick-btn { width: 100%; margin-top: 6px; padding: 6px 8px; background: #2f3366; color: #c7ceff; border: 1px solid #5865F2; border-radius: 7px; font-size: 0.75rem; font-weight: bold; cursor: pointer; }
        .dc-pick-btn:hover:not(:disabled) { background: #5865F2; color: #ffffff; }
        .dc-pick-btn:disabled { opacity: 0.45; cursor: not-allowed; }
        .dc-toast { position: fixed; bottom: 22px; right: 22px; background: #25a85a; color: #0b0b0e; padding: 10px 16px; border-radius: 10px; font-weight: bold; z-index: 10000; display: none; box-shadow: 0 8px 24px rgba(0,0,0,0.45); }
        .accent-row { display: flex; gap: 8px; align-items: center; margin-top: 8px; flex-wrap: wrap; }
        .accent-row input[type="color"] { width: 38px; height: 32px; border: 1px solid var(--border); border-radius: 6px; background: #11111b; padding: 2px; cursor: pointer; }
        @media (max-width: 1050px) { .grid { grid-template-columns: repeat(2, 1fr); } }
        @media (max-width: 650px) { .grid { grid-template-columns: 1fr; } .vdeck-grid { grid-template-columns: repeat(2, 116px); } }
    </style>
</head>
<body>
<div class="container">
    <div class="header-bar">
        <div class="header-title">
            🎛️ Stream Deck Neo — Centrum Sterowania <span class="version-badge">v{{ version }}</span>
        </div>
        <div class="header-actions">
            <a href="/export_config" class="btn btn-secondary" style="text-decoration:none;">⬇️ Eksportuj JSON</a>
            <button class="btn btn-secondary" onclick="document.getElementById('importFile').click()">⬆️ Importuj JSON</button>
            <input type="file" id="importFile" accept=".json" style="display:none" onchange="importConfig(event)">
            <button class="btn btn-restart" onclick="restartApp()">🔄 Restart usługi</button>
        </div>
    </div>

    <!-- Panel Folderów (Katalogów) -->
    <div class="panel" style="margin-bottom: 18px;">
        <h3>
            📁 Foldery (Katalogi)
            {% if active_folder_obj %}
                <span class="scope-pill">Aktywny folder: {{ active_folder_obj.name }}</span>
            {% else %}
                <span class="scope-pill">Aktywny: Ekran główny</span>
            {% endif %}
        </h3>
        <div class="folder-bar">
            <button class="btn {% if not active_folder %}active{% endif %}" onclick="enterFolder(null)">🏠 Ekran główny</button>
            {% for fid, f_obj in folders.items() %}
                <button class="btn {% if active_folder == fid %}active{% endif %}" onclick="enterFolder('{{ fid }}')">📁 {{ f_obj.name }}</button>
            {% endfor %}
        </div>
        <div class="folder-create-row">
            <input type="text" id="new_folder_name" placeholder="Nazwa nowego folderu (np. Discord)" style="max-width: 240px;">
            <select id="new_folder_preset" style="width: auto; min-width: 190px;">
                {% for p_key, p_lbl in folder_icon_presets.items() %}
                    <option value="{{ p_key }}">{{ p_lbl }}</option>
                {% endfor %}
            </select>
            <button class="btn btn-add" onclick="createFolder()">+ Utwórz folder</button>
        </div>

        {% if active_folder_obj %}
        <div class="folder-settings-box">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                <strong>⚙️ Ustawienia tego folderu ({{ active_folder_obj.name }})</strong>
                <div style="display:flex; gap:8px; flex-wrap:wrap;">
                    <button class="btn btn-secondary" onclick="copyText('FOLDER:{{ active_folder }}')">📋 Kopiuj FOLDER:{{ active_folder }}</button>
                    <button class="btn btn-delete" onclick="deleteFolder('{{ active_folder }}')">🗑️ Usuń folder</button>
                </div>
            </div>
            <div class="folder-settings-grid">
                <div class="input-group" style="margin-bottom:0;">
                    <label>Nazwa folderu:</label>
                    <input type="text" id="folder_name_input" value="{{ active_folder_obj.name }}">
                </div>
                <div class="input-group" style="margin-bottom:0;">
                    <label>Ikona skrótu do folderu:</label>
                    <select id="folder_preset_select">
                        {% for p_key, p_lbl in folder_icon_presets.items() %}
                            <option value="{{ p_key }}" {% if active_folder_obj.icon_preset == p_key %}selected{% endif %}>{{ p_lbl }}</option>
                        {% endfor %}
                    </select>
                </div>
                <div class="input-group" style="margin-bottom:0;">
                    <label>Motyw kolorów folderu:</label>
                    <select id="folder_theme_select">
                        <option value="" {% if not active_folder_obj.theme %}selected{% endif %}>🌐 Dziedzicz z głównego ({{ themes[theme].label if theme in themes else theme }})</option>
                        {% for t_key, t_val in themes.items() %}
                            <option value="{{ t_key }}" {% if active_folder_obj.theme == t_key %}selected{% endif %}>{{ t_val.label }}</option>
                        {% endfor %}
                    </select>
                </div>
                <div class="input-group" style="margin-bottom:0;">
                    <label>Własny kolor akcentu folderu:</label>
                    <div class="accent-row" style="margin-top:0;">
                        <input type="color" id="folder_accent_picker" value="{{ active_folder_obj.custom_accent or (themes[active_folder_obj.theme or theme].fg) }}" oninput="document.getElementById('folder_accent_enabled').checked = true">
                        <label style="margin:0; display:flex; align-items:center; gap:5px; cursor:pointer; font-size:0.78rem;">
                            <input type="checkbox" id="folder_accent_enabled" {% if active_folder_obj.custom_accent %}checked{% endif %}>
                            <span>Nadpisz akcent</span>
                        </label>
                    </div>
                </div>
                <div class="input-group" style="margin-bottom:0;">
                    <label>Zestaw ikon folderu:</label>
                    <select id="folder_icon_pack_select">
                        <option value="" {% if not active_folder_obj.icon_pack %}selected{% endif %}>🌐 Dziedzicz z głównego ({{ icon_pack }})</option>
                        {% for pack_key, pack_label in icon_packs.items() %}
                            <option value="{{ pack_key }}" {% if active_folder_obj.icon_pack == pack_key %}selected{% endif %}>{{ pack_label }}</option>
                        {% endfor %}
                    </select>
                </div>
                <div class="input-group" style="margin-bottom:0;">
                    <label>Dolny ekranik folderu:</label>
                    <select id="folder_infobar_mode_select" onchange="toggleFolderInfobarText()">
                        <option value="" {% if not active_folder_obj.infobar_mode %}selected{% endif %}>🌐 Dziedzicz z głównego ({{ infobar_mode }})</option>
                        {% for m_key, m_lbl in infobar_modes.items() %}
                            <option value="{{ m_key }}" {% if active_folder_obj.infobar_mode == m_key %}selected{% endif %}>{{ m_lbl }}</option>
                        {% endfor %}
                    </select>
                </div>
                <div class="input-group" id="folder_infobar_text_wrap" style="margin-bottom:0; display:{% if active_folder_obj.infobar_mode == 'custom' or active_folder_obj.infobar_text %}block{% else %}none{% endif %};">
                    <label>Tekst dolnego ekraniku folderu:</label>
                    <input type="text" id="folder_infobar_text_input" value="{{ active_folder_obj.infobar_text }}" placeholder="Np. Discord / Gry">
                </div>
            </div>
            <div style="margin-top: 10px;">
                <button class="btn active" onclick="saveFolderSettings()">💾 Zapisz ustawienia tego folderu</button>
            </div>
        </div>
        {% endif %}
    </div>

    <div class="top-bar">
        <div class="panel">
            <h3>📑 Karty (Strony)</h3>
            <div class="page-buttons">
                {% for p in range(total_pages) %}
                    <button class="btn {% if p == current_page %}active{% endif %}" onclick="changePage({{ p }})">Karta {{ p }}</button>
                {% endfor %}
                <button class="btn btn-add" onclick="addPage()">+ Dodaj</button>
                {% if total_pages > 1 %}
                    <button class="btn btn-delete" onclick="deletePage()">🗑️ Usuń</button>
                {% endif %}
            </div>
            <div class="mon-info">
                Monitory DDC/CI:
                {% for m in monitors %}<strong>{{ m.name }}</strong> (bus {{ m.bus }}){% if not loop.last %}, {% endif %}{% endfor %}
            </div>
        </div>

        <div class="panel">
            <h3>🧩 Zestaw Ikon i Wygląd</h3>
            <div class="input-group">
                <label>Zestaw ikon ({{ icon_packs|length }} stylów graficznych):</label>
                <select id="icon-pack-dropdown" onchange="changeIconPack()">
                    {% for pack_key, pack_label in icon_packs.items() %}
                        <option value="{{ pack_key }}" {% if icon_pack == pack_key %}selected{% endif %}>{{ pack_label }}</option>
                    {% endfor %}
                </select>
                <div class="pack-chips" id="icon_pack_chips">
                    {% for pack_key, pack_label in icon_packs.items() %}
                        <button type="button"
                                class="pack-chip {% if icon_pack == pack_key %}active{% endif %}"
                                data-pack="{{ pack_key }}"
                                title="{{ pack_label }}"
                                onclick="selectIconPackChip('{{ pack_key }}')">{{ pack_label.split('(')[0].strip() }}</button>
                    {% endfor %}
                </div>
            </div>
            <div class="input-group" style="margin-bottom: 0;">
                <label>🎨 Paleta kolorów ({{ themes|length }} motywów):</label>
                <select id="theme-dropdown" onchange="changeTheme()">
                    {% for t_key, t_val in themes.items() %}
                        <option value="{{ t_key }}" {% if theme == t_key %}selected{% endif %}>{{ t_val.label }}</option>
                    {% endfor %}
                </select>
                <div class="theme-swatches" id="theme_swatches">
                    {% for t_key, t_val in themes.items() %}
                        <button type="button"
                                class="theme-swatch {% if theme == t_key %}active{% endif %}"
                                data-theme="{{ t_key }}"
                                data-fg="{{ t_val.fg }}"
                                data-muted="{{ t_val.muted }}"
                                title="{{ t_val.label }}"
                                style="background: linear-gradient(135deg, {{ t_val.bg }} 38%, {{ t_val.card }} 100%); border-color: {{ t_val.fg if theme == t_key else t_val.muted }};"
                                onclick="selectThemeSwatch('{{ t_key }}')">
                            <span class="theme-swatch-dot" style="background: {{ t_val.fg }};"></span>
                            <span class="theme-swatch-bar" style="background: {{ t_val.accent2 }};"></span>
                        </button>
                    {% endfor %}
                </div>
                <div class="accent-row">
                    <label style="margin:0; font-size:0.78rem;">Akcent własny:</label>
                    <input type="color" id="custom_accent_picker" value="{{ custom_accent or themes[theme].fg }}" title="Wybierz własny kolor akcentu i podświetlenia Touch Pointów">
                    <button type="button" class="btn btn-secondary" style="padding:5px 9px; font-size:0.76rem;" onclick="applyCustomAccent()">Zastosuj</button>
                    <button type="button" class="btn btn-secondary" style="padding:5px 9px; font-size:0.76rem;" onclick="resetCustomAccent()" title="Przywróć domyślny kolor motywu">Reset</button>
                </div>
            </div>
        </div>

        <div class="panel" style="max-width: 270px;">
            <h3>💡 Jasność i Czcionki</h3>
            <label>Jasność Decka: <strong id="bri_val">{{ deck_brightness }}%</strong></label>
            <div class="slider-row" style="margin-bottom: 10px;">
                <input type="range" id="deck_bri_slider" min="5" max="100" value="{{ deck_brightness }}" oninput="document.getElementById('bri_val').innerText = this.value + '%'" onchange="saveDeckBrightness(this.value)">
            </div>
            <div class="size-row">
                <div class="input-group">
                    <label>Główna (px):</label>
                    <input type="number" id="main_font_input" value="{{ main_font_size }}">
                </div>
                <div class="input-group">
                    <label>Podpis (px):</label>
                    <input type="number" id="sub_font_input" value="{{ sub_font_size }}">
                </div>
            </div>
            <button class="save" onclick="saveSizes()" style="padding: 7px;">Zastosuj czcionki</button>
        </div>
    </div>

    <!-- Panel integracji OBS WebSocket v5 -->
    <div class="panel" style="margin-bottom: 20px;">
        <h3>
            🎥 Integracja OBS Studio (WebSocket v5)
            <span id="obs_badge" class="obs-status {% if obs_state.connected %}obs-on{% else %}obs-off{% endif %}">
                {% if obs_state.connected %}Połączono{% else %}Rozłączono{% endif %}
            </span>
        </h3>
        <div class="obs-row">
            <div class="input-group">
                <label>Host (dla tego komputera wpisz 127.0.0.1):</label>
                <input type="text" id="obs_host" value="{{ obs_config.host }}">
            </div>
            <div>
                <button class="btn btn-secondary" onclick="document.getElementById('obs_host').value='127.0.0.1'; saveObsConfig();" style="height: 38px;" title="Ustaw adres lokalny 127.0.0.1 (omija zaporę firewalld)">🏠 127.0.0.1</button>
            </div>
            <div class="input-group" style="max-width: 110px;">
                <label>Port:</label>
                <input type="number" id="obs_port" value="{{ obs_config.port }}">
            </div>
            <div class="input-group">
                <label>Hasło z OBS:</label>
                <input type="password" id="obs_pass" value="{{ obs_config.password }}" placeholder="Zostaw puste jeśli brak hasła">
            </div>
            <div>
                <button class="btn active" onclick="saveObsConfig()" style="height: 38px;">Zapisz i połącz</button>
            </div>
        </div>
        <div id="obs_error_box" class="obs-err" style="display: {% if obs_state.error and not obs_state.connected %}block{% else %}none{% endif %};">
            ⚠️ {{ obs_state.error }}
        </div>
        <div id="obs_meta_box" class="obs-help" style="display: {% if obs_state.connected and (obs_state.scenes or obs_state.inputs) %}block{% else %}none{% endif %};">
            <strong>Wykryte w OBS (kliknij, aby skopiować komendę):</strong>
            <div id="obs_chips" class="obs-chips">
                {% for sc in obs_state.scenes %}
                    <span class="chip" onclick="copyText('OBS:SCENE:{{ sc }}')">🎬 OBS:SCENE:{{ sc }}</span>
                {% endfor %}
                {% for inp in obs_state.inputs %}
                    <span class="chip" onclick="copyText('OBS:MUTE:{{ inp }}')">🎙️ OBS:MUTE:{{ inp }}</span>
                {% endfor %}
            </div>
        </div>
    </div>

    <!-- Panel integracji CommHub (Messenger / WhatsApp) -->
    <div class="panel" style="margin-bottom: 20px;">
        <h3>
            💬 Integracja Komunikatory (CommHub: Messenger / WhatsApp / MS Teams / Discord)
            <span id="commhub_badge" class="obs-status {% if commhub_state.connected %}obs-on{% else %}obs-off{% endif %}">
                {% if commhub_state.connected %}Połączono ({{ commhub_state.total_unread }} nieprzecz.){% else %}Rozłączono{% endif %}
            </span>
            <span id="commhub_dc_badge" class="obs-status {% if commhub_state.discord and commhub_state.discord.streaming %}obs-on{% else %}obs-off{% endif %}" style="display: {% if commhub_state.connected %}inline-block{% else %}none{% endif %};">
                {% if commhub_state.discord and commhub_state.discord.streaming %}🎮 LIVE: {{ commhub_state.discord.streamingSource or 'Stream' }}{% elif commhub_state.discord and commhub_state.discord.detectedGame %}🎮 Gra: {{ commhub_state.discord.detectedGame }}{% elif commhub_state.discord and commhub_state.discord.inVoice %}🎙️ DC Głos{% else %}Discord gotowy{% endif %}
            </span>
            <span id="commhub_dc_account_badge" class="obs-status obs-on" style="display: {% if commhub_state.connected and commhub_state.discord and commhub_state.discord.currentAccount and commhub_state.discord.currentAccount.name %}inline-block{% else %}none{% endif %};">
                👤 {{ commhub_state.discord.currentAccount.name if (commhub_state.discord and commhub_state.discord.currentAccount and commhub_state.discord.currentAccount.name) else '' }}
            </span>
        </h3>
        <div class="obs-row">
            <div class="input-group">
                <label>Host CommHub:</label>
                <input type="text" id="commhub_host" value="{{ commhub_config.host }}">
            </div>
            <div class="input-group" style="max-width: 110px;">
                <label>Port API:</label>
                <input type="number" id="commhub_port" value="{{ commhub_config.port }}">
            </div>
            <div>
                <button class="btn active" onclick="saveCommhubConfig()" style="height: 38px;">Zapisz i połącz</button>
            </div>
            <div>
                <button class="btn btn-secondary" onclick="refreshCommhubStatus(true)" style="height: 38px;">🔄 Odśwież czaty</button>
            </div>
        </div>
        <div id="commhub_error_box" class="obs-err" style="display: {% if commhub_state.error and not commhub_state.connected %}block{% else %}none{% endif %};">
            ⚠️ {{ commhub_state.error }}
        </div>
        <div class="obs-help">
            <strong>Szybkie komendy (kliknij, aby skopiować i wkleić do przycisku):</strong>
            <div class="obs-chips" id="commhub_preset_chips">
                <span class="chip" onclick="copyText('COMM:INBOX')">💬 COMM:INBOX (Ostatnia wiadomość)</span>
                <span class="chip" onclick="copyText('COMM:SERVICE:messenger')">📘 COMM:SERVICE:messenger</span>
                <span class="chip" onclick="copyText('COMM:SERVICE:whatsapp')">📗 COMM:SERVICE:whatsapp</span>
                <span class="chip" onclick="copyText('COMM:SERVICE:teams')">🟣 COMM:SERVICE:teams</span>
                <span class="chip" onclick="copyText('COMM:SERVICE:discord')">🎮 COMM:SERVICE:discord</span>
                <span class="chip" onclick="copyText('COMM:DISCORD:SHARE_GAME')">🕹️ COMM:DISCORD:SHARE_GAME (Auto-Gra)</span>
                <span class="chip" onclick="copyText('COMM:DISCORD:SHARE_WINDOW')">🪟 COMM:DISCORD:SHARE_WINDOW (Wybór okna)</span>
                <span class="chip" onclick="copyText('COMM:DISCORD:STOP_SHARE')">⏹️ COMM:DISCORD:STOP_SHARE</span>
                <span class="chip" onclick="copyText('COMM:DISCORD:MUTE')">🎙️ COMM:DISCORD:MUTE</span>
                <span class="chip" onclick="copyText('COMM:DISCORD:DEAFEN')">🎧 COMM:DISCORD:DEAFEN</span>
                <span class="chip" onclick="copyText('COMM:DISCORD:CAMERA')">📷 COMM:DISCORD:CAMERA</span>
                <span class="chip" onclick="copyText('COMM:DISCORD:LEAVE')">📞 COMM:DISCORD:LEAVE</span>
                <span class="chip" onclick="copyText('COMM:DISCORD:JOIN:')">🔊 COMM:DISCORD:JOIN: (Kanał głosowy)</span>
                <span class="chip" onclick="copyText('COMM:DISCORD:CALL:')">📞 COMM:DISCORD:CALL: (Zadzwoń DM)</span>
                <span class="chip" onclick="copyText('COMM:DISCORD:ACCOUNT')">👤 COMM:DISCORD:ACCOUNT (Przełącz konto)</span>
                <span class="chip" onclick="copyText('COMM:TEAMS:MUTE')">🎙️ COMM:TEAMS:MUTE</span>
                <span class="chip" onclick="copyText('COMM:TEAMS:CAMERA')">📷 COMM:TEAMS:CAMERA</span>
                <span class="chip" onclick="copyText('COMM:TEAMS:HAND')">✋ COMM:TEAMS:HAND</span>
                <span class="chip" onclick="copyText('COMM:TEAMS:LEAVE')">📞 COMM:TEAMS:LEAVE</span>
                <span class="chip" onclick="copyText('COMM:SLOT:1')">1️⃣ COMM:SLOT:1</span>
                <span class="chip" onclick="copyText('COMM:SLOT:2')">2️⃣ COMM:SLOT:2</span>
                <span class="chip" onclick="copyText('COMM:SLOT:3')">3️⃣ COMM:SLOT:3</span>
                <span class="chip" onclick="copyText('COMM:TOGGLE')">🪟 COMM:TOGGLE (Pokaż/Ukryj)</span>
                <span class="chip" onclick="copyText('COMM:MARK_READ')">✅ COMM:MARK_READ (Oznacz przeczytane)</span>
                <span class="chip" onclick="copyText('COMM:MARK_READ:discord')">✅ COMM:MARK_READ:discord</span>
                <span class="chip" onclick="copyText('COMM:DND')">🔕 COMM:DND (Nie przeszkadzać)</span>
            </div>
            <div id="commhub_chats_wrap" style="margin-top: 8px; display: {% if commhub_state.connected and (commhub_state.notifications or commhub_state.chats) %}block{% else %}none{% endif %};">
                <strong>Wykryte powiadomienia i czaty (kliknij aby skopiować przypięcie):</strong>
                <div class="obs-chips" id="commhub_chat_chips">
                    {% for c in commhub_state.chats[:12] %}
                        <span class="chip" onclick="copyText('COMM:CHAT:{{ c.service }}:{{ c.chatName }}')">💬 {{ c.service|upper }}: {{ c.chatName }}{% if c.unreadCount %} ({{ c.unreadCount }}){% endif %}</span>
                    {% endfor %}
                </div>
            </div>
        </div>
    </div>

    <!-- Wirtualny Stream Deck 4x2 + Dolny ekranik Infobar -->
    <div class="panel virtual-deck-panel">
        <h3>
            <span>🖥️ Wirtualny Stream Deck — {% if active_folder_obj %}📁 {{ active_folder_obj.name }}{% else %}🏠 Ekran główny{% endif %}</span>
            <span class="virtual-deck-hint">Przeciągnij kafelek, aby zamienić przyciski • Kliknij ▶ aby przetestować</span>
        </h3>
        <div class="vdeck-grid">
            {% for key in range(8) %}
            <div class="vkey" draggable="true" data-key="{{ key }}"
                 ondragstart="onDragStart(event, {{ key }})"
                 ondragover="onDragOver(event)"
                 ondragleave="onDragLeave(event)"
                 ondrop="onDrop(event, {{ key }})"
                 onclick="focusCard({{ key }})">
                <img id="preview_{{ key }}" src="/key_preview/{{ current_page }}/{{ key }}" alt="Przycisk {{ key }}">
                <span class="vkey-badge">{{ key }}</span>
                <button class="vkey-test" title="Wykonaj akcję przycisku" onclick="event.stopPropagation(); triggerKey({{ key }})">▶</button>
            </div>
            {% endfor %}
        </div>

        <!-- Podgląd dolnego ekranu Infobar (248x58) -->
        <div class="infobar-row">
            <button id="tp_left" class="touch-point" title="Poprzednia karta (Touch Point 8)" onclick="onTouchPointClick(8)">◀</button>
            <div class="infobar-screen" title="Dolny ekranik Stream Deck Neo (248×58 px)">
                <img id="infobar_preview" src="/infobar_preview" alt="Dolny ekranik Infobar">
            </div>
            <button id="tp_right" class="touch-point" title="Następna karta (Touch Point 9)" onclick="onTouchPointClick(9)">▶</button>
        </div>

        <div class="infobar-controls">
            <label style="margin:0;">📟 Tryb dolnego ekraniku:</label>
            <select id="infobar_mode_select" onchange="toggleInfobarText(); saveInfobar();">
                {% for m_key, m_lbl in infobar_modes.items() %}
                    <option value="{{ m_key }}" {% if infobar_mode == m_key %}selected{% endif %}>{{ m_lbl }}</option>
                {% endfor %}
            </select>
            <input type="text" id="infobar_text_input" value="{{ infobar_text }}" placeholder="Wpisz własny tekst..." style="display: {% if infobar_mode == 'custom' %}inline-block{% else %}none{% endif %};">
            <button id="infobar_text_btn" class="btn active" onclick="saveInfobar()" style="display: {% if infobar_mode == 'custom' %}inline-block{% else %}none{% endif %};">Zapisz tekst</button>
        </div>
        <div class="infobar-controls" style="margin-top: 8px;">
            <label style="margin:0; display:flex; align-items:center; gap:6px; cursor:pointer;">
                <input type="checkbox" id="infobar_notify_chk" {% if infobar_notify_enabled %}checked{% endif %} onchange="saveInfobar()">
                <span>🔔 Pokazuj nowe wiadomości na dolnym ekraniku (logo aplikacji + nazwa czatu)</span>
            </label>
            <select id="infobar_notify_dur" onchange="saveInfobar()" style="min-width: 170px;">
                <option value="8" {% if infobar_notify_duration == 8 %}selected{% endif %}>Czas: 8 sekund</option>
                <option value="12" {% if infobar_notify_duration == 12 %}selected{% endif %}>Czas: 12 sekund</option>
                <option value="20" {% if infobar_notify_duration == 20 %}selected{% endif %}>Czas: 20 sekund</option>
                <option value="30" {% if infobar_notify_duration == 30 %}selected{% endif %}>Czas: 30 sekund</option>
                <option value="0" {% if infobar_notify_duration == 0 %}selected{% endif %}>Dopóki nieprzeczytane</option>
            </select>
            <button class="btn btn-secondary" onclick="testInfobarNotify()">🔔 Testuj alert</button>
            <button class="btn btn-secondary" onclick="testIncomingCall()" title="Wywołaj testowe połączenie przychodzące w CommHub i na Stream Decku">📞 Testuj połączenie</button>
        </div>
    </div>

    <!-- Panel Mobilnego Stream Decka (Telefon / Tablet + QR) -->
    <div class="panel obs-panel" id="mobile_deck_panel">
        <h3>
            <span>📱 Mobilny Stream Deck (Telefon / Tablet + QR)</span>
            <span id="mob_tokens_badge" class="obs-status obs-on">Sparowane przeglądarki: {{ mobile_token_count }}</span>
        </h3>
        <div class="mob-layout">
            <div class="mob-qr-box">
                <img id="mobile_qr_img" src="/mobile/qr.svg" alt="Kod QR do Mobilnego Stream Decka">
                <div class="mob-url" id="mobile_url_txt" onclick="copyText(this.innerText)" title="Kliknij, aby skopiować adres">{{ mobile_url }}</div>
                <button type="button" class="btn active" style="width:100%; margin-bottom:6px;" onclick="copyText(document.getElementById('mobile_url_txt').innerText)">📋 Kopiuj adres</button>
                <a href="/mobile" target="_blank" class="btn btn-secondary" style="display:block; text-decoration:none; text-align:center;">↗️ Otwórz podgląd</a>
            </div>
            <div>
                <div class="obs-grid" style="margin-bottom:10px;">
                    <div>
                        <label>Hasło jednorazowe (dla przeglądarki):</label>
                        <input type="text" id="mob_password_input" value="{{ mobile_config.password_display }}" placeholder="PIN / hasło (min. 3 znaki)">
                    </div>
                    <div>
                        <label>Własny adres IP/Host LAN (opcjonalnie):</label>
                        <input type="text" id="mob_public_host" value="{{ mobile_config.public_host }}" placeholder="auto: {{ lan_ip }}">
                    </div>
                    <div style="display:flex; gap:6px; align-items:flex-end; flex-wrap:wrap;">
                        <button type="button" class="btn active" onclick="saveMobileConfig(false, false)">💾 Zapisz</button>
                        <button type="button" class="btn btn-secondary" onclick="saveMobileConfig(true, false)">🔄 Losuj PIN</button>
                        <button type="button" class="btn btn-danger" onclick="saveMobileConfig(false, true)">🔓 Wyloguj urządzenia</button>
                    </div>
                </div>
                <label style="display:flex; align-items:center; gap:8px; margin-bottom:12px; cursor:pointer;">
                    <input type="checkbox" id="mob_enabled_chk" {% if mobile_config.enabled %}checked{% endif %} onchange="saveMobileConfig(false, false)">
                    <span>Włącz serwer Mobilnego Stream Decka w sieci LAN (0.0.0.0:{{ mobile_config.port }} — po zmianie kliknij Restart)</span>
                </label>

                <div style="border-top:1px solid var(--border); padding-top:10px;">
                    <label style="margin-bottom:6px;">📐 Profile ekranów (Telefon / Tablet):</label>
                    <div class="mob-prof-list" id="mob_prof_list">
                        {% for pid, mp in mobile_profiles.items() %}
                            <button type="button" class="mob-prof-chip {% if loop.first %}active{% endif %}" data-mpid="{{ pid }}" onclick="selectMobileProfile('{{ pid }}')">
                                {% if mp.device_type == 'tablet' %}📱{% else %}📲{% endif %} {{ mp.name }} ({{ mp.cols }}×{{ mp.rows }})
                            </button>
                        {% endfor %}
                    </div>
                    <div class="obs-grid" style="margin-bottom:8px;">
                        <div>
                            <label>Nazwa profilu:</label>
                            <input type="text" id="mp_name" placeholder="np. iPad Biurko">
                        </div>
                        <div>
                            <label>Typ urządzenia:</label>
                            <select id="mp_device_type">
                                <option value="phone">Telefon</option>
                                <option value="tablet">Tablet</option>
                            </select>
                        </div>
                        <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px;">
                            <div><label>Kolumny (2-8):</label><input type="number" id="mp_cols" min="2" max="8" value="4"></div>
                            <div><label>Wiersze (2-6):</label><input type="number" id="mp_rows" min="2" max="6" value="2"></div>
                        </div>
                    </div>
                    <div class="obs-grid" style="margin-bottom:8px;">
                        <div>
                            <label>Motyw profilu:</label>
                            <select id="mp_theme">
                                <option value="">(Dziedzicz główny)</option>
                                {% for t_key, t_val in themes.items() %}
                                    <option value="{{ t_key }}">{{ t_val.label }}</option>
                                {% endfor %}
                            </select>
                        </div>
                        <div>
                            <label>Zestaw ikon profilu:</label>
                            <select id="mp_icon_pack">
                                <option value="">(Dziedzicz główny)</option>
                                {% for p_key, p_lbl in icon_packs.items() %}
                                    <option value="{{ p_key }}">{{ p_lbl }}</option>
                                {% endfor %}
                            </select>
                        </div>
                        <div style="display:flex; gap:10px; align-items:flex-end; flex-wrap:wrap; font-size:0.82rem;">
                            <label style="margin:0; display:flex; align-items:center; gap:5px; cursor:pointer;"><input type="checkbox" id="mp_mirror"> Kopia sprzętu</label>
                            <label style="margin:0; display:flex; align-items:center; gap:5px; cursor:pointer;"><input type="checkbox" id="mp_infobar" checked> Infobar</label>
                        </div>
                    </div>
                    <div class="obs-grid" style="margin-bottom:8px;">
                        <div>
                            <label>📟 Dolny ekranik (Infobar) profilu:</label>
                            <select id="mp_infobar_mode" onchange="toggleMobileInfobarText()">
                                <option value="">(Dziedzicz główny)</option>
                                {% for m_key, m_lbl in infobar_modes.items() %}
                                    <option value="{{ m_key }}">{{ m_lbl }}</option>
                                {% endfor %}
                            </select>
                        </div>
                        <div id="mp_infobar_text_wrap" style="display:none;">
                            <label>Własny tekst ekraniku profilu:</label>
                            <input type="text" id="mp_infobar_text" maxlength="32" placeholder="np. TABLET HUD">
                        </div>
                    </div>
                    <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
                        <button type="button" class="btn active" onclick="saveMobileProfile(false)">💾 Zapisz profil</button>
                        <button type="button" class="btn btn-add" onclick="saveMobileProfile(true)">➕ Zapisz jako nowy</button>
                        <button type="button" class="btn btn-secondary" onclick="copyHardwareToMobileProfile()">📋 Kopiuj z fizycznego Decka</button>
                        <button type="button" class="btn btn-danger" onclick="deleteMobileProfile()">🗑️ Usuń profil</button>
                    </div>

                    <div id="mp_key_editor_wrap" style="display:none; background:#181825; border:1px solid var(--border); border-radius:12px; padding:12px;">
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                            <div>
                                <strong id="mp_editor_title">Edytor przycisków</strong>
                                <span class="virtual-deck-hint" style="display:block;">Przeciągnij kafelek, aby zamienić przyciski</span>
                            </div>
                            <div style="display:flex; gap:6px; align-items:center;">
                                <button type="button" class="btn btn-secondary" onclick="stepMobileEditorPage(-1)">◀</button>
                                <span id="mp_page_info" style="font-size:0.85rem; min-width:74px; text-align:center;">Strona 1/1</span>
                                <button type="button" class="btn btn-secondary" onclick="stepMobileEditorPage(1)">▶</button>
                                <button type="button" class="btn btn-add" onclick="mobileEditorPageAction('add')">+ Strona</button>
                                <button type="button" class="btn btn-danger" onclick="mobileEditorPageAction('delete')">- Strona</button>
                            </div>
                        </div>
                        <div class="mob-editor-grid" id="mp_editor_grid"></div>
                        <div class="dropdown-group" style="margin-top:10px;">
                            <label>✨ Wybierz funkcję z listy (przycisk #<span id="mp_sel_key_idx_top">0</span>):</label>
                            <select id="mp_key_sel" onchange="applyMobileTemplate()">
                                <option value="">-- Wybierz funkcję --</option>
                            </select>
                            <button type="button" id="mp_dc_pick_btn" class="btn btn-secondary" style="display:none; width:100%; margin-top:6px;" onclick="openDiscordPickerForMobile()">🎮 Wybierz kanał / kontakt Discorda...</button>
                        </div>
                        <div class="obs-grid" style="margin-top:8px;">
                            <div>
                                <label>Komenda (przycisk #<span id="mp_sel_key_idx">0</span>):</label>
                                <input type="text" id="mp_key_cmd" placeholder="np. WIDGET:CLOCK, COMM:INBOX, MEDIA:PLAYPAUSE" oninput="updateMobileDiscordPickBtnVisibility()">
                            </div>
                            <div>
                                <label>Etykieta (opcjonalnie):</label>
                                <input type="text" id="mp_key_lbl" placeholder="np. Start">
                            </div>
                            <div>
                                <label>Ikona / URL (opcjonalnie):</label>
                                <input type="text" id="mp_key_img" placeholder="Ścieżka lub URL obrazka">
                            </div>
                        </div>
                        <div style="display:flex; gap:8px; margin-top:8px;">
                            <button type="button" class="btn active" onclick="saveMobileProfileKey()">💾 Zapisz przycisk mobilny</button>
                            <button type="button" class="btn btn-secondary" onclick="clearMobileProfileKey()">🧹 Wyczyść</button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    </div>

    <!-- Karty edycji przycisków -->
    <div class="grid">
        {% for key in range(8) %}
        <div class="card" id="card_{{ key }}">
            <h4>Przycisk {{ key }}</h4>

            {% if key in locked_back_keys %}
                <div class="obs-help" style="margin:0 0 10px 0; border-color: var(--warning); color: var(--warning);">
                    🔒 Przycisk powrotu — nie można usunąć, ale możesz go przenieść na inne pole przeciągając kafelek u góry.
                </div>
            {% endif %}

            <div class="dropdown-group">
                <label>✨ Kreator Komend:</label>
                <select id="sel_{{ key }}" onchange="applyTemplate({{ key }})" {% if key in locked_back_keys %}disabled{% endif %}>
                    <option value="">-- Wybierz funkcję --</option>
                    <optgroup label="📁 Foldery (Katalogi)">
                        {% if active_folder %}
                            <option value="FOLDER:BACK">↩️ Powrót do ekranu głównego (FOLDER:BACK)</option>
                        {% endif %}
                        {% for fid, f_obj in folders.items() %}
                            <option value="FOLDER:{{ fid }}">📁 Otwórz folder: {{ f_obj.name }}</option>
                        {% endfor %}
                    </optgroup>
                    <optgroup label="💬 Komunikatory (CommHub: Messenger / WhatsApp / MS Teams / Discord)">
                        <option value="COMM:INBOX">📬 Otwórz najnowszą nieprzeczytaną wiadomość</option>
                        <option value="COMM:SERVICE:messenger">📘 Messenger (otwórz / nieprzeczytane)</option>
                        <option value="COMM:SERVICE:whatsapp">📗 WhatsApp (otwórz / nieprzeczytane)</option>
                        <option value="COMM:SERVICE:teams">🟣 MS Teams (otwórz / nieprzeczytane)</option>
                        <option value="COMM:SERVICE:discord">🎮 Discord (otwórz / nieprzeczytane)</option>
                        <option value="COMM:SERVICE:telegram">✈️ Telegram (otwórz / nieprzeczytane)</option>
                        <option value="COMM:SERVICE:instagram">📸 Instagram (otwórz / nieprzeczytane)</option>
                        <option value="COMM:DISCORD:SHARE_GAME">🕹️ Discord: Udostępnij wykrytą grę (Auto / Stop)</option>
                        <option value="COMM:DISCORD:SHARE_WINDOW">🪟 Discord: Wybierz okno aplikacji do udostępnienia</option>
                        <option value="COMM:DISCORD:STOP_SHARE">⏹️ Discord: Zatrzymaj transmisję ekranu</option>
                        <option value="COMM:DISCORD:MUTE">🎙️ Discord (CommHub): Wycisz mikrofon</option>
                        <option value="COMM:DISCORD:DEAFEN">🎧 Discord (CommHub): Wycisz dźwięk (Deafen)</option>
                        <option value="COMM:DISCORD:CAMERA">📷 Discord (CommHub): Włącz / Wyłącz kamerę</option>
                        <option value="COMM:DISCORD:LEAVE">📞 Discord (CommHub): Rozłącz z kanału</option>
                        <option value="COMM:DISCORD:JOIN:">🔊 Discord: Dołącz do kanału głosowego</option>
                        <option value="COMM:DISCORD:CALL:">📞 Discord: Zadzwoń do kontaktu DM</option>
                        <option value="COMM:DISCORD:SERVER:">🖥️ Discord: Otwórz serwer</option>
                        <option value="COMM:DISCORD:ACCOUNT">👤 Discord: Przełącz konto</option>
                        <option value="COMM:SLOT:1">1️⃣ Dynamiczny Slot #1 (najnowszy czat + awatar)</option>
                        <option value="COMM:SLOT:2">2️⃣ Dynamiczny Slot #2 (2. czat + awatar)</option>
                        <option value="COMM:SLOT:3">3️⃣ Dynamiczny Slot #3 (3. czat + awatar)</option>
                        <option value="COMM:SLOT:4">4️⃣ Dynamiczny Slot #4 (4. czat + awatar)</option>
                        <option value="COMM:CHAT:messenger:">👤 Przypnij czat Messenger (dopisz nazwę)</option>
                        <option value="COMM:CHAT:whatsapp:">👤 Przypnij czat WhatsApp (dopisz nazwę)</option>
                        <option value="COMM:CHAT:teams:">👤 Przypnij czat MS Teams (dopisz nazwę)</option>
                        <option value="COMM:CHAT:discord:">👤 Przypnij czat Discord DM (dopisz nazwę)</option>
                        <option value="COMM:TEAMS:MUTE">🎙️ MS Teams: Wycisz / Włącz mikrofon</option>
                        <option value="COMM:TEAMS:CAMERA">📷 MS Teams: Włącz / Wyłącz kamerę</option>
                        <option value="COMM:TEAMS:HAND">✋ MS Teams: Podnieś / Opuść rękę</option>
                        <option value="COMM:TEAMS:LEAVE">📞 MS Teams: Opuść spotkanie</option>
                        <option value="COMM:TOGGLE">🪟 Pokaż / Ukryj okno CommHub</option>
                        <option value="COMM:MARK_READ">✅ Oznacz wszystko jako przeczytane (wszędzie)</option>
                        <option value="COMM:MARK_READ:discord">✅ Discord: Oznacz powiadomienia jako przeczytane</option>
                        <option value="COMM:DND">🔕 Przełącz tryb Nie przeszkadzać (DND)</option>
                    </optgroup>
                    <optgroup label="🎥 OBS Studio (WebSocket v5)">
                        <option value="OBS:RECORD">🔴 OBS: Nagrywanie (Start / Stop)</option>
                        <option value="OBS:STREAM">📡 OBS: Stream (Start / Stop)</option>
                        <option value="OBS:REPLAY">⏪ OBS: Zapisz bufor powtórki</option>
                        <option value="OBS:SCENE:">🎬 OBS: Zmień scenę (Wpisz nazwę)</option>
                        <option value="OBS:MUTE:">🎙️ OBS: Wycisz źródło (np. Mic/Aux)</option>
                    </optgroup>
                    <optgroup label="💬 Discord (Wayland / PipeWire)">
                        <option value="DISCORD:MUTE">🎙️ Discord: Wycisz mikrofon (Mute)</option>
                        <option value="DISCORD:DEAFEN">🎧 Discord: Wycisz rozmowę (Deafen)</option>
                        <option value="DISCORD:OPEN">🚀 Discord: Otwórz aplikację</option>
                        <option value="DISCORD:KEY:">⌨️ Discord: Skrót klawiszowy</option>
                    </optgroup>
                    <optgroup label="📊 Widżety na żywo">
                        <option value="WIDGET:CLOCK">🕒 Zegar / Data (Kliknij by zmienić)</option>
                        <option value="WIDGET:CPU">📈 Zużycie CPU</option>
                        <option value="WIDGET:RAM">📉 Zużycie RAM</option>
                        <option value="WIDGET:GPU">🎮 Zużycie GPU (Kliknij: przełącz kartę)</option>
                        <option value="WIDGET:VRAM">📼 Zużycie VRAM</option>
                        <option value="WIDGET:BRIGHTNESS">☀️ Odczyt jasności (Kliknij: MON 1 / 2)</option>
                    </optgroup>
                    <optgroup label="🖥️ Monitory DDC/CI (Jasność i Wejścia)">
                        <option value="MON:all:up:10">🔆 Rozjaśnij oba ekrany (+10%)</option>
                        <option value="MON:all:down:10">🔅 Przyciemnij oba ekrany (-10%)</option>
                        <option value="MON:all:toggle:20:85">🌗 Przełącznik Dzień / Noc (20% ↔ 85%)</option>
                        <option value="MON:all:set:85">☀️ Tryb Dzienny - Oba (85%)</option>
                        <option value="MON:all:set:20">🌙 Tryb Nocny - Oba (20%)</option>
                        <option value="MON:1:toggle:20:85">🖥️ Monitor 1: Dzień / Noc</option>
                        <option value="MON:2:toggle:20:85">🖥️ Monitor 2: Dzień / Noc</option>
                        <option value="MON:1:input:0x0f">🔌 Monitor 1: Wejście DP-1</option>
                        <option value="MON:1:input:0x11">🔌 Monitor 1: Wejście HDMI-1</option>
                        <option value="MON:1:input:0x12">🔌 Monitor 1: Wejście HDMI-2</option>
                        <option value="MON:2:input:0x0f">🔌 Monitor 2: Wejście DP-1</option>
                        <option value="MON:2:input:0x11">🔌 Monitor 2: Wejście HDMI-1</option>
                        <option value="MON:all:standby">💤 Wygaś monitory (Standby VCP D6)</option>
                    </optgroup>
                    <optgroup label="🎮 Gry i Zrzuty">
                        <option value="SYS:SCREENSHOT:1">📸 Zrzut ekranu (PrintScreen)</option>
                        <option value="SYS:RECORD:1">🔴 Nagrywanie GNOME (Start/Stop)</option>
                        <option value="STEAM:">🕹️ Gra ze Steam (Wpisz ID)</option>
                    </optgroup>
                    <optgroup label="🔊 Dźwięk i Media">
                        <option value="MEDIA:PLAYPAUSE">⏯️ Odtwarzaj / Pauza</option>
                        <option value="MEDIA:VOLUP">🔊 Zgłośnij audio (+5%)</option>
                        <option value="MEDIA:VOLDOWN">🔉 Ścisz audio (-5%)</option>
                        <option value="WIDGET:MIC">🎙️ Wycisz mikrofon systemowy</option>
                        <option value="SYS:AUDIO">🎧 Przełącz Słuchawki / Głośniki (wpctl)</option>
                    </optgroup>
                    <optgroup label="⚙️ Narzędzia i Makra (Wayland)">
                        <option value="APP:">🚀 Uruchom program (Wpisz nazwę)</option>
                        <option value="URL:">🌐 Otwórz stronę WWW (Wpisz URL)</option>
                        <option value="TEXT:">📝 Makro tekstowe (wtype / ydotool)</option>
                        <option value="KEY:">⌨️ Skrót klawiszowy (np. ctrl+alt+t)</option>
                    </optgroup>
                    <optgroup label="🔒 System i Zasilanie">
                        <option value="SYS:LOCK">🔒 Zablokuj ekran</option>
                        <option value="SYS:SLEEP">🌙 Uśpij komputer (Suspend)</option>
                    </optgroup>
                </select>
                <button type="button" class="dc-pick-btn" id="dc_pick_btn_{{ key }}" style="display: {% if configs[current_page][key].get('command', '').startswith(('COMM:DISCORD:JOIN:', 'COMM:DISCORD:CALL:', 'COMM:DISCORD:SERVER:')) %}block{% else %}none{% endif %};" onclick="openDiscordPicker({{ key }})" {% if key in locked_back_keys %}disabled{% endif %}>🔍 Wybierz kanał / kontakt z Discorda...</button>
            </div>

            <div class="input-group">
                <label>Komenda / Bash:</label>
                <input type="text" class="cmd-input" id="cmd_{{ key }}" oninput="updateDiscordPickBtnVisibility({{ key }})" value="{{ configs[current_page][key].get('command', '') }}" placeholder="Wybierz z listy lub wpisz bash" {% if key in locked_back_keys %}readonly{% endif %}>
            </div>
            <div class="input-group">
                <label>Podpis na przycisku:</label>
                <input type="text" id="lbl_{{ key }}" value="{{ configs[current_page][key].get('label', '') }}" placeholder="opcjonalnie">
            </div>
            <div class="input-group">
                <label>Ikona (ścieżka lub URL):</label>
                <input type="text" id="img_{{ key }}" value="{{ configs[current_page][key].get('image_path', '') }}" placeholder="/ścieżka.png lub https://...">
            </div>

            <button class="save" onclick="saveKey({{ key }})">Zapisz przycisk</button>
        </div>
        {% endfor %}
    </div>
</div>

<!-- Okno wyboru Discord (kanały głosowe / kontakty DM / serwery i konta / okna) -->
<div class="dc-modal-backdrop" id="discord_picker_modal" onclick="if (event.target === this) closeDiscordPicker()">
    <div class="dc-modal">
        <div class="dc-modal-hdr">
            <div class="dc-modal-title">
                🎮 Okno wyboru Discord
                <span id="dc_picker_account_pill" class="obs-status obs-off" style="margin-left:4px;">Brak konta</span>
            </div>
            <div style="display:flex; gap:8px; align-items:center;">
                <label style="margin:0; font-size:0.78rem;">Docelowy przycisk:</label>
                <select id="dc_picker_key" style="width:auto; padding:5px 8px;">
                    {% for k in range(8) %}
                        <option value="{{ k }}">Przycisk {{ k }}</option>
                    {% endfor %}
                </select>
                <button type="button" class="btn btn-secondary" style="padding:5px 10px;" onclick="closeDiscordPicker()">✕</button>
            </div>
        </div>
        <div class="dc-scan-bar">
            <select id="dc_picker_scan_guild">
                <option value="@me">DM / Znajomi (@me)</option>
            </select>
            <button type="button" class="btn active" style="padding:6px 12px;" onclick="scanDiscordServer()">🔍 Skanuj kanały serwera</button>
            <button type="button" class="btn btn-secondary" style="padding:6px 12px;" onclick="loadDiscordPickerData()">🔄 Odśwież</button>
        </div>
        <div class="dc-tabs">
            <button type="button" class="dc-tab active" data-dctab="voice" onclick="switchDiscordPickerTab('voice')">🔊 Kanały głosowe</button>
            <button type="button" class="dc-tab" data-dctab="contacts" onclick="switchDiscordPickerTab('contacts')">👤 Kontakty / DM</button>
            <button type="button" class="dc-tab" data-dctab="servers" onclick="switchDiscordPickerTab('servers')">🖥️ Serwery i Konta</button>
        </div>
        <div class="dc-modal-body" id="dc_picker_body">
            <div class="dc-empty">Ładowanie danych z CommHub…</div>
        </div>
    </div>
</div>
<div class="dc-toast" id="dc_toast"></div>

<script>
    const currentPage = {{ current_page }};
    const totalPages = {{ total_pages }};
    const activeFolder = {{ active_folder | tojson }};
    let draggedKey = null;

    function enterFolder(fid) {
        fetch('/enter_folder', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ folder_id: fid })
        }).then(() => location.reload());
    }

    function createFolder() {
        const nameEl = document.getElementById('new_folder_name');
        const presetEl = document.getElementById('new_folder_preset');
        const name = (nameEl.value || '').trim();
        if (!name) {
            alert('Podaj nazwę nowego folderu (np. Discord).');
            nameEl.focus();
            return;
        }
        fetch('/create_folder', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: name, icon_preset: presetEl.value })
        }).then(r => r.json()).then(data => {
            if (data.status === 'sukces' && data.folder_id) {
                enterFolder(data.folder_id);
            } else {
                alert('Błąd: ' + (data.message || 'Nie udało się utworzyć folderu.'));
            }
        });
    }

    function toggleFolderInfobarText() {
        const modeEl = document.getElementById('folder_infobar_mode_select');
        const wrapEl = document.getElementById('folder_infobar_text_wrap');
        if (!modeEl || !wrapEl) return;
        wrapEl.style.display = (modeEl.value === 'custom' || document.getElementById('folder_infobar_text_input').value.trim()) ? 'block' : 'none';
    }

    function saveFolderSettings() {
        if (!activeFolder) return;
        const accEnabledEl = document.getElementById('folder_accent_enabled');
        const accPickerEl = document.getElementById('folder_accent_picker');
        const folderAccent = (accEnabledEl && accEnabledEl.checked && accPickerEl) ? accPickerEl.value : '';
        fetch('/update_folder', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                folder_id: activeFolder,
                name: document.getElementById('folder_name_input').value,
                icon_preset: document.getElementById('folder_preset_select').value,
                theme: document.getElementById('folder_theme_select').value,
                custom_accent: folderAccent,
                icon_pack: document.getElementById('folder_icon_pack_select').value,
                infobar_mode: document.getElementById('folder_infobar_mode_select').value,
                infobar_text: document.getElementById('folder_infobar_text_input').value
            })
        }).then(r => r.json()).then(data => {
            if (data.status === 'sukces') {
                location.reload();
            } else {
                alert('Błąd: ' + (data.message || 'Nie udało się zapisać ustawień folderu.'));
            }
        });
    }

    function deleteFolder(fid) {
        if (!confirm('⚠️ Czy na pewno chcesz usunąć ten folder oraz wszystkie jego przyciski?')) return;
        fetch('/delete_folder', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ folder_id: fid })
        }).then(r => r.json()).then(data => {
            if (data.status === 'sukces') location.reload();
            else alert('Błąd: ' + (data.message || 'Nie udało się usunąć folderu.'));
        });
    }

    let previewPendingCount = 0;
    let lastPreviewTick = 0;
    function refreshPreviews(force = false) {
        if (!force && document.hidden) return;
        const ts = Date.now();
        if (!force && previewPendingCount > 0 && (ts - lastPreviewTick) < 4000) return;
        lastPreviewTick = ts;
        const targets = [];
        for (let k = 0; k < 8; k++) {
            const img = document.getElementById('preview_' + k);
            if (img) targets.push({ img, url: `/key_preview/${currentPage}/${k}?t=${ts}` });
        }
        const infoImg = document.getElementById('infobar_preview');
        if (infoImg) targets.push({ img: infoImg, url: `/infobar_preview?t=${ts}` });
        previewPendingCount = targets.length;
        targets.forEach(({ img, url }) => {
            const done = () => {
                if (previewPendingCount > 0) previewPendingCount -= 1;
            };
            img.onload = done;
            img.onerror = done;
            img.src = url;
        });
    }

    function toggleInfobarText() {
        const isCustom = document.getElementById('infobar_mode_select').value === 'custom';
        document.getElementById('infobar_text_input').style.display = isCustom ? 'inline-block' : 'none';
        document.getElementById('infobar_text_btn').style.display = isCustom ? 'inline-block' : 'none';
    }

    function saveInfobar() {
        fetch('/set_infobar', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                mode: document.getElementById('infobar_mode_select').value,
                text: document.getElementById('infobar_text_input').value,
                notify_enabled: document.getElementById('infobar_notify_chk').checked,
                notify_duration: parseInt(document.getElementById('infobar_notify_dur').value, 10)
            })
        }).then(() => setTimeout(() => refreshPreviews(true), 200));
    }

    let testAlertIdx = 0;
    function testInfobarNotify() {
        const samples = [
            { service: 'whatsapp', chat_name: 'Anna Kowalska', body: 'Hej, masz chwilę? (Test)' },
            { service: 'messenger', chat_name: 'Jan Nowak', body: 'Widzimy się o 18? (Test)' },
            { service: 'teams', chat_name: 'Zespół Projektowy', body: 'Spotkanie za 5 minut (Test)' },
            { service: 'discord', chat_name: 'Kamil', body: 'Wbijasz na głosowy? (Test)' }
        ];
        const sample = samples[testAlertIdx % samples.length];
        testAlertIdx += 1;
        fetch('/test_infobar_notify', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(sample)
        }).then(() => setTimeout(() => refreshPreviews(true), 150));
    }

    function stepPage(delta) {
        const nextP = (currentPage + delta + totalPages) % totalPages;
        changePage(nextP);
    }

    function copyText(txt) {
        navigator.clipboard.writeText(txt).then(() => {
            alert("Skopiowano do schowka: " + txt + "\nWklej to w pole 'Komenda / Bash' wybranego przycisku.");
        });
    }

    function onDragStart(e, keyId) { draggedKey = keyId; e.dataTransfer.effectAllowed = "move"; }
    function onDragOver(e) { e.preventDefault(); e.currentTarget.classList.add('drag-over'); }
    function onDragLeave(e) { e.currentTarget.classList.remove('drag-over'); }
    function onDrop(e, targetKey) {
        e.preventDefault();
        e.currentTarget.classList.remove('drag-over');
        if (draggedKey === null || draggedKey === targetKey) return;
        fetch('/swap_keys', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ page: currentPage, src: draggedKey, dst: targetKey })
        }).then(() => location.reload());
    }

    function syncSelectToCommand(selectEl, cmdVal) {
        if (!selectEl) return;
        const val = String(cmdVal || '').trim();
        if (!val) { selectEl.value = ''; return; }
        let matched = '';
        let bestPrefix = '';
        for (const opt of selectEl.options) {
            const ov = opt.value || '';
            if (!ov) continue;
            if (ov === val) { matched = ov; break; }
            if (ov.endsWith(':') && val.startsWith(ov) && ov.length > bestPrefix.length) {
                bestPrefix = ov;
            }
        }
        selectEl.value = matched || bestPrefix || '';
    }

    function focusCard(keyId) {
        document.querySelectorAll('.card').forEach(c => c.classList.remove('highlight'));
        const card = document.getElementById('card_' + keyId);
        if (card) {
            card.classList.add('highlight');
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        const sel = document.getElementById('sel_' + keyId);
        const cmdEl = document.getElementById('cmd_' + keyId);
        if (sel && !sel.disabled) {
            syncSelectToCommand(sel, cmdEl ? cmdEl.value : '');
            setTimeout(() => { try { sel.focus(); } catch {} }, 120);
        }
    }

    function triggerKey(keyId) {
        fetch('/trigger_key', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ page: currentPage, key: keyId })
        }).then(r => r.json()).then(data => {
            if (data.active_folder !== activeFolder || data.current_page !== currentPage) {
                location.reload();
            } else {
                setTimeout(() => refreshPreviews(true), 350);
            }
        });
    }

    function saveDeckBrightness(val) {
        fetch('/set_deck_brightness', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ brightness: parseInt(val) }) });
    }

    function updateIconPackChipsUI(activeKey) {
        document.querySelectorAll('#icon_pack_chips .pack-chip').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.pack === activeKey);
        });
    }

    function selectIconPackChip(packKey) {
        const dd = document.getElementById('icon-pack-dropdown');
        if (dd) dd.value = packKey;
        updateIconPackChipsUI(packKey);
        changeIconPack();
    }

    function changeIconPack() {
        const val = document.getElementById('icon-pack-dropdown').value;
        updateIconPackChipsUI(val);
        fetch('/set_icon_pack', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ icon_pack: val })
        }).then(() => setTimeout(() => refreshPreviews(true), 200));
    }

    function updateThemeSwatchesUI(activeKey) {
        document.querySelectorAll('#theme_swatches .theme-swatch').forEach(btn => {
            const isAct = btn.dataset.theme === activeKey;
            btn.classList.toggle('active', isAct);
            btn.style.borderColor = isAct ? (btn.dataset.fg || '#ffffff') : (btn.dataset.muted || 'var(--border)');
        });
    }

    function selectThemeSwatch(tKey) {
        const dd = document.getElementById('theme-dropdown');
        if (dd) dd.value = tKey;
        updateThemeSwatchesUI(tKey);
        changeTheme();
    }

    function changeTheme() {
        const tVal = document.getElementById('theme-dropdown').value;
        updateThemeSwatchesUI(tVal);
        fetch('/set_theme', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ theme: tVal })
        }).then(() => setTimeout(() => refreshPreviews(true), 200));
    }

    function applyCustomAccent() {
        const acc = document.getElementById('custom_accent_picker').value;
        fetch('/set_theme', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ theme: document.getElementById('theme-dropdown').value, custom_accent: acc })
        }).then(() => setTimeout(() => refreshPreviews(true), 200));
    }

    function resetCustomAccent() {
        fetch('/set_theme', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ theme: document.getElementById('theme-dropdown').value, custom_accent: '' })
        }).then(() => setTimeout(() => refreshPreviews(true), 200));
    }

    function saveObsConfig() {
        fetch('/set_obs_config', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                host: document.getElementById('obs_host').value,
                port: document.getElementById('obs_port').value,
                password: document.getElementById('obs_pass').value
            })
        }).then(r => r.json()).then(data => {
            const badge = document.getElementById('obs_badge');
            const errBox = document.getElementById('obs_error_box');
            const metaBox = document.getElementById('obs_meta_box');
            const chips = document.getElementById('obs_chips');
            if (data.connected) {
                badge.className = 'obs-status obs-on';
                badge.innerText = 'Połączono';
                errBox.style.display = 'none';
                chips.innerHTML = '';
                (data.scenes || []).forEach(sc => {
                    chips.innerHTML += `<span class="chip" onclick="copyText('OBS:SCENE:${sc.replace(/'/g, "\\'")}')">🎬 OBS:SCENE:${sc}</span>`;
                });
                (data.inputs || []).forEach(inp => {
                    chips.innerHTML += `<span class="chip" onclick="copyText('OBS:MUTE:${inp.replace(/'/g, "\\'")}')">🎙️ OBS:MUTE:${inp}</span>`;
                });
                metaBox.style.display = chips.innerHTML ? 'block' : 'none';
            } else {
                badge.className = 'obs-status obs-off';
                badge.innerText = 'Rozłączono';
                metaBox.style.display = 'none';
                errBox.innerText = '⚠️ ' + (data.error || 'Nie udało się połączyć z OBS.');
                errBox.style.display = 'block';
            }
            refreshPreviews(true);
        });
    }

    function renderCommhubPanel(data) {
        const badge = document.getElementById('commhub_badge');
        const dcBadge = document.getElementById('commhub_dc_badge');
        const dcAccBadge = document.getElementById('commhub_dc_account_badge');
        const errBox = document.getElementById('commhub_error_box');
        const chatsWrap = document.getElementById('commhub_chats_wrap');
        const chatChips = document.getElementById('commhub_chat_chips');
        if (data.connected) {
            badge.className = 'obs-status obs-on';
            badge.innerText = `Połączono (${data.total_unread || 0} nieprzecz.)`;
            if (dcBadge) {
                const dc = data.discord || {};
                dcBadge.style.display = 'inline-block';
                if (dc.streaming) {
                    dcBadge.className = 'obs-status obs-on';
                    dcBadge.innerText = `🎮 LIVE: ${dc.streamingSource || dc.detectedGame || 'Stream'}`;
                } else if (dc.detectedGame) {
                    dcBadge.className = 'obs-status obs-on';
                    dcBadge.innerText = `🎮 Gra: ${dc.detectedGame}`;
                } else if (dc.inVoice) {
                    dcBadge.className = 'obs-status obs-on';
                    dcBadge.innerText = `🎙️ DC Głos${dc.voiceChannel ? ': ' + dc.voiceChannel : ''}`;
                } else {
                    dcBadge.className = 'obs-status obs-off';
                    dcBadge.innerText = 'Discord gotowy';
                }
            }
            if (dcAccBadge) {
                const acc = (data.discord && data.discord.currentAccount) || null;
                if (acc && acc.name) {
                    dcAccBadge.style.display = 'inline-block';
                    dcAccBadge.innerText = `👤 ${acc.name}`;
                } else {
                    dcAccBadge.style.display = 'none';
                }
            }
            errBox.style.display = 'none';
            chatChips.innerHTML = '';
            const seen = new Set();
            const items = [...(data.notifications || []), ...(data.chats || [])];
            items.slice(0, 16).forEach(item => {
                const svc = item.service || 'messenger';
                const name = item.chatName || item.title || '';
                if (!name) return;
                const key = `${svc}:${name.toLowerCase()}`;
                if (seen.has(key)) return;
                seen.add(key);
                const chip = document.createElement('span');
                chip.className = 'chip';
                const cnt = item.unreadCount || (item.unread ? 1 : 0);
                chip.innerText = `💬 ${svc.toUpperCase()}: ${name}${cnt ? ` (${cnt})` : ''}`;
                chip.onclick = () => copyText(`COMM:CHAT:${svc}:${name}`);
                chatChips.appendChild(chip);
            });
            chatsWrap.style.display = chatChips.children.length ? 'block' : 'none';
        } else {
            badge.className = 'obs-status obs-off';
            badge.innerText = 'Rozłączono';
            if (dcBadge) dcBadge.style.display = 'none';
            chatsWrap.style.display = 'none';
            errBox.innerText = '⚠️ ' + (data.error || 'CommHub nie jest uruchomiony.');
            errBox.style.display = 'block';
        }
    }

    function saveCommhubConfig() {
        fetch('/set_commhub_config', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                host: document.getElementById('commhub_host').value,
                port: document.getElementById('commhub_port').value
            })
        }).then(r => r.json()).then(data => {
            lastCommhubSig = computeCommhubSig(data);
            renderCommhubPanel(data);
            refreshPreviews(true);
        });
    }

    let lastCommhubSig = null;
    function computeCommhubSig(data) {
        const dc = data.discord || {};
        const ic = data.incoming_call || null;
        return JSON.stringify([
            Boolean(data.connected),
            Number(data.total_unread || 0),
            ic ? `${ic.id}:${ic.service}:${ic.callerName}` : '',
            Boolean(dc.streaming),
            dc.streamingSource || '',
            dc.detectedGame || '',
            Boolean(dc.inVoice),
            dc.voiceChannel || '',
            dc.voiceChannelId || '',
            Boolean(dc.muted),
            Boolean(dc.deafened),
            dc.currentGuildId || '',
            (dc.currentAccount && dc.currentAccount.name) || '',
            (dc.voiceChannels || []).length,
            (data.notifications || []).map(n => `${n.service || ''}:${n.chatName || n.title || ''}:${n.unreadCount || 0}`),
            (data.chats || []).slice(0, 12).map(c => `${c.service || ''}:${c.chatName || ''}:${c.unreadCount || 0}`)
        ]);
    }

    let activeIncomingCall = {{ (commhub_state.incoming_call or none) | tojson }};
    function updateTouchPointsForCall(callObj) {
        activeIncomingCall = callObj || null;
        const left = document.getElementById('tp_left');
        const right = document.getElementById('tp_right');
        if (!left || !right) return;
        if (activeIncomingCall) {
            left.className = 'touch-point call-accept';
            left.textContent = '📞';
            left.title = `Odbierz połączenie (${activeIncomingCall.callerName || ''})`;
            right.className = 'touch-point call-reject';
            right.textContent = '✖';
            right.title = `Odrzuć połączenie (${activeIncomingCall.callerName || ''})`;
        } else {
            left.className = 'touch-point';
            left.textContent = '◀';
            left.title = 'Poprzednia karta (Touch Point 8)';
            right.className = 'touch-point';
            right.textContent = '▶';
            right.title = 'Następna karta (Touch Point 9)';
        }
    }
    function onTouchPointClick(key) {
        if (activeIncomingCall) {
            const act = key === 8 ? 'accept' : 'reject';
            fetch('/commhub_call_action', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: act })
            }).then(() => {
                updateTouchPointsForCall(null);
                refreshPreviews(true);
            });
            return;
        }
        stepPage(key === 8 ? -1 : 1);
    }
    function testIncomingCall() {
        fetch('/commhub_call_test', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ service: 'discord', callerName: 'Jan Testowy', durationSec: 15 })
        }).then(r => r.json()).then(d => {
            if (d.status !== 'sukces') {
                alert('⚠️ ' + (d.message || 'Uruchom CommHub, aby przetestować połączenie.'));
            } else {
                refreshCommhubStatus(true);
                refreshPreviews(true);
            }
        }).catch(() => alert('⚠️ Nie udało się połączyć z CommHub.'));
    }

    // ---- Mobilny Stream Deck Admin ----
    let mobileProfilesMap = {{ mobile_profiles | tojson }};
    let selectedMobilePid = Object.keys(mobileProfilesMap)[0] || '';
    let selectedMobileProfileData = null;
    let mobileEdPage = 0;
    let mobileEdKey = 0;

    function saveMobileConfig(regenPin, revokeTokens) {
        const body = {
            enabled: document.getElementById('mob_enabled_chk').checked,
            public_host: document.getElementById('mob_public_host').value.trim(),
            password: document.getElementById('mob_password_input').value.trim(),
            regenerate_password: Boolean(regenPin),
            revoke_tokens: Boolean(revokeTokens)
        };
        fetch('/set_mobile_config', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        }).then(r => r.json()).then(d => {
            if (d.status === 'sukces') {
                document.getElementById('mob_password_input').value = d.password_display || '';
                document.getElementById('mobile_url_txt').innerText = d.mobile_url;
                document.getElementById('mob_tokens_badge').innerText = `Sparowane przeglądarki: ${d.token_count}`;
                document.getElementById('mobile_qr_img').src = '/mobile/qr.svg?t=' + Date.now();
                showDcToast(revokeTokens ? '🔓 Wylogowano wszystkie urządzenia' : (regenPin ? '🔄 Wygenerowano nowy PIN' : '💾 Zapisano ustawienia mobilne'));
            }
        });
    }

    let dcPickerTargetMobile = false;

    function populateMobileTemplateSelect() {
        const src = document.getElementById('sel_0');
        const dst = document.getElementById('mp_key_sel');
        if (!src || !dst) return;
        dst.innerHTML = '';
        for (const child of src.children) {
            dst.appendChild(child.cloneNode(true));
        }
    }

    function updateMobileDiscordPickBtnVisibility() {
        const input = document.getElementById('mp_key_cmd');
        const btn = document.getElementById('mp_dc_pick_btn');
        if (!input || !btn) return;
        const val = (input.value || '').trim().toUpperCase();
        const show = val.startsWith('COMM:DISCORD:JOIN:') || val.startsWith('COMM:DISCORD:CALL:') || val.startsWith('COMM:DISCORD:SERVER:');
        btn.style.display = show ? 'block' : 'none';
    }

    function openDiscordPickerForMobile(initialTab) {
        dcPickerTargetMobile = true;
        if (!initialTab) {
            const cmdEl = document.getElementById('mp_key_cmd');
            const cur = cmdEl ? (cmdEl.value || '').toUpperCase() : '';
            if (cur.startsWith('COMM:DISCORD:CALL:')) initialTab = 'contacts';
            else if (cur.startsWith('COMM:DISCORD:SERVER:')) initialTab = 'servers';
            else initialTab = 'voice';
        }
        openDiscordPicker(null, initialTab);
    }

    function applyMobileTemplate() {
        const select = document.getElementById('mp_key_sel');
        const input = document.getElementById('mp_key_cmd');
        const label = document.getElementById('mp_key_lbl');
        if (!select || !input || !select.value) return;
        input.value = select.value;
        if (label) {
            if (select.value.startsWith("WIDGET:") || select.value.startsWith("MON:") || select.value.startsWith("OBS:") || select.value.startsWith("DISCORD:") || select.value.startsWith("COMM:") || select.value.startsWith("FOLDER:") || select.value === "SYS:AUDIO" || select.value === "MEDIA:VOLUP" || select.value === "MEDIA:VOLDOWN") {
                label.value = "";
            } else if (select.value === "SYS:SCREENSHOT:1") label.value = "Zrzut";
            else if (select.value === "SYS:RECORD:1") label.value = "Nagrywanie";
            else if (select.value === "SYS:LOCK") label.value = "Zablokuj";
            else if (select.value === "SYS:SLEEP") label.value = "Uśpij";
            else if (select.value === "MEDIA:PLAYPAUSE") label.value = "Play/Pause";
        }
        updateMobileDiscordPickBtnVisibility();
        if (select.value === 'COMM:DISCORD:JOIN:') { openDiscordPickerForMobile('voice'); return; }
        if (select.value === 'COMM:DISCORD:CALL:') { openDiscordPickerForMobile('contacts'); return; }
        if (select.value === 'COMM:DISCORD:SERVER:') { openDiscordPickerForMobile('servers'); return; }
        if (select.value.endsWith(":") && select.value !== "SYS:SCREENSHOT:" && select.value !== "SYS:RECORD:") {
            input.focus();
            return;
        }
        saveMobileProfileKey();
    }

    function toggleMobileInfobarText() {
        const modeEl = document.getElementById('mp_infobar_mode');
        const wrapEl = document.getElementById('mp_infobar_text_wrap');
        if (!modeEl || !wrapEl) return;
        wrapEl.style.display = (modeEl.value === 'custom') ? 'block' : 'none';
    }

    function selectMobileProfile(pid, preserveSelection = false) {
        selectedMobilePid = pid;
        document.querySelectorAll('.mob-prof-chip').forEach(el => {
            el.classList.toggle('active', el.getAttribute('data-mpid') === pid);
        });
        fetch('/mobile_profile/data/' + encodeURIComponent(pid)).then(r => r.json()).then(d => {
            if (d.status !== 'sukces') return;
            selectedMobileProfileData = d.profile;
            const p = d.profile;
            document.getElementById('mp_name').value = p.name || '';
            document.getElementById('mp_device_type').value = p.device_type || 'phone';
            document.getElementById('mp_cols').value = p.cols || 4;
            document.getElementById('mp_rows').value = p.rows || 2;
            document.getElementById('mp_theme').value = p.theme || '';
            document.getElementById('mp_icon_pack').value = p.icon_pack || '';
            document.getElementById('mp_mirror').checked = Boolean(p.mirror_hardware);
            document.getElementById('mp_infobar').checked = Boolean(p.show_infobar);
            const ibmEl = document.getElementById('mp_infobar_mode');
            const ibtEl = document.getElementById('mp_infobar_text');
            if (ibmEl) ibmEl.value = p.infobar_mode || '';
            if (ibtEl) ibtEl.value = p.infobar_text || '';
            toggleMobileInfobarText();
            if (!preserveSelection) {
                mobileEdPage = 0;
                mobileEdKey = 0;
            }
            renderMobileProfileEditor(false);
        });
    }

    function saveMobileProfile(asNew) {
        const body = {
            id: asNew ? '' : selectedMobilePid,
            name: document.getElementById('mp_name').value.trim(),
            device_type: document.getElementById('mp_device_type').value,
            cols: parseInt(document.getElementById('mp_cols').value, 10) || 4,
            rows: parseInt(document.getElementById('mp_rows').value, 10) || 2,
            theme: document.getElementById('mp_theme').value,
            icon_pack: document.getElementById('mp_icon_pack').value,
            mirror_hardware: document.getElementById('mp_mirror').checked,
            show_infobar: document.getElementById('mp_infobar').checked,
            infobar_mode: (document.getElementById('mp_infobar_mode') || {}).value || '',
            infobar_text: ((document.getElementById('mp_infobar_text') || {}).value || '').trim()
        };
        if (!body.name) { alert('Podaj nazwę profilu.'); return; }
        fetch('/mobile_profile/save', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        }).then(r => r.json()).then(d => {
            if (d.status === 'sukces') location.reload();
            else alert('Błąd: ' + (d.message || 'Nie zapisano profilu.'));
        });
    }

    function deleteMobileProfile() {
        if (!selectedMobilePid || !confirm('Usunąć wybrany profil mobilny?')) return;
        fetch('/mobile_profile/delete', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: selectedMobilePid })
        }).then(r => r.json()).then(d => {
            if (d.status === 'sukces') location.reload();
            else alert('Błąd: ' + (d.message || 'Nie udało się usunąć.'));
        });
    }

    function copyHardwareToMobileProfile() {
        if (!selectedMobilePid) return;
        fetch('/mobile_profile/copy_hardware', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ profile_id: selectedMobilePid })
        }).then(r => r.json()).then(d => {
            if (d.status === 'sukces') {
                showDcToast('📋 Skopiowano przyciski z fizycznego Decka');
                selectMobileProfile(selectedMobilePid);
            }
        });
    }

    function renderMobileProfileEditor(focusPicker = false) {
        const wrap = document.getElementById('mp_key_editor_wrap');
        const grid = document.getElementById('mp_editor_grid');
        if (!wrap || !grid || !selectedMobileProfileData) return;
        const p = selectedMobileProfileData;
        if (p.mirror_hardware) {
            wrap.style.display = 'none';
            return;
        }
        wrap.style.display = 'block';
        const pageKeys = Object.keys(p.pages || {}).map(Number).sort((a, b) => a - b);
        if (!pageKeys.length) pageKeys.push(0);
        if (!pageKeys.includes(mobileEdPage)) mobileEdPage = pageKeys[0];
        document.getElementById('mp_editor_title').innerText = `Edytor: ${p.name} (${p.cols}×${p.rows})`;
        document.getElementById('mp_page_info').innerText = `Strona ${pageKeys.indexOf(mobileEdPage) + 1}/${pageKeys.length}`;
        grid.style.gridTemplateColumns = `repeat(${p.cols}, minmax(0, 1fr))`;
        grid.innerHTML = '';
        const total = p.cols * p.rows;
        if (mobileEdKey >= total) mobileEdKey = 0;
        const pDict = (p.pages && p.pages[String(mobileEdPage)]) || {};
        const ts = Date.now();
        let draggedMobileKey = null;
        window.onMobileDragStart = (e, k) => {
            draggedMobileKey = k;
            if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        };
        window.onMobileDragOver = (e) => {
            e.preventDefault();
            e.currentTarget.classList.add('drag-over');
        };
        window.onMobileDragLeave = (e) => {
            e.currentTarget.classList.remove('drag-over');
        };
        window.onMobileDrop = (e, targetKey) => {
            e.preventDefault();
            e.currentTarget.classList.remove('drag-over');
            if (draggedMobileKey === null || draggedMobileKey === targetKey) {
                draggedMobileKey = null;
                return;
            }
            const srcKey = draggedMobileKey;
            draggedMobileKey = null;
            fetch('/mobile_profile/swap_keys', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ profile_id: selectedMobilePid, page: mobileEdPage, src: srcKey, dst: targetKey })
            }).then(r => r.json()).then(d => {
                if (d.status === 'sukces') {
                    mobileEdKey = targetKey;
                    showDcToast('🔀 Zamieniono przyciski');
                    selectMobileProfile(selectedMobilePid, true);
                }
            });
        };
        for (let k = 0; k < total; k++) {
            const tile = document.createElement('div');
            tile.className = 'mob-ed-key' + (k === mobileEdKey ? ' selected' : '');
            tile.draggable = true;
            tile.ondragstart = (ev) => window.onMobileDragStart(ev, k);
            tile.ondragover = (ev) => window.onMobileDragOver(ev);
            tile.ondragleave = (ev) => window.onMobileDragLeave(ev);
            tile.ondrop = (ev) => window.onMobileDrop(ev, k);
            tile.onclick = () => { mobileEdKey = k; renderMobileProfileEditor(true); };
            const img = document.createElement('img');
            img.draggable = false;
            img.src = `/mobile_profile/key_preview/${encodeURIComponent(p.id)}/${mobileEdPage}/${k}?t=${ts}`;
            const b = document.createElement('span');
            b.className = 'mob-ed-badge';
            b.innerText = k;
            tile.appendChild(img);
            tile.appendChild(b);
            grid.appendChild(tile);
        }
        const kObj = pDict[String(mobileEdKey)] || { command: '', label: '', image_path: '' };
        document.getElementById('mp_sel_key_idx').innerText = mobileEdKey;
        const topIdx = document.getElementById('mp_sel_key_idx_top');
        if (topIdx) topIdx.innerText = mobileEdKey;
        document.getElementById('mp_key_cmd').value = kObj.command || '';
        document.getElementById('mp_key_lbl').value = kObj.label || '';
        document.getElementById('mp_key_img').value = kObj.image_path || '';
        const mpSel = document.getElementById('mp_key_sel');
        syncSelectToCommand(mpSel, kObj.command || '');
        updateMobileDiscordPickBtnVisibility();
        if (focusPicker && mpSel) {
            mpSel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            setTimeout(() => { try { mpSel.focus(); } catch {} }, 80);
        }
    }

    function stepMobileEditorPage(delta) {
        if (!selectedMobileProfileData) return;
        const pageKeys = Object.keys(selectedMobileProfileData.pages || {}).map(Number).sort((a, b) => a - b);
        if (!pageKeys.length) return;
        let idx = pageKeys.indexOf(mobileEdPage);
        if (idx < 0) idx = 0;
        idx = (idx + delta + pageKeys.length) % pageKeys.length;
        mobileEdPage = pageKeys[idx];
        renderMobileProfileEditor();
    }

    function mobileEditorPageAction(action) {
        if (!selectedMobilePid) return;
        fetch('/mobile_profile/page', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ profile_id: selectedMobilePid, action, page: mobileEdPage })
        }).then(r => r.json()).then(d => {
            if (d.status === 'sukces') {
                selectMobileProfile(selectedMobilePid);
            } else alert('Błąd: ' + (d.message || 'Operacja nieudana.'));
        });
    }

    function saveMobileProfileKey() {
        if (!selectedMobilePid) return;
        fetch('/mobile_profile/set_key', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                profile_id: selectedMobilePid,
                page: mobileEdPage,
                key: mobileEdKey,
                command: document.getElementById('mp_key_cmd').value.trim(),
                label: document.getElementById('mp_key_lbl').value.trim(),
                image_path: document.getElementById('mp_key_img').value.trim()
            })
        }).then(r => r.json()).then(d => {
            if (d.status === 'sukces') {
                showDcToast('💾 Zapisano przycisk mobilny');
                selectMobileProfile(selectedMobilePid, true);
            }
        });
    }

    function clearMobileProfileKey() {
        document.getElementById('mp_key_cmd').value = '';
        document.getElementById('mp_key_lbl').value = '';
        document.getElementById('mp_key_img').value = '';
        saveMobileProfileKey();
    }

    populateMobileTemplateSelect();
    updateTouchPointsForCall(activeIncomingCall);
    if (selectedMobilePid) selectMobileProfile(selectedMobilePid);

    function refreshCommhubStatus(force = false) {
        if (!force && document.hidden) return;
        fetch('/commhub_status').then(r => r.json()).then(data => {
            updateTouchPointsForCall(data.incoming_call || null);
            const sig = computeCommhubSig(data);
            const firstLoad = (lastCommhubSig === null);
            if (firstLoad || sig !== lastCommhubSig || force) {
                lastCommhubSig = sig;
                renderCommhubPanel(data);
                if (!firstLoad || force) refreshPreviews(force);
            }
        }).catch(() => {});
    }

    function updateDiscordPickBtnVisibility(keyId) {
        const input = document.getElementById('cmd_' + keyId);
        const btn = document.getElementById('dc_pick_btn_' + keyId);
        if (!input || !btn) return;
        const val = (input.value || '').trim().toUpperCase();
        const show = val.startsWith('COMM:DISCORD:JOIN:') || val.startsWith('COMM:DISCORD:CALL:') || val.startsWith('COMM:DISCORD:SERVER:');
        btn.style.display = show ? 'block' : 'none';
    }

    function applyTemplate(keyId) {
        const select = document.getElementById('sel_' + keyId);
        const input = document.getElementById('cmd_' + keyId);
        const label = document.getElementById('lbl_' + keyId);
        if (!select.value) return;
        input.value = select.value;
        if (select.value.startsWith("WIDGET:") || select.value.startsWith("MON:") || select.value.startsWith("OBS:") || select.value.startsWith("DISCORD:") || select.value.startsWith("COMM:") || select.value.startsWith("FOLDER:") || select.value === "SYS:AUDIO" || select.value === "MEDIA:VOLUP" || select.value === "MEDIA:VOLDOWN") {
            label.value = "";
        } else if (select.value === "SYS:SCREENSHOT:1") label.value = "Zrzut";
        else if (select.value === "SYS:RECORD:1") label.value = "Nagrywanie";
        else if (select.value === "SYS:LOCK") label.value = "Zablokuj";
        else if (select.value === "SYS:SLEEP") label.value = "Uśpij";
        else if (select.value === "MEDIA:PLAYPAUSE") label.value = "Play/Pause";
        updateDiscordPickBtnVisibility(keyId);
        if (select.value === 'COMM:DISCORD:JOIN:') {
            openDiscordPicker(keyId, 'voice');
            return;
        }
        if (select.value === 'COMM:DISCORD:CALL:') {
            openDiscordPicker(keyId, 'contacts');
            return;
        }
        if (select.value === 'COMM:DISCORD:SERVER:') {
            openDiscordPicker(keyId, 'servers');
            return;
        }
        if (select.value.endsWith(":") && select.value !== "SYS:SCREENSHOT:" && select.value !== "SYS:RECORD:") {
            input.focus();
        }
    }

    function saveSizes() {
        fetch('/set_widget_sizes', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                main_font_size: document.getElementById('main_font_input').value,
                sub_font_size: document.getElementById('sub_font_input').value
            })
        }).then(() => location.reload());
    }

    function saveKey(keyId) {
        fetch('/set_key', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                page: currentPage, key: keyId,
                command: document.getElementById('cmd_' + keyId).value,
                image_path: document.getElementById('img_' + keyId).value,
                label: document.getElementById('lbl_' + keyId).value
            })
        }).then(r => r.json()).then(data => {
            if (data.status === "sukces") {
                const btn = document.querySelector(`#card_${keyId} button.save`);
                const oldText = btn.innerText;
                btn.style.background = "var(--success)"; btn.innerText = "Zapisano!";
                refreshPreviews(true);
                setTimeout(() => { btn.style.background = ""; btn.innerText = oldText; }, 900);
            } else {
                alert("Błąd: " + (data.message || "Nie udało się zapisać przycisku."));
            }
        });
    }

    function changePage(pageNum) { fetch('/change_page', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page: pageNum }) }).then(() => location.reload()); }
    function addPage() { fetch('/add_page', { method: 'POST' }).then(() => location.reload()); }

    function deletePage() {
        if (confirm("⚠️ Czy na pewno chcesz usunąć tę kartę?")) {
            fetch('/delete_page', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page: currentPage }) })
            .then(r => r.json()).then(data => { if (data.status === "sukces") location.reload(); else alert("Błąd: " + data.message); });
        }
    }

    function importConfig(e) {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = function(evt) {
            try {
                fetch('/import_config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(JSON.parse(evt.target.result)) })
                .then(r => r.json()).then(res => { if (res.status === "sukces") location.reload(); else alert("Błąd importu: " + res.message); });
            } catch (err) { alert("Wybrany plik nie jest poprawnym plikiem JSON."); }
        };
        reader.readAsText(file);
    }

    function restartApp() {
        if (confirm("🔄 Zrestartować usługę Stream Deck Neo?")) {
            fetch('/restart', { method: 'POST' }).then(() => setTimeout(() => location.reload(), 2500))
            .catch(() => setTimeout(() => location.reload(), 2500));
        }
    }

    let dcPickerTab = 'voice';
    let dcPickerCatalog = { servers: [], voiceChannels: [], contacts: [], currentAccount: null };

    function showDcToast(msg) {
        const el = document.getElementById('dc_toast');
        if (!el) return;
        el.innerText = msg;
        el.style.display = 'block';
        setTimeout(() => { el.style.display = 'none'; }, 2400);
    }

    function openDiscordPicker(targetKey, initialTab) {
        const modal = document.getElementById('discord_picker_modal');
        const keySel = document.getElementById('dc_picker_key');
        if (targetKey !== null && targetKey !== undefined) {
            dcPickerTargetMobile = false;
            if (keySel) keySel.value = String(targetKey);
        } else if (!dcPickerTargetMobile && keySel) {
            const cmdEl = document.getElementById('cmd_' + keySel.value);
            const cur = cmdEl ? (cmdEl.value || '').toUpperCase() : '';
            if (!initialTab) {
                if (cur.startsWith('COMM:DISCORD:CALL:')) initialTab = 'contacts';
                else if (cur.startsWith('COMM:DISCORD:SERVER:')) initialTab = 'servers';
                else initialTab = 'voice';
            }
        }
        if (initialTab) {
            dcPickerTab = initialTab;
        }
        document.querySelectorAll('.dc-tab').forEach(b => {
            b.classList.toggle('active', b.dataset.dctab === dcPickerTab);
        });
        if (modal) modal.classList.add('open');
        loadDiscordPickerData();
    }

    function closeDiscordPicker() {
        const modal = document.getElementById('discord_picker_modal');
        if (modal) modal.classList.remove('open');
    }

    function switchDiscordPickerTab(tab) {
        dcPickerTab = tab;
        document.querySelectorAll('.dc-tab').forEach(b => {
            b.classList.toggle('active', b.dataset.dctab === tab);
        });
        renderDiscordPickerBody();
    }

    function loadDiscordPickerData() {
        const body = document.getElementById('dc_picker_body');
        if (body) body.innerHTML = '<div class="dc-empty">Ładowanie danych z CommHub…</div>';
        fetch('/commhub_discord_catalog')
            .then(r => r.json())
            .catch(() => ({ ok: false, servers: [], voiceChannels: [], contacts: [] }))
            .then(cat => {
                dcPickerCatalog = cat || { servers: [], voiceChannels: [], contacts: [] };
                const pill = document.getElementById('dc_picker_account_pill');
                if (pill) {
                    const acc = dcPickerCatalog.currentAccount;
                    if (acc && acc.name) {
                        pill.className = 'obs-status obs-on';
                        pill.innerText = `👤 ${acc.name}${acc.handle && acc.handle !== acc.name ? ' (@' + acc.handle + ')' : ''}`;
                    } else {
                        pill.className = 'obs-status obs-off';
                        pill.innerText = 'Brak wykrytego konta';
                    }
                }
                const scanSel = document.getElementById('dc_picker_scan_guild');
                if (scanSel) {
                    const prev = scanSel.value;
                    scanSel.innerHTML = '<option value="@me">DM / Znajomi (@me)</option>';
                    (dcPickerCatalog.servers || []).forEach(s => {
                        const opt = document.createElement('option');
                        opt.value = s.guildId;
                        opt.innerText = `${s.active ? '● ' : ''}${s.name || s.guildId}`;
                        scanSel.appendChild(opt);
                    });
                    if (prev) scanSel.value = prev;
                }
                renderDiscordPickerBody();
            });
    }

    function scanDiscordServer(explicitGuildId, explicitGuildName) {
        const scanSel = document.getElementById('dc_picker_scan_guild');
        const gid = explicitGuildId || (scanSel ? scanSel.value : '');
        const gname = explicitGuildName || (scanSel && scanSel.selectedOptions[0] ? scanSel.selectedOptions[0].text : '');
        const body = document.getElementById('dc_picker_body');
        if (body) body.innerHTML = '<div class="dc-empty">🔍 Skanowanie kanałów serwera w CommHub…</div>';
        fetch('/commhub_discord_scan', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ guildId: gid, guildName: gname })
        }).then(r => r.json()).then(cat => {
            if (cat && cat.ok !== false) {
                dcPickerCatalog = cat;
                if (gid === '@me') {
                    switchDiscordPickerTab('contacts');
                } else {
                    switchDiscordPickerTab('voice');
                }
                showDcToast('Zeskanowano kanały!');
            } else {
                renderDiscordPickerBody();
                alert('Nie udało się przeskanować serwera: ' + ((cat && cat.error) || 'Sprawdź czy Discord w CommHub jest uruchomiony.'));
            }
        }).catch(() => renderDiscordPickerBody());
    }

    function assignDiscordCommand(cmd, label) {
        if (dcPickerTargetMobile) {
            dcPickerTargetMobile = false;
            const mpCmd = document.getElementById('mp_key_cmd');
            const mpLbl = document.getElementById('mp_key_lbl');
            if (mpCmd) mpCmd.value = cmd;
            if (mpLbl && label !== undefined) mpLbl.value = label;
            updateMobileDiscordPickBtnVisibility();
            saveMobileProfileKey();
            closeDiscordPicker();
            showDcToast(`Przypisano do przycisku mobilnego #${mobileEdKey}!`);
            return;
        }
        const keySel = document.getElementById('dc_picker_key');
        const k = keySel ? parseInt(keySel.value, 10) : 0;
        const cmdInput = document.getElementById('cmd_' + k);
        const lblInput = document.getElementById('lbl_' + k);
        if (!cmdInput) {
            alert('Nie znaleziono pola przycisku ' + k);
            return;
        }
        cmdInput.value = cmd;
        if (lblInput && label !== undefined) {
            lblInput.value = label;
        }
        saveKey(k);
        closeDiscordPicker();
        showDcToast(`Przypisano do przycisku ${k}!`);
    }

    function renderDiscordPickerBody() {
        const body = document.getElementById('dc_picker_body');
        if (!body) return;
        body.innerHTML = '';

        const makeEmpty = (txt) => {
            const d = document.createElement('div');
            d.className = 'dc-empty';
            d.innerText = txt;
            body.appendChild(d);
        };

        const list = document.createElement('div');
        list.className = 'dc-list';

        if (dcPickerTab === 'voice') {
            const vcs = dcPickerCatalog.voiceChannels || [];
            if (!vcs.length) {
                const wrap = document.createElement('div');
                wrap.className = 'dc-empty';
                const msg = document.createElement('div');
                msg.style.marginBottom = '10px';
                msg.innerText = 'Brak zeskanowanych kanałów głosowych. Kliknij serwer poniżej, aby pobrać jego kanały głosowe:';
                wrap.appendChild(msg);
                const srvs = dcPickerCatalog.servers || [];
                if (srvs.length) {
                    const btnGrid = document.createElement('div');
                    btnGrid.style.cssText = 'display:flex; flex-wrap:wrap; gap:8px; justify-content:center;';
                    srvs.forEach(s => {
                        const sb = document.createElement('button');
                        sb.type = 'button';
                        sb.className = 'dc-item-btn green';
                        sb.style.flex = '0 0 auto';
                        sb.innerText = `🔍 Skanuj: ${s.name || s.guildId}`;
                        sb.onclick = () => scanDiscordServer(s.guildId, s.name);
                        btnGrid.appendChild(sb);
                    });
                    wrap.appendChild(btnGrid);
                }
                body.appendChild(wrap);
                return;
            }
            vcs.forEach(vc => {
                const isHere = Boolean(dcPickerCatalog.inVoice && dcPickerCatalog.voiceChannelId && dcPickerCatalog.voiceChannelId === vc.id);
                const card = document.createElement('div');
                card.className = 'dc-item' + (isHere ? ' active-item' : '');
                const title = document.createElement('div');
                title.className = 'dc-item-title';
                title.innerText = `🔊 ${vc.name}`;
                const cnt = document.createElement('span');
                cnt.className = 'obs-status ' + ((vc.usersCount || 0) > 0 || isHere ? 'obs-on' : 'obs-off');
                cnt.innerText = isHere ? 'POŁĄCZONO' : `${vc.usersCount || 0} os.`;
                title.appendChild(cnt);
                const sub = document.createElement('div');
                sub.className = 'dc-item-sub';
                sub.innerText = `${vc.guildName || vc.guildId}${(vc.users && vc.users.length) ? ' • ' + vc.users.join(', ') : ''}`;
                const acts = document.createElement('div');
                acts.className = 'dc-item-actions';
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'dc-item-btn green';
                btn.innerText = 'Przypisz JOIN';
                btn.onclick = () => assignDiscordCommand(`COMM:DISCORD:JOIN:${vc.guildId}/${vc.id}|${vc.name}`, '');
                acts.appendChild(btn);
                card.appendChild(title);
                card.appendChild(sub);
                card.appendChild(acts);
                list.appendChild(card);
            });
            body.appendChild(list);
            return;
        }

        if (dcPickerTab === 'contacts') {
            const cts = dcPickerCatalog.contacts || [];
            if (!cts.length) {
                makeEmpty('Brak kontaktów Discord DM. Wybierz „DM / Znajomi (@me)” i kliknij „🔍 Skanuj kanały serwera”.');
                return;
            }
            cts.forEach(ct => {
                const card = document.createElement('div');
                card.className = 'dc-item';
                const title = document.createElement('div');
                title.className = 'dc-item-title';
                title.innerText = `👤 ${ct.name}`;
                if (ct.unreadCount > 0) {
                    const b = document.createElement('span');
                    b.className = 'obs-status obs-on';
                    b.innerText = `${ct.unreadCount} nieprzecz.`;
                    title.appendChild(b);
                }
                const sub = document.createElement('div');
                sub.className = 'dc-item-sub';
                sub.innerText = ct.chatId || 'Discord DM';
                const acts = document.createElement('div');
                acts.className = 'dc-item-actions';
                const callBtn = document.createElement('button');
                callBtn.type = 'button';
                callBtn.className = 'dc-item-btn green';
                callBtn.innerText = '📞 Zadzwoń';
                callBtn.onclick = () => assignDiscordCommand(`COMM:DISCORD:CALL:${ct.chatId || ''}|${ct.name}`, '');
                const chatBtn = document.createElement('button');
                chatBtn.type = 'button';
                chatBtn.className = 'dc-item-btn alt';
                chatBtn.innerText = '💬 Czat';
                chatBtn.onclick = () => assignDiscordCommand(`COMM:CHAT:discord:${ct.name}`, '');
                acts.appendChild(callBtn);
                acts.appendChild(chatBtn);
                card.appendChild(title);
                card.appendChild(sub);
                card.appendChild(acts);
                list.appendChild(card);
            });
            body.appendChild(list);
            return;
        }

        if (dcPickerTab === 'servers') {
            const acc = dcPickerCatalog.currentAccount;
            const accCard = document.createElement('div');
            accCard.className = 'dc-item' + (acc && acc.name ? ' active-item' : '');
            const accT = document.createElement('div');
            accT.className = 'dc-item-title';
            accT.innerText = acc && acc.name ? `👤 ${acc.name}` : '👤 Przełącznik kont Discord';
            const accSub = document.createElement('div');
            accSub.className = 'dc-item-sub';
            accSub.innerText = (acc && acc.handle) ? acc.handle : 'Otwiera okno zmiany konta w Discordzie';
            const accActs = document.createElement('div');
            accActs.className = 'dc-item-actions';
            const swBtn = document.createElement('button');
            swBtn.type = 'button';
            swBtn.className = 'dc-item-btn';
            swBtn.innerText = 'Przypisz Przełącz konto';
            swBtn.onclick = () => assignDiscordCommand('COMM:DISCORD:ACCOUNT', '');
            accActs.appendChild(swBtn);
            accCard.appendChild(accT);
            accCard.appendChild(accSub);
            accCard.appendChild(accActs);
            list.appendChild(accCard);

            (dcPickerCatalog.servers || []).forEach(s => {
                const card = document.createElement('div');
                card.className = 'dc-item' + (s.active ? ' active-item' : '');
                const title = document.createElement('div');
                title.className = 'dc-item-title';
                title.innerText = `🖥️ ${s.name}`;
                const sub = document.createElement('div');
                sub.className = 'dc-item-sub';
                sub.innerText = `ID: ${s.guildId}`;
                const acts = document.createElement('div');
                acts.className = 'dc-item-actions';
                const scanBtn = document.createElement('button');
                scanBtn.type = 'button';
                scanBtn.className = 'dc-item-btn green';
                scanBtn.innerText = '🔍 Pobierz kanały';
                scanBtn.onclick = () => scanDiscordServer(s.guildId, s.name);
                const openBtn = document.createElement('button');
                openBtn.type = 'button';
                openBtn.className = 'dc-item-btn alt';
                openBtn.innerText = 'Przypisz';
                openBtn.onclick = () => assignDiscordCommand(`COMM:DISCORD:SERVER:${s.guildId}|${s.name}`, '');
                acts.appendChild(scanBtn);
                acts.appendChild(openBtn);
                card.appendChild(title);
                card.appendChild(sub);
                card.appendChild(acts);
                list.appendChild(card);
            });
            body.appendChild(list);
            return;
        }
    }

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            refreshPreviews(true);
            refreshCommhubStatus(true);
        }
    });
    setInterval(() => refreshPreviews(false), 3500);
    setInterval(() => refreshCommhubStatus(false), 4500);
</script>
</body>
</html>
EOF

# 6b. Generowanie mobilnego interfejsu WWW (templates/mobile.html - v1.4.2)
echo "[6b/8] Budowanie mobilnego Stream Decka $INSTALL_DIR/templates/mobile.html (v${VERSION})..."
cat << 'EOF' > "$INSTALL_DIR/templates/mobile.html"
<!DOCTYPE html>
<html lang="pl">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover">
    <meta name="apple-mobile-web-app-capable" content="yes">
    <meta name="mobile-web-app-capable" content="yes">
    <meta name="theme-color" content="#0d1018">
    <title>Stream Deck Mobile v{{ version }}</title>
    <style>
        :root { --bg: #0d1018; --card: #1b2030; --fg: #89b4fa; --acc2: #38bdf8; --alert: #ff4d5a; --text: #f1f5f9; }
        * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; user-select: none; }
        html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: var(--bg); color: var(--text); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Roboto, sans-serif; overflow: hidden; }
        .screen { position: fixed; inset: 0; display: none; flex-direction: column; padding: max(10px, env(safe-area-inset-top)) max(10px, env(safe-area-inset-right)) max(10px, env(safe-area-inset-bottom)) max(10px, env(safe-area-inset-left)); }
        .screen.active { display: flex; }

        /* Welcome / Login */
        .welcome { justify-content: center; align-items: center; overflow-y: auto; }
        .welcome-box { width: 100%; max-width: 480px; background: rgba(27, 32, 48, 0.96); border: 1px solid rgba(255,255,255,0.12); border-radius: 20px; padding: 22px; box-shadow: 0 14px 40px rgba(0,0,0,0.55); }
        .welcome-title { font-size: 1.45rem; font-weight: 800; text-align: center; margin-bottom: 4px; color: var(--fg); }
        .welcome-sub { font-size: 0.85rem; text-align: center; color: #94a3b8; margin-bottom: 18px; }
        .field-lbl { display: block; font-size: 0.82rem; font-weight: 700; color: #cbd5e1; margin-bottom: 6px; }
        .pw-input { width: 100%; padding: 13px 14px; border-radius: 12px; border: 1px solid rgba(255,255,255,0.18); background: #0f1320; color: #fff; font-size: 1.1rem; text-align: center; letter-spacing: 2px; margin-bottom: 14px; }
        .err-msg { background: rgba(239,68,68,0.18); border: 1px solid #ef4444; color: #fecaca; border-radius: 10px; padding: 8px 12px; font-size: 0.84rem; margin-bottom: 12px; text-align: center; display: none; }
        .prof-grid { display: grid; grid-template-columns: 1fr; gap: 9px; margin-bottom: 16px; }
        .prof-card { display: flex; align-items: center; gap: 12px; background: #121726; border: 2px solid rgba(255,255,255,0.1); border-radius: 14px; padding: 12px 14px; cursor: pointer; text-align: left; color: #f1f5f9; }
        .prof-card.selected { border-color: var(--fg); background: rgba(137,180,250,0.14); }
        .prof-ico { font-size: 1.65rem; }
        .prof-name { font-weight: 800; font-size: 0.98rem; }
        .prof-meta { font-size: 0.78rem; color: #94a3b8; }
        .btn-primary { width: 100%; padding: 14px; border: none; border-radius: 14px; background: var(--fg); color: #0b0e16; font-size: 1rem; font-weight: 900; cursor: pointer; }

        /* Deck View */
        .topbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-shrink: 0; margin-bottom: 8px; }
        .tb-group { display: flex; align-items: center; gap: 6px; min-width: 0; }
        .tb-btn { background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.14); color: #fff; border-radius: 10px; height: 36px; min-width: 36px; padding: 0 10px; font-weight: 800; font-size: 0.85rem; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
        .tb-btn:active { transform: scale(0.95); }
        .tb-badge { font-size: 0.8rem; font-weight: 800; color: #cbd5e1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 140px; }

        /* Incoming Call Banner */
        .call-banner { display: none; flex-shrink: 0; margin-bottom: 8px; background: #141826; border: 2px solid #22c55e; border-radius: 16px; padding: 10px 12px; gap: 10px; align-items: center; justify-content: space-between; box-shadow: 0 0 22px rgba(34,197,94,0.35); animation: callPulse 1.4s ease-in-out infinite; }
        .call-banner.active { display: flex; }
        @keyframes callPulse { 0%, 100% { border-color: #22c55e; } 50% { border-color: #86efac; } }
        .call-info { min-width: 0; flex: 1; }
        .call-who { font-weight: 900; font-size: 1rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .call-sub { font-size: 0.78rem; color: #86efac; }
        .call-btns { display: flex; gap: 8px; flex-shrink: 0; }
        .btn-call { border: none; border-radius: 12px; padding: 10px 14px; font-weight: 900; font-size: 0.9rem; color: #fff; cursor: pointer; }
        .btn-call.acc { background: #16a34a; }
        .btn-call.rej { background: #dc2626; }

        /* Bottom Stream Deck Neo bar (Left Arrow/Accept + Infobar + Right Arrow/Reject) */
        .bottom-neo-bar { flex-shrink: 0; display: flex; align-items: center; justify-content: center; gap: 10px; margin-top: 10px; }
        .mob-tp { flex-shrink: 0; width: 62px; height: 62px; border-radius: 16px; background: rgba(255,255,255,0.06); border: 2px solid var(--fg); color: var(--fg); font-weight: 900; font-size: 1.2rem; cursor: pointer; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; transition: transform 0.08s ease, background 0.15s ease, border-color 0.15s ease; }
        .mob-tp:active { transform: scale(0.92); }
        .mob-tp .tp-lbl { font-size: 0.58rem; letter-spacing: 0.3px; font-weight: 800; text-transform: uppercase; line-height: 1; }
        .mob-tp.call-accept { background: #16a34a; border-color: #4ade80; color: #ffffff; box-shadow: 0 0 18px rgba(34, 197, 94, 0.72); animation: callGlowGreen 1.2s ease-in-out infinite; }
        .mob-tp.call-reject { background: #dc2626; border-color: #f87171; color: #ffffff; box-shadow: 0 0 18px rgba(239, 68, 68, 0.72); animation: callGlowRed 1.2s ease-in-out infinite; }
        @keyframes callGlowGreen { 0%, 100% { box-shadow: 0 0 12px rgba(34, 197, 94, 0.55); } 50% { box-shadow: 0 0 26px rgba(74, 222, 128, 0.95); } }
        @keyframes callGlowRed { 0%, 100% { box-shadow: 0 0 12px rgba(239, 68, 68, 0.55); } 50% { box-shadow: 0 0 26px rgba(248, 113, 113, 0.95); } }
        .infobar-wrap { flex: 1; min-width: 0; max-width: 496px; display: flex; justify-content: center; align-items: center; }
        .infobar-wrap img { width: 100%; max-width: 496px; height: 62px; object-fit: contain; border-radius: 12px; border: 1px solid rgba(255,255,255,0.14); background: #000; display: block; }
        .infobar-fallback { width: 100%; height: 62px; border-radius: 12px; border: 1px solid rgba(255,255,255,0.12); background: rgba(17,20,32,0.85); color: #cbd5e1; display: none; align-items: center; justify-content: center; font-weight: 800; font-size: 0.9rem; padding: 0 10px; text-align: center; }

        .deck-grid { flex: 1; min-height: 0; display: grid; gap: 10px; align-content: stretch; }
        .deck-key { position: relative; background: #111420; border: 2px solid rgba(255,255,255,0.1); border-radius: 16px; overflow: hidden; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: transform 0.08s ease, border-color 0.1s ease; }
        .deck-key:active, .deck-key.pressed { transform: scale(0.93); border-color: var(--fg); }
        .deck-key img { width: 100%; height: 100%; object-fit: contain; pointer-events: none; display: block; }
        .deck-key.empty { opacity: 0.35; }
    </style>
</head>
<body>
    <!-- Ekran powitalny (hasło jednorazowe + wybór profilu) -->
    <div class="screen welcome active" id="screen_welcome">
        <div class="welcome-box">
            <div class="welcome-title">Stream Deck Mobile</div>
            <div class="welcome-sub" id="welcome_host">Łączenie z komputerem…</div>
            <div class="err-msg" id="auth_err"></div>
            <div id="pw_wrap" style="display:none;">
                <label class="field-lbl" for="pw_input">Hasło jednorazowe (zapisywane w tej przeglądarce)</label>
                <input class="pw-input" id="pw_input" type="password" autocomplete="current-password" placeholder="Wpisz PIN / hasło">
            </div>
            <label class="field-lbl">Wybierz profil ekranu:</label>
            <div class="prof-grid" id="prof_list"></div>
            <button type="button" class="btn-primary" id="btn_connect">Połącz i otwórz</button>
        </div>
    </div>

    <!-- Wirtualny Stream Deck -->
    <div class="screen" id="screen_deck">
        <div class="topbar">
            <div class="tb-group">
                <button type="button" class="tb-btn" onclick="openProfilePicker()" title="Zmień profil">☰</button>
                <span class="tb-badge" id="tb_title">Stream Deck</span>
            </div>
            <div class="tb-group">
                <span class="tb-badge" id="tb_page">1/1</span>
                <button type="button" class="tb-btn" onclick="toggleFullscreen()" title="Pełny ekran">⛶</button>
            </div>
        </div>

        <div class="deck-grid" id="deck_grid"></div>

        <!-- Dolny pasek jak w fizycznym Stream Deck Neo: ◀/Odbierz + Infobar + ▶/Odrzuć -->
        <div class="bottom-neo-bar">
            <button type="button" class="mob-tp" id="mob_tp_left" onclick="onMobileTouchPoint(8)" title="Poprzednia strona">
                <span class="tp-ico" id="mob_tp_left_ico">◀</span>
                <span class="tp-lbl" id="mob_tp_left_lbl">WSTECZ</span>
            </button>
            <div class="infobar-wrap" id="infobar_wrap">
                <img id="mob_infobar_img" alt="Infobar">
                <div class="infobar-fallback" id="infobar_fallback">1/1</div>
            </div>
            <button type="button" class="mob-tp" id="mob_tp_right" onclick="onMobileTouchPoint(9)" title="Następna strona">
                <span class="tp-ico" id="mob_tp_right_ico">▶</span>
                <span class="tp-lbl" id="mob_tp_right_lbl">DALEJ</span>
            </button>
        </div>
    </div>

<script>
    let isAuthed = false;
    let profiles = [];
    let selectedPid = localStorage.getItem('sd_mobile_profile') || '';
    let activePid = '';
    let curPage = 0;
    let totalPages = 1;
    let curFolder = '';
    let pollTimer = null;
    let lastKeySigs = {};
    let lastInfobarSig = '';
    let lastGridShape = '';
    let touchStartX = null;
    let activeIncomingCall = null;

    function updateMobileTouchPoints(callObj) {
        activeIncomingCall = callObj || null;
        const left = document.getElementById('mob_tp_left');
        const right = document.getElementById('mob_tp_right');
        const lIco = document.getElementById('mob_tp_left_ico');
        const lLbl = document.getElementById('mob_tp_left_lbl');
        const rIco = document.getElementById('mob_tp_right_ico');
        const rLbl = document.getElementById('mob_tp_right_lbl');
        if (!left || !right) return;
        if (activeIncomingCall) {
            left.className = 'mob-tp call-accept';
            left.title = `Odbierz połączenie (${activeIncomingCall.callerName || ''})`;
            if (lIco) lIco.innerText = '📞';
            if (lLbl) lLbl.innerText = 'ODBIERZ';
            right.className = 'mob-tp call-reject';
            right.title = `Odrzuć połączenie (${activeIncomingCall.callerName || ''})`;
            if (rIco) rIco.innerText = '✖';
            if (rLbl) rLbl.innerText = 'ODRZUĆ';
        } else {
            left.className = 'mob-tp';
            left.title = 'Poprzednia strona';
            if (lIco) lIco.innerText = '◀';
            if (lLbl) lLbl.innerText = 'WSTECZ';
            right.className = 'mob-tp';
            right.title = 'Następna strona';
            if (rIco) rIco.innerText = '▶';
            if (rLbl) rLbl.innerText = 'DALEJ';
        }
    }

    function onMobileTouchPoint(key) {
        if (activeIncomingCall) {
            sendCallAction(key === 8 ? 'accept' : 'reject');
            return;
        }
        stepPage(key === 8 ? -1 : 1);
    }

    function showErr(msg) {
        const el = document.getElementById('auth_err');
        el.innerText = msg || '';
        el.style.display = msg ? 'block' : 'none';
    }

    function renderWelcomeProfiles() {
        const box = document.getElementById('prof_list');
        box.innerHTML = '';
        if (!selectedPid || !profiles.some(p => p.id === selectedPid)) {
            selectedPid = profiles.length ? profiles[0].id : '';
        }
        profiles.forEach(p => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'prof-card' + (p.id === selectedPid ? ' selected' : '');
            btn.onclick = () => { selectedPid = p.id; renderWelcomeProfiles(); };
            const ico = document.createElement('div');
            ico.className = 'prof-ico';
            ico.innerText = p.device_type === 'tablet' ? '📱' : '📲';
            const metaWrap = document.createElement('div');
            const name = document.createElement('div');
            name.className = 'prof-name';
            name.innerText = p.name;
            const meta = document.createElement('div');
            meta.className = 'prof-meta';
            meta.innerText = `${p.device_type === 'tablet' ? 'Tablet' : 'Telefon'} • Układ ${p.cols}×${p.rows} (${p.cols * p.rows} przycisków)`;
            metaWrap.appendChild(name);
            metaWrap.appendChild(meta);
            btn.appendChild(ico);
            btn.appendChild(metaWrap);
            box.appendChild(btn);
        });
    }

    function loadStatus() {
        fetch('/api/mobile/status').then(r => r.json()).then(d => {
            isAuthed = Boolean(d.authenticated);
            profiles = d.profiles || [];
            document.getElementById('welcome_host').innerText = `${d.hostName || 'PC'} • Stream Deck v${d.version || ''}`;
            document.getElementById('pw_wrap').style.display = isAuthed ? 'none' : 'block';
            renderWelcomeProfiles();
        }).catch(() => {
            showErr('Brak połączenia z serwerem komputera.');
        });
    }

    document.getElementById('btn_connect').addEventListener('click', () => {
        showErr('');
        if (!selectedPid) {
            showErr('Wybierz profil.');
            return;
        }
        if (isAuthed) {
            startDeck(selectedPid);
            return;
        }
        const pw = document.getElementById('pw_input').value.trim();
        if (!pw) {
            showErr('Wpisz hasło z konfiguratora PC.');
            return;
        }
        fetch('/api/mobile/auth', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: pw })
        }).then(async r => {
            const d = await r.json().catch(() => ({}));
            if (!r.ok || !d.ok) {
                showErr(d.error || 'Nieprawidłowe hasło.');
                return;
            }
            isAuthed = true;
            document.getElementById('pw_wrap').style.display = 'none';
            startDeck(selectedPid);
        }).catch(() => showErr('Błąd autoryzacji.'));
    });

    function openProfilePicker() {
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        document.getElementById('screen_deck').classList.remove('active');
        document.getElementById('screen_welcome').classList.add('active');
        loadStatus();
    }

    function startDeck(pid) {
        activePid = pid;
        localStorage.setItem('sd_mobile_profile', pid);
        curPage = 0;
        curFolder = '';
        lastKeySigs = {};
        lastInfobarSig = '';
        lastGridShape = '';
        document.getElementById('screen_welcome').classList.remove('active');
        document.getElementById('screen_deck').classList.add('active');
        pollState();
        if (pollTimer) clearInterval(pollTimer);
        pollTimer = setInterval(() => {
            if (!document.hidden) pollState();
        }, 1200);
    }

    function applyThemeColors(tc) {
        if (!tc) return;
        document.documentElement.style.setProperty('--bg', tc.bg || '#0d1018');
        document.documentElement.style.setProperty('--card', tc.card || '#1b2030');
        document.documentElement.style.setProperty('--fg', tc.fg || '#89b4fa');
        document.documentElement.style.setProperty('--acc2', tc.accent2 || tc.fg || '#38bdf8');
    }

    function pollState() {
        if (!activePid) return;
        const url = `/api/mobile/state?profile=${encodeURIComponent(activePid)}&page=${curPage}&folder=${encodeURIComponent(curFolder)}`;
        fetch(url).then(r => {
            if (r.status === 401) {
                isAuthed = false;
                openProfilePicker();
                showErr('Sesja wygasła — wpisz hasło ponownie.');
                return null;
            }
            return r.json();
        }).then(d => {
            if (!d || !d.ok) return;
            applyThemeColors(d.theme_colors);
            curPage = d.current_page || 0;
            totalPages = d.total_pages || 1;
            curFolder = d.folder || '';
            document.getElementById('tb_title').innerText = d.folder_name ? `📁 ${d.folder_name}` : (d.profile ? d.profile.name : 'Stream Deck');
            document.getElementById('tb_page').innerText = `${curPage + 1}/${totalPages}`;

            // Incoming call state mirrors physical Stream Deck Neo side touch points (8=green accept, 9=red reject)
            updateMobileTouchPoints(d.incoming_call || null);

            // Bottom Infobar (always show PNG during incoming call even if profile has show_infobar=false or mode=off)
            const ibImg = document.getElementById('mob_infobar_img');
            const ibFallback = document.getElementById('infobar_fallback');
            const showIbImg = Boolean(d.incoming_call) || (Boolean(d.show_infobar) && d.effective_infobar_mode !== 'off');
            if (showIbImg) {
                ibImg.style.display = 'block';
                ibFallback.style.display = 'none';
                if (d.infobar_sig !== lastInfobarSig) {
                    lastInfobarSig = d.infobar_sig;
                    ibImg.src = `/api/mobile/infobar_preview?profile=${encodeURIComponent(activePid)}&page=${curPage}&folder=${encodeURIComponent(curFolder)}&s=${d.infobar_sig}`;
                }
            } else {
                ibImg.style.display = 'none';
                ibFallback.style.display = 'flex';
                ibFallback.innerText = `${d.folder_name ? '📁 ' + d.folder_name + ' • ' : ''}Strona ${curPage + 1}/${totalPages}`;
            }

            // Grid
            const grid = document.getElementById('deck_grid');
            const shape = `${activePid}|${curFolder}|${curPage}|${d.cols}x${d.rows}`;
            if (shape !== lastGridShape) {
                lastGridShape = shape;
                lastKeySigs = {};
                grid.style.gridTemplateColumns = `repeat(${d.cols}, minmax(0, 1fr))`;
                grid.style.gridTemplateRows = `repeat(${d.rows}, minmax(0, 1fr))`;
                grid.innerHTML = '';
                (d.keys || []).forEach(item => {
                    const tile = document.createElement('div');
                    tile.className = 'deck-key' + (item.empty ? ' empty' : '');
                    tile.id = `mkey_${item.key}`;
                    tile.onclick = () => triggerMobileKey(item.key, tile);
                    const img = document.createElement('img');
                    img.id = `mimg_${item.key}`;
                    tile.appendChild(img);
                    grid.appendChild(tile);
                });
            }
            (d.keys || []).forEach(item => {
                const tile = document.getElementById(`mkey_${item.key}`);
                if (tile) tile.classList.toggle('empty', Boolean(item.empty));
                if (lastKeySigs[item.key] !== item.sig) {
                    lastKeySigs[item.key] = item.sig;
                    const img = document.getElementById(`mimg_${item.key}`);
                    if (img) {
                        img.src = `/api/mobile/key_img/${encodeURIComponent(activePid)}/${curPage}/${item.key}?folder=${encodeURIComponent(curFolder)}&s=${item.sig}`;
                    }
                }
            });
        }).catch(() => {});
    }

    function triggerMobileKey(k, tileEl) {
        if (navigator.vibrate) try { navigator.vibrate(20); } catch {}
        if (tileEl) {
            tileEl.classList.add('pressed');
            setTimeout(() => tileEl.classList.remove('pressed'), 120);
        }
        fetch('/api/mobile/trigger', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ profile_id: activePid, page: curPage, key: k, folder: curFolder })
        }).then(r => r.json()).then(d => {
            if (d && d.next_folder !== undefined) {
                curFolder = d.next_folder || '';
                curPage = d.next_page || 0;
                lastGridShape = '';
                lastInfobarSig = '';
            }
            setTimeout(pollState, 120);
        }).catch(() => {});
    }

    function sendCallAction(action) {
        if (navigator.vibrate) try { navigator.vibrate(35); } catch {}
        fetch('/api/mobile/call_action', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action })
        }).then(() => {
            updateMobileTouchPoints(null);
            lastInfobarSig = '';
            setTimeout(pollState, 200);
        }).catch(() => {});
    }

    function stepPage(delta) {
        if (totalPages <= 1) return;
        curPage = (curPage + delta + totalPages) % totalPages;
        lastGridShape = '';
        lastInfobarSig = '';
        pollState();
    }

    function toggleFullscreen() {
        if (!document.fullscreenElement) {
            if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
        } else {
            if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
        }
    }

    const deckScreen = document.getElementById('screen_deck');
    deckScreen.addEventListener('touchstart', (e) => {
        if (e.touches && e.touches.length === 1) touchStartX = e.touches[0].clientX;
    }, { passive: true });
    deckScreen.addEventListener('touchend', (e) => {
        if (touchStartX === null || !e.changedTouches || !e.changedTouches.length) return;
        const dx = e.changedTouches[0].clientX - touchStartX;
        touchStartX = null;
        if (Math.abs(dx) > 70) stepPage(dx < 0 ? 1 : -1);
    }, { passive: true });

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && activePid) pollState();
    });
    loadStatus();
</script>
</body>
</html>
EOF

# 7. Środowisko Python (venv) — SteamOS / Fedora / Debian / Arch
echo "[7/8] Aktualizacja bibliotek Python (Flask, Pillow, psutil, qrcode, obsws-python, opcjonalnie streamdeck/nvidia-ml-py)..."
cd "$INSTALL_DIR"
if [ -f "$INSTALL_DIR/assets/Roboto-Regular.ttf" ] && [ "$(wc -c < "$INSTALL_DIR/assets/Roboto-Regular.ttf")" -lt 1024 ]; then
    rm -f "$INSTALL_DIR/assets/Roboto-Regular.ttf"
fi

python3 -m venv venv
source venv/bin/activate
if ! command -v pip >/dev/null 2>&1; then
    echo "      -> Brak pip w venv — instaluję przez get-pip.py..."
    curl -fsSL https://bootstrap.pypa.io/get-pip.py | python3
fi
pip install --upgrade pip
pip install --upgrade Flask Pillow psutil qrcode obsws-python
pip install --upgrade streamdeck || echo "      -> Uwaga: nie udało się zainstalować python-streamdeck (tryb mobilny WWW/QR nadal działa w 100%)."
pip install --upgrade nvidia-ml-py || true

# 8. Konfiguracja usługi systemd --user i autostartu GNOME
echo "[8/8] Konfiguracja autostartu i restart usługi v${VERSION}..."
rm -f "$HOME/.config/autostart/streamdeck-neo.desktop"
rm -f "$INSTALL_DIR/restart.sh"
pkill -9 -f "$INSTALL_DIR/app.py" 2>/dev/null || true

if command -v ydotoold &> /dev/null; then
    cat <<EOF > "$HOME/.config/systemd/user/ydotoold-streamdeck.service"
[Unit]
Description=ydotoold daemon for Stream Deck Neo
StartLimitIntervalSec=0

[Service]
ExecStart=$(command -v ydotoold)
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF
fi

cat <<EOF > "$HOME/.config/systemd/user/streamdeck-neo.service"
[Unit]
Description=Stream Deck Neo Controller v${VERSION}
After=pipewire.service pipewire-pulse.service
StartLimitIntervalSec=0

[Service]
Type=simple
WorkingDirectory=$INSTALL_DIR
ExecStart=$INSTALL_DIR/venv/bin/python -u $INSTALL_DIR/app.py
Restart=always
RestartSec=3

[Install]
WantedBy=default.target graphical-session.target
EOF

cat <<EOF > "$HOME/.config/autostart/streamdeck-neo-launcher.desktop"
[Desktop Entry]
Type=Application
Name=Stream Deck Neo Launcher v${VERSION}
Comment=Przekazuje zmienne sesji GNOME i uruchamia usługę Stream Deck Neo
Exec=/bin/bash -c "sleep 2; systemctl --user import-environment DISPLAY WAYLAND_DISPLAY XDG_CURRENT_DESKTOP DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR PULSE_SERVER; systemctl --user restart streamdeck-neo.service"
Terminal=false
Hidden=false
X-GNOME-Autostart-enabled=true
EOF

cat <<EOF > "$HOME/.local/share/applications/streamdeck-ui.desktop"
[Desktop Entry]
Version=${VERSION}
Name=Konfigurator Stream Deck (v${VERSION})
Comment=Zarządzaj układem przycisków na Stream Deck Neo
Exec=xdg-open http://127.0.0.1:5000
Icon=preferences-desktop-keyboard
Terminal=false
Type=Application
Categories=Settings;HardwareSettings;
EOF

update-desktop-database "$HOME/.local/share/applications" &> /dev/null || true

systemctl --user import-environment DISPLAY WAYLAND_DISPLAY XDG_CURRENT_DESKTOP DBUS_SESSION_BUS_ADDRESS 2>/dev/null || true
systemctl --user daemon-reload
if [ -f "$HOME/.config/systemd/user/ydotoold-streamdeck.service" ]; then
    systemctl --user enable --now ydotoold-streamdeck.service 2>/dev/null || true
fi
systemctl --user enable --now streamdeck-neo.service
systemctl --user restart streamdeck-neo.service

echo "=============================================================="
echo "✅ INSTALACJA v${VERSION} ZAKOŃCZONA SUKCESEM!"
echo "=============================================================="
systemctl --user --no-pager status streamdeck-neo.service | head -n 12 || true
echo ""
echo "• Konfigurator WWW:   http://127.0.0.1:5000"
echo "• Podgląd logów:      journalctl --user -u streamdeck-neo -f"