# CommHub v2.10.0 + Decky CommHub v2.14.1 + Stream Deck Neo v1.4.2

Kompletny **kombajn komunikatorów** dla Linuksa (**Fedora / GNOME Wayland** oraz **Steam Deck / SteamOS**) obsługujący **Messenger**, **WhatsApp**, **Discord**, **MS Teams** oraz **Spotify** (oficjalny odbiornik **Spotify Soloist** lub **Spotify Flatpak** z mostkiem pada), działający lekko w tle po starcie systemu, z pełną integracją z wtyczką **Decky Loader** oraz kontrolerem **Stream Deck Neo** (i trybem mobilnym WWW/QR).

---

## 1. Instalacja i aktualizacje

### CommHub (aplikacja desktopowa + usługa w tle — pojedynczy plik all-in-one)
```bash
chmod +x install_commhub.sh
./install_commhub.sh
```
Instaluje aplikację w `~/CommHub` (**v2.10.0**), tworzy skróty `~/bin/commhub`, `~/bin/commhub-ctl`, `~/bin/commhub-spotify`, konfiguruje `systemd --user` (`commhub.service`) oraz automatycznie pobiera przenośny Node.js v20 LTS (na SteamOS bez `sudo` i bez naruszania read-only rootfs).

### Decky CommHub (wtyczka Decky Loader dla Trybu Gamingowego)
```bash
chmod +x install_decky_commhub.sh
./install_decky_commhub.sh
```
Samowystarczalny instalator (**v2.14.1**) wbudowuje projekt [`decky-commhub/`](decky-commhub/), kompiluje `dist/index.js` z użyciem cache `~/.cache/commhub-decky-build` i instaluje wtyczkę w `~/homebrew/plugins/CommHub/`.

### Stream Deck Neo (kontroler fizyczny + mobilny panel WWW/QR)
```bash
chmod +x install_v1.4.2.sh
./install_v1.4.2.sh
```
Aktualne wydanie to **`v1.4.2`** (zachowuje konfigurację `~/StreamDeckNeo/streamdeck_config.json`).

> **Polityka instalatorów:** Historyczne pliki `install_v1.2.3.sh` – `install_v1.4.2.sh` pozostają nienaruszone jako archiwum. Kolejne aktualizacje Stream Deck Neo będą utrzymywane w **jednym stałym pliku instalatora** (analogicznie do `install_commhub.sh` i `install_decky_commhub.sh`), aby nie tworzyć nowych plików `install_vX.Y.Z.sh` przy każdej wersji.

### Aktualizacja z GitHuba w aplikacji
Repozytorium: `https://github.com/coffynerd/CommHub.git`.
- Zarówno z **Ustawień CommHub**, jak i z **Decky → Ustawienia i Aktualizacje** możesz jednym kliknięciem zaktualizować `CommHub`, wtyczkę `Decky` lub oba komponenty naraz (`commhub-ctl update [commhub|decky|both]`).
- Instalacja uruchamia się w osobnej jednostce `systemd-run`, używa `curl -fsSL` oraz zapisuje postęp w `~/.config/commhub/update.log`.
- Przy instalacji/aktualizacji Decky w Trybie Gamingowym (brak `/dev/tty`) hasło administratora podaje się bezpiecznie przez tymczasowy `SUDO_ASKPASS` (`0700`, usuwany natychmiast w `trap EXIT`, nigdy niezapisywany ani nielogowany).

---

## 2. Kluczowe funkcje

