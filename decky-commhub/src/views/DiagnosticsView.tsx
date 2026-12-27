import { ButtonItem, Field, PanelSection, PanelSectionRow } from "@decky/ui";
import { ReactNode } from "react";
import { FaSync } from "react-icons/fa";
import { renderBackHeader } from "../helpers";
import { CommHubState, DiagnosticsResponse } from "../types";

export interface DiagnosticsViewProps {
  incomingCallSection: ReactNode;
  state: CommHubState | null;
  diagData: DiagnosticsResponse | null;
  loadingDiag: boolean;
  onBack: () => void;
  onReload: () => void;
}

export function DiagnosticsView({
  incomingCallSection,
  state,
  diagData,
  loadingDiag,
  onBack,
  onReload,
}: DiagnosticsViewProps) {
  return (
    <>
      {incomingCallSection}
      {renderBackHeader(
        "Diagnostyka usług",
        "Stan logowania, cookies i logi",
        onBack,
        <FaSync size={13} />,
        onReload
      )}

      <PanelSection title="Diagnostyka CommHub">
        {loadingDiag && !diagData && (
          <PanelSectionRow>
            <Field label="⏳ Pobieranie diagnostyki..." />
          </PanelSectionRow>
        )}
        {!state?.connected && (
          <PanelSectionRow>
            <Field
              label="🔴 Brak połączenia z CommHub"
              description={state?.error || "Uruchom lokalny CommHub lub sprawdź IP w Ustawieniach."}
            />
          </PanelSectionRow>
        )}
        {diagData && !diagData.ok && (
          <PanelSectionRow>
            <Field label="⚠️ Błąd odczytu" description={diagData.error || "brak danych"} />
          </PanelSectionRow>
        )}
        {diagData && diagData.ok && (
          <div style={{ padding: "4px 6px", fontSize: "10px", lineHeight: "1.45", wordBreak: "break-word" }}>
            <div style={{ opacity: 0.8, marginBottom: "6px" }}>
              {`Store: ${diagData.boot?.passwordStoreSwitch || "default"} • Profil: ${diagData.boot?.userData || "?"}`}
            </div>
            {(diagData.services || []).map((sd) => {
              const ck = sd.cookies;
              const probe = sd.lastDomProbe;
              const vp = probe?.viewport;
              return (
                <div
                  key={`diag_${sd.id}`}
                  style={{
                    padding: "6px 7px",
                    marginBottom: "6px",
                    borderRadius: "8px",
                    background: "rgba(255,255,255,0.06)",
                    border: "1px solid rgba(255,255,255,0.14)",
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: "11px" }}>
                    {`${sd.name}: loggedIn=${sd.loggedIn ? "TAK" : "NIE"} auth=${sd.authRequired ? `TAK(${sd.authStreak})` : "NIE"} czaty=${sd.chatsCount}`}
                  </div>
                  {sd.authReason && <div style={{ color: "#FAB387" }}>{`Powód: ${sd.authReason}`}</div>}
                  {sd.loadError && <div style={{ color: "#F38BA8" }}>{`Błąd: ${sd.loadError}`}</div>}
                  {sd.pageTitle && <div style={{ opacity: 0.85 }}>{`Tytuł: ${sd.pageTitle}`}</div>}
                  <div>{`URL: ${sd.currentUrl || "-"}`}</div>
                  <div>
                    {`Cookies: ${ck ? `${ck.total} (trw=${ck.persistent}, ses=${ck.session}) [${(ck.keyNames || []).join(",")}]` : "?"}`}
                  </div>
                  <div>
                    {`Stan: ready=${probe?.readyState || "?"} vis=${probe?.visibilityState || "?"} body=${probe?.bodyLen ?? "?"}B`}
                  </div>
                  <div>
                    {`Odczyt: ${sd.lastScrapeAgeSec != null ? `${sd.lastScrapeAgeSec}s temu` : "brak"}${vp ? ` • ${vp.w}×${vp.h}` : ""}`}
                  </div>
                  {probe?.headings && probe.headings.length > 0 && (
                    <div style={{ opacity: 0.8 }}>{`Nagłówek: ${probe.headings[0]}`}</div>
                  )}
                  {sd.chatsCount === 0 && probe?.bodyTextSample && (
                    <div style={{ opacity: 0.72, marginTop: "2px" }}>{`Tekst: ${probe.bodyTextSample}`}</div>
                  )}
                </div>
              );
            })}
            {diagData.spotifyGamepad && (
              <div
                style={{
                  padding: "6px 7px",
                  marginBottom: "6px",
                  borderRadius: "8px",
                  background: "rgba(29,185,84,0.08)",
                  border: "1px solid rgba(29,185,84,0.35)",
                }}
              >
                <div style={{ fontWeight: 700, fontSize: "11px" }}>
                  {`🎮 Spotify & Pad: ${diagData.spotifyGamepad.gamepadBridgeActive ? "CDP AKTYWNY" : "CDP nieaktywny"} (${diagData.spotifyGamepad.mode || "idle"})`}
                </div>
                {diagData.spotifyGamepad.localLauncher && (
                  <div style={{ opacity: 0.85 }}>{`Silnik: ${diagData.spotifyGamepad.localLauncher}`}</div>
                )}
                {Array.isArray(diagData.spotifyGamepad.logTail) && diagData.spotifyGamepad.logTail.length > 0 ? (
                  <div style={{ opacity: 0.82, marginTop: "3px", fontFamily: "monospace", fontSize: "9px", whiteSpace: "pre-wrap" }}>
                    {diagData.spotifyGamepad.logTail.slice(-10).join("\n")}
                  </div>
                ) : (
                  <div style={{ opacity: 0.7, marginTop: "2px" }}>
                    Brak wpisów w spotify-gamepad.log
                  </div>
                )}
              </div>
            )}
            {Array.isArray(diagData.events) && diagData.events.length > 0 && (
              <div style={{ marginTop: "6px", paddingTop: "6px", borderTop: "1px solid rgba(255,255,255,0.12)" }}>
                <div style={{ fontWeight: 700, marginBottom: "4px" }}>Ostatnie zdarzenia:</div>
                {diagData.events.slice(0, 8).map((ev, i) => (
                  <div key={`ev_${i}`} style={{ opacity: 0.8, marginBottom: "2px" }}>
                    {`${ev.category}${ev.service ? `:${ev.service}` : ""} ${ev.event}`}
                  </div>
                ))}
              </div>
            )}
            <div style={{ opacity: 0.72, marginTop: "6px" }}>
              {`Log: ${diagData.logPath || "~/.config/commhub/diagnostics.log"}`}
            </div>
          </div>
        )}
        <PanelSectionRow>
          <ButtonItem layout="below" disabled={loadingDiag || !state?.connected} onClick={onReload}>
            {loadingDiag ? "⏳ Odświeżanie..." : "🔄 Odśwież diagnostykę"}
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>
    </>
  );
}
