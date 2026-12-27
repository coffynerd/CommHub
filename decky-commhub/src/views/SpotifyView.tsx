import { toaster } from "@decky/api";
import {
  ButtonItem,
  DialogButton,
  Field,
  Focusable,
  PanelSection,
  PanelSectionRow,
} from "@decky/ui";
import { ReactNode, useEffect, useState } from "react";
import {
  FaPause,
  FaPlay,
  FaStepBackward,
  FaStepForward,
  FaSync,
  FaVolumeDown,
  FaVolumeUp,
} from "react-icons/fa";
import { renderBackHeader, renderServiceIcon } from "../helpers";
import { SpotifyState, spotifyAction } from "../types";

export interface SpotifyViewProps {
  incomingCallSection: ReactNode;
  spotify?: SpotifyState;
  onBack: () => void;
  onRefresh: () => void;
}

export function SpotifyView(props: SpotifyViewProps) {
  const [busy, setBusy] = useState(false);
  const sp = props.spotify;
  const active = Boolean(sp && sp.active);
  const localRunning = Boolean(sp && sp.localRunning);

  const subtitle = active
    ? sp?.mode === "soloist"
      ? `⚡ Soloist${sp?.audioQuality ? ` • ${sp.audioQuality}` : ""}`
      : sp?.mode === "standby"
        ? sp?.soloistActive
          ? "🟢 Spotify Soloist gotowy"
          : "🟢 spotifyd gotowy (~15 MB RAM)"
        : sp?.device
          ? `${sp.playing ? "▶" : "⏸"} ${sp.device}`
          : sp?.playing
            ? "▶ Odtwarzanie"
            : "⏸ Wstrzymano"
    : "Wyłączony (0% CPU / RAM)";

  useEffect(() => {
    spotifyAction("refresh").catch(() => {});
    props.onRefresh();
    const t = window.setInterval(() => {
      spotifyAction("refresh").catch(() => {});
      props.onRefresh();
    }, 3500);
    return () => clearInterval(t);
  }, []);

  const runAction = async (action: string, params?: Record<string, any>, toastText?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await spotifyAction(action, params);
      if (res && res.ok) {
        if (toastText) toaster.toast({ title: "Spotify", body: toastText });
      } else {
        toaster.toast({
          title: "Spotify — błąd",
          body: (res && res.error) || "Nie udało się wykonać akcji",
        });
      }
      setTimeout(props.onRefresh, 350);
      setTimeout(props.onRefresh, 1200);
      if (action === "start") {
        setTimeout(props.onRefresh, 3500);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {props.incomingCallSection}
      {renderBackHeader(
        "Spotify",
        subtitle,
        props.onBack,
        <FaSync size={13} />,
        () => {
          spotifyAction("refresh").catch(() => {});
          setTimeout(props.onRefresh, 400);
        },
        renderServiceIcon("spotify", 16)
      )}

      {!active ? (
        <PanelSection title={sp?.soloistConfigured ? "Spotify Soloist (oficjalny, lekki)" : "Tryb lekki (Spotify Flatpak / MPRIS2)"}>
          <PanelSectionRow>
            <Field
              label={sp?.soloistConfigured ? "💤 Spotify Soloist wyłączony (0% RAM)" : "💤 Spotify wyłączony (0% CPU / 0 MB RAM)"}
              description={
                sp?.soloistConfigured
                  ? "Uruchamia oficjalnego, lekkiego klienta Spotify Soloist w tle — wybierz urządzenie w Spotify na telefonie."
                  : "Uruchamia oficjalny Spotify Flatpak w tle (ikona PC w telefonie — działa muzyka i podcasty). Chcesz lżejszy tryb? Włącz kreator Spotify Soloist w Ustawieniach CommHub."
              }
            />
          </PanelSectionRow>
          <PanelSectionRow>
            <ButtonItem
              layout="below"
              disabled={busy}
              onClick={() => runAction("start", undefined, sp?.soloistConfigured ? "Uruchamianie Spotify Soloist..." : "Uruchamianie Spotify w tle...")}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: "8px", color: "#1DB954", fontWeight: 700 }}>
                <FaPlay size={13} />
                {sp?.soloistConfigured ? "Uruchom Spotify Soloist" : "Uruchom Spotify w tle"}
              </span>
            </ButtonItem>
          </PanelSectionRow>
        </PanelSection>
      ) : (
        <>
          <PanelSection title="Teraz odtwarzane">
            <PanelSectionRow>
              <Field
                label={
                  sp?.track
                    ? `🎵 ${sp.track}`
                    : sp?.mode === "standby"
                      ? sp?.soloistActive
                        ? "🟢 Spotify Soloist aktywny"
                        : "🟢 spotifyd aktywny (~15 MB RAM)"
                      : "Gotowy do odtwarzania"
                }
                description={
                  sp?.track
                    ? [
                        sp?.artist,
                        sp?.device ? `📱 ${sp.device}` : "",
                        sp?.audioQuality ? `🎧 ${sp.audioQuality}` : "",
                        sp?.progress && sp?.duration && sp.duration !== "0:00"
                          ? `${sp.progress} / ${sp.duration}`
                          : "",
                      ]
                        .filter(Boolean)
                        .join(" • ")
                    : sp?.mode === "standby"
                      ? `Otwórz Spotify na telefonie → Urządzenia Connect → wybierz „${(sp?.soloistActive ? sp?.soloistDeviceName : sp?.spotifydDeviceName) || "Steam Deck"}”.`
                      : "Wybierz utwór na telefonie (Spotify Connect)."
                }
              />
            </PanelSectionRow>
            <div style={{ padding: "4px 6px 6px 6px" }}>
              <Focusable style={{ display: "grid", gridTemplateColumns: "1fr 1.25fr 1fr 1fr 1fr", gap: "5px" }}>
                <DialogButton
                  disabled={busy}
                  style={{ minWidth: 0, padding: "7px 4px", display: "flex", alignItems: "center", justifyContent: "center" }}
                  onClick={() => runAction("prev")}
                >
                  <FaStepBackward size={13} />
                </DialogButton>
                <DialogButton
                  disabled={busy}
                  style={{
                    minWidth: 0,
                    padding: "7px 4px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    background: "rgba(29, 185, 84, 0.28)",
                    border: "1px solid #1DB954",
                  }}
                  onClick={() => runAction("play_pause")}
                >
                  {sp?.playing ? <FaPause size={14} color="#1DB954" /> : <FaPlay size={14} color="#1DB954" />}
                </DialogButton>
                <DialogButton
                  disabled={busy}
                  style={{ minWidth: 0, padding: "7px 4px", display: "flex", alignItems: "center", justifyContent: "center" }}
                  onClick={() => runAction("next")}
                >
                  <FaStepForward size={13} />
                </DialogButton>
                <DialogButton
                  disabled={busy}
                  style={{ minWidth: 0, padding: "7px 4px", display: "flex", alignItems: "center", justifyContent: "center" }}
                  onClick={() => runAction("volume_delta", { delta: -10 })}
                >
                  <FaVolumeDown size={13} />
                </DialogButton>
                <DialogButton
                  disabled={busy}
                  style={{ minWidth: 0, padding: "7px 4px", display: "flex", alignItems: "center", justifyContent: "center" }}
                  onClick={() => runAction("volume_delta", { delta: 10 })}
                >
                  <FaVolumeUp size={13} />
                </DialogButton>
              </Focusable>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "0 8px 6px", fontSize: "10px", opacity: 0.78 }}>
              <span>{`Głośność: ${Number.isFinite(sp?.volume) ? sp?.volume : 100}%`}</span>
              <span>{sp?.localLauncher || "MPRIS2"}</span>
            </div>
          </PanelSection>

          <PanelSection title="Zasilanie">
            {!localRunning ? (
              <PanelSectionRow>
                <ButtonItem
                  layout="below"
                  disabled={busy}
                  onClick={() => runAction("start", undefined, sp?.soloistConfigured ? "Uruchamianie Spotify Soloist..." : "Uruchamianie Spotify w tle...")}
                >
                  {sp?.soloistConfigured ? "▶ Uruchom Spotify Soloist" : "▶ Uruchom Spotify w tle"}
                </ButtonItem>
              </PanelSectionRow>
            ) : (
              <PanelSectionRow>
                <ButtonItem
                  layout="below"
                  disabled={busy}
                  onClick={() => runAction("stop", undefined, sp?.soloistActive ? "Wyłączono Spotify Soloist" : "Wyłączono Spotify")}
                >
                  {sp?.soloistActive ? "⏹ Wyłącz Spotify Soloist" : "⏹ Wyłącz Spotify (0% RAM)"}
                </ButtonItem>
              </PanelSectionRow>
            )}
            <PanelSectionRow>
              <ButtonItem
                layout="below"
                disabled={busy}
                onClick={() => runAction("open_flatpak", undefined, "Otwieranie Spotify Flatpak ze sterowaniem padem...")}
              >
                🎮 Pokaż okno Spotify (z padem)
              </ButtonItem>
            </PanelSectionRow>
          </PanelSection>
        </>
      )}
    </>
  );
}
