import { toaster } from "@decky/api";
import {
  ButtonItem,
  DialogButton,
  Field,
  Focusable,
  PanelSection,
  PanelSectionRow,
  TextField,
  ToggleField,
} from "@decky/ui";
import { ReactNode, useState } from "react";
import { renderBackHeader } from "../helpers";
import {
  CommHubService,
  CommHubSettings,
  CommHubState,
  DEFAULT_QUICK_REPLIES,
  HiddenChatEntry,
  QuickReplyItem,
  UpdateCheckResult,
  UpdateStatusResult,
  setPowerProfile,
  setNotificationProfile,
  setServiceDeckyEnabled,
  toggleCommhubService,
  toggleDnd,
  toggleMuteChat,
  unhideChat,
} from "../types";

export interface SettingsViewProps {
  incomingCallSection: ReactNode;
  state: CommHubState | null;
  settings: CommHubSettings;
  allServices: CommHubService[];
  enabledServices: CommHubService[];
  disabledSet: Set<string>;
  hiddenChatsList: HiddenChatEntry[];
  hostDraft: string;
  setHostDraft: (v: string) => void;
  portDraft: string;
  setPortDraft: (v: string) => void;
  tokenDraft: string;
  setTokenDraft: (v: string) => void;
  busy: boolean;
  localRunning: boolean;
  checkingUpdate: boolean;
  runningUpdate: boolean;
  updateInfo: UpdateCheckResult | null;
  updateStatus: UpdateStatusResult | null;
  updateMsg: string;
  sudoPassword: string;
  setSudoPassword: (v: string) => void;
  showSudoField: boolean;
  showEngineServices: boolean;
  setShowEngineServices: (v: boolean) => void;
  onBack: () => void;
  onRefresh: () => void;
  onPersistSettings: (patch: Partial<CommHubSettings>) => void;
  onSettingsReplaced: (saved: CommHubSettings) => void;
  onLocalControl: () => void;
  onCheckUpdates: () => void;
  onRunUpdate: (target: "commhub" | "decky" | "both") => void;
  onOpenDiagnostics: () => void;
}

