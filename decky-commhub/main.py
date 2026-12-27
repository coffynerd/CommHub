import asyncio
import base64
import concurrent.futures
import datetime
import io
import json
import logging
import os
import pwd
import re
import shlex
import ssl
import subprocess
import time
import urllib.error
import urllib.request

try:
    import decky
except ImportError:
    class _FallbackDecky:
        DECKY_PLUGIN_SETTINGS_DIR = os.path.expanduser("~/.config/decky-commhub")
        logger = logging.getLogger("decky-commhub")

        @staticmethod
        async def emit(event, *args):
            return None

    decky = _FallbackDecky()


PLUGIN_VERSION = "2.14.1"
DEFAULT_GITHUB_REPO = "coffynerd/CommHub"

DEFAULT_QUICK_REPLIES = [
    {"label": "👍 OK", "text": "OK 👍"},
    {"label": "🎮 Gram", "text": "Gram teraz, zaraz odpiszę 🎮"},
    {"label": "⏳ Chwileczkę", "text": "Chwileczkę, zaraz zerknę"},
    {"label": "📞 Później", "text": "Zadzwoń później 📞"},
]

DEFAULT_SETTINGS = {
    "host": "127.0.0.1",
    "port": 17321,
    "api_token": "",
    "update_repo": DEFAULT_GITHUB_REPO,
    "toasts_enabled": True,
    "call_toasts_enabled": True,
    "auto_unmute_mic": True,
    "show_home_voice_bar": True,
    "spellcheck_enabled": True,
    "spellcheck_custom_words": [],
    "audio_mix": 0,
    "quick_replies": list(DEFAULT_QUICK_REPLIES),
    "poll_interval": 3.0,
    "disabled_services": [],
    "hidden_chats": [],
}

_SC_WORD_RE = re.compile(r"[A-Za-zÀ-ÖØ-öø-ÿĄąĆćĘęŁłŃńÓóŚśŹźŻż]+")
_SC_MASK_RE = re.compile(
    r"https?://[^\s<>\"'`]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|@[A-Za-z0-9_.-]+|#[A-Za-z0-9_.-]+",
    re.IGNORECASE,
)
_SC_BUILTIN_PL_TYPOS = {
    "sprubuj": ["spróbuj"],
    "sprubuje": ["spróbuję", "spróbuje"],
    "sprubowac": ["spróbować"],
    "prubuj": ["próbuj"],
    "pruba": ["próba"],
    "morzliwosc": ["możliwość"],
    "morzliwość": ["możliwość"],
    "mozliwosc": ["możliwość"],
    "mozliwość": ["możliwość"],
    "klawiatóra": ["klawiatura", "klawiaturą"],
    "klawiatore": ["klawiaturę"],
    "klawiature": ["klawiaturę"],
    "ktury": ["który"],
    "ktory": ["który"],
    "ktura": ["która"],
    "ktora": ["która"],
    "kture": ["które"],
    "ktore": ["które"],
    "kturych": ["których"],
    "napewno": ["na pewno"],
    "wogole": ["w ogóle"],
    "wogóle": ["w ogóle"],
    "wogule": ["w ogóle"],
    "narazie": ["na razie"],
    "niewiem": ["nie wiem"],
    "niemoge": ["nie mogę"],
    "czesc": ["cześć"],
    "dzieki": ["dzięki"],
    "dziekuje": ["dziękuję"],
    "pozniej": ["później"],
    "puzniej": ["później"],
    "puzno": ["późno"],
    "wlasnie": ["właśnie"],
    "bede": ["będę"],
    "bedziesz": ["będziesz"],
    "bedzie": ["będzie"],
    "bedziemy": ["będziemy"],
    "juz": ["już"],
    "cos": ["coś"],
    "kiedys": ["kiedyś"],
    "ktos": ["ktoś"],
    "gdzies": ["gdzieś"],
    "zrobic": ["zrobić"],
    "mozna": ["można"],
    "chwilke": ["chwilkę"],
    "chwileczke": ["chwileczkę"],
    "glosowy": ["głosowy"],
    "glosniej": ["głośniej"],
    "głosniej": ["głośniej"],
    "wiadomosc": ["wiadomość"],
    "wiadoomość": ["wiadomość"],
    "polaczenie": ["połączenie"],
    "dolaczyc": ["dołączyć"],
    "dolanczyc": ["dołączyć"],
    "dołanczać": ["dołączać"],
    "sluchawki": ["słuchawki"],
    "dzwiek": ["dźwięk"],
    "dziala": ["działa"],
    "swietnie": ["świetnie"],
    "duzo": ["dużo"],
    "malo": ["mało"],
    "wchodze": ["wchodzę"],
    "wychodze": ["wychodzę"],
    "sprawdzic": ["sprawdzić"],
    "wyslac": ["wysłać"],
    "wlaczyc": ["włączyć"],
    "wylaczyc": ["wyłączyć"],
    "prosze": ["proszę"],
    "poprosze": ["poproszę"],
    "ogulnie": ["ogólnie"],
    "surzycie": ["zużycie"],
    "zalerzności": ["zależności"],
    "pośrud": ["pośród"],
    "mugł": ["mógł"],
    "chaslo": ["hasło"],
    "chasło": ["hasło"],
    "kludka": ["kłódka"],
    "kłudki": ["kłódki"],
    "swierzo": ["świeżo"],
    "świerzo": ["świeżo"],
    "oprucz": ["oprócz"],
    "odpisze": ["odpiszę"],
    "napisze": ["napiszę"],
    "zadzwon": ["zadzwoń"],
    "odrzuc": ["odrzuć"],
    "wszysko": ["wszystko"],
    "jescze": ["jeszcze"],
    "rowniez": ["również"],
    "wiecej": ["więcej"],
    "zrudlo": ["źródło"],
    "źrudło": ["źródło"],
    "bardoz": ["bardzo"],
}


_SPOTIFY_BUS_PRIORITY = (
    "org.mpris.MediaPlayer2.spotify",
    "org.mpris.MediaPlayer2.spotifyd",
    "org.mpris.MediaPlayer2.ncspot",
    "org.mpris.MediaPlayer2.psst",
)


def format_duration_ms(ms):
    try:
        val = int(ms)
    except Exception:
        return "0:00"
    if val <= 0:
        return "0:00"
    total_sec = val // 1000
    return f"{total_sec // 60}:{total_sec % 60:02d}"


def parse_all_mpris_spotify_names(stdout):
    if not stdout or not isinstance(stdout, str):
        return []
    names = re.findall(r"'(org\.mpris\.MediaPlayer2\.[^']+)'", stdout)
    result = []
    seen = set()
    for pref in _SPOTIFY_BUS_PRIORITY:
        for n in names:
            if n not in seen and (n == pref or n.startswith(f"{pref}.")):
                seen.add(n)
                result.append(n)
    for n in names:
        if n not in seen and "spotify" in n.lower():
            seen.add(n)
            result.append(n)
    return result


def parse_mpris_list_names(stdout):
    all_names = parse_all_mpris_spotify_names(stdout)
    return all_names[0] if all_names else ""


def pick_best_mpris_candidate(candidates):
    if not candidates:
        return None
    for c in candidates:
        if (c.get("mpris") or {}).get("playing"):
            return c
    for c in candidates:
        if (c.get("mpris") or {}).get("track"):
            return c
    for c in candidates:
        if re.match(r"^org\.mpris\.MediaPlayer2\.spotify(\.|$)", str(c.get("bus") or "")):
            return c
    for c in candidates:
        if re.match(r"^org\.mpris\.MediaPlayer2\.spotifyd(\.|$)", str(c.get("bus") or "")):
            return c
    return candidates[0]


def parse_soloist_now_json(raw_text):
    try:
        data = json.loads(raw_text) if isinstance(raw_text, str) else raw_text
    except Exception:
        return None
    if not isinstance(data, dict):
        return None
    root = data.get("playback_state") if isinstance(data.get("playback_state"), dict) else data
    status_raw = str(root.get("status") or root.get("playback_status") or "").lower()
    playing = bool(root.get("is_playing")) if "is_playing" in root else status_raw == "playing"
    item = root.get("item") if isinstance(root.get("item"), dict) else {}
    dec = item.get("decorations") if isinstance(item.get("decorations"), dict) else {}
    ident = dec.get("identity") if isinstance(dec.get("identity"), dict) else {}
    playback = dec.get("playback") if isinstance(dec.get("playback"), dict) else {}
    track = str(ident.get("name") or item.get("name") or item.get("title") or root.get("track") or root.get("title") or "").strip()[:120]
    artists = []
    if isinstance(dec.get("creators"), list):
        artists = [str((c.get("name") if isinstance(c, dict) else c) or "").strip() for c in dec["creators"]]
    elif isinstance(item.get("artists"), list):
        artists = [str((a.get("name") if isinstance(a, dict) else a) or "").strip() for a in item["artists"]]
    elif isinstance(root.get("artist"), str):
        artists = [root["artist"].strip()]
    artist = ", ".join([a for a in artists if a])[:120]
    album = str((dec.get("album") or {}).get("name") if isinstance(dec.get("album"), dict) else (item.get("album") or {}).get("name") if isinstance(item.get("album"), dict) else root.get("album") or "").strip()[:120]
    len_ms = max(0, int(round(float(playback.get("duration_ms") or item.get("duration_ms") or root.get("duration_ms") or 0))))
    pos_obj = root.get("position") if isinstance(root.get("position"), dict) else {}
    pos_ms = max(0, int(round(float(pos_obj.get("position_ms") if "position_ms" in pos_obj else root.get("position_ms") or 0))))
    vol_raw = root.get("volume", {}).get("volume") if isinstance(root.get("volume"), dict) else root.get("volume")
    try:
        volume = max(0, min(100, int(round(float(vol_raw)))))
    except Exception:
        volume = 85
    aq = root.get("audio_quality")
    audio_quality = str(aq.get("tier") or "") if isinstance(aq, dict) else str(aq or "")
    return {
        "playing": playing,
        "track": track,
        "artist": artist,
        "album": album,
        "progress": format_duration_ms(pos_ms),
        "duration": format_duration_ms(len_ms),
        "volume": volume,
        "audioQuality": audio_quality[:32],
    }


def _unescape_gvariant(s):
    return str(s or "").replace("\\'", "'").replace('\\"', '"').replace("\\\\", "\\")


def _extract_gvariant_str(block, key):
    m = re.search(rf"'{re.escape(key)}':\s*<(?:string\s+)?'((?:\\'|[^'])*)'", block)
    if m:
        return _unescape_gvariant(m.group(1))
    m2 = re.search(rf"'{re.escape(key)}':\s*<(?:string\s+)?\"((?:\\\"|[^\"])*)\"", block)
    if m2:
        return _unescape_gvariant(m2.group(1))
    return ""