### Komunikatory i aplikacja desktopowa (`CommHub v2.10.0`)
- **Obsługiwane usługi:** Messenger, WhatsApp, Discord, MS Teams, Spotify oraz własne aplikacje WWW w izolowanych sesjach (`persist:<id>`).
- **Trwałe sesje po restarcie:** na SteamOS wymusza spójne `--password-store=basic` i przypina `userData` do `~/.config/commhub`, a dla MS Teams promuje sesyjne ciasteczka MSAL/Entra ID i bezpiecznie zapisuje cookies/`localStorage` na `SIGTERM` oraz cyklicznie (`flushStore`).
- **Osobne profile usług Pulpit vs Gra:** każdy komunikator ma niezależne przełączniki **🖥️ Pulpit** (`enabled`) i **🎮 Gra** (`enabledGaming`) — np. MS Teams działa w pełnej aplikacji / na Pulpicie, a pozostaje wyłączony w trakcie gier (`0% CPU/RAM`).
- **Inteligentna detekcja połączeń przychodzących:** pływający dymek `call-toast.html` z przyciskami **Odbierz** / **Odrzuć** dla Discorda, Messengera, WhatsAppa i MS Teams (pełna obsługa polskich znaków, fallback z powiadomień `Notification`, filtr `isMediaViewerContainer` i silne wzorce `CALL_ACCEPT_STRONG_RE`/`CALL_REJECT_STRONG_RE` wykluczające fałszywe alerty w podglądzie zdjęć WhatsApp).
- **Poprawne parsowanie wiadomości i grup (`preload-service.js`):**
  - 6-warstwowe wykrywanie `outgoing` na WhatsApp (`data-id`, klasy `.message-out/.message-in`, ikony statusu/ogonka z pominięciem cytatów, geometria wewnętrznego dymka, zielony kolor tła dark/light, poziome `flex-end`),
  - filtrowanie reakcji i awatarów osób reagujących na Messengerze (`isReactionElement`, strażnik rozmiaru `20–48px` i pozycji po lewej stronie),
  - poprawne `isFlexEndHorizontal` (wyrównanie do dołu w kolumnie nie jest już mylone z wyrównaniem do prawej), detekcja lewego awatara nadawcy (`hasLeftSenderAvatar`), czyszczenie prefiksów tytułu (`Konwersacja zatytułowana ...`) i `pickBestText` priorytetyzujące tekst w dymku,
  - brak rozbitych zdjęć z datą/godziną (`isTimestampOrDateOnly`, `stripTrailingEmbeddedTime`, `postProcessScrapedMessages`): godziny trafiają do pola `time`, daty do separatora `dateLabel`, a duplikaty `[Zdjęcie]` są scalane.
- **Sprawdzanie pisowni PL:** natywne sprawdzanie Chromium (`pl` / `pl+en-US`) z polskim menu kontekstowym PPM oraz moduł [`commhub/spellcheck.js`](commhub/spellcheck.js) (`hunspell pl_PL` + wbudowany słownik offline).
- **Profile powiadomień i DND:** `all` | `work` | `evening` | `gaming` | `silent`, harmonogram cichych godzin (w tym okna nocne `22:00–07:00`), syntezator dźwięków Web Audio per komunikator, wyciszanie pojedynczych czatów oraz galeria ostatnich mediów (`GET /api/media/recent`).
- **Bezpieczeństwo API i kopie zapasowe:** opcjonalny token `apiToken` (`X-CommHub-Token`), restrykcyjny CORS (`localhost`/`127.0.0.1`), eksport/import konfiguracji (`commhub-backup-v1`, domyślnie bez tokenu).

### Steam Deck, SteamOS i wtyczka Decky (`v2.14.1`)
- **Przebudowany widok czatów (`ChatView.tsx`, `AppView.tsx`, `index.tsx`):**
  - moje wiadomości wyraźnie **po prawej** w kolorze komunikatora, przychodzące **po lewej** (na czatach grupowych z kolorowym lewym paskiem autora),
  - **podpisy bezpośrednio pod każdą wiadomością** (na grupach kolorowa kropka + imię/nick + godzina, `Ty • godzina` po prawej),
  - wyśrodkowane **separatory dat** (`dateLabel`) oraz oznaczenie `• 👥 Grupa` w nagłówku,
  - czyste zaokrąglone zdjęcia z powiększaniem po kliknięciu, klikalne linki `http://`/`https://` (`Navigation.NavigateToExternalWeb`), szybkie reakcje emoji (`👍 ❤️ 😂 🔥 👀`), szablony odpowiedzi, wyciszanie i oznaczanie pojedynczego czatu jako przeczytany, wyszukiwarka czatów bez czułości na polskie znaki.