export function SettingsView(props: SettingsViewProps) {
  const [showQuickReplies, setShowQuickReplies] = useState(false);
  const [repliesDraft, setRepliesDraft] = useState<QuickReplyItem[]>(
    Array.isArray(props.settings.quick_replies) && props.settings.quick_replies.length > 0
      ? props.settings.quick_replies
      : DEFAULT_QUICK_REPLIES
  );

  const deckyVer = props.state?.pluginVersion || "2.14.1";
  const commhubVer = props.state?.version
    ? `v${props.state.version}`
    : props.updateInfo?.localCommhubVersion
      ? `v${props.updateInfo.localCommhubVersion}`
      : "nieznana";
  const updateDescParts = [`Decky: v${deckyVer}`, `CommHub: ${commhubVer}`];
  if (props.updateInfo && props.updateInfo.ok) {
    if (props.updateInfo.remoteDeckyVersion) {
      updateDescParts.push(`GitHub Decky: v${props.updateInfo.remoteDeckyVersion}`);
    }
    if (props.updateInfo.remoteCommhubVersion) {
      updateDescParts.push(`GitHub CommHub: v${props.updateInfo.remoteCommhubVersion}`);
    }
  }
  const isUpdateRunning = Boolean(props.runningUpdate || props.updateStatus?.state === "running");

  const updateReplyItem = (idx: number, field: "label" | "text", value: string) => {
    setRepliesDraft((prev) => prev.map((it, i) => (i === idx ? { ...it, [field]: value } : it)));
  };

  return (
    <>
      {props.incomingCallSection}
      {renderBackHeader(
        "Ustawienia",
        "Aktualizacje, zasilanie, szybkie odpowiedzi i połączenie",
        props.onBack
      )}

      <PanelSection title={`Aktualizacja z GitHuba (${props.settings.update_repo || "coffynerd/CommHub"})`}>
        <PanelSectionRow>
          <Field
            label={props.updateMsg || "Wersje oprogramowania"}
            description={updateDescParts.join(" • ")}
          />
        </PanelSectionRow>
        {props.updateStatus &&
          Array.isArray(props.updateStatus.tail) &&
          props.updateStatus.tail.length > 0 &&
          (props.updateStatus.state === "running" || props.updateStatus.state === "error") && (
            <div
              style={{
                padding: "4px 8px",
                fontSize: "10px",
                opacity: 0.85,
                wordBreak: "break-word",
                fontFamily: "monospace",
              }}
            >
              {props.updateStatus.tail.slice(-4).map((ln, idx) => (
                <div key={`ul_${idx}`}>{ln}</div>
              ))}
            </div>
          )}
        {(props.showSudoField ||
          props.updateStatus?.deckyNeedsSudo ||
          props.updateInfo?.deckyNeedsSudo) && (
          <PanelSectionRow>
            <TextField
              label="Hasło administratora (sudo)"
              description="Wymagane do instalacji/aktualizacji wtyczki Decky (nie jest zapisywane)"
              value={props.sudoPassword}
              bIsPassword={true}
              onChange={(e) => props.setSudoPassword(e.target.value)}
            />
          </PanelSectionRow>
        )}
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            disabled={props.checkingUpdate || isUpdateRunning}
            onClick={props.onCheckUpdates}
          >
            {props.checkingUpdate ? "⏳ Sprawdzanie..." : "🔍 Sprawdź aktualizacje"}
          </ButtonItem>
        </PanelSectionRow>
        {props.state?.isLocal !== false && (
          <>
            <PanelSectionRow>
              <ButtonItem
                layout="below"
                disabled={isUpdateRunning}
                onClick={() => props.onRunUpdate("both")}
              >
                🚀 Zainstaluj / Aktualizuj wszystko (CommHub + Decky)
              </ButtonItem>
            </PanelSectionRow>
            <PanelSectionRow>
              <ButtonItem
                layout="below"
                disabled={isUpdateRunning}
                onClick={() => props.onRunUpdate("commhub")}
              >
                {props.updateInfo && props.updateInfo.commhubInstalled === false
                  ? "⬇️ Zainstaluj CommHub"
                  : "⬇️ Zainstaluj / Aktualizuj CommHub"}
              </ButtonItem>
            </PanelSectionRow>
          </>
        )}
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            disabled={isUpdateRunning}
            onClick={() => props.onRunUpdate("decky")}
          >
            🎮 Zainstaluj / Aktualizuj wtyczkę Decky
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>

      {props.state?.connected && (
        <PanelSection title="Profil powiadomień">
          <div style={{ padding: "2px 8px 6px 8px" }}>
            <Focusable style={{ display: "flex", flexWrap: "wrap", gap: "5px" }}>
              {(
                [
                  { id: "all", label: "🌐 Wszystko" },
                  { id: "work", label: "💼 Praca" },
                  { id: "evening", label: "🌙 Wieczór" },
                  { id: "gaming", label: "🎮 Gra" },
                  { id: "silent", label: "🔕 Cisza" },
                ] as const
              ).map((p) => {
                const activeProf = props.state?.notificationPolicy?.profile || "all";
                const isAct = activeProf === p.id;
                return (
                  <DialogButton
                    key={p.id}
                    style={{
                      minWidth: 0,
                      padding: "4px 8px",
                      fontSize: "11px",
                      fontWeight: isAct ? 700 : 500,
                      background: isAct ? "rgba(137, 180, 250, 0.35)" : "rgba(255, 255, 255, 0.06)",
                      border: isAct ? "1px solid #89B4FA" : "1px solid rgba(255, 255, 255, 0.14)",
                    }}
                    onClick={async () => {
                      const res = await setNotificationProfile(p.id);
                      if (res && res.ok) {
                        toaster.toast({ title: "CommHub", body: `Profil powiadomień: ${p.label}` });
                      }
                      props.onRefresh();
                    }}
                  >
                    {p.label}
                  </DialogButton>
                );
              })}
            </Focusable>
          </div>
          {(props.state.notificationPolicy?.mutedChats || []).map((mc) => (
            <PanelSectionRow key={`mc_${mc.key}`}>
              <ButtonItem
                layout="below"
                onClick={async () => {
                  await toggleMuteChat(mc.service, mc.chatId, mc.chatName, false);
                  toaster.toast({ title: "CommHub", body: `Odciszono: ${mc.chatName}` });
                  props.onRefresh();
                }}
              >
                {`🔔 Odcisz: ${mc.chatName} (${mc.service})`}
              </ButtonItem>
            </PanelSectionRow>
          ))}
        </PanelSection>
      )}

      {props.state?.connected && (
        <PanelSection title="Zasilanie i Audio">
          <PanelSectionRow>
            <Field
              label={
                props.state.power?.effectiveMode === "battery"
                  ? "🔋 Bateria — tryb oszczędny"
                  : props.state.power?.onAc
                    ? "🔌 Ładowarka — pełna wydajność"
                    : "🚀 Pełna wydajność"
              }
              description={
                (props.state.power?.voiceBoostActive ? "🎙️ Ochrona audio aktywna • " : "") +
                "Rozmowy głosowe i połączenia zawsze działają bez dławienia"
              }
            />
          </PanelSectionRow>
          <div style={{ padding: "2px 8px 6px 8px" }}>
            <Focusable style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "6px" }}>
              {(
                [
                  { id: "auto", label: "⚡ Auto" },
                  { id: "battery", label: "🔋 Oszczędny" },
                  { id: "performance", label: "🚀 Wydajność" },
                ] as const
              ).map((opt) => {
                const activeProf = props.state?.power?.profile || "auto";
                const isAct = activeProf === opt.id;
                return (
                  <DialogButton
                    key={opt.id}
                    style={{
                      minWidth: 0,
                      padding: "6px 4px",
                      fontSize: "10px",
                      fontWeight: isAct ? 700 : 500,
                      background: isAct
                        ? "rgba(137, 180, 250, 0.35)"
                        : "rgba(255, 255, 255, 0.06)",
                      border: isAct
                        ? "1px solid #89B4FA"
                        : "1px solid rgba(255, 255, 255, 0.14)",
                    }}
                    onClick={async () => {
                      const res = await setPowerProfile(opt.id);
                      if (res && res.ok) {
                        toaster.toast({ title: "CommHub", body: `Profil zasilania: ${opt.label}` });
                      } else {
                        toaster.toast({
                          title: "CommHub — błąd",
                          body: (res && res.error) || "Nie udało się zmienić profilu",
                        });
                      }
                      props.onRefresh();
                    }}
                  >
                    {opt.label}
                  </DialogButton>
                );
              })}
            </Focusable>
          </div>
        </PanelSection>
      )}

      <PanelSection title="Widoczne w Decky (Tryb gry)">
        <PanelSectionRow>
          <ToggleField
            label="🔤 Sprawdzanie pisowni (PL)"
            description="Podpowiedzi poprawek pod polem wiadomości w czatach"
            checked={props.settings.spellcheck_enabled !== false}
            onChange={(val) => props.onPersistSettings({ spellcheck_enabled: val })}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField
            label="Mini-pasek rozmowy Discord na ekranie głównym"
            description="Pokazuje [Wycisz / Ogłusz / Rozłącz] u góry ekranu głównego, gdy jesteś na kanale głosowym"
            checked={props.settings.show_home_voice_bar !== false}
            onChange={(val) => props.onPersistSettings({ show_home_voice_bar: val })}
          />
        </PanelSectionRow>
        {props.enabledServices.length === 0 ? (
          <PanelSectionRow>
            <Field
              label="Brak włączonych komunikatorów"
              description="Włącz aplikacje w sekcji Trybu Gamingowego poniżej lub w aplikacji CommHub."
            />
          </PanelSectionRow>
        ) : (
          props.enabledServices.map((svc) => {
            const shownInDecky = !props.disabledSet.has(svc.id.toLowerCase());
            return (
              <PanelSectionRow key={`decky_${svc.id}`}>
                <ToggleField
                  label={svc.name}
                  description={
                    shownInDecky
                      ? "Pokazywany w Decky podczas gry"
                      : "Ukryty w Decky (działa nadal w zwykłym CommHubie)"
                  }
                  checked={shownInDecky}
                  onChange={async (val) => {
                    const saved = await setServiceDeckyEnabled(svc.id, val);
                    props.onSettingsReplaced(saved);
                    props.onRefresh();
                  }}
                />
              </PanelSectionRow>
            );
          })
        )}

        {props.hiddenChatsList.map((item) => (
          <PanelSectionRow key={item.key}>
            <ButtonItem
              layout="below"
              onClick={async () => {
                const saved = await unhideChat(item.key);
                props.onSettingsReplaced(saved);
                toaster.toast({ title: "CommHub", body: `Przywrócono: ${item.chatName}` });
                props.onRefresh();
              }}
            >
              {`👁️ Przywróć czat: ${item.chatName}`}
            </ButtonItem>
          </PanelSectionRow>
        ))}
      </PanelSection>

      <PanelSection title="Szybkie odpowiedzi (czat)">
        <PanelSectionRow>
          <ToggleField
            label="Edytuj szablony szybkich odpowiedzi"
            description={`Aktualnie: ${repliesDraft.length} (maks. 6 szablonów)`}
            checked={showQuickReplies}
            onChange={(val) => {
              if (val) {
                setRepliesDraft(
                  Array.isArray(props.settings.quick_replies) && props.settings.quick_replies.length > 0
                    ? props.settings.quick_replies.map((r) => ({ ...r }))
                    : DEFAULT_QUICK_REPLIES.map((r) => ({ ...r }))
                );
              }
              setShowQuickReplies(val);
            }}
          />
        </PanelSectionRow>
        {showQuickReplies && (
          <>
            {repliesDraft.map((item, idx) => (
              <div
                key={`qr_${idx}`}
                style={{
                  padding: "4px 6px",
                  marginBottom: "4px",
                  borderRadius: "8px",
                  background: "rgba(255,255,255,0.04)",
                }}
              >
                <PanelSectionRow>
                  <TextField
                    label={`Etykieta #${idx + 1}`}
                    value={item.label}
                    onChange={(e) => updateReplyItem(idx, "label", e.target.value)}
                  />
                </PanelSectionRow>
                <PanelSectionRow>
                  <TextField
                    label={`Treść #${idx + 1}`}
                    value={item.text}
                    onChange={(e) => updateReplyItem(idx, "text", e.target.value)}
                  />
                </PanelSectionRow>
                {repliesDraft.length > 1 && (
                  <PanelSectionRow>
                    <ButtonItem
                      layout="below"
                      onClick={() => setRepliesDraft((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      {`🗑️ Usuń szablon #${idx + 1}`}
                    </ButtonItem>
                  </PanelSectionRow>
                )}
              </div>
            ))}
            {repliesDraft.length < 6 && (
              <PanelSectionRow>
                <ButtonItem
                  layout="below"
                  onClick={() =>
                    setRepliesDraft((prev) => [...prev, { label: "💬 Nowa", text: "Zaraz odpiszę!" }])
                  }
                >
                  ➕ Dodaj szablon
                </ButtonItem>
              </PanelSectionRow>
            )}
            <PanelSectionRow>
              <ButtonItem
                layout="below"
                onClick={() => props.onPersistSettings({ quick_replies: repliesDraft })}
              >
                💾 Zapisz szybkie odpowiedzi
              </ButtonItem>
            </PanelSectionRow>
            <PanelSectionRow>
              <ButtonItem
                layout="below"
                onClick={() => {
                  const def = DEFAULT_QUICK_REPLIES.map((r) => ({ ...r }));
                  setRepliesDraft(def);
                  props.onPersistSettings({ quick_replies: def });
                }}
              >
                ↩️ Przywróć domyślne szablony
              </ButtonItem>
            </PanelSectionRow>
          </>
        )}
      </PanelSection>

      <PanelSection title="Połączenie i Powiadomienia">
        {props.state?.isLocal && (
          <PanelSectionRow>
            <ButtonItem layout="below" disabled={props.busy} onClick={props.onLocalControl}>
              {props.localRunning ? "⏹ Zatrzymaj lokalny CommHub" : "▶ Uruchom lokalny CommHub"}
            </ButtonItem>
          </PanelSectionRow>
        )}
        <PanelSectionRow>
          <TextField
            label="Host CommHub (127.0.0.1 lub IP komputera)"
            value={props.hostDraft}
            onChange={(e) => props.setHostDraft(e.target.value)}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <TextField
            label="Port API"
            value={props.portDraft}
            onChange={(e) => props.setPortDraft(e.target.value)}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <TextField
            label="Token API (opcjonalny)"
            description="Wymagany tylko gdy ustawisz token w CommHub (np. dla 0.0.0.0)"
            value={props.tokenDraft}
            bIsPassword={true}
            onChange={(e) => props.setTokenDraft(e.target.value)}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            onClick={() =>
              props.onPersistSettings({
                host: props.hostDraft.trim() || "127.0.0.1",
                port: parseInt(props.portDraft, 10) || 17321,
                api_token: props.tokenDraft.trim(),
              })
            }
          >
            💾 Zapisz połączenie
          </ButtonItem>
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField
            label="Nie przeszkadzać (DND)"
            checked={Boolean(props.state?.dnd)}
            disabled={!props.state?.connected}
            onChange={async () => {
              await toggleDnd();
              props.onRefresh();
            }}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField
            label="Powiadomienia o wiadomościach nad grą"
            checked={props.settings.toasts_enabled}
            onChange={(val) => props.onPersistSettings({ toasts_enabled: val })}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField
            label="Powiadomienia o połączeniach"
            checked={props.settings.call_toasts_enabled}
            onChange={(val) => props.onPersistSettings({ call_toasts_enabled: val })}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField
            label="Odcisz mikrofon przy odbiorze (poza Teams)"
            checked={props.settings.auto_unmute_mic}
            onChange={(val) => props.onPersistSettings({ auto_unmute_mic: val })}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={props.onOpenDiagnostics}>
            🩺 Otwórz diagnostykę usług
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>

      {props.state?.isLocal && (
        <PanelSection title="Silnik CommHub — Tryb Gamingowy (RAM / CPU)">
          <PanelSectionRow>
            <ToggleField
              label="Pokaż przełączniki Trybu Gamingowego"
              description="Ustawienia Trybu Pulpitu (np. MS Teams) są osobne — wyłączenie tutaj oszczędza RAM/CPU tylko w trakcie gry"
              checked={props.showEngineServices}
              onChange={(val) => props.setShowEngineServices(val)}
            />
          </PanelSectionRow>
          {props.showEngineServices &&
            props.allServices.map((svc) => {
              const gamingOn = Boolean(svc.enabledGaming ?? svc.enabled);
              const desktopOn = Boolean(svc.enabledDesktop ?? svc.enabled);
              const desc =
                (gamingOn ? "Tryb gry: WŁ" : "Tryb gry: WYŁ (0% CPU/RAM)") +
                ` • Pulpit: ${desktopOn ? "WŁ" : "WYŁ"}`;
              return (
                <PanelSectionRow key={`eng_${svc.id}`}>
                  <ToggleField
                    label={svc.name}
                    description={desc}
                    checked={gamingOn}
                    disabled={!props.state?.connected}
                    onChange={async (val) => {
                      const res = await toggleCommhubService(svc.id, val, "gaming");
                      if (res && res.ok) {
                        toaster.toast({
                          title: "CommHub (Tryb gry)",
                          body: val
                            ? `Włączono ${svc.name} w trakcie gry`
                            : `Wyłączono ${svc.name} w trakcie gry (Pulpit bez zmian)`,
                        });
                      } else {
                        toaster.toast({
                          title: "CommHub — błąd",
                          body: (res && res.error) || "Nie udało się przełączyć usługi",
                        });
                      }
                      props.onRefresh();
                    }}
                  />
                </PanelSectionRow>
              );
            })}
        </PanelSection>
      )}
    </>
  );
}