def parse_mpris_player_props(stdout):
    raw = str(stdout or "")
    st_m = re.search(r"'PlaybackStatus':\s*<'([^']+)'", raw)
    status = st_m.group(1) if st_m else "Stopped"
    track = _extract_gvariant_str(raw, "xesam:title")[:120]
    album = _extract_gvariant_str(raw, "xesam:album")[:120]
    artists = []
    arr_m = re.search(r"'xesam:artist':\s*<\[([^\]]*)\]>", raw)
    if arr_m:
        for s1, s2 in re.findall(r"'((?:\\'|[^'])*)'|\"((?:\\\"|[^\"])*)\"", arr_m.group(1)):
            clean = _unescape_gvariant(s1 or s2).strip()
            if clean:
                artists.append(clean)
    len_m = re.search(r"'mpris:length':\s*<(?:int64|uint64)?\s*(-?\d+)>", raw)
    length_ms = max(0, int(len_m.group(1)) // 1000) if len_m else 0
    pos_m = re.search(r"'Position':\s*<(?:int64|uint64)?\s*(-?\d+)>", raw)
    pos_ms = max(0, int(pos_m.group(1)) // 1000) if pos_m else 0
    vol_m = re.search(r"'Volume':\s*<(?:double\s+)?([0-9.]+)>", raw)
    volume = max(0, min(100, int(round(float(vol_m.group(1)) * 100)))) if vol_m else 100
    return {
        "playing": status == "Playing",
        "track": track,
        "artist": ", ".join(artists)[:120],
        "album": album,
        "progress": format_duration_ms(pos_ms),
        "duration": format_duration_ms(length_ms),
        "volume": volume,
    }


def _sc_mask_text(text):
    return _SC_MASK_RE.sub(lambda m: " " * len(m.group(0)), str(text or ""))


def _sc_preserve_case(original, suggestion):
    if original and suggestion and original[0].isupper():
        return suggestion[0].upper() + suggestion[1:]
    return suggestion


def parse_hunspell_output(stdout, original_line=""):
    if not stdout or not isinstance(stdout, str):
        return []
    line = str(original_line or "")
    issues = []
    cursor = 0
    for raw_row in stdout.splitlines():
        if len(issues) >= 8:
            break
        row = raw_row.strip()
        if not row or row.startswith("@") or row == "*" or row.startswith(("+", "-")):
            continue
        word = ""
        raw_offset = -1
        suggestions = []
        if row.startswith("& "):
            m = re.match(r"^&\s+(\S+)\s+\d+\s+(\d+):\s*(.*)$", row)
            if not m:
                continue
            word = m.group(1)
            raw_offset = int(m.group(2))
            if m.group(3):
                suggestions = [s.strip() for s in m.group(3).split(",") if s.strip()][:5]
        elif row.startswith("# "):
            m = re.match(r"^#\s+(\S+)\s+(\d+)$", row)
            if not m:
                continue
            word = m.group(1)
            raw_offset = int(m.group(2))
        else:
            continue

        offset = -1
        if line:
            for cand in (max(0, raw_offset - 1), max(0, raw_offset)):
                if line[cand:cand + len(word)] == word:
                    offset = cand
                    break
            if offset == -1:
                idx = line.find(word, cursor)
                offset = idx if idx != -1 else line.find(word)
        else:
            offset = max(0, raw_offset - 1)

        if offset >= 0:
            cursor = offset + len(word)
        issues.append({
            "word": word,
            "offset": max(0, offset),
            "length": len(word),
            "suggestions": suggestions,
        })
    return issues


def _find_local_pl_hunspell():
    try:
        r = subprocess.run(["which", "hunspell"], capture_output=True, text=True, timeout=1.0)
        if r.returncode != 0:
            return None
    except Exception:
        return None
    dirs = [
        os.path.expanduser("~/.config/commhub/dictionaries"),
        "/usr/share/hunspell",
        "/usr/share/myspell",
    ]
    pl_base = ""
    en_base = ""
    for d in dirs:
        if not pl_base:
            for name in ("pl_PL", "pl"):
                if os.path.isfile(os.path.join(d, f"{name}.dic")) and os.path.isfile(os.path.join(d, f"{name}.aff")):
                    pl_base = os.path.join(d, name)
                    break
        if not en_base:
            for name in ("en_US", "en_GB"):
                if os.path.isfile(os.path.join(d, f"{name}.dic")) and os.path.isfile(os.path.join(d, f"{name}.aff")):
                    en_base = os.path.join(d, name)
                    break
    if not pl_base:
        return None
    return ",".join([p for p in (pl_base, en_base) if p])


def spellcheck_text_local(text, custom_words=None, force_builtin=False):
    raw = str(text or "")[:1500]
    if len(raw.strip()) < 2:
        return {"ok": True, "engine": "none", "issues": []}
    custom_set = {str(w or "").strip().lower() for w in (custom_words or []) if str(w or "").strip()}
    dict_arg = None if force_builtin else _find_local_pl_hunspell()
    if dict_arg:
        try:
            masked = _sc_mask_text(raw)
            issues = []
            base_offset = 0
            for line in masked.splitlines():
                if len(issues) >= 8:
                    break
                if len(line.strip()) >= 2:
                    r = subprocess.run(
                        ["hunspell", "-i", "UTF-8", "-d", dict_arg, "-a"],
                        input=f"^{line}\n",
                        capture_output=True,
                        text=True,
                        timeout=1.8,
                    )
                    if r.returncode == 0 and r.stdout:
                        for item in parse_hunspell_output(r.stdout, line):
                            w = item["word"]
                            if len(w) < 3 or (len(w) <= 5 and w.isupper()):
                                continue
                            if w.lower() in custom_set:
                                continue
                            issues.append({
                                "word": w,
                                "offset": base_offset + item["offset"],
                                "length": item["length"],
                                "suggestions": item["suggestions"],
                            })
                            if len(issues) >= 8:
                                break
                base_offset += len(line) + 1
            return {"ok": True, "engine": "hunspell", "issues": issues}
        except Exception:
            pass

    masked = _sc_mask_text(raw)
    issues = []
    for m in _SC_WORD_RE.finditer(masked):
        if len(issues) >= 8:
            break
        w = m.group(0)
        if len(w) < 3 or (len(w) <= 5 and w.isupper()):
            continue
        low = w.lower()
        if low in custom_set:
            continue
        suggs = _SC_BUILTIN_PL_TYPOS.get(low)
        if suggs:
            issues.append({
                "word": w,
                "offset": m.start(),
                "length": len(w),
                "suggestions": [_sc_preserve_case(w, s) for s in suggs[:5]],
            })
    return {"ok": True, "engine": "builtin", "issues": issues}

ALLOWED_LOCAL_ACTIONS = ("start", "stop", "restart")
COMMHUB_ARCHIVE_MARKER = "# __COMMHUB_ARCHIVE_BELOW__"
DECKY_ARCHIVE_MARKER = "# __DECKY_COMMHUB_ARCHIVE_BELOW__"

_IGNORED_AUDIO_BINARIES = frozenset({
    "steam",
    "steamwebhelper",
    "gamescope",
    "speech-dispatcher",
    "sd_dummy",
    "canberra-gtk-play",
    "gsd-sound",
})
_IGNORED_AUDIO_APP_RE = re.compile(r"speech-dispatcher|libcanberra|bell-window-system", re.IGNORECASE)
_DISCORD_AUDIO_RE = re.compile(
    r"commhub|discord|vesktop|webcord|armcord|vencord|teamspeak|mumble|webrtc\s*voiceengine",
    re.IGNORECASE,
)


def clamp_audio_mix(val):
    try:
        n = int(round(float(val)))
    except Exception:
        return 0
    return max(-100, min(100, n))


def compute_mix_volumes(mix):
    m = clamp_audio_mix(mix)
    if m == 0:
        return {"mix": 0, "gameVol": 100, "discordVol": 100}
    if m > 0:
        return {"mix": m, "gameVol": max(0, 100 - m), "discordVol": 100}
    return {"mix": m, "gameVol": 100, "discordVol": max(0, 100 + m)}


def parse_pactl_sink_inputs(stdout):
    if not stdout or not isinstance(stdout, str):
        return []
    out = []
    chunks = re.split(r"^Sink Input #", stdout, flags=re.MULTILINE)
    for block in chunks[1:]:
        id_m = re.match(r"^(\d+)", block)
        if not id_m:
            continue
        sid = id_m.group(1)
        muted_m = re.search(r"^\s*Mute:\s*(\w+)", block, flags=re.MULTILINE)
        muted = bool(muted_m and muted_m.group(1).lower() == "yes")
        vol_pct = 100
        vol_m = re.search(r"^\s*Volume:\s*(.+)$", block, flags=re.MULTILINE)
        if vol_m:
            pcts = [int(x) for x in re.findall(r"(\d+)%", vol_m.group(1))]
            if pcts:
                vol_pct = int(round(sum(pcts) / len(pcts)))

        def _prop(name):
            pm = re.search(
                rf'^\s*{re.escape(name)}\s*=\s*"([^"]*)"',
                block,
                flags=re.MULTILINE,
            )
            return pm.group(1).strip() if pm else ""

        pid_raw = _prop("application.process.id")
        pid = int(pid_raw) if pid_raw.isdigit() else 0
        out.append({
            "id": sid,
            "muted": muted,
            "volumePct": vol_pct,
            "appName": _prop("application.name"),
            "binary": _prop("application.process.binary"),
            "nodeName": _prop("node.name"),
            "mediaName": _prop("media.name"),
            "mediaRole": _prop("media.role"),
            "pid": pid,
        })
    return out


def _default_read_cmdline(pid):
    if not pid or pid <= 0:
        return ""
    try:
        with open(f"/proc/{int(pid)}/cmdline", "r", encoding="utf-8", errors="ignore") as f:
            return f.read().replace("\x00", " ").strip()
    except Exception:
        return ""


def classify_sink_input(entry, cmdline_lookup=None):
    if not isinstance(entry, dict):
        return "ignore"
    role = str(entry.get("mediaRole") or "").strip().lower()
    if role in ("event", "notification"):
        return "ignore"
    binary = str(entry.get("binary") or "").strip().lower()
    app_name = str(entry.get("appName") or "").strip()
    if binary in _IGNORED_AUDIO_BINARIES or _IGNORED_AUDIO_APP_RE.search(app_name):
        return "ignore"
    combined = f"{binary} {app_name} {entry.get('nodeName') or ''} {entry.get('mediaName') or ''}"
    if _DISCORD_AUDIO_RE.search(combined):
        return "discord"
    if binary == "electron":
        pid = int(entry.get("pid") or 0)
        lookup = cmdline_lookup if callable(cmdline_lookup) else _default_read_cmdline
        cmd = ""
        if pid > 0:
            try:
                cmd = str(lookup(pid) or "")
            except Exception:
                cmd = ""
        if not cmd or re.search(r"commhub|discord", cmd, flags=re.IGNORECASE):
            return "discord"
    return "game"


class Plugin:
    def __init__(self):
        self.settings_dir = getattr(
            decky, "DECKY_PLUGIN_SETTINGS_DIR", os.path.expanduser("~/.config/decky-commhub")
        )
        self.settings_path = os.path.join(self.settings_dir, "settings.json")
        self.settings = dict(DEFAULT_SETTINGS)
        self._load_settings()

        self._poll_task = None
        self._running = False
        self._seen_seeded = False
        self._seen_notif_ids = set()
        self._last_call_id = None
        self._last_state_sig = None
        self._consecutive_failures = 0
        self._max_failures_before_disconnect = 3
        self._last_good_snap = None
        self._user_stopped_local = False
        self._auto_start_attempted = False
        self._service_active_cache = (0.0, None)
        self._media_data_cache = {}
        self._steam_app_names = {}
        self._audio_mix_state = {
            **compute_mix_volumes(self.settings.get("audio_mix", 0)),
            "discordStreams": 0,
            "gameStreams": 0,
        }
        self._last_audio_stream_sig = None
        self._last_audio_check_ts = 0.0
        self._opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def _sanitize_quick_replies(self, raw):
        if not isinstance(raw, list):
            return [dict(item) for item in DEFAULT_QUICK_REPLIES]
        cleaned = []
        for item in raw:
            if not isinstance(item, dict):
                continue
            label = str(item.get("label") or "").strip()[:24]
            text = str(item.get("text") or "").strip()[:200]
            if not label and text:
                label = text[:16]
            if not text and label:
                text = label
            if label and text:
                cleaned.append({"label": label, "text": text})
            if len(cleaned) >= 6:
                break
        if not cleaned:
            return [dict(item) for item in DEFAULT_QUICK_REPLIES]
        return cleaned

    def _auth_headers(self):
        headers = {"User-Agent": f"DeckyCommHub/{PLUGIN_VERSION}"}
        tok = str(self.settings.get("api_token") or "").strip()
        if tok:
            headers["X-CommHub-Token"] = tok
        return headers

    def _load_settings(self):
        try:
            if os.path.isfile(self.settings_path):
                with open(self.settings_path, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                if isinstance(raw, dict):
                    self.settings["host"] = str(raw.get("host", "127.0.0.1")).strip() or "127.0.0.1"
                    try:
                        p = int(raw.get("port", 17321))
                        self.settings["port"] = p if 1024 <= p <= 65535 else 17321
                    except Exception:
                        self.settings["port"] = 17321
                    self.settings["api_token"] = str(raw.get("api_token") or "").strip()[:128]
                    self.settings["update_repo"] = self._sanitize_repo(raw.get("update_repo", DEFAULT_GITHUB_REPO))
                    self.settings["toasts_enabled"] = bool(raw.get("toasts_enabled", True))
                    self.settings["call_toasts_enabled"] = bool(raw.get("call_toasts_enabled", True))
                    self.settings["auto_unmute_mic"] = bool(raw.get("auto_unmute_mic", True))
                    self.settings["show_home_voice_bar"] = bool(raw.get("show_home_voice_bar", True))
                    self.settings["spellcheck_enabled"] = bool(raw.get("spellcheck_enabled", True))
                    scw = raw.get("spellcheck_custom_words")
                    if isinstance(scw, list):
                        seen_sc = set()
                        clean_sc = []
                        for w in scw:
                            cw = str(w or "").strip()[:48]
                            if cw and cw.lower() not in seen_sc:
                                seen_sc.add(cw.lower())
                                clean_sc.append(cw)
                            if len(clean_sc) >= 500:
                                break
                        self.settings["spellcheck_custom_words"] = clean_sc
                    self.settings["audio_mix"] = clamp_audio_mix(raw.get("audio_mix", 0))
                    self.settings["quick_replies"] = self._sanitize_quick_replies(raw.get("quick_replies"))
                    try:
                        pi = float(raw.get("poll_interval", 3.0))
                        self.settings["poll_interval"] = max(1.0, min(15.0, pi))
                    except Exception:
                        self.settings["poll_interval"] = 3.0
                    ds = raw.get("disabled_services")
                    if isinstance(ds, list):
                        self.settings["disabled_services"] = sorted(
                            {str(x).strip().lower() for x in ds if str(x).strip()}
                        )
                    hc = raw.get("hidden_chats")
                    if isinstance(hc, list):
                        cleaned = []
                        seen_k = set()
                        for item in hc:
                            if isinstance(item, dict) and item.get("key") and item["key"] not in seen_k:
                                seen_k.add(item["key"])
                                cleaned.append(
                                    {
                                        "key": str(item["key"]),
                                        "service": str(item.get("service") or "").strip().lower(),
                                        "chatId": str(item.get("chatId") or "").strip(),
                                        "chatName": str(item.get("chatName") or "").strip(),
                                    }
                                )
                        self.settings["hidden_chats"] = cleaned
        except Exception as e:
            decky.logger.warning(f"Failed to load CommHub settings: {e}")

    def _save_settings(self):
        os.makedirs(self.settings_dir, exist_ok=True)
        tmp = f"{self.settings_path}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.settings, f, indent=2, ensure_ascii=False)
        os.replace(tmp, self.settings_path)

    def _base_url(self):
        host = str(self.settings.get("host") or "127.0.0.1").strip() or "127.0.0.1"
        port = int(self.settings.get("port") or 17321)
        return f"http://{host}:{port}"

    def _is_local_host(self):
        h = str(self.settings.get("host") or "127.0.0.1").strip().lower()
        return h in ("127.0.0.1", "localhost", "::1")

    def _http_get_json(self, path, timeout=5.0):
        url = f"{self._base_url()}{path}"
        req = urllib.request.Request(url, headers=self._auth_headers())
        with self._opener.open(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def _http_post_json(self, path, payload=None, timeout=6.0):
        url = f"{self._base_url()}{path}"
        body = json.dumps(payload or {}).encode("utf-8")
        headers = self._auth_headers()
        headers["Content-Type"] = "application/json"
        req = urllib.request.Request(
            url,
            data=body,
            headers=headers,
            method="POST",
        )
        with self._opener.open(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def _sanitize_repo(self, repo):
        if not isinstance(repo, str):
            return DEFAULT_GITHUB_REPO
        cleaned = repo.strip()
        if not cleaned:
            return DEFAULT_GITHUB_REPO
        cleaned = re.sub(r"^https?://(?:www\.)?github\.com/", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"^git@github\.com:", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\.git$", "", cleaned, flags=re.IGNORECASE)
        cleaned = cleaned.rstrip("/")
        if re.match(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", cleaned):
            return cleaned
        return DEFAULT_GITHUB_REPO

    def _parse_ver(self, text, var_name):
        if not isinstance(text, str) or not text:
            return ""
        m = re.search(rf'^{re.escape(var_name)}="([0-9]+\.[0-9]+\.[0-9]+)"', text, flags=re.MULTILINE)
        return m.group(1) if m else ""

    def _cmp_ver(self, a, b):
        def _parts(v):
            m = re.match(r"^v?(\d+)\.(\d+)\.(\d+)", str(v or "0.0.0").strip())
            if not m:
                return (0, 0, 0)
            return (int(m.group(1)), int(m.group(2)), int(m.group(3)))

        pa = _parts(a)
        pb = _parts(b)
        if pa > pb:
            return 1
        if pa < pb:
            return -1
        return 0

    def _has_exact_marker_line(self, text, marker):
        if not isinstance(text, str) or not text:
            return False
        return any(line == marker for line in text.splitlines())

    def _fetch_github_text(self, url, timeout=15.0, headers=None):
        ua = f"DeckyCommHub/{PLUGIN_VERSION}"
        curl_cmd = ["curl", "-fsSL", "--max-time", str(max(3, int(timeout))), "-A", ua]
        if isinstance(headers, dict):
            for k, v in headers.items():
                curl_cmd.extend(["-H", f"{k}: {v}"])
        curl_cmd.append(url)
        try:
            r = subprocess.run(curl_cmd, capture_output=True, text=True, timeout=timeout + 3)
            if r.returncode == 0:
                return r.stdout
            decky.logger.warning(f"curl fetch failed ({r.returncode}) for {url}: {(r.stderr or '').strip()[:160]}")
        except FileNotFoundError:
            pass
        except Exception as ce:
            decky.logger.warning(f"curl error for {url}: {ce}")

        req_headers = {"User-Agent": ua}
        if headers:
            req_headers.update(headers)
        req = urllib.request.Request(url, headers=req_headers)
        ctx = None
        for ca in ("/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt"):
            if os.path.isfile(ca):
                try:
                    ctx = ssl.create_default_context(cafile=ca)
                    break
                except Exception:
                    ctx = None
        if ctx is not None:
            opener = urllib.request.build_opener(
                urllib.request.ProxyHandler({}),
                urllib.request.HTTPSHandler(context=ctx),
            )
            with opener.open(req, timeout=timeout) as resp:
                return resp.read().decode("utf-8", errors="replace")
        with self._opener.open(req, timeout=timeout) as resp:
            return resp.read().decode("utf-8", errors="replace")

    def _resolve_github_branches(self, repo):
        clean_repo = self._sanitize_repo(repo)
        detected = ""
        try:
            raw = self._fetch_github_text(
                f"https://api.github.com/repos/{clean_repo}",
                timeout=6.0,
                headers={"Accept": "application/vnd.github+json"},
            )
            data = json.loads(raw)
            if isinstance(data, dict) and isinstance(data.get("default_branch"), str):
                detected = data["default_branch"].strip()
        except Exception:
            detected = ""
        branches = []
        for b in (detected, "main", "master"):
            if b and b not in branches:
                branches.append(b)
        return branches

    def _fetch_github_file(self, repo, branches, rel_path, timeout=15.0):
        clean_repo = self._sanitize_repo(repo)
        last_err = None
        ts = int(time.time() * 1000)
        for branch in branches:
            url = f"https://raw.githubusercontent.com/{clean_repo}/{branch}/{rel_path}?t={ts}"
            try:
                text = self._fetch_github_text(url, timeout=timeout)
                return branch, text, url
            except Exception as e:
                last_err = e
        raise last_err or RuntimeError(f"Nie udało się pobrać {rel_path}")

    def _get_local_commhub_version(self):
        try:
            health = self._http_get_json("/api/health", timeout=2.5)
            ver = str(health.get("version") or "").strip()
            if ver:
                return ver
        except Exception:
            pass
        try:
            pw, _ = self._resolve_user_context()
            pkg_path = os.path.join(pw.pw_dir, "CommHub", "package.json")
            if os.path.isfile(pkg_path):
                with open(pkg_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                ver = str(data.get("version") or "").strip()
                if ver:
                    return ver
        except Exception:
            pass
        return ""

    def _resolve_user_context(self):
        pw = None
        candidates = [
            getattr(decky, "DECKY_USER", None),
            os.environ.get("SUDO_USER"),
            "deck",
        ]
        for name in candidates:
            if not name:
                continue
            try:
                pw = pwd.getpwnam(str(name).strip())
                break
            except KeyError:
                continue
        if pw is None:
            pw = pwd.getpwuid(os.getuid())
        env = dict(os.environ)
        env["HOME"] = pw.pw_dir
        env["USER"] = pw.pw_name
        env["LOGNAME"] = pw.pw_name
        env["XDG_RUNTIME_DIR"] = f"/run/user/{pw.pw_uid}"
        env["DBUS_SESSION_BUS_ADDRESS"] = f"unix:path=/run/user/{pw.pw_uid}/bus"
        return pw, env

    def _run_as_deck_user(self, cmd, timeout=4.0):
        pw, env = self._resolve_user_context()
        kwargs = {
            "capture_output": True,
            "text": True,
            "timeout": timeout,
            "env": env,
        }
        if os.geteuid() == 0 and pw.pw_uid != 0:
            kwargs["user"] = pw.pw_uid
            kwargs["group"] = pw.pw_gid
        return subprocess.run(cmd, **kwargs)

    def _chat_hidden_key(self, service, chat_id="", chat_name=""):
        svc = str(service or "").strip().lower()
        cid = str(chat_id or "").strip().lower()
        cname = str(chat_name or "").strip().lower()
        return f"{svc}::{cid or cname}"

    def _is_service_disabled(self, service):
        svc = str(service or "").strip().lower()
        return svc in {str(x).strip().lower() for x in (self.settings.get("disabled_services") or [])}

    def _is_chat_hidden(self, service, chat_id="", chat_name=""):
        svc = str(service or "").strip().lower()
        cid = str(chat_id or "").strip().lower()
        cname = str(chat_name or "").strip().lower()
        for item in self.settings.get("hidden_chats") or []:
            if not isinstance(item, dict):
                continue
            isvc = str(item.get("service") or "").strip().lower()
            if isvc != svc:
                continue
            icid = str(item.get("chatId") or "").strip().lower()
            icname = str(item.get("chatName") or "").strip().lower()
            if cid and icid and cid == icid:
                return True
            if cname and icname and cname == icname:
                return True
        return False

    def _fetch_media_data_url(self, media_path, timeout=1.5):
        if not media_path or not str(media_path).startswith("/api/media/"):
            return ""
        path = str(media_path).strip()
        if path in self._media_data_cache:
            return self._media_data_cache[path]
        try:
            url = f"{self._base_url()}{path}"
            req = urllib.request.Request(url, headers=self._auth_headers())
            with self._opener.open(req, timeout=timeout) as resp:
                ct = (resp.headers.get("Content-Type") or "image/jpeg").split(";")[0].strip()
                if not ct.startswith("image/"):
                    return ""
                data = resp.read(600 * 1024 + 1)
                if not data or len(data) > 600 * 1024:
                    return ""
                data_url = f"data:{ct};base64,{base64.b64encode(data).decode('ascii')}"
                if len(self._media_data_cache) >= 80:
                    oldest = next(iter(self._media_data_cache))
                    self._media_data_cache.pop(oldest, None)
                self._media_data_cache[path] = data_url
                return data_url
        except Exception:
            return ""

    def _hydrate_message_images(self, res, wait_budget=0.7):
        if not isinstance(res, dict):
            return res
        msgs = res.get("messages")
        if not isinstance(msgs, list):
            return res
        pending = []  # (msg_dict, key, path)
        prepared = {}  # id(msg_dict) -> list of hydrated dicts
        budget = 8
        for m in reversed(msgs):
            if not isinstance(m, dict):
                continue
            imgs = m.get("images")
            if not isinstance(imgs, list) or not imgs:
                continue
            mid = id(m)
            prepared[mid] = []
            for img in imgs:
                if not isinstance(img, dict):
                    continue
                if img.get("dataUrl"):
                    prepared[mid].append(img)
                    continue
                path = str(img.get("path") or "").strip()
                if not path:
                    continue
                cached = self._media_data_cache.get(path)
                if cached:
                    prepared[mid].append({"key": img.get("key", ""), "path": path, "dataUrl": cached})
                elif budget > 0:
                    budget -= 1
                    pending.append((mid, img.get("key", ""), path))

        if pending:
            pool = concurrent.futures.ThreadPoolExecutor(max_workers=4)
            try:
                future_map = {
                    pool.submit(self._fetch_media_data_url, path, 1.5): (mid, key, path)
                    for mid, key, path in pending
                }
                done, _not_done = concurrent.futures.wait(future_map.keys(), timeout=wait_budget)
                for fut in done:
                    mid, key, path = future_map[fut]
                    try:
                        data_url = fut.result()
                    except Exception:
                        data_url = ""
                    if data_url:
                        prepared[mid].append({"key": key, "path": path, "dataUrl": data_url})
            finally:
                pool.shutdown(wait=False, cancel_futures=True)

        for m in msgs:
            if isinstance(m, dict) and id(m) in prepared:
                m["images"] = prepared[id(m)]
        return res

    def _check_local_service_active(self, force=False):
        if not self._is_local_host():
            return None
        now = time.monotonic()
        cached_ts, cached_val = self._service_active_cache
        if not force and cached_ts > 0 and (now - cached_ts) < 10.0:
            return cached_val
        try:
            r = self._run_as_deck_user(
                ["systemctl", "--user", "is-active", "commhub.service"],
                timeout=2.5,
            )
            out = (r.stdout or "").strip().lower()
            err = (r.stderr or "").strip().lower()
            if out == "active":
                val = True
            elif out in ("inactive", "failed", "deactivating", "activating"):
                val = False
            elif "failed to connect to bus" in err or "no medium found" in err:
                val = None
            else:
                val = None
        except Exception:
            val = None
        self._service_active_cache = (now, val)
        return val

    def _list_local_sink_inputs(self):
        try:
            r = self._run_as_deck_user(
                ["env", "LC_ALL=C", "pactl", "list", "sink-inputs"],
                timeout=2.5,
            )
            if r.returncode != 0:
                return None, (r.stderr or "pactl failed").strip()[:120]
            return parse_pactl_sink_inputs(r.stdout or ""), ""
        except Exception as e:
            return None, str(e)[:120]

    def _apply_local_audio_mix(self, mix):
        vols = compute_mix_volumes(mix)
        inputs, err = self._list_local_sink_inputs()
        if inputs is None:
            self._audio_mix_state = {**vols, "discordStreams": 0, "gameStreams": 0}
            return {"ok": False, **self._audio_mix_state, "error": err or "Brak pactl / PipeWire"}
        discord_ids = []
        game_ids = []
        for entry in inputs:
            kind = classify_sink_input(entry)
            if kind == "discord":
                discord_ids.append(entry["id"])
                try:
                    self._run_as_deck_user(
                        ["pactl", "set-sink-input-volume", str(entry["id"]), f"{vols['discordVol']}%"],
                        timeout=2.0,
                    )
                except Exception:
                    pass
            elif kind == "game":
                game_ids.append(entry["id"])
                try:
                    self._run_as_deck_user(
                        ["pactl", "set-sink-input-volume", str(entry["id"]), f"{vols['gameVol']}%"],
                        timeout=2.0,
                    )
                except Exception:
                    pass
        self._audio_mix_state = {
            **vols,
            "discordStreams": len(discord_ids),
            "gameStreams": len(game_ids),
        }
        self._last_audio_stream_sig = (tuple(sorted(discord_ids)), tuple(sorted(game_ids)), vols["mix"])
        return {
            "ok": True,
            **self._audio_mix_state,
            "discordIds": discord_ids,
            "gameIds": game_ids,
        }

    def _unmute_system_mic(self):
        try:
            r = self._run_as_deck_user(
                ["wpctl", "set-mute", "@DEFAULT_AUDIO_SOURCE@", "0"],
                timeout=2.0,
            )
            if r.returncode == 0:
                return True
        except Exception:
            pass
        try:
            r = self._run_as_deck_user(
                ["pactl", "set-source-mute", "@DEFAULT_SOURCE@", "0"],
                timeout=2.0,
            )
            return r.returncode == 0
        except Exception:
            return False

    def _build_snapshot(self, raw_state=None, error=""):
        local_active = self._check_local_service_active()
        if not isinstance(raw_state, dict):
            return {
                "connected": False,
                "error": error or f"Brak połączenia z {self._base_url()}",
                "version": "",
                "pluginVersion": PLUGIN_VERSION,
                "host": self.settings["host"],
                "port": self.settings["port"],
                "isLocal": self._is_local_host(),
                "localServiceActive": local_active,
                "sessionMode": "",
                "dnd": False,
                "totalUnread": 0,
                "services": [],
                "notifications": [],
                "chats": [],
                "incomingCall": None,
                "power": {},
                "discord": {},
            }
        notifs = [
            n
            for n in (raw_state.get("notifications") or [])
            if not self._is_service_disabled(n.get("service"))
            and not self._is_chat_hidden(n.get("service"), n.get("chatId", ""), n.get("chatName") or n.get("title") or "")
        ][:12]
        chats = [
            c
            for c in (raw_state.get("chats") or [])
            if not self._is_service_disabled(c.get("service"))
            and not self._is_chat_hidden(c.get("service"), c.get("chatId", ""), c.get("chatName", ""))
        ][:80]
        dc = raw_state.get("discord") or {}
        dc_vcs = (dc.get("voiceChannels") or [])[:30]
        dc_servers = (dc.get("servers") or [])[:20]
        return {
            "connected": True,
            "error": "",
            "version": raw_state.get("version", ""),
            "pluginVersion": PLUGIN_VERSION,
            "host": self.settings["host"],
            "port": self.settings["port"],
            "isLocal": self._is_local_host(),
            "localServiceActive": local_active,
            "sessionMode": str(raw_state.get("sessionMode") or ""),
            "dnd": bool(raw_state.get("dnd", False)),
            "totalUnread": int(raw_state.get("totalUnread", 0) or 0),
            "services": raw_state.get("services") or [],
            "notifications": [
                {
                    "id": n.get("id", ""),
                    "service": n.get("service", ""),
                    "chatName": n.get("chatName") or n.get("title") or "",
                    "body": n.get("body", ""),
                    "unread": bool(n.get("unread", False)),
                    "muted": bool(n.get("muted", False)),
                }
                for n in notifs
            ],
            "chats": [
                {
                    "service": c.get("service", ""),
                    "chatId": c.get("chatId", ""),
                    "chatName": c.get("chatName", ""),
                    "preview": c.get("preview", ""),
                    "status": str(c.get("status") or ""),
                    "unreadCount": int(c.get("unreadCount", 0) or 0),
                }
                for c in chats
            ],
            "incomingCall": raw_state.get("incomingCall") or None,
            "power": raw_state.get("power") or {},
            "notificationPolicy": raw_state.get("notificationPolicy") or {},
            "audioMix": (
                dict(self._audio_mix_state)
                if self._is_local_host()
                else {
                    **compute_mix_volumes(raw_state.get("audioMix", self.settings.get("audio_mix", 0))),
                    "discordStreams": int(self._audio_mix_state.get("discordStreams", 0) or 0),
                    "gameStreams": int(self._audio_mix_state.get("gameStreams", 0) or 0),
                }
            ),
            "spotify": {
                "mode": str((raw_state.get("spotify") or {}).get("mode") or "idle"),
                "active": bool((raw_state.get("spotify") or {}).get("active", False)),
                "localRunning": bool((raw_state.get("spotify") or {}).get("localRunning", False)),
                "localLauncher": str((raw_state.get("spotify") or {}).get("localLauncher") or ""),
                "spotifydActive": bool((raw_state.get("spotify") or {}).get("spotifydActive", False)),
                "spotifydDeviceName": str((raw_state.get("spotify") or {}).get("spotifydDeviceName") or ""),
                "soloistInstalled": bool((raw_state.get("spotify") or {}).get("soloistInstalled", False)),
                "soloistConfigured": bool((raw_state.get("spotify") or {}).get("soloistConfigured", False)),
                "soloistActive": bool((raw_state.get("spotify") or {}).get("soloistActive", False)),
                "soloistDeviceName": str((raw_state.get("spotify") or {}).get("soloistDeviceName") or ""),
                "audioQuality": str((raw_state.get("spotify") or {}).get("audioQuality") or ""),
                "playing": bool((raw_state.get("spotify") or {}).get("playing", False)),
                "track": str((raw_state.get("spotify") or {}).get("track") or ""),
                "artist": str((raw_state.get("spotify") or {}).get("artist") or ""),
                "album": str((raw_state.get("spotify") or {}).get("album") or ""),
                "device": str((raw_state.get("spotify") or {}).get("device") or ""),
                "progress": str((raw_state.get("spotify") or {}).get("progress") or ""),
                "duration": str((raw_state.get("spotify") or {}).get("duration") or ""),
                "volume": int((raw_state.get("spotify") or {}).get("volume", 100) or 0),
                "muted": bool((raw_state.get("spotify") or {}).get("muted", False)),
            },
            "discord": {
                "inVoice": bool(dc.get("inVoice", False)),
                "voiceChannel": dc.get("voiceChannel", ""),
                "voiceChannelId": dc.get("voiceChannelId", ""),
                "muted": bool(dc.get("muted", False)),
                "deafened": bool(dc.get("deafened", False)),
                "camera": bool(dc.get("camera", False)),
                "streaming": bool(dc.get("streaming", False)),
                "streamingSource": str(dc.get("streamingSource") or ""),
                "currentGuildId": str(dc.get("currentGuildId") or ""),
                "currentGuildName": str(dc.get("currentGuildName") or ""),
                "lastVoiceChannel": dc.get("lastVoiceChannel") or None,
                "favoriteVoiceChannels": [
                    {
                        "id": str(f.get("id") or ""),
                        "guildId": str(f.get("guildId") or ""),
                        "guildName": str(f.get("guildName") or ""),
                        "name": str(f.get("name") or ""),
                    }
                    for f in (dc.get("favoriteVoiceChannels") or [])[:4]
                    if isinstance(f, dict) and f.get("id") and f.get("guildId")
                ],
                "servers": [
                    {
                        "guildId": str(s.get("guildId") or ""),
                        "name": str(s.get("name") or ""),
                        "active": bool(s.get("active", False)),
                    }
                    for s in dc_servers
                    if isinstance(s, dict) and s.get("guildId")
                ],
                "voiceChannels": [
                    {
                        "id": str(v.get("id") or ""),
                        "guildId": str(v.get("guildId") or ""),
                        "guildName": str(v.get("guildName") or ""),
                        "name": str(v.get("name") or ""),
                        "usersCount": int(v.get("usersCount", 0) or 0),
                        "users": [str(u) for u in (v.get("users") or [])[:5] if u],
                    }
                    for v in dc_vcs
                    if isinstance(v, dict) and v.get("id")
                ],
            },
        }

    def _service_name(self, svc_id, services):
        sid = str(svc_id or "").lower()
        for s in services or []:
            if str(s.get("id", "")).lower() == sid:
                return s.get("name") or sid.capitalize()
        return sid.capitalize() if sid else "CommHub"

    def _state_signature(self, snap):
        ic = snap.get("incomingCall")
        dc = snap.get("discord") or {}
        pw = snap.get("power") or {}
        np_cfg = snap.get("notificationPolicy") or {}
        lvc = dc.get("lastVoiceChannel") or {}
        return json.dumps(
            [
                snap["connected"],
                snap["localServiceActive"],
                str(snap.get("sessionMode") or ""),
                (
                    pw.get("profile"),
                    pw.get("onAc"),
                    pw.get("effectiveMode"),
                    pw.get("voiceBoostActive"),
                    pw.get("pipewireOk"),
                ),
                (
                    np_cfg.get("profile"),
                    bool(np_cfg.get("effectiveDnd")),
                    bool(np_cfg.get("scheduleActive")),
                    len(np_cfg.get("mutedChats") or []),
                ),
                snap["dnd"],
                snap["totalUnread"],
                (snap.get("audioMix") or {}).get("mix", 0),
                (snap.get("audioMix") or {}).get("discordStreams", 0),
                (snap.get("audioMix") or {}).get("gameStreams", 0),
                ic.get("id") if isinstance(ic, dict) else None,
                [
                    (
                        s.get("id"),
                        bool(s.get("enabled")),
                        bool(s.get("enabledDesktop")),
                        bool(s.get("enabledGaming")),
                        bool(s.get("ready")),
                        bool(s.get("loggedIn")),
                        bool(s.get("authRequired")),
                        str(s.get("authReason") or ""),
                        bool(s.get("loading")),
                        str(s.get("loadError") or ""),
                        s.get("unreadCount", 0),
                    )
                    for s in snap.get("services", [])
                ],
                [
                    (
                        c.get("service"),
                        c.get("chatId"),
                        c.get("chatName"),
                        c.get("preview"),
                        c.get("status"),
                        c.get("unreadCount", 0),
                    )
                    for c in (snap.get("chats") or [])[:25]
                ],
                [(n.get("id"), n.get("unread")) for n in snap.get("notifications", [])[:6]],
                (
                    dc.get("inVoice"),
                    dc.get("muted"),
                    dc.get("deafened"),
                    dc.get("streaming"),
                    dc.get("streamingSource", ""),
                    dc.get("voiceChannelId"),
                    lvc.get("id") if isinstance(lvc, dict) else "",
                    len(dc.get("favoriteVoiceChannels") or []),
                ),
                len(dc.get("servers") or []),
                [(v.get("id"), v.get("usersCount", 0)) for v in (dc.get("voiceChannels") or [])[:15]],
                (
                    str((snap.get("spotify") or {}).get("mode") or "idle"),
                    bool((snap.get("spotify") or {}).get("active")),
                    bool((snap.get("spotify") or {}).get("localRunning")),
                    bool((snap.get("spotify") or {}).get("spotifydActive")),
                    str((snap.get("spotify") or {}).get("spotifydDeviceName") or ""),
                    bool((snap.get("spotify") or {}).get("soloistInstalled")),
                    bool((snap.get("spotify") or {}).get("soloistConfigured")),
                    bool((snap.get("spotify") or {}).get("soloistActive")),
                    str((snap.get("spotify") or {}).get("soloistDeviceName") or ""),
                    str((snap.get("spotify") or {}).get("audioQuality") or ""),
                    bool((snap.get("spotify") or {}).get("playing")),
                    str((snap.get("spotify") or {}).get("track") or ""),
                    str((snap.get("spotify") or {}).get("artist") or ""),
                    str((snap.get("spotify") or {}).get("device") or ""),
                    str((snap.get("spotify") or {}).get("progress") or ""),
                    int((snap.get("spotify") or {}).get("volume", 100) or 0),
                ),
            ],
            sort_keys=False,
        )

    async def _poll_loop(self):
        while self._running:
            try:
                raw = await asyncio.to_thread(self._http_get_json, "/api/state", 5.0)
                snap = self._build_snapshot(raw)
                self._consecutive_failures = 0
                self._last_good_snap = snap

                if not self._seen_seeded:
                    for n in raw.get("notifications") or []:
                        if n.get("id"):
                            self._seen_notif_ids.add(n["id"])
                    ic = snap.get("incomingCall")
                    self._last_call_id = ic.get("id") if isinstance(ic, dict) else None
                    self._seen_seeded = True
                else:
                    # Emit toast for new unread notifications
                    np_eff_dnd = bool((snap.get("notificationPolicy") or {}).get("effectiveDnd", False))
                    if self.settings.get("toasts_enabled", True) and not snap["dnd"] and not np_eff_dnd:
                        for n in raw.get("notifications") or []:
                            nid = n.get("id")
                            if nid and nid not in self._seen_notif_ids:
                                self._seen_notif_ids.add(nid)
                                nsvc = n.get("service", "")
                                nname = n.get("chatName") or n.get("title") or "Wiadomość"
                                if (
                                    n.get("unread")
                                    and not n.get("muted")
                                    and not self._is_service_disabled(nsvc)
                                    and not self._is_chat_hidden(nsvc, n.get("chatId", ""), nname)
                                ):
                                    await decky.emit(
                                        "commhub_notification",
                                        {
                                            "id": nid,
                                            "service": nsvc,
                                            "serviceName": self._service_name(
                                                nsvc, snap["services"]
                                            ),
                                            "chatName": nname,
                                            "body": str(n.get("body") or "Nowa wiadomość")[:140],
                                        },
                                    )
                    else:
                        for n in raw.get("notifications") or []:
                            if n.get("id"):
                                self._seen_notif_ids.add(n["id"])

                    # Emit toast for incoming calls
                    ic = snap.get("incomingCall")
                    ic_id = ic.get("id") if isinstance(ic, dict) else None
                    if ic_id and ic_id != self._last_call_id and self.settings.get("call_toasts_enabled", True):
                        await decky.emit("commhub_incoming_call", ic)
                    self._last_call_id = ic_id

                    if len(self._seen_notif_ids) > 500:
                        self._seen_notif_ids = {
                            n.get("id")
                            for n in (raw.get("notifications") or [])
                            if n.get("id")
                        }

                if self._is_local_host() and int(self.settings.get("audio_mix", 0) or 0) != 0:
                    now_mono = time.monotonic()
                    if (now_mono - self._last_audio_check_ts) >= 6.0:
                        self._last_audio_check_ts = now_mono
                        try:
                            cur_inputs, _err = await asyncio.to_thread(self._list_local_sink_inputs)
                            if cur_inputs is not None:
                                d_ids = tuple(sorted(e["id"] for e in cur_inputs if classify_sink_input(e) == "discord"))
                                g_ids = tuple(sorted(e["id"] for e in cur_inputs if classify_sink_input(e) == "game"))
                                target_mix = clamp_audio_mix(self.settings.get("audio_mix", 0))
                                cur_sig = (d_ids, g_ids, target_mix)
                                if cur_sig != self._last_audio_stream_sig:
                                    await asyncio.to_thread(self._apply_local_audio_mix, target_mix)
                                    snap["audioMix"] = dict(self._audio_mix_state)
                        except Exception:
                            pass

                sig = self._state_signature(snap)
                if sig != self._last_state_sig:
                    self._last_state_sig = sig
                    await decky.emit("commhub_state", snap)
            except (urllib.error.URLError, TimeoutError, OSError, ValueError) as e:
                self._consecutive_failures += 1
                if (
                    self._is_local_host()
                    and not self._user_stopped_local
                    and not self._auto_start_attempted
                ):
                    self._auto_start_attempted = True
                    try:
                        is_active = await asyncio.to_thread(self._check_local_service_active)
                        if is_active is False:
                            decky.logger.info("[DeckyCommHub] Auto-starting local commhub.service on boot")
                            await asyncio.to_thread(
                                self._run_as_deck_user,
                                ["systemctl", "--user", "reset-failed", "commhub.service"],
                                3.0,
                            )
                            await asyncio.to_thread(
                                self._run_as_deck_user,
                                ["systemctl", "--user", "start", "commhub.service"],
                                10.0,
                            )
                    except Exception as ae:
                        decky.logger.warning(f"[DeckyCommHub] Auto-start failed: {ae}")
                if (
                    self._last_good_snap is not None
                    and self._consecutive_failures < self._max_failures_before_disconnect
                ):
                    decky.logger.warning(
                        f"Transient CommHub poll failure "
                        f"{self._consecutive_failures}/{self._max_failures_before_disconnect}: {e}"
                    )
                else:
                    snap = self._build_snapshot(None, error=str(e)[:120])
                    sig = self._state_signature(snap)
                    if sig != self._last_state_sig:
                        self._last_state_sig = sig
                        await decky.emit("commhub_state", snap)
            except Exception as e:
                decky.logger.error(f"CommHub poll error: {e}")

            await asyncio.sleep(float(self.settings.get("poll_interval") or 3.0))

    # =========================================================================
    # RPC METHODS (called from Decky UI via callable())
    # =========================================================================
    async def get_settings(self):
        return dict(self.settings)

    async def save_settings(self, patch=None):
        if isinstance(patch, dict):
            if "host" in patch:
                self.settings["host"] = str(patch["host"] or "127.0.0.1").strip() or "127.0.0.1"
            if "port" in patch:
                try:
                    p = int(patch["port"])
                    if 1024 <= p <= 65535:
                        self.settings["port"] = p
                except Exception:
                    pass
            if "api_token" in patch:
                self.settings["api_token"] = str(patch["api_token"] or "").strip()[:128]
            if "update_repo" in patch:
                self.settings["update_repo"] = self._sanitize_repo(patch["update_repo"])
            if "toasts_enabled" in patch:
                self.settings["toasts_enabled"] = bool(patch["toasts_enabled"])
            if "call_toasts_enabled" in patch:
                self.settings["call_toasts_enabled"] = bool(patch["call_toasts_enabled"])
            if "auto_unmute_mic" in patch:
                self.settings["auto_unmute_mic"] = bool(patch["auto_unmute_mic"])
            if "show_home_voice_bar" in patch:
                self.settings["show_home_voice_bar"] = bool(patch["show_home_voice_bar"])
            if "spellcheck_enabled" in patch:
                self.settings["spellcheck_enabled"] = bool(patch["spellcheck_enabled"])
            if "spellcheck_custom_words" in patch and isinstance(patch["spellcheck_custom_words"], list):
                seen_sc = set()
                clean_sc = []
                for w in patch["spellcheck_custom_words"]:
                    cw = str(w or "").strip()[:48]
                    if cw and cw.lower() not in seen_sc:
                        seen_sc.add(cw.lower())
                        clean_sc.append(cw)
                    if len(clean_sc) >= 500:
                        break
                self.settings["spellcheck_custom_words"] = clean_sc
            if "audio_mix" in patch:
                self.settings["audio_mix"] = clamp_audio_mix(patch["audio_mix"])
                self._audio_mix_state = {
                    **compute_mix_volumes(self.settings["audio_mix"]),
                    "discordStreams": int(self._audio_mix_state.get("discordStreams", 0) or 0),
                    "gameStreams": int(self._audio_mix_state.get("gameStreams", 0) or 0),
                }
            if "quick_replies" in patch:
                self.settings["quick_replies"] = self._sanitize_quick_replies(patch["quick_replies"])
            if "poll_interval" in patch:
                try:
                    self.settings["poll_interval"] = max(1.0, min(15.0, float(patch["poll_interval"])))
                except Exception:
                    pass
            self._save_settings()
            self._seen_seeded = False
            self._last_state_sig = None
            self._last_good_snap = None
            self._consecutive_failures = 0
            if self._is_local_host():
                self._auto_start_attempted = False
        return dict(self.settings)

    async def get_state(self):
        try:
            raw = await asyncio.to_thread(self._http_get_json, "/api/state", 5.0)
            snap = self._build_snapshot(raw)
            self._consecutive_failures = 0
            self._last_good_snap = snap
            return snap
        except Exception as e:
            self._consecutive_failures += 1
            if (
                self._last_good_snap is not None
                and self._consecutive_failures < self._max_failures_before_disconnect
            ):
                return self._last_good_snap
            return self._build_snapshot(None, error=str(e)[:120])

    async def call_action(self, action, service=""):
        act = str(action or "").strip().lower()
        if act not in ("accept", "reject"):
            return {"ok": False, "error": "Unsupported call action"}
        svc = str(service or "").strip().lower()
        try:
            res = await asyncio.to_thread(
                self._http_post_json, "/api/call/action", {"action": act, "service": svc}
            )
        except Exception as e:
            res = {"ok": False, "error": str(e)}
        unmuted = False
        if act == "accept" and svc != "teams" and self.settings.get("auto_unmute_mic", True):
            unmuted = await asyncio.to_thread(self._unmute_system_mic)
        self._last_call_id = None
        self._last_state_sig = None
        return {"ok": True, "action": act, "service": svc, "micUnmuted": unmuted, "commhub": res}

    async def mark_all_read(self, service=""):
        payload = {"service": str(service).strip().lower()} if service else {}
        try:
            res = await asyncio.to_thread(self._http_post_json, "/api/notifications/read-all", payload)
            self._last_state_sig = None
            return res
        except Exception as e:
            return {"ok": False, "error": str(e)}

    async def mark_chat_read(self, service, chat_id="", chat_name=""):
        payload = {
            "service": str(service or "").strip().lower(),
            "chatId": str(chat_id or "").strip(),
            "chatName": str(chat_name or "").strip(),
        }
        try:
            res = await asyncio.to_thread(self._http_post_json, "/api/chat/mark-read", payload)
            self._last_state_sig = None
            return res
        except Exception as e:
            return {"ok": False, "error": str(e)}

    async def toggle_mute_chat(self, service, chat_id="", chat_name="", muted=None):
        payload = {
            "service": str(service or "").strip().lower(),
            "chatId": str(chat_id or "").strip(),
            "chatName": str(chat_name or "").strip(),
        }
        if muted is not None:
            payload["muted"] = bool(muted)
        try:
            res = await asyncio.to_thread(self._http_post_json, "/api/chat/mute", payload)
            self._last_state_sig = None
            return res
        except Exception as e:
            return {"ok": False, "error": str(e)}

    async def set_notification_profile(self, profile="all"):
        prof = str(profile or "all").strip().lower()
        if prof not in ("all", "work", "evening", "gaming", "silent"):
            return {"ok": False, "error": "Nieprawidłowy profil powiadomień"}
        try:
            res = await asyncio.to_thread(
                self._http_post_json, "/api/notifications/policy", {"profile": prof}, 5.0
            )
            self._last_state_sig = None
            return res
        except Exception as e:
            return {"ok": False, "error": str(e)}

    async def toggle_favorite_voice_channel(self, guild_id, channel_id, channel_name, guild_name=""):
        payload = {
            "guildId": str(guild_id or "").strip(),
            "id": str(channel_id or "").strip(),
            "name": str(channel_name or "").strip(),
            "guildName": str(guild_name or "").strip(),
        }
        try:
            res = await asyncio.to_thread(self._http_post_json, "/api/discord/favorites", payload, 5.0)
            self._last_state_sig = None
            return res
        except Exception as e:
            return {"ok": False, "error": str(e)}

    async def join_last_voice(self):
        return await self.discord_action("join_last_voice")

    async def call_discord_contact(self, chat_id="", chat_name=""):
        payload = {
            "action": "call_contact",
            "chatId": str(chat_id or "").strip(),
            "chatName": str(chat_name or "").strip(),
            "headless": True,
        }
        try:
            res = await asyncio.to_thread(self._http_post_json, "/api/discord/action", payload, 6.0)
            mic_unmuted = False
            if res and res.get("ok") and self.settings.get("auto_unmute_mic", True):
                mic_unmuted = await asyncio.to_thread(self._unmute_system_mic)
            self._last_state_sig = None
            if isinstance(res, dict):
                return {**res, "micUnmuted": mic_unmuted}
            return {"ok": True, "micUnmuted": mic_unmuted}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def _find_local_spotify_bus(self):
        try:
            r = self._run_as_deck_user(
                [
                    "gdbus", "call", "--session",
                    "--dest", "org.freedesktop.DBus",
                    "--object-path", "/org/freedesktop/DBus",
                    "--method", "org.freedesktop.DBus.ListNames",
                ],
                timeout=2.0,
            )
            if r.returncode != 0:
                return ""
            return parse_mpris_list_names(r.stdout or "")
        except Exception:
            return ""

    def _read_spotifyd_device_name(self):
        try:
            pw, _ = self._resolve_user_context()
            conf_path = os.path.join(pw.pw_dir, ".config", "commhub", "spotifyd.conf")
            if os.path.isfile(conf_path):
                with open(conf_path, "r", encoding="utf-8", errors="ignore") as f:
                    txt = f.read(4096)
                m = re.search(r'^\s*device_name\s*=\s*(?:"([^"]*)"|\'([^\']*)\')', txt, flags=re.MULTILINE)
                if m:
                    name = (m.group(1) if m.group(1) is not None else m.group(2)).strip()[:80]
                    if name:
                        return name
        except Exception:
            pass
        return "Steam Deck"

    def _is_spotifyd_active(self):
        try:
            r = self._run_as_deck_user(
                ["systemctl", "--user", "is-active", "--quiet", "commhub-spotifyd.service"],
                timeout=1.5,
            )
            if r.returncode == 0:
                return True
        except Exception:
            pass
        try:
            r2 = self._run_as_deck_user(["pgrep", "-x", "spotifyd"], timeout=1.5)
            if r2.returncode == 0:
                return True
        except Exception:
            pass
        return False

    def _find_all_local_spotify_buses(self):
        try:
            r = self._run_as_deck_user(
                [
                    "gdbus", "call", "--session",
                    "--dest", "org.freedesktop.DBus",
                    "--object-path", "/org/freedesktop/DBus",
                    "--method", "org.freedesktop.DBus.ListNames",
                ],
                timeout=2.0,
            )
            if r.returncode != 0:
                return []
            return parse_all_mpris_spotify_names(r.stdout or "")
        except Exception:
            return []

    def _read_local_mpris_props(self, bus):
        try:
            r = self._run_as_deck_user(
                [
                    "gdbus", "call", "--session",
                    "--dest", bus,
                    "--object-path", "/org/mpris/MediaPlayer2",
                    "--method", "org.freedesktop.DBus.Properties.GetAll",
                    "org.mpris.MediaPlayer2.Player",
                ],
                timeout=2.0,
            )
            return parse_mpris_player_props(r.stdout or "") if r.returncode == 0 else {}
        except Exception:
            return {}

    def _find_best_local_spotify_player(self):
        buses = self._find_all_local_spotify_buses()
        if not buses:
            return None
        candidates = [{"bus": b, "mpris": self._read_local_mpris_props(b)} for b in buses]
        return pick_best_mpris_candidate(candidates)

    def _get_soloist_meta(self):
        pw, _ = self._resolve_user_context()
        bin_path = os.path.join(pw.pw_dir, "CommHub", "runtime", "soloist", "soloist")
        data_dir = os.path.join(pw.pw_dir, ".local", "share", "commhub-soloist")
        unit_path = os.path.join(pw.pw_dir, ".config", "systemd", "user", "commhub-soloist.service")
        meta_path = os.path.join(pw.pw_dir, ".config", "commhub", "soloist-meta.json")
        installed = os.path.isfile(bin_path) and os.access(bin_path, os.X_OK)
        meta = {}
        try:
            if os.path.isfile(meta_path):
                with open(meta_path, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                if isinstance(raw, dict):
                    meta = raw
        except Exception:
            pass
        configured = bool(installed and meta.get("configured") and os.path.isfile(unit_path))
        active = False
        try:
            r = self._run_as_deck_user(["systemctl", "--user", "is-active", "--quiet", "commhub-soloist.service"], timeout=1.5)
            active = r.returncode == 0
        except Exception:
            pass
        if not active:
            try:
                r2 = self._run_as_deck_user(["pgrep", "-x", "soloist"], timeout=1.5)
                active = r2.returncode == 0
            except Exception:
                pass
        return {
            "installed": installed,
            "configured": configured,
            "active": active,
            "binPath": bin_path,
            "dataDir": data_dir,
            "unitPath": unit_path,
            "deviceName": str(meta.get("deviceName") or "Steam Deck"),
        }

    def _read_soloist_playback(self, sol):
        if not sol.get("installed") or not sol.get("active"):
            return None
        try:
            r = self._run_as_deck_user(
                [sol["binPath"], "ctl", "now", "--json", "--data-dir", sol["dataDir"]],
                timeout=1.8,
            )
            if r.returncode == 0 and (r.stdout or "").strip():
                return parse_soloist_now_json(r.stdout)
        except Exception:
            pass
        return None

    def _get_local_spotify_mpris_state(self):
        sol = self._get_soloist_meta()
        sol_pb = self._read_soloist_playback(sol) if sol["active"] else None
        best = self._find_best_local_spotify_player()
        sd_active = self._is_spotifyd_active()
        sd_name = self._read_spotifyd_device_name()
        sol_fields = {
            "soloistInstalled": sol["installed"],
            "soloistConfigured": sol["configured"],
            "soloistActive": sol["active"],
            "soloistDeviceName": sol["deviceName"],
            "spotifydActive": sd_active,
            "spotifydDeviceName": sd_name,
        }
        if sol_pb and (sol_pb.get("playing") or (sol_pb.get("track") and not (best and (best.get("mpris") or {}).get("playing")))):
            return {
                "mode": "soloist",
                "active": True,
                "localRunning": True,
                "localLauncher": "Spotify Soloist",
                "device": sol["deviceName"],
                **sol_fields,
                **sol_pb,
            }
        if sol["active"] and not best:
            return {
                "mode": "standby",
                "active": True,
                "localRunning": True,
                "localLauncher": "Spotify Soloist",
                "playing": False,
                "track": "",
                "artist": "",
                "device": sol["deviceName"],
                "volume": 85,
                **sol_fields,
            }
        if not best:
            if sd_active:
                return {
                    "mode": "standby",
                    "active": True,
                    "localRunning": True,
                    "localLauncher": "spotifyd (~15 MB RAM)",
                    "playing": False,
                    "track": "",
                    "artist": "",
                    "device": sd_name,
                    "volume": 85,
                    **sol_fields,
                }
            return {
                "mode": "idle",
                "active": False,
                "localRunning": False,
                "playing": False,
                "track": "",
                "artist": "",
                "volume": 100,
                **sol_fields,
            }
        bus = best["bus"]
        props = best.get("mpris") or {}
        is_sd_bus = "spotifyd" in bus.lower()
        return {
            "mode": "mpris",
            "active": True,
            "localRunning": True,
            "localLauncher": "spotifyd (~15 MB RAM)" if is_sd_bus else "Spotify Flatpak",
            "device": sd_name if is_sd_bus else "Spotify Flatpak",
            **sol_fields,
            **props,
        }

    def _run_local_spotify_mpris_action(self, act, params=None):
        p = params if isinstance(params, dict) else {}
        if act == "refresh":
            return {"ok": True, "state": self._get_local_spotify_mpris_state()}
        if act == "open_flatpak":
            try:
                pw, env = self._resolve_user_context()
                helper = os.path.join(pw.pw_dir, "bin", "commhub-spotify")
                if os.path.isfile(helper) and os.access(helper, os.X_OK):
                    subprocess.Popen([helper], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, env=env)
                    return {"ok": True, "launched": True, "launcher": "Spotify Flatpak"}
                fp_cef_dir = os.path.join(pw.pw_dir, ".var", "app", "com.spotify.Client", "cache", "spotify-cef-cdp")
                try:
                    os.makedirs(fp_cef_dir, exist_ok=True)
                except Exception:
                    pass
                cmd = [
                    "flatpak", "run", "--filesystem=/run/udev:ro", "--device=all", "com.spotify.Client",
                    "--remote-debugging-port=19222",
                    "--remote-allow-origins=http://127.0.0.1:19222",
                    f"--user-data-dir={fp_cef_dir}",
                ]
                subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, env=env)
                return {"ok": True, "launched": True, "launcher": "Spotify Flatpak"}
            except Exception as e:
                return {"ok": False, "error": str(e)[:120]}
        if act == "start":
            sol = self._get_soloist_meta()
            if sol["configured"]:
                if sol["active"]:
                    return {"ok": True, "alreadyRunning": True}
                r_sol = self._run_as_deck_user(["systemctl", "--user", "start", "commhub-soloist.service"], timeout=4.0)
                return {"ok": r_sol.returncode == 0, "launched": r_sol.returncode == 0, "launcher": "Spotify Soloist"}
            if self._find_all_local_spotify_buses() or self._is_spotifyd_active():
                return {"ok": True, "alreadyRunning": True}
            try:
                pw, env = self._resolve_user_context()
                r_fp = self._run_as_deck_user(["flatpak", "info", "com.spotify.Client"], timeout=2.0)
                if r_fp.returncode == 0:
                    fp_cef_dir = os.path.join(pw.pw_dir, ".var", "app", "com.spotify.Client", "cache", "spotify-cef-cdp")
                    try:
                        os.makedirs(fp_cef_dir, exist_ok=True)
                    except Exception:
                        pass
                    cmd = [
                        "flatpak", "run", "--filesystem=/run/udev:ro", "--device=all", "com.spotify.Client",
                        "--minimized",
                        "--remote-debugging-port=19222",
                        "--remote-allow-origins=http://127.0.0.1:19222",
                        f"--user-data-dir={fp_cef_dir}",
                    ]
                    subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, env=env)
                    return {"ok": True, "launched": True, "launcher": "Spotify Flatpak"}
                r_nat = self._run_as_deck_user(["which", "spotify"], timeout=1.5)
                if r_nat.returncode == 0 and (r_nat.stdout or "").strip():
                    nat_cef_dir = os.path.join(pw.pw_dir, ".cache", "commhub-spotify-cef-cdp")
                    try:
                        os.makedirs(nat_cef_dir, exist_ok=True)
                    except Exception:
                        pass
                    cmd = [
                        "spotify", "--minimized",
                        "--remote-debugging-port=19222",
                        "--remote-allow-origins=http://127.0.0.1:19222",
                        f"--user-data-dir={nat_cef_dir}",
                    ]
                    subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, env=env)
                    return {"ok": True, "launched": True, "launcher": "Spotify"}
                unit_path = os.path.join(pw.pw_dir, ".config", "systemd", "user", "commhub-spotifyd.service")
                sd_bin = os.path.join(pw.pw_dir, "CommHub", "runtime", "spotifyd", "spotifyd")
                sd_conf = os.path.join(pw.pw_dir, ".config", "commhub", "spotifyd.conf")
                if os.path.isfile(unit_path):
                    r = self._run_as_deck_user(["systemctl", "--user", "start", "commhub-spotifyd.service"], timeout=4.0)
                    if r.returncode == 0:
                        return {"ok": True, "launched": True, "launcher": "spotifyd (opcjonalny)"}
                if os.path.isfile(sd_bin) and os.access(sd_bin, os.X_OK):
                    args = [sd_bin, "--no-daemon"]
                    if os.path.isfile(sd_conf):
                        args.extend(["--config-path", sd_conf])
                    subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, env=env)
                    return {"ok": True, "launched": True, "launcher": "spotifyd (opcjonalny)"}
                r_which = self._run_as_deck_user(["which", "spotifyd"], timeout=1.5)
                if r_which.returncode == 0 and (r_which.stdout or "").strip():
                    args = ["spotifyd", "--no-daemon"]
                    if os.path.isfile(sd_conf):
                        args.extend(["--config-path", sd_conf])
                    subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, env=env)
                    return {"ok": True, "launched": True, "launcher": "spotifyd (opcjonalny)"}
                return {"ok": False, "error": "Nie znaleziono Spotify Flatpak ani spotifyd"}
            except Exception as e:
                return {"ok": False, "error": str(e)[:120]}
        if act == "stop":
            try:
                pw, _ = self._resolve_user_context()
                sol_unit = os.path.join(pw.pw_dir, ".config", "systemd", "user", "commhub-soloist.service")
                if os.path.isfile(sol_unit):
                    self._run_as_deck_user(["systemctl", "--user", "stop", "commhub-soloist.service"], timeout=4.0)
                unit_path = os.path.join(pw.pw_dir, ".config", "systemd", "user", "commhub-spotifyd.service")
                if os.path.isfile(unit_path):
                    self._run_as_deck_user(["systemctl", "--user", "stop", "commhub-spotifyd.service"], timeout=4.0)
            except Exception:
                pass
            try:
                self._run_as_deck_user(["pkill", "-x", "soloist"], timeout=1.5)
            except Exception:
                pass
            for bus in self._find_all_local_spotify_buses():
                try:
                    self._run_as_deck_user(
                        ["gdbus", "call", "--session", "--dest", bus, "--object-path", "/org/mpris/MediaPlayer2", "--method", "org.mpris.MediaPlayer2.Quit"],
                        timeout=2.0,
                    )
                except Exception:
                    pass
            try:
                self._run_as_deck_user(["pkill", "-x", "spotifyd"], timeout=1.5)
            except Exception:
                pass
            try:
                self._run_as_deck_user(["flatpak", "kill", "com.spotify.Client"], timeout=2.5)
            except Exception:
                pass
            return {"ok": True, "stopped": True}

        sol = self._get_soloist_meta()
        if sol["active"] and sol["installed"]:
            if act in ("play_pause", "next", "prev"):
                if act == "play_pause":
                    pb = self._read_soloist_playback(sol)
                    sub = "pause" if pb and pb.get("playing") else "play"
                else:
                    sub = act
                r = self._run_as_deck_user([sol["binPath"], "ctl", sub, "--data-dir", sol["dataDir"]], timeout=2.0)
                if r.returncode == 0:
                    return {"ok": True, "action": act}
            elif act == "volume_delta":
                pb = self._read_soloist_playback(sol) or {}
                cur = int(pb.get("volume", 85) or 85)
                target = max(0, min(100, cur + int(p.get("delta", 0) or 0)))
                r = self._run_as_deck_user([sol["binPath"], "ctl", "volume", str(target), "--data-dir", sol["dataDir"]], timeout=2.0)
                if r.returncode == 0:
                    return {"ok": True, "action": act, "volume": target}

        best = self._find_best_local_spotify_player()
        if not best:
            return {"ok": False, "error": "Lokalny Spotify nie jest uruchomiony"}
        bus = best["bus"]
        if act in ("play_pause", "next", "prev"):
            method = {"play_pause": "PlayPause", "next": "Next", "prev": "Previous"}[act]
            r = self._run_as_deck_user(
                ["gdbus", "call", "--session", "--dest", bus, "--object-path", "/org/mpris/MediaPlayer2", "--method", f"org.mpris.MediaPlayer2.Player.{method}"],
                timeout=2.0,
            )
            return {"ok": r.returncode == 0, "action": act}
        if act == "volume_delta":
            st = best.get("mpris") or {}
            cur = int(st.get("volume", 100) or 100)
            target = max(0, min(100, cur + int(p.get("delta", 0) or 0)))
            r = self._run_as_deck_user(
                ["gdbus", "call", "--session", "--dest", bus, "--object-path", "/org/mpris/MediaPlayer2", "--method", "org.freedesktop.DBus.Properties.Set", "org.mpris.MediaPlayer2.Player", "Volume", f"<double {target / 100:.2f}>"],
                timeout=2.0,
            )
            return {"ok": r.returncode == 0, "action": act, "volume": target}
        return {"ok": False, "error": f"Nieobsługiwana akcja MPRIS: {act}"}

    async def spotify_action(self, action, params=None):
        act = str(action or "").strip().lower()
        payload = {"action": act}
        if isinstance(params, dict):
            for k in ("href", "name", "uri", "deviceId", "delta", "volume", "includePlaylists"):
                if k in params and params[k] is not None:
                    payload[k] = params[k]
        try:
            res = await asyncio.to_thread(self._http_post_json, "/api/spotify/action", payload, 6.0)
            self._last_state_sig = None
            return res
        except Exception as e:
            if self._is_local_host() and act in ("start", "stop", "open_flatpak", "refresh", "play_pause", "next", "prev", "volume_delta"):
                return await asyncio.to_thread(self._run_local_spotify_mpris_action, act, params)
            return {"ok": False, "error": str(e)}

    async def spellcheck_text(self, text=""):
        if not self.settings.get("spellcheck_enabled", True):
            return {"ok": True, "disabled": True, "engine": "disabled", "issues": []}
        raw = str(text or "")[:1500]
        if len(raw.strip()) < 2:
            return {"ok": True, "engine": "none", "issues": []}
        custom_words = list(self.settings.get("spellcheck_custom_words") or [])
        custom_set = {str(w).strip().lower() for w in custom_words if str(w).strip()}
        try:
            res = await asyncio.to_thread(
                self._http_post_json, "/api/spellcheck", {"text": raw}, 2.5
            )
            if isinstance(res, dict) and res.get("ok") and isinstance(res.get("issues"), list):
                filtered = [
                    it for it in res["issues"]
                    if isinstance(it, dict) and str(it.get("word") or "").lower() not in custom_set
                ]
                return {"ok": True, "engine": str(res.get("engine") or "api"), "issues": filtered[:8]}
        except Exception:
            pass
        return await asyncio.to_thread(spellcheck_text_local, raw, custom_words)

    async def add_spellcheck_word(self, word=""):
        clean = str(word or "").strip()[:48]
        if not clean:
            return {"ok": False, "error": "Brak słowa"}
        words = list(self.settings.get("spellcheck_custom_words") or [])
        if not any(str(w).lower() == clean.lower() for w in words):
            words.append(clean)
            self.settings["spellcheck_custom_words"] = words[-500:]
            try:
                self._save_settings()
            except Exception:
                pass
        try:
            await asyncio.to_thread(
                self._http_post_json, "/api/spellcheck/add-word", {"word": clean}, 3.0
            )
        except Exception:
            pass
        return {"ok": True, "word": clean}

    async def get_audio_mix(self):
        if self._is_local_host():
            mix = clamp_audio_mix(self.settings.get("audio_mix", 0))
            vols = compute_mix_volumes(mix)
            inputs, err = await asyncio.to_thread(self._list_local_sink_inputs)
            if inputs is None:
                return {"ok": False, **vols, "discordStreams": 0, "gameStreams": 0, "error": err or "Brak pactl"}
            d_cnt = sum(1 for e in inputs if classify_sink_input(e) == "discord")
            g_cnt = sum(1 for e in inputs if classify_sink_input(e) == "game")
            self._audio_mix_state = {**vols, "discordStreams": d_cnt, "gameStreams": g_cnt}
            return {"ok": True, **self._audio_mix_state}
        try:
            res = await asyncio.to_thread(self._http_get_json, "/api/audio/mix", 4.0)
            if isinstance(res, dict):
                return res
            return {"ok": False, "error": "Invalid response"}
        except Exception as e:
            return {"ok": False, **compute_mix_volumes(self.settings.get("audio_mix", 0)), "discordStreams": 0, "gameStreams": 0, "error": str(e)}

    async def set_audio_mix(self, mix=0):
        val = clamp_audio_mix(mix)
        self.settings["audio_mix"] = val
        try:
            self._save_settings()
        except Exception:
            pass
        if self._is_local_host():
            res = await asyncio.to_thread(self._apply_local_audio_mix, val)
            try:
                await asyncio.to_thread(self._http_post_json, "/api/audio/mix", {"mix": val}, 3.0)
            except Exception:
                pass
            self._last_state_sig = None
            return res
        try:
            res = await asyncio.to_thread(self._http_post_json, "/api/audio/mix", {"mix": val}, 4.0)
            if isinstance(res, dict):
                self._audio_mix_state = {
                    **compute_mix_volumes(val),
                    "discordStreams": int(res.get("discordStreams", 0) or 0),
                    "gameStreams": int(res.get("gameStreams", 0) or 0),
                }
            self._last_state_sig = None
            return res
        except Exception as e:
            return {"ok": False, **compute_mix_volumes(val), "discordStreams": 0, "gameStreams": 0, "error": str(e)}

    async def toggle_dnd(self):
        try:
            res = await asyncio.to_thread(self._http_post_json, "/api/dnd", {"enabled": "toggle"})
            self._last_state_sig = None
            return res
        except Exception as e:
            return {"ok": False, "error": str(e)}

    async def open_service(self, service):
        try:
            return await asyncio.to_thread(
                self._http_post_json,
                "/api/open/service",
                {"service": str(service or "").strip().lower(), "openUnread": True},
            )
        except Exception as e:
            return {"ok": False, "error": str(e)}

    async def open_latest(self):
        try:
            return await asyncio.to_thread(self._http_post_json, "/api/open/latest", {})
        except Exception as e:
            return {"ok": False, "error": str(e)}

    async def get_chat_messages(self, service, chat_id="", chat_name="", limit=20):
        svc = str(service or "").strip().lower()
        if not svc:
            return {"ok": False, "error": "Brak nazwy usługi", "messages": []}
        try:
            safe_limit = max(5, min(50, int(limit or 20)))
        except Exception:
            safe_limit = 20
        payload = {
            "service": svc,
            "chatId": str(chat_id or "").strip(),
            "chatName": str(chat_name or "").strip(),
            "limit": safe_limit,
        }
        try:
            res = await asyncio.to_thread(
                self._http_post_json, "/api/chat/messages", payload, 10.0
            )
            res = await asyncio.to_thread(self._hydrate_message_images, res)
            self._last_state_sig = None
            return res
        except Exception as e:
            return {"ok": False, "error": str(e), "messages": []}

    async def send_chat_message(self, service, text, chat_id="", chat_name=""):
        svc = str(service or "").strip().lower()
        msg = str(text or "").strip()
        if not svc:
            return {"ok": False, "sent": False, "error": "Brak nazwy usługi"}
        if not msg:
            return {"ok": False, "sent": False, "error": "Treść wiadomości jest pusta"}
        payload = {
            "service": svc,
            "chatId": str(chat_id or "").strip(),
            "chatName": str(chat_name or "").strip(),
            "text": msg,
        }
        try:
            res = await asyncio.to_thread(
                self._http_post_json, "/api/chat/send", payload, 12.0
            )
            res = await asyncio.to_thread(self._hydrate_message_images, res)
            self._last_state_sig = None
            return res
        except Exception as e:
            return {"ok": False, "sent": False, "error": str(e)}

    async def set_service_decky_enabled(self, service_id, enabled):
        sid = str(service_id or "").strip().lower()
        if not sid:
            return dict(self.settings)
        disabled = {str(x).strip().lower() for x in (self.settings.get("disabled_services") or [])}
        if enabled:
            disabled.discard(sid)
        else:
            disabled.add(sid)
        self.settings["disabled_services"] = sorted(disabled)
        self._save_settings()
        self._last_state_sig = None
        return dict(self.settings)

    async def hide_chat(self, service, chat_id="", chat_name=""):
        svc = str(service or "").strip().lower()
        cid = str(chat_id or "").strip()
        cname = str(chat_name or "").strip()
        if not svc or (not cid and not cname):
            return dict(self.settings)
        key = self._chat_hidden_key(svc, cid, cname)
        hidden = list(self.settings.get("hidden_chats") or [])
        if not any(isinstance(i, dict) and i.get("key") == key for i in hidden):
            hidden.append({"key": key, "service": svc, "chatId": cid, "chatName": cname or cid})
        self.settings["hidden_chats"] = hidden
        self._save_settings()
        self._last_state_sig = None
        return dict(self.settings)

    async def unhide_chat(self, key):
        target_key = str(key or "").strip()
        hidden = [
            i
            for i in (self.settings.get("hidden_chats") or [])
            if isinstance(i, dict) and i.get("key") != target_key
        ]
        self.settings["hidden_chats"] = hidden
        self._save_settings()
        self._last_state_sig = None
        return dict(self.settings)

    async def toggle_commhub_service(self, service_id, enabled, mode="gaming"):
        sid = str(service_id or "").strip()
        if not sid:
            return {"ok": False, "error": "Brak service_id"}
        m = str(mode or "gaming").strip().lower()
        if m not in ("gaming", "desktop", "both"):
            m = "gaming"
        try:
            res = await asyncio.to_thread(
                self._http_post_json,
                "/api/service/toggle",
                {"serviceId": sid, "enabled": bool(enabled), "mode": m},
                8.0,
            )
            self._last_state_sig = None
            return res
        except Exception as e:
            return {"ok": False, "error": str(e)}

    async def wake_service(self, service_id, reload=False):
        sid = str(service_id or "").strip()
        if not sid:
            return {"ok": False, "error": "Brak service_id"}
        try:
            res = await asyncio.to_thread(
                self._http_post_json,
                "/api/service/wake",
                {"serviceId": sid, "reload": bool(reload)},
                6.0,
            )
            self._last_state_sig = None
            return res
        except Exception as e:
            return {"ok": False, "error": str(e)}

    async def discord_action(self, action, params=None):
        body = {"action": str(action or "").strip().lower()}
        if isinstance(params, dict):
            body.update(params)
        try:
            res = await asyncio.to_thread(self._http_post_json, "/api/discord/action", body)
            self._last_state_sig = None
            return res
        except Exception as e:
            return {"ok": False, "error": str(e)}

    async def list_discord_share_sources(self):
        try:
            res = await asyncio.to_thread(self._http_get_json, "/api/discord/windows?lite=1", 6.0)
            if isinstance(res, dict):
                return {
                    "ok": bool(res.get("ok", True)),
                    "detectedGame": res.get("detectedGame"),
                    "screens": [
                        {"id": str(s.get("id") or ""), "name": str(s.get("name") or "")}
                        for s in (res.get("screens") or [])
                        if isinstance(s, dict) and s.get("id")
                    ],
                    "windows": [
                        {"id": str(w.get("id") or ""), "name": str(w.get("name") or "")}
                        for w in (res.get("windows") or [])[:15]
                        if isinstance(w, dict) and w.get("id")
                    ],
                }
            return {"ok": False, "screens": [], "windows": [], "error": "Nieprawidłowa odpowiedź API"}
        except Exception as e:
            return {"ok": False, "screens": [], "windows": [], "error": str(e)}

    def _steam_userdata_dirs(self):
        pw, _ = self._resolve_user_context()
        home = pw.pw_dir
        candidates = [
            os.path.join(home, ".local", "share", "Steam", "userdata"),
            os.path.join(home, ".steam", "steam", "userdata"),
            os.path.join(home, ".steam", "debian-installation", "userdata"),
        ]
        found = []
        seen_real = set()
        for c in candidates:
            if not os.path.isdir(c):
                continue
            rp = os.path.realpath(c)
            if rp not in seen_real:
                seen_real.add(rp)
                found.append(rp)
        return found

    def _resolve_steam_game_name(self, steam_root, app_id):
        aid = str(app_id or "").strip()
        if not aid or not aid.isdigit():
            return f"Gra ({aid})" if aid else "Steam"
        if aid in self._steam_app_names:
            return self._steam_app_names[aid]
        name = f"AppID {aid}"
        manifest = os.path.join(steam_root, "steamapps", f"appmanifest_{aid}.acf")
        try:
            if os.path.isfile(manifest):
                with open(manifest, "r", encoding="utf-8", errors="ignore") as f:
                    txt = f.read(8192)
                m = re.search(r'"name"\s+"([^"]+)"', txt)
                if m and m.group(1).strip():
                    name = m.group(1).strip()
        except Exception:
            pass
        self._steam_app_names[aid] = name
        return name

    def _read_screenshot_thumb_data_url(self, shot_path):
        thumb_path = os.path.join(os.path.dirname(shot_path), "thumbnails", os.path.basename(shot_path))
        target = thumb_path if os.path.isfile(thumb_path) else shot_path
        ext = os.path.splitext(target)[1].lower()
        mime = "image/png" if ext == ".png" else ("image/webp" if ext == ".webp" else "image/jpeg")
        try:
            sz = os.path.getsize(target)
            if sz > 0 and (target == thumb_path or sz <= 250 * 1024):
                with open(target, "rb") as f:
                    raw = f.read(400 * 1024)
                return f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"
        except Exception:
            pass
        try:
            from PIL import Image
            with Image.open(shot_path) as im:
                im = im.convert("RGB")
                im.thumbnail((320, 180))
                buf = io.BytesIO()
                im.save(buf, format="JPEG", quality=75)
                return f"data:image/jpeg;base64,{base64.b64encode(buf.getvalue()).decode('ascii')}"
        except Exception:
            return ""

    def _scan_steam_screenshots_sync(self, limit=12):
        safe_limit = max(1, min(24, int(limit or 12)))
        entries = []
        allowed_exts = (".jpg", ".jpeg", ".png", ".webp")
        for ud in self._steam_userdata_dirs():
            steam_root = os.path.dirname(ud)
            try:
                user_ids = os.listdir(ud)
            except Exception:
                continue
            for uid in user_ids:
                remote_dir = os.path.join(ud, uid, "760", "remote")
                if not os.path.isdir(remote_dir):
                    continue
                try:
                    app_ids = os.listdir(remote_dir)
                except Exception:
                    continue
                for aid in app_ids:
                    shots_dir = os.path.join(remote_dir, aid, "screenshots")
                    if not os.path.isdir(shots_dir):
                        continue
                    try:
                        files = os.listdir(shots_dir)
                    except Exception:
                        continue
                    for fn in files:
                        if not fn.lower().endswith(allowed_exts):
                            continue
                        full = os.path.join(shots_dir, fn)
                        if not os.path.isfile(full):
                            continue
                        try:
                            st = os.stat(full)
                        except Exception:
                            continue
                        entries.append((st.st_mtime, st.st_size, full, fn, aid, steam_root))

        entries.sort(key=lambda x: x[0], reverse=True)
        out = []
        for mtime, size_bytes, full, fn, aid, steam_root in entries[:safe_limit]:
            dt = datetime.datetime.fromtimestamp(mtime)
            out.append(
                {
                    "path": full,
                    "filename": fn,
                    "appId": str(aid),
                    "gameName": self._resolve_steam_game_name(steam_root, aid),
                    "timestamp": int(mtime * 1000),
                    "timeLabel": dt.strftime("%d.%m %H:%M"),
                    "sizeBytes": int(size_bytes),
                    "thumbDataUrl": self._read_screenshot_thumb_data_url(full),
                }
            )
        return out

    async def list_steam_screenshots(self, limit=12):
        try:
            shots = await asyncio.to_thread(self._scan_steam_screenshots_sync, limit)
            return {"ok": True, "screenshots": shots}
        except Exception as e:
            return {"ok": False, "screenshots": [], "error": str(e)}

    async def send_steam_screenshot(self, service, screenshot_path, chat_id="", chat_name="", caption=""):
        svc = str(service or "").strip().lower()
        raw_path = str(screenshot_path or "").strip()
        if not svc:
            return {"ok": False, "sent": False, "error": "Brak nazwy usługi"}
        if not raw_path:
            return {"ok": False, "sent": False, "error": "Brak ścieżki zrzutu ekranu"}
        real_path = os.path.realpath(raw_path)
        allowed_roots = self._steam_userdata_dirs()
        in_steam = any(real_path.startswith(r + os.sep) for r in allowed_roots)
        if not in_steam or (os.sep + "screenshots" + os.sep) not in real_path:
            return {"ok": False, "sent": False, "error": "Niedozwolona ścieżka pliku"}
        ext = os.path.splitext(real_path)[1].lower()
        if ext not in (".jpg", ".jpeg", ".png", ".webp"):
            return {"ok": False, "sent": False, "error": "Nieobsługiwany format obrazu"}
        if not os.path.isfile(real_path):
            return {"ok": False, "sent": False, "error": "Nie znaleziono pliku zrzutu ekranu"}
        sz = os.path.getsize(real_path)
        if sz <= 0 or sz > 15 * 1024 * 1024:
            return {"ok": False, "sent": False, "error": "Plik jest pusty lub przekracza 15 MB"}
        try:
            payload = {
                "service": svc,
                "chatId": str(chat_id or "").strip(),
                "chatName": str(chat_name or "").strip(),
                "caption": str(caption or "").strip(),
            }
            if self._is_local():
                payload["filePath"] = real_path
            else:
                with open(real_path, "rb") as f:
                    payload["imageBase64"] = base64.b64encode(f.read()).decode("ascii")
            res = await asyncio.to_thread(
                self._http_post_json, "/api/chat/send-image", payload, 25.0
            )
            res = await asyncio.to_thread(self._hydrate_message_images, res)
            self._last_state_sig = None
            return res
        except Exception as e:
            return {"ok": False, "sent": False, "error": str(e)}

    async def set_power_profile(self, profile="auto"):
        prof = str(profile or "auto").strip().lower()
        if prof not in ("auto", "battery", "performance"):
            return {"ok": False, "error": "Nieprawidłowy profil zasilania"}
        try:
            res = await asyncio.to_thread(
                self._http_post_json, "/api/power/profile", {"profile": prof}, 5.0
            )
            self._last_state_sig = None
            return res
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def _read_local_spotify_gamepad_log(self, max_lines=15):
        pw, _ = self._resolve_user_context()
        log_path = os.path.join(pw.pw_dir, ".config", "commhub", "spotify-gamepad.log")
        try:
            if os.path.isfile(log_path):
                with open(log_path, "r", encoding="utf-8", errors="ignore") as f:
                    lines = [ln.rstrip("\r\n") for ln in f.readlines() if ln.strip()]
                return log_path, lines[-max(1, min(60, int(max_lines or 15))):]
        except Exception:
            pass
        return log_path, []

    async def get_service_diagnostics(self):
        log_path, log_tail = await asyncio.to_thread(self._read_local_spotify_gamepad_log, 15)
        fallback_sg = {
            "mode": "local",
            "localLauncher": "",
            "gamepadBridgeActive": False,
            "soloistActive": False,
            "logPath": log_path,
            "logTail": log_tail,
        }
        try:
            res = await asyncio.to_thread(self._http_get_json, "/api/debug/services", 6.0)
            if isinstance(res, dict):
                if not isinstance(res.get("spotifyGamepad"), dict):
                    res["spotifyGamepad"] = fallback_sg
                return res
            return {"ok": False, "services": [], "events": [], "spotifyGamepad": fallback_sg, "error": "Nieprawidłowa odpowiedź"}
        except Exception as e:
            return {"ok": False, "services": [], "events": [], "spotifyGamepad": fallback_sg, "error": str(e)}

    async def test_call(self, service="discord", caller="Jan Testowy"):
        try:
            return await asyncio.to_thread(
                self._http_post_json,
                "/api/call/test",
                {"service": str(service or "discord"), "callerName": str(caller or "Jan Testowy"), "durationSec": 15},
            )
        except Exception as e:
            return {"ok": False, "error": str(e)}

    async def control_local_service(self, action):
        act = str(action or "").strip().lower()
        if act not in ALLOWED_LOCAL_ACTIONS:
            return {"ok": False, "error": "Unsupported service action"}
        if not self._is_local_host():
            return {"ok": False, "error": "Available only for local host 127.0.0.1"}
        try:
            if act in ("start", "restart"):
                try:
                    await asyncio.to_thread(
                        self._run_as_deck_user,
                        ["systemctl", "--user", "reset-failed", "commhub.service"],
                        3.0,
                    )
                except Exception:
                    pass
            r = await asyncio.to_thread(
                self._run_as_deck_user,
                ["systemctl", "--user", act, "commhub.service"],
                10.0,
            )
            if act == "stop":
                self._user_stopped_local = True
                self._last_good_snap = None
                self._consecutive_failures = self._max_failures_before_disconnect
            elif act in ("start", "restart"):
                self._user_stopped_local = False
                if r.returncode == 0:
                    self._consecutive_failures = 0
            self._last_state_sig = None
            self._service_active_cache = (0.0, None)
            return {
                "ok": r.returncode == 0,
                "action": act,
                "active": self._check_local_service_active(force=True),
                "error": (r.stderr or r.stdout or "").strip(),
            }
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def _read_update_log_tail(self, log_path, max_lines=6):
        try:
            if not os.path.isfile(log_path):
                return []
            with open(log_path, "r", encoding="utf-8", errors="replace") as f:
                lines = [ln.strip() for ln in f.read().splitlines() if ln.strip()]
            return lines[-max_lines:]
        except Exception:
            return []

    def _decky_needs_sudo(self):
        if os.geteuid() == 0:
            return False
        try:
            pw, _ = self._resolve_user_context()
            plugins_dir = os.path.join(pw.pw_dir, "homebrew", "plugins")
            return bool(os.path.isdir(plugins_dir) and not os.access(plugins_dir, os.W_OK))
        except Exception:
            return False

    def _can_passwordless_sudo(self):
        try:
            r = subprocess.run(["sudo", "-n", "true"], capture_output=True, timeout=2.0)
            return r.returncode == 0
        except Exception:
            return False

    def _verify_sudo_password(self, password):
        if not isinstance(password, str) or not password:
            return False
        try:
            env = dict(os.environ)
            env["LC_ALL"] = "C"
            r = subprocess.run(
                ["sudo", "-S", "-k", "-v"],
                input=f"{password}\n",
                text=True,
                capture_output=True,
                timeout=5.0,
                env=env,
            )
            return r.returncode == 0
        except Exception:
            return False

    async def check_updates(self):
        repo = self._sanitize_repo(self.settings.get("update_repo", DEFAULT_GITHUB_REPO))
        local_commhub = await asyncio.to_thread(self._get_local_commhub_version)
        pw, _ = self._resolve_user_context()
        commhub_installed = os.path.isfile(os.path.join(pw.pw_dir, "CommHub", "package.json")) or bool(local_commhub)
        decky_needs_sudo = self._decky_needs_sudo()
        try:
            branches = await asyncio.to_thread(self._resolve_github_branches, repo)
            branch, ch_text, _ = await asyncio.to_thread(
                self._fetch_github_file, repo, branches, "install_commhub.sh", 15.0
            )
            remote_commhub = self._parse_ver(ch_text, "COMMHUB_VERSION")
            remote_decky = ""
            try:
                _, dk_text, _ = await asyncio.to_thread(
                    self._fetch_github_file, repo, [branch], "install_decky_commhub.sh", 15.0
                )
                remote_decky = self._parse_ver(dk_text, "PLUGIN_VERSION")
            except Exception:
                remote_decky = ""

            commhub_avail = bool(
                remote_commhub and (not local_commhub or self._cmp_ver(remote_commhub, local_commhub) > 0)
            )
            decky_avail = bool(remote_decky and self._cmp_ver(remote_decky, PLUGIN_VERSION) > 0)
            return {
                "ok": True,
                "repo": repo,
                "branch": branch,
                "commhubInstalled": commhub_installed,
                "deckyNeedsSudo": decky_needs_sudo,
                "localDeckyVersion": PLUGIN_VERSION,
                "remoteDeckyVersion": remote_decky,
                "deckyUpdateAvailable": decky_avail,
                "localCommhubVersion": local_commhub,
                "remoteCommhubVersion": remote_commhub,
                "commhubUpdateAvailable": commhub_avail,
                "anyUpdateAvailable": bool(commhub_avail or decky_avail),
                "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "error": "",
            }
        except Exception as e:
            return {
                "ok": False,
                "repo": repo,
                "branch": "",
                "commhubInstalled": commhub_installed,
                "deckyNeedsSudo": decky_needs_sudo,
                "localDeckyVersion": PLUGIN_VERSION,
                "remoteDeckyVersion": "",
                "deckyUpdateAvailable": False,
                "localCommhubVersion": local_commhub,
                "remoteCommhubVersion": "",
                "commhubUpdateAvailable": False,
                "anyUpdateAvailable": False,
                "error": str(e)[:180],
            }

    async def get_update_status(self):
        pw, _ = self._resolve_user_context()
        update_dir = os.path.join(pw.pw_dir, ".config", "commhub")
        status_path = os.path.join(update_dir, "update-status.json")
        log_path = os.path.join(update_dir, "update.log")
        tail = await asyncio.to_thread(self._read_update_log_tail, log_path, 6)
        decky_needs_sudo = self._decky_needs_sudo()
        try:
            if os.path.isfile(status_path):
                with open(status_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, dict):
                    return {"ok": True, **data, "deckyNeedsSudo": decky_needs_sudo, "tail": tail}
        except Exception:
            pass
        return {"ok": True, "state": "idle", "deckyNeedsSudo": decky_needs_sudo, "tail": tail}

    def _spawn_runner_unit(self, runner_path, unit_name):
        is_root = os.geteuid() == 0
        cmd = ["systemd-run"]
        if not is_root:
            cmd.append("--user")
        cmd.extend([f"--unit={unit_name}", "--collect", "--no-block", "/bin/bash", runner_path])
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=5.0)
            if r.returncode == 0:
                return "systemd-run"
            decky.logger.warning(f"systemd-run failed ({r.returncode}): {(r.stderr or '').strip()[:180]}")
        except Exception as e:
            decky.logger.warning(f"systemd-run unavailable: {e}")
        subprocess.Popen(
            ["/bin/bash", runner_path],
            start_new_session=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL,
        )
        return "popen"

    async def run_update(self, target="both", sudo_password=""):
        tgt = str(target or "both").strip().lower()
        if tgt not in ("commhub", "decky", "both"):
            return {"ok": False, "error": f"Nieprawidłowy cel aktualizacji: {tgt}"}

        repo = self._sanitize_repo(self.settings.get("update_repo", DEFAULT_GITHUB_REPO))
        pw, env = self._resolve_user_context()
        update_dir = os.path.join(pw.pw_dir, ".config", "commhub")
        log_path = os.path.join(update_dir, "update.log")
        status_path = os.path.join(update_dir, "update-status.json")

        needs_sudo = (tgt in ("decky", "both")) and self._decky_needs_sudo()
        use_askpass = False
        clean_pwd = ""
        if needs_sudo:
            clean_pwd = str(sudo_password or "")
            if not clean_pwd:
                if not await asyncio.to_thread(self._can_passwordless_sudo):
                    return {
                        "ok": False,
                        "needsSudoPassword": True,
                        "error": "Katalog wtyczek Decky wymaga hasła sudo — wpisz hasło w polu powyżej i kliknij ponownie.",
                    }
            else:
                if not await asyncio.to_thread(self._verify_sudo_password, clean_pwd):
                    clean_pwd = ""
                    return {
                        "ok": False,
                        "needsSudoPassword": True,
                        "error": "Nieprawidłowe hasło sudo — spróbuj ponownie.",
                    }
                use_askpass = True

        ch_path = ""
        dk_path = ""
        askpass_path = ""
        runner_path = ""

        def _cleanup_temps():
            for p in (askpass_path, ch_path, dk_path, runner_path):
                if p and os.path.exists(p):
                    try:
                        os.remove(p)
                    except Exception:
                        pass

        try:
            branches = await asyncio.to_thread(self._resolve_github_branches, repo)
            ts = int(time.time())
            selected_branch = branches[0] if branches else "main"

            if tgt in ("commhub", "both"):
                b, ch_text, _ = await asyncio.to_thread(
                    self._fetch_github_file, repo, branches, "install_commhub.sh", 30.0
                )
                selected_branch = b
                if (
                    not ch_text.startswith("#!/")
                    or len(ch_text) < 10000
                    or not self._has_exact_marker_line(ch_text, COMMHUB_ARCHIVE_MARKER)
                ):
                    return {"ok": False, "error": "Pobrany install_commhub.sh jest nieprawidłowy"}
                ch_path = f"/tmp/commhub-decky-upd-{ts}-commhub.sh"
                with open(ch_path, "w", encoding="utf-8") as f:
                    f.write(ch_text)
                os.chmod(ch_path, 0o700)

            if tgt in ("decky", "both"):
                b, dk_text, _ = await asyncio.to_thread(
                    self._fetch_github_file, repo, [selected_branch] + branches, "install_decky_commhub.sh", 30.0
                )
                selected_branch = b
                if (
                    not dk_text.startswith("#!/")
                    or len(dk_text) < 5000
                    or not self._has_exact_marker_line(dk_text, DECKY_ARCHIVE_MARKER)
                ):
                    _cleanup_temps()
                    return {"ok": False, "error": "Pobrany install_decky_commhub.sh jest nieprawidłowy"}
                dk_path = f"/tmp/commhub-decky-upd-{ts}-decky.sh"
                with open(dk_path, "w", encoding="utf-8") as f:
                    f.write(dk_text)
                os.chmod(dk_path, 0o700)

            if use_askpass and clean_pwd:
                askpass_path = f"/tmp/commhub-decky-askpass-{ts}.sh"
                with open(askpass_path, "w", encoding="utf-8") as f:
                    f.write(f"#!/usr/bin/env bash\nprintf '%s\\n' {shlex.quote(clean_pwd)}\n")
                os.chmod(askpass_path, 0o700)
            clean_pwd = ""

            os.makedirs(update_dir, exist_ok=True)
            is_root = os.geteuid() == 0
            runner_path = f"/tmp/commhub-decky-runner-{ts}.sh"
            trap_targets = " ".join(
                [shlex.quote(p) for p in (askpass_path, ch_path, dk_path) if p] + ['"$0"']
            )
            lines = [
                "#!/usr/bin/env bash",
                "set -u",
                f"trap 'rm -f {trap_targets} 2>/dev/null || true' EXIT",
                f"LOG_PATH={shlex.quote(log_path)}",
                f"STATUS_PATH={shlex.quote(status_path)}",
                f"REPO={shlex.quote(repo)}",
                f"BRANCH={shlex.quote(selected_branch)}",
                f"TARGET={shlex.quote(tgt)}",
                f"DECK_HOME={shlex.quote(pw.pw_dir)}",
                f"DECK_USER={shlex.quote(pw.pw_name)}",
                f"XDG_RT={shlex.quote(env.get('XDG_RUNTIME_DIR', ''))}",
                f"DBUS_ADDR={shlex.quote(env.get('DBUS_SESSION_BUS_ADDRESS', ''))}",
                "export PATH=\"$DECK_HOME/CommHub/runtime/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PATH\"",
                "export DECKY_HOME=\"$DECK_HOME\"",
            ]
            if askpass_path:
                lines.append(f"export SUDO_ASKPASS={shlex.quote(askpass_path)}")
            lines.extend([
                "write_status() {",
                "  local st=\"$1\" step=\"$2\" rc=\"${3:-0}\"",
                "  cat << EOF > \"${STATUS_PATH}.tmp\"",
                "{",
                "  \"state\": \"${st}\",",
                "  \"target\": \"${TARGET}\",",
                "  \"repo\": \"${REPO}\",",
                "  \"branch\": \"${BRANCH}\",",
                "  \"step\": \"${step}\",",
                "  \"exitCode\": ${rc},",
                "  \"updatedAt\": \"$(date -Is)\",",
                "  \"logPath\": \"${LOG_PATH}\"",
                "}",
                "EOF",
                "  mv -f \"${STATUS_PATH}.tmp\" \"$STATUS_PATH\" 2>/dev/null || true",
            ])
            if is_root and pw.pw_uid != 0:
                lines.append("  chown \"$DECK_USER:\" \"$STATUS_PATH\" 2>/dev/null || true")
            lines.extend([
                "}",
                "sleep 1",
                "mkdir -p \"$(dirname \"$LOG_PATH\")\"",
                "echo \"==============================================================\" >> \"$LOG_PATH\"",
                "echo \"[Decky CommHub Updater] $(date -Is) Start target=${TARGET} repo=${REPO}@${BRANCH}\" >> \"$LOG_PATH\"",
            ])
            if is_root and pw.pw_uid != 0:
                lines.append("chown \"$DECK_USER:\" \"$LOG_PATH\" 2>/dev/null || true")
            lines.append("RC=0")
            if ch_path:
                lines.append(f"CH_SCRIPT={shlex.quote(ch_path)}")
                lines.append("write_status \"running\" \"Instalacja / aktualizacja CommHub...\" 0")
                if is_root and pw.pw_uid != 0:
                    lines.append(
                        "su -s /bin/bash \"$DECK_USER\" -c "
                        "\"PATH='$PATH' HOME='$DECK_HOME' XDG_RUNTIME_DIR='$XDG_RT' DBUS_SESSION_BUS_ADDRESS='$DBUS_ADDR' bash '$CH_SCRIPT'\" >> \"$LOG_PATH\" 2>&1 || RC=$?"
                    )
                else:
                    lines.append(
                        "HOME=\"$DECK_HOME\" XDG_RUNTIME_DIR=\"$XDG_RT\" DBUS_SESSION_BUS_ADDRESS=\"$DBUS_ADDR\" bash \"$CH_SCRIPT\" >> \"$LOG_PATH\" 2>&1 || RC=$?"
                    )
            if dk_path:
                lines.append(f"DK_SCRIPT={shlex.quote(dk_path)}")
                lines.append("write_status \"running\" \"Budowanie i instalacja wtyczki Decky...\" \"$RC\"")
                lines.append("DECKY_HOME=\"$DECK_HOME\" bash \"$DK_SCRIPT\" >> \"$LOG_PATH\" 2>&1 || RC=$?")
            lines.extend([
                "echo \"[Decky CommHub Updater] $(date -Is) Finished rc=$RC\" >> \"$LOG_PATH\"",
                "if [ \"$RC\" -eq 0 ]; then",
                "  write_status \"done\" \"Zakończono pomyślnie\" 0",
                "else",
                "  write_status \"error\" \"Błąd instalacji (sprawdź log)\" \"$RC\"",
                "fi",
            ])
            if is_root and pw.pw_uid != 0:
                lines.append("chown \"$DECK_USER:\" \"$LOG_PATH\" \"$STATUS_PATH\" 2>/dev/null || true")

            with open(runner_path, "w", encoding="utf-8") as f:
                f.write("\n".join(lines) + "\n")
            os.chmod(runner_path, 0o700)

            with open(status_path, "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "state": "running",
                        "target": tgt,
                        "repo": repo,
                        "branch": selected_branch,
                        "step": "Uruchamianie instalatora w tle...",
                        "startedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                        "logPath": log_path,
                    },
                    f,
                    indent=2,
                    ensure_ascii=False,
                )

            method = await asyncio.to_thread(self._spawn_runner_unit, runner_path, f"commhub-decky-upd-{ts}")
            return {
                "ok": True,
                "started": True,
                "target": tgt,
                "repo": repo,
                "branch": selected_branch,
                "logPath": log_path,
                "method": method,
            }
        except Exception as e:
            clean_pwd = ""
            _cleanup_temps()
            return {"ok": False, "error": str(e)[:180]}

    # =========================================================================
    # DECKY LIFECYCLE
    # =========================================================================
    async def _main(self):
        decky.logger.info(f"CommHub Decky plugin starting (target {self._base_url()})")
        self._running = True
        self._poll_task = asyncio.create_task(self._poll_loop())

    async def _unload(self):
        decky.logger.info("CommHub Decky plugin unloading...")
        self._running = False
        if self._poll_task:
            self._poll_task.cancel()
            try:
                await self._poll_task
            except asyncio.CancelledError:
                pass
            self._poll_task = None