- **Niezawodne wysyłanie zrzutów ekranu Steam z Decky:** lokalnie przesyła bezpośrednią ścieżkę `filePath` (limit `/api/chat/send-image` zwiększony do `20 MB`), a `preload-service.js` wstrzykuje realny obiekt `File` w 4 etapach (`ClipboardEvent('paste')` → `<input type="file">` → `DragEvent('drop')` → `service:trusted-paste-image`) z obsługą ikony `wds-ic-send-filled` i weryfikacją załącznika.
- **Discord w trakcie gry:** wspólny pasek audio `VoiceControlBar` na ekranie głównym i w zakładce Discord (`Wycisz` / `Ogłusz` / `Rozłącz`, zdrowie PipeWire), ulubione (`⭐`) i ostatni kanał głosowy, dzwonienie DM (`📞`), **balans dźwięku `🎮 Gra ↔ 🎙️ Discord`** (`AudioMixControl.tsx` przez PipeWire/`pactl`) oraz udostępnianie ekranu w Gamescope ([`commhub/gamescope-capture.js`](commhub/gamescope-capture.js)).
- **Kontroler, klawiatura i energia:** pełna nawigacja 2D padem po aplikacji i webview (`LB/RB`, `D-Pad`, wirtualny kursor na prawym drążku), klawiatura ekranowa wysuwana wyłącznie na żądanie (`X` w polu tekstowym / przycisk `⌨️`), fix podwójnych znaków SteamOS (`GTK_IM_MODULE=simple`, `XMODIFIERS=@im=none`), automatyczny tryb **Bateria / Ładowarka** z ochroną audio w rozmowach głosowych, brak zużycia zasobów przez ukryte okna podczas gier.
- **Tryb zdalny lub lokalny:** zostaw `127.0.0.1:17321` na Steam Decku albo wpisz IP komputera PC (z `apiHost: "0.0.0.0"` i tokenem API), aby uzyskać 0% obciążenia lokalnego na Decku.

### Spotify (Soloist + Flatpak z padem + lekki pilot w Decky)
- **Oficjalny Spotify Soloist (opcjonalny, 100% zgodny z regulaminem):** zero binarek i zero kluczy w repozytorium/instalatorach. W *Ustawienia → Lekki odbiornik Spotify Soloist* znajdziesz 3-krokowy kreator (`1. Pobierz oficjalnie z soloist-builds.spotifycdn.com / Wskaż plik`, `2. Wklej własny klucz API z developer.spotify.com/dashboard — przekazywany wyłącznie przez stdin`, `3. Uruchom usługę commhub-soloist.service`).
- **Oficjalny Spotify Flatpak (`com.spotify.Client`, domyślny odbiornik, ikona PC):** uruchamiany skryptem `~/bin/commhub-spotify` (także jako skrót `Spotify (Pad / CommHub)` dla Biblioteki Steam) z dostępem do kontrolera (`--filesystem=/run/udev:ro --device=all`), `--user-data-dir=~/.var/app/com.spotify.Client/cache/spotify-cef-cdp` (fix Chromium 146/CEF), fixem podwójnych znaków SteamOS (`GTK_IM_MODULE=simple`, `XMODIFIERS=@im=none`) oraz **stałym mostkiem CDP `--daemon`** ([`commhub/spotify-gamepad-bridge.js`](commhub/spotify-gamepad-bridge.js)) zapewniającym pełną obsługę jak w CommHub: wirtualny kursor SVG (`#commhub-sp-cursor`) z nieliniowym przyspieszeniem i prawdziwym `:hover`/klikami (`Input.dispatchMouseEvent`), LPM (`A`/`RT`/`R3`, dwuklik na utworach), PPM (`LT` — menu kontekstowe), płynne przewijanie jak dwoma palcami (`wheel` lewym drążkiem/panelem), bezkonfliktowe przejmowanie kontroli przez fizyczny touchpad/dotyk (z gestem cofnięcia od lewej krawędzi), zamykanie fokusu D-Pada w menu/dialogach, `Start` → Ekran główny oraz klawiatura ekranowa SteamOS na `X` w polach tekstowych.
- **Podgląd logów pada bez terminala:** w zakładce Spotify w CommHub (`📋 Log pada`) oraz w Decky (`🩺 Diagnostyka usług` → `🎮 Spotify & Pad`).
- **Tryb w CommHub:** przełącznik `spotifyMode` (`web` domyślny vs `remote` lekki pilot MPRIS2 bez `<webview>`). W Decky Spotify pozostaje uśpiony (`0% CPU/RAM`) do momentu uruchomienia przez użytkownika; `commhub-spotifyd.service` jest domyślnie wyłączona (pozostaje opcjonalna przez `commhub-ctl spotifyd start`).

### Stream Deck Neo (`v1.4.2`)
- **Połączenia przychodzące:** podświetlenie bocznych przycisków (zielony `ODBIERZ` / czerwony `ODRZUĆ`), pasek połączenia na ekraniku Infobar oraz automatyczne odciszanie mikrofonu (z wyłączeniem MS Teams).
- **Mobilny Stream Deck (`/mobile` + kod QR):** jednorazowy PIN/hasło na przeglądarkę, niezależne profile (`cols × rows`, np. `4×2`, `3×4`, `5×3`), Infobar i strzałki stron na dole, odbieranie/odrzucanie połączeń na bocznych strzałkach mobilnych, drag-and-drop zamiany kafelków, osobny Infobar per profil oraz lista wyboru funkcji po kliknięciu przycisku.
- **Wygląd i organizacja:** **18 wyrazistych motywów kolorystycznych** (w tym `cyberpunk`), **11 zestawów ikon** (w tym `cyberpunk` — Night City / Glitch HUD), foldery (`FOLDER:<id>` + chroniony `FOLDER:BACK`), własne kolory akcentu, tryb `Zegar + Komunikatory` oraz kontekstowe okno wyboru kanałów/kontaktów Discorda.

---

## 3. Pierwsze uruchomienie i logowanie

1. **Desktop (Fedora / GNOME):** uruchom **CommHub** z menu aplikacji (lub `~/bin/commhub`), zaloguj się raz do Messengera, WhatsAppa, Discorda / MS Teams. Zamknięcie okna (`X`) chowa aplikację do zasobnika i utrzymuje powiadomienia.
2. **Steam Deck (Tryb Gamingowy):**
   - Zainstaluj `install_commhub.sh` oraz `install_decky_commhub.sh`.
   - Aby zalogować się lub otworzyć pełne okno w Trybie Gamingowym, dodaj `~/bin/commhub` jako grę Non-Steam — launcher bezpiecznie przejmuje sesję i po wyjściu automatycznie wznawia usługę w tle `commhub.service`.
   - Otwórz menu **Decky (`•••`) → CommHub**.

---

## 4. Konfiguracja przycisków Stream Deck Neo

W konfiguratorze WWW (`http://127.0.0.1:5000`) dostępne są komendy:

| Komenda | Działanie |
| --- | --- |
| `COMM:INBOX` | Łączna liczba nieprzeczytanych i najnowszy nadawca; kliknięcie otwiera najnowszą rozmowę. |
| `COMM:SERVICE:<id>` | Ikona usługi (`messenger`, `whatsapp`, `discord`, `teams`) z licznikiem; otwiera pierwszy nieprzeczytany czat. |
| `COMM:SLOT:1` … `COMM:SLOT:8` | Dynamiczny kafelek z awatarem i nazwą 1., 2., … rozmowy (najpierw nieprzeczytane). |
| `COMM:CHAT:<service>:<nazwa>` | Przypięty przycisk do konkretnej osoby/grupy (np. `COMM:CHAT:whatsapp:Anna`). |
| `COMM:DISCORD:JOIN:<guildId>/<channelId>\|<nazwa>` | Dołącz / rozłącz z konkretnym kanałem głosowym Discorda (z licznikiem osób). |
| `COMM:DISCORD:CALL:<chatId>\|<nazwa>` | Połączenie głosowe DM na Discordzie. |
| `COMM:DISCORD:SERVER:<guildId>\|<nazwa>` | Przełącza na wybrany serwer Discorda. |
| `COMM:DISCORD:ACCOUNT` | Przełącznik kont Discorda. |
| `COMM:DISCORD:SHARE_GAME` / `SHARE_WINDOW` / `STOP_SHARE` | Udostępnianie gry / okna / zatrzymanie transmisji na Discordzie. |
| `COMM:DISCORD:MUTE` / `DEAFEN` / `CAMERA` / `LEAVE` | Sterowanie głosem, kamerą i rozłączaniem na Discordzie. |
| `COMM:TEAMS:MUTE` / `CAMERA` / `HAND` / `LEAVE` | Sterowanie spotkaniem MS Teams. |
| `COMM:TOGGLE` | Pokazuje lub chowa okno CommHub. |
| `COMM:MARK_READ` / `COMM:MARK_READ:<service>` | Oznacza wszystkie (lub wybranej usługi) powiadomienia jako przeczytane. |
| `COMM:DND` | Przełącza tryb „Nie przeszkadzać”. |
| `FOLDER:<id>` / `FOLDER:BACK` | Otwiera folder z własnym motywem/ikonami/Infobarem lub wraca do ekranu głównego. |

---

## 5. CLI `commhub-ctl` oraz lokalne API HTTP/SSE

Domyślny adres API: `http://127.0.0.1:17321` (gdy ustawiony jest `apiToken`, przekazuj nagłówek `X-CommHub-Token`).

Najważniejsze endpointy:
- **Stan i powiadomienia:** `GET /api/health`, `GET /api/state`, `GET /api/events` (SSE), `GET /api/notifications?unread_only=1`, `GET /api/chats?service=<id>`, `GET /api/avatar/<key>`, `GET /api/media/<key>`, `GET /api/media/recent`, `POST /api/dnd`, `POST /api/notifications/read-all`, `POST /api/chat/mark-read`, `POST /api/chat/mute`.
- **Otwieranie i czaty:** `POST /api/window`, `POST /api/open/latest`, `POST /api/open/notification`, `POST /api/open/chat`, `POST /api/open/service`, `POST /api/chat/messages`, `POST /api/chat/send`, `POST /api/chat/send-image` (limit `20 MB`, `filePath` lub `imageBase64`).
- **Połączenia i komunikatory:** `POST /api/call/action`, `POST /api/call/test`, `GET /api/discord/catalog`, `GET /api/discord/live`, `GET /api/discord/windows`, `POST /api/discord/action`, `POST /api/discord/favorites`, `POST /api/teams/action`.
- **Audio, pisownia, Spotify i zasilanie:** `GET/POST /api/audio/mix`, `POST /api/spellcheck`, `POST /api/spellcheck/add-word`, `POST /api/spotify/action`, `POST /api/power/profile`, `POST /api/service/toggle`, `POST /api/service/wake`.
- **Konfiguracja, diagnostyka i aktualizacje:** `GET /api/config/export`, `POST /api/config/import`, `GET /api/debug/services`, `GET /api/update/check`, `GET /api/update/status`, `POST /api/update/apply`.

Przykłady z terminala (`~/bin/commhub-ctl`):
```bash
commhub-ctl status
commhub-ctl notifications
commhub-ctl open-latest
commhub-ctl open-chat whatsapp "Anna"
commhub-ctl chat-messages messenger "Grupa" 20
commhub-ctl chat-send messenger "Grupa" "Hej!"
commhub-ctl mark-chat-read whatsapp "Anna"
commhub-ctl mute-chat whatsapp "Grupa"
commhub-ctl audio-mix 20
commhub-ctl spellcheck "Sprubuj ktury"
commhub-ctl spotify status
commhub-ctl soloist status
commhub-ctl debug-services
commhub-ctl check-update
commhub-ctl update both
```

---

## 6. Diagnostyka i weryfikacja projektu

```bash
# Status i logi usług użytkownika
systemctl --user status commhub.service
journalctl --user -u commhub -f
journalctl --user -u streamdeck-neo -f

# Bezpieczna diagnostyka logowania i ładowania usług (bez cookies/tokenów)
~/bin/commhub-ctl debug-services
cat ~/.config/commhub/diagnostics.log
cat ~/.config/commhub/spotify-gamepad.log
cat ~/.config/commhub/update.log

# Przebudowanie instalatorów i pełne testy (JS/Python/TSX/VM/ekstrakcja)
python3 scripts/pack_installers.py && ./scripts/verify.sh
```

---

## 7. Ostatnie zmiany (skrót)

- **CommHub `v2.10.0`:** pełna rozbudowa sterowania kontrolerem i panelami dotykowymi w Spotify Flatpak (`spotify-gamepad-bridge.js` `--daemon` + `Input.dispatchMouseEvent`) — wirtualny kursor `#commhub-sp-cursor`, zaufane `:hover`/LPM/dwuklik/PPM/`wheel`, bezkonfliktowe przejmowanie przez fizyczny touchpad i dotyk, zamykanie fokusu w menu/dialogach, `Start` → Home, klawiatura SteamOS (`X`) z wnętrza sandboxa Flatpak oraz fix podwójnych znaków (`GTK_IM_MODULE=simple`, `XMODIFIERS=@im=none`) w `~/bin/commhub-spotify`.
- **CommHub `v2.9.2` + Decky `v2.14.1`:** naprawa fałszywych powiadomień o połączeniu w podglądzie zdjęć WhatsApp (`isMediaViewerContainer` + silne wzorce `CALL_*_STRONG_RE`), niezawodne wysyłanie zrzutów ekranu Steam z Decky bez schowka Wayland (`filePath` lokalnie, 4-etapowe wstrzykiwanie `File`, `wds-ic-send-filled`, limit `20 MB`), poprawka `isFlexEndHorizontal` (wyrównanie pionowe w kolumnie ≠ wiadomość wychodząca), `hasLeftSenderAvatar`, `pickBestText` i `cleanMessengerChatTitle` na Messengerze.
- **CommHub `v2.9.1`:** 6-warstwowe wykrywanie `outgoing` na WhatsApp (`detectWhatsAppOutgoing`) oraz filtrowanie reakcji i awatarów osób reagujących na zdjęciach w Messengerze (`isReactionElement`).
- **CommHub `v2.9.0` + Decky `v2.14.0`:** gruntowna przebudowa interfejsu komunikatorów w Decky (moje wiadomości po prawej, kolorowe podpisy pod każdą wiadomością na grupach, separatory dat, czytelniejsze karty rozmów) oraz scalanie rozbitych zdjęć/czasów (`isTimestampOrDateOnly`, `stripTrailingEmbeddedTime`, `postProcessScrapedMessages`).
- **CommHub `v2.8.0`–`v2.8.3` + Decky `v2.13.0`–`v2.13.3`:** kreator krok-po-kroku dla oficjalnego Spotify Soloist (zero binarek/kluczy w repo), poprawki uprawnień `/run/udev` i `--user-data-dir` (CEF 146) dla Spotify Flatpak CDP oraz podgląd logów pada w CommHub i Decky.
