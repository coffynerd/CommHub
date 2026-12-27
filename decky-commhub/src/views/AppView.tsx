import { toaster } from "@decky/api";
import {
  ButtonItem,
  DialogButton,
  Field,
  Focusable,
  PanelSection,
  PanelSectionRow,
  TextField,
} from "@decky/ui";
import { ReactNode, useEffect, useRef } from "react";
import { FaComments, FaPhone, FaSync } from "react-icons/fa";
import { AudioMixControl } from "../components/AudioMixControl";
import { VoiceControlBar } from "../components/VoiceControlBar";
import {
  getBrandColor,
  hexToRgba,
  normalizeChatDisplay,
  normalizeSearchText,
  renderBackHeader,
  renderServiceIcon,
  renderStatusDot,
} from "../helpers";
import {
  AudioMixState,
  CommHubChat,
  CommHubService,
  CommHubState,
  DiscordServer,
  ShareSourcesResponse,
  VoiceChannel,
  discordAction,
  markAllRead,
  toggleFavoriteVoiceChannel,
  wakeService,
} from "../types";

export interface AppViewProps {
  incomingCallSection: ReactNode;
  serviceId: string;
  state: CommHubState | null;
  svc?: CommHubService;
  allChats: CommHubChat[];
  visibleServiceIds: Set<string>;
  visibleTotalUnread: number;
  serviceNameById: Record<string, string>;
  appSubtitle: string;
  discordMode: "voice" | "chats";
  setDiscordMode: (m: "voice" | "chats") => void;
  selectedGuildId: string;
  setSelectedGuildId: (id: string) => void;
  scanningGuildId: string;
  showShareSources: boolean;
  setShowShareSources: (v: boolean) => void;
  shareSources: ShareSourcesResponse | null;
  loadingSources: boolean;
  unreadOnlyFilter: boolean;
  setUnreadOnlyFilter: (v: boolean) => void;
  onBack: () => void;
  onRefresh: () => void;
  onOpenChat: (c: CommHubChat, returnTo: string) => void;
  onScanGuild: (guildId: string, guildName?: string) => void;
  onJoinVoice: (vc: VoiceChannel) => void;
  onLoadShareSources: () => void;
  audioMix: AudioMixState;
  onChangeAudioMix: (nextMix: number) => void;
  chatSearch: string;
  setChatSearch: (v: string) => void;
  onCallDiscordContact?: (c: CommHubChat) => void;
}

export function AppView(props: AppViewProps) {
  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const isAll = props.serviceId === "all";
  const isDiscord = props.serviceId === "discord";
  const svc = props.svc;
  const appTitle = isAll
    ? "Wszystkie rozmowy"
    : svc?.name || props.serviceNameById[props.serviceId] || props.serviceId.toUpperCase();
  const dc = props.state?.discord || {};
  const dcServers: DiscordServer[] = dc.servers || [];
  const vcs: VoiceChannel[] = dc.voiceChannels || [];

  useEffect(() => {
    const root = searchWrapRef.current;
    if (!root) return;
    root.querySelectorAll("input, textarea").forEach((node) => {
      const el = node as HTMLInputElement | HTMLTextAreaElement;
      el.spellcheck = false;
      el.setAttribute("spellcheck", "false");
    });
  }, [props.serviceId, props.discordMode, props.chatSearch]);

  const svcChats = props.allChats.filter((c) => {
    if (!isAll) return c.service === props.serviceId;
    return props.visibleServiceIds.size === 0 || props.visibleServiceIds.has(c.service);
  });
  const unreadChatsCount = svcChats.filter((c) => (c.unreadCount || 0) > 0).length;
  const normalizedQuery = normalizeSearchText(props.chatSearch);
  const filteredChats = svcChats.filter((c) => {
    if (props.unreadOnlyFilter && (c.unreadCount || 0) <= 0) return false;
    if (!normalizedQuery) return true;
    const norm = normalizeChatDisplay(c);
    return normalizeSearchText(`${norm.chatName} ${norm.preview}`).includes(normalizedQuery);
  });

  const favList = Array.isArray(dc.favoriteVoiceChannels) ? dc.favoriteVoiceChannels : [];
  const favKeySet = new Set(favList.map((f) => `${f.guildId}:${f.id}`));

  const filteredVcs = vcs
    .filter((v) => props.selectedGuildId === "all" || v.guildId === props.selectedGuildId)
    .slice()
    .sort((a, b) => {
      const aConn = dc.inVoice && dc.voiceChannelId === a.id ? 1 : 0;
      const bConn = dc.inVoice && dc.voiceChannelId === b.id ? 1 : 0;
      if (aConn !== bConn) return bConn - aConn;
      const aFav = favKeySet.has(`${a.guildId}:${a.id}`) ? 1 : 0;
      const bFav = favKeySet.has(`${b.guildId}:${b.id}`) ? 1 : 0;
      if (aFav !== bFav) return bFav - aFav;
      return (b.usersCount || 0) - (a.usersCount || 0);
    });

  const handleAppRefresh = async () => {
    if (!isAll && svc && (!svc.loggedIn || svc.loadError || !svc.ready)) {
      await wakeService(svc.id, true);
      toaster.toast({ title: "CommHub", body: `Przeładowywanie: ${appTitle}` });
      setTimeout(props.onRefresh, 1800);
      setTimeout(props.onRefresh, 4500);
    } else {
      props.onRefresh();
    }
  };

  return (
    <>
      {props.incomingCallSection}
      {renderBackHeader(
        appTitle,
        props.appSubtitle,
        props.onBack,
        <FaSync size={13} />,
        handleAppRefresh,
        isAll ? <FaComments size={16} color="#89B4FA" /> : renderServiceIcon(props.serviceId, 16)
      )}

      {isDiscord && (
        <div style={{ padding: "4px 8px" }}>
          <Focusable style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
            <DialogButton
              style={{
                minWidth: 0,
                padding: "6px 8px",
                fontSize: "12px",
                fontWeight: props.discordMode === "voice" ? 700 : 500,
                background:
                  props.discordMode === "voice"
                    ? "rgba(88, 101, 242, 0.35)"
                    : "rgba(255, 255, 255, 0.06)",
                border:
                  props.discordMode === "voice"
                    ? "1px solid #5865F2"
                    : "1px solid rgba(255, 255, 255, 0.14)",
              }}
              onClick={() => props.setDiscordMode("voice")}
            >
              🔊 Głosowe
            </DialogButton>
            <DialogButton
              style={{
                minWidth: 0,
                padding: "6px 8px",
                fontSize: "12px",
                fontWeight: props.discordMode === "chats" ? 700 : 500,
                background:
                  props.discordMode === "chats"
                    ? "rgba(88, 101, 242, 0.35)"
                    : "rgba(255, 255, 255, 0.06)",
                border:
                  props.discordMode === "chats"
                    ? "1px solid #5865F2"
                    : "1px solid rgba(255, 255, 255, 0.14)",
              }}
              onClick={() => props.setDiscordMode("chats")}
            >
              💬 Czaty DM
            </DialogButton>
          </Focusable>
        </div>
      )}

      {isDiscord && props.discordMode === "voice" ? (
        <PanelSection
          title={dc.inVoice ? `🔊 Na kanale: ${dc.voiceChannel || "Połączono"}` : "Kanały głosowe"}
        >
          {dc.inVoice && (
            <div style={{ padding: "2px 6px 8px 6px" }}>
              <VoiceControlBar
                muted={Boolean(dc.muted)}
                deafened={Boolean(dc.deafened)}
                power={props.state?.power}
                onRefresh={props.onRefresh}
              />
              <AudioMixControl
                mix={props.audioMix.mix}
                gameVol={props.audioMix.gameVol}
                discordVol={props.audioMix.discordVol}
                gameStreams={props.audioMix.gameStreams}
                discordStreams={props.audioMix.discordStreams}
                onChange={props.onChangeAudioMix}
              />
              <div style={{ marginTop: "6px" }}>
                <PanelSectionRow>
                  <ButtonItem
                    layout="below"
                    onClick={async () => {
                      if (dc.streaming) {
                        await discordAction("stop_share");
                        toaster.toast({ title: "Discord", body: "Zatrzymywanie udostępniania ekranu" });
                      } else {
                        const res = await discordAction("share_screen");
                        toaster.toast({
                          title: "Discord",
                          body:
                            res && res.ok
                              ? `Udostępnianie: ${res.sourceName || "ekran gry"}`
                              : res?.error || "Nie udało się udostępnić ekranu",
                        });
                      }
                      setTimeout(props.onRefresh, 1000);
                      setTimeout(props.onRefresh, 2500);
                    }}
                  >
                    {dc.streaming
                      ? `⏹ Zatrzymaj transmisję${dc.streamingSource ? ` (${dc.streamingSource})` : ""}`
                      : "🖥️ Udostępnij ekran"}
                  </ButtonItem>
                </PanelSectionRow>
                {!dc.streaming && (
                  <PanelSectionRow>
                    <ButtonItem
                      layout="below"
                      onClick={() => {
                        const next = !props.showShareSources;
                        props.setShowShareSources(next);
                        if (next) props.onLoadShareSources();
                      }}
                    >
                      {props.showShareSources ? "✖ Ukryj źródła ekranu" : "📺 Wybierz ekran / okno"}
                    </ButtonItem>
                  </PanelSectionRow>
                )}
                {props.showShareSources && !dc.streaming && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "4px", marginTop: "4px" }}>
                    {props.loadingSources && (
                      <div style={{ fontSize: "11px", opacity: 0.75, padding: "2px 4px" }}>
                        ⏳ Pobieranie ekranów i okien...
                      </div>
                    )}
                    {props.shareSources && !props.shareSources.ok && (
                      <div style={{ fontSize: "11px", color: "#F38BA8", padding: "2px 4px" }}>
                        {props.shareSources.error || "Błąd pobierania źródeł"}
                      </div>
                    )}
                    {props.shareSources && props.shareSources.ok && (
                      <>
                        {props.shareSources.screens.map((sc) => (
                          <PanelSectionRow key={sc.id}>
                            <ButtonItem
                              layout="below"
                              onClick={async () => {
                                const res = await discordAction("share_source", { sourceId: sc.id, sourceName: sc.name });
                                props.setShowShareSources(false);
                                toaster.toast({
                                  title: "Discord",
                                  body: res && res.ok
                                    ? `Udostępnianie: ${res.sourceName || sc.name}`
                                    : res?.error || `Błąd udostępniania: ${sc.name}`,
                                });
                                setTimeout(props.onRefresh, 1200);
                              }}
                            >
                              {`${sc.isGamescope ? "🎮" : "🖥️"} ${sc.name}${sc.isBlack ? " (czarny ekran)" : ""}`}
                            </ButtonItem>
                          </PanelSectionRow>
                        ))}
                        {props.shareSources.windows.slice(0, 8).map((win) => {
                          const isGame = Boolean(
                            props.shareSources?.detectedGame &&
                              props.shareSources.detectedGame.id === win.id
                          );
                          return (
                            <PanelSectionRow key={win.id}>
                              <ButtonItem
                                layout="below"
                                onClick={async () => {
                                  const res = await discordAction("share_source", { sourceId: win.id, sourceName: win.name });
                                  props.setShowShareSources(false);
                                  toaster.toast({
                                    title: "Discord",
                                    body: res && res.ok
                                      ? `Udostępnianie: ${res.sourceName || win.name}`
                                      : res?.error || `Błąd udostępniania: ${win.name}`,
                                  });
                                  setTimeout(props.onRefresh, 1200);
                                }}
                              >
                                {`${isGame ? "🎮" : "🪟"} ${win.name}${win.isBlack ? " (czarny ekran)" : ""}`}
                              </ButtonItem>
                            </PanelSectionRow>
                          );
                        })}
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {!dc.inVoice && (
            <div style={{ padding: "0 6px 8px 6px" }}>
              <AudioMixControl
                mix={props.audioMix.mix}
                gameVol={props.audioMix.gameVol}
                discordVol={props.audioMix.discordVol}
                gameStreams={props.audioMix.gameStreams}
                discordStreams={props.audioMix.discordStreams}
                onChange={props.onChangeAudioMix}
              />
            </div>
          )}

          {dcServers.length > 0 && (
            <div style={{ padding: "0 6px 8px 6px" }}>
              <Focusable style={{ display: "flex", flexDirection: "row", flexWrap: "wrap", gap: "5px", alignItems: "center" }}>
                <DialogButton
                  style={{
                    minWidth: 0,
                    padding: "4px 8px",
                    fontSize: "11px",
                    background:
                      props.selectedGuildId === "all"
                        ? "rgba(88, 101, 242, 0.35)"
                        : "rgba(255, 255, 255, 0.06)",
                    border:
                      props.selectedGuildId === "all"
                        ? "1px solid #5865F2"
                        : "1px solid rgba(255, 255, 255, 0.12)",
                  }}
                  onClick={() => props.setSelectedGuildId("all")}
                >
                  Wszystkie
                </DialogButton>
                {dcServers.slice(0, 8).map((srv) => {
                  const isSel = props.selectedGuildId === srv.guildId;
                  return (
                    <DialogButton
                      key={srv.guildId}
                      style={{
                        minWidth: 0,
                        padding: "4px 8px",
                        fontSize: "11px",
                        background: isSel
                          ? "rgba(88, 101, 242, 0.35)"
                          : "rgba(255, 255, 255, 0.06)",
                        border: isSel
                          ? "1px solid #5865F2"
                          : "1px solid rgba(255, 255, 255, 0.12)",
                      }}
                      onClick={() => {
                        props.setSelectedGuildId(srv.guildId);
                        if (!vcs.some((v) => v.guildId === srv.guildId)) {
                          props.onScanGuild(srv.guildId, srv.name);
                        }
                      }}
                    >
                      {(srv.name || srv.guildId).slice(0, 14)}
                    </DialogButton>
                  );
                })}
                <DialogButton
                  style={{
                    minWidth: "30px",
                    width: "30px",
                    height: "28px",
                    padding: "0",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                  onClick={() => {
                    const target =
                      props.selectedGuildId !== "all"
                        ? dcServers.find((s) => s.guildId === props.selectedGuildId)
                        : dcServers.find((s) => s.active) || dcServers[0];
                    if (target) props.onScanGuild(target.guildId, target.name);
                    else props.onRefresh();
                  }}
                >
                  <FaSync size={11} />
                </DialogButton>
              </Focusable>
            </div>
          )}

          {filteredVcs.length === 0 ? (
            <PanelSectionRow>
              <Field
                label={props.scanningGuildId ? "⏳ Skanowanie kanałów..." : "Brak zeskanowanych kanałów"}
                description="Wybierz serwer powyżej lub kliknij 🔄, aby pobrać listę kanałów głosowych."
              />
            </PanelSectionRow>
          ) : (
            filteredVcs.slice(0, 15).map((vc) => {
              const isHere = Boolean(dc.inVoice && dc.voiceChannelId === vc.id);
              const isFav = favKeySet.has(`${vc.guildId}:${vc.id}`);
              const descParts: string[] = [];
              if (vc.guildName) descParts.push(vc.guildName);
              if (vc.users && vc.users.length > 0) descParts.push(vc.users.join(", "));
              else if (vc.usersCount > 0) descParts.push(`Osób: ${vc.usersCount}`);
              else descParts.push(isHere ? "Kliknij, aby rozłączyć" : "Kliknij, aby dołączyć");
              return (
                <div key={`${vc.guildId}:${vc.id}`} style={{ padding: "2px 8px" }}>
                  <Focusable style={{ display: "flex", flexDirection: "row", gap: "6px", alignItems: "stretch" }}>
                    <DialogButton
                      style={{
                        flex: 1,
                        minWidth: 0,
                        padding: "6px 8px",
                        textAlign: "left",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "flex-start",
                        gap: "2px",
                        background: isHere ? "rgba(166, 227, 161, 0.2)" : "rgba(255, 255, 255, 0.06)",
                        border: isHere ? "1px solid #A6E3A1" : "1px solid rgba(255, 255, 255, 0.12)",
                      }}
                      onClick={() => props.onJoinVoice(vc)}
                    >
                      <span style={{ fontSize: "12px", fontWeight: 600 }}>
                        {`${isHere ? "🟢" : isFav ? "⭐" : "🔊"} ${vc.name}${vc.usersCount > 0 ? ` (${vc.usersCount})` : ""}`}
                      </span>
                      <span style={{ fontSize: "10px", opacity: 0.75 }}>{descParts.join(" • ")}</span>
                    </DialogButton>
                    <DialogButton
                      style={{
                        minWidth: "36px",
                        width: "36px",
                        padding: "0",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: "14px",
                        background: isFav ? "rgba(249, 226, 175, 0.25)" : "rgba(255, 255, 255, 0.06)",
                        border: isFav ? "1px solid #F9E2AF" : "1px solid rgba(255, 255, 255, 0.12)",
                      }}
                      onClick={async () => {
                        const res = await toggleFavoriteVoiceChannel(
                          vc.guildId,
                          vc.id,
                          vc.name,
                          vc.guildName || ""
                        );
                        if (res && res.ok) {
                          toaster.toast({
                            title: "Discord",
                            body: res.favorited
                              ? `Dodano do ulubionych: ${vc.name}`
                              : `Usunięto z ulubionych: ${vc.name}`,
                          });
                        }
                        props.onRefresh();
                      }}
                    >
                      {isFav ? "⭐" : "☆"}
                    </DialogButton>
                  </Focusable>
                </div>
              );
            })
          )}
        </PanelSection>
      ) : (
        <PanelSection title={isDiscord ? "Wiadomości DM" : "Rozmowy"}>
          {svcChats.length > 0 && (
            <div ref={searchWrapRef} style={{ padding: "2px 6px 4px 6px" }}>
              <PanelSectionRow>
                <TextField
                  label="🔍 Szukaj czatu"
                  value={props.chatSearch}
                  onChange={(e) => props.setChatSearch(e.target.value)}
                />
              </PanelSectionRow>
              {props.chatSearch.trim().length > 0 && (
                <PanelSectionRow>
                  <ButtonItem layout="below" onClick={() => props.setChatSearch("")}>
                    {`✖ Wyczyść wyszukiwanie (${filteredChats.length})`}
                  </ButtonItem>
                </PanelSectionRow>
              )}
            </div>
          )}
          {svcChats.length > 0 && (
            <div style={{ padding: "2px 8px 6px 8px" }}>
              <Focusable style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                <DialogButton
                  style={{
                    minWidth: 0,
                    padding: "5px 6px",
                    fontSize: "11px",
                    fontWeight: !props.unreadOnlyFilter ? 700 : 500,
                    background: !props.unreadOnlyFilter
                      ? "rgba(137, 180, 250, 0.3)"
                      : "rgba(255, 255, 255, 0.06)",
                    border: !props.unreadOnlyFilter
                      ? "1px solid #89B4FA"
                      : "1px solid rgba(255, 255, 255, 0.14)",
                  }}
                  onClick={() => props.setUnreadOnlyFilter(false)}
                >
                  {`📋 Wszystkie (${svcChats.length})`}
                </DialogButton>
                <DialogButton
                  style={{
                    minWidth: 0,
                    padding: "5px 6px",
                    fontSize: "11px",
                    fontWeight: props.unreadOnlyFilter ? 700 : 500,
                    background: props.unreadOnlyFilter
                      ? "rgba(243, 139, 168, 0.3)"
                      : "rgba(255, 255, 255, 0.06)",
                    border: props.unreadOnlyFilter
                      ? "1px solid #F38BA8"
                      : "1px solid rgba(255, 255, 255, 0.14)",
                  }}
                  onClick={() => props.setUnreadOnlyFilter(true)}
                >
                  {`📩 Nieprzecz. (${unreadChatsCount})`}
                </DialogButton>
              </Focusable>
            </div>
          )}

          {((!isAll && svc && svc.unreadCount > 0) || (isAll && props.visibleTotalUnread > 0)) && (
            <PanelSectionRow>
              <ButtonItem
                layout="below"
                onClick={async () => {
                  await markAllRead(isAll ? "" : props.serviceId);
                  toaster.toast({
                    title: "CommHub",
                    body: isAll
                      ? "Oznaczono wszystkie komunikatory jako przeczytane"
                      : `Oznaczono ${appTitle} jako przeczytane`,
                  });
                  props.onRefresh();
                }}
              >
                {isAll ? "✅ Oznacz wszystko jako przeczytane" : `✅ Oznacz ${appTitle} jako przeczytane`}
              </ButtonItem>
            </PanelSectionRow>
          )}

          {filteredChats.length === 0 ? (
            <>
              <PanelSectionRow>
                <Field
                  label={
                    props.unreadOnlyFilter && svcChats.length > 0
                      ? "Brak nieprzeczytanych rozmów"
                      : svc?.loadError
                        ? "⚠️ Błąd ładowania aplikacji"
                        : svc?.authRequired
                          ? "🔒 Wymaga logowania"
                          : svc?.loading || (svc && !svc.ready) || (svc && !svc.loggedIn)
                            ? "⏳ Synchronizacja komunikatora..."
                            : "Brak rozmów na liście"
                  }
                  description={
                    props.unreadOnlyFilter && svcChats.length > 0
                      ? "Przełącz na „Wszystkie”, aby zobaczyć pozostałe rozmowy."
                      : svc?.loadError ||
                        (svc?.authRequired
                          ? svc.authReason ||
                            "Otwórz CommHub w Trybie Pulpitu lub z Biblioteki Steam i zaloguj się."
                          : "Poczekaj chwilę na synchronizację albo kliknij przycisk przeładowania poniżej.")
                  }
                />
              </PanelSectionRow>
              {!isAll && !props.unreadOnlyFilter && (
                <PanelSectionRow>
                  <ButtonItem
                    layout="below"
                    onClick={async () => {
                      await wakeService(props.serviceId, true);
                      toaster.toast({ title: "CommHub", body: `Przeładowywanie: ${appTitle}` });
                      setTimeout(props.onRefresh, 2000);
                      setTimeout(props.onRefresh, 5000);
                    }}
                  >
                    {`🔄 Przeładuj ${appTitle}`}
                  </ButtonItem>
                </PanelSectionRow>
              )}
            </>
          ) : (
            filteredChats.slice(0, 40).map((c) => {
              const svcLabel = props.serviceNameById[c.service] || (c.service || "").toUpperCase();
              const svcAccent = getBrandColor(c.service);
              const norm = normalizeChatDisplay(c);
              const isUnread = (c.unreadCount || 0) > 0;
              const showCallBtn = isDiscord && props.discordMode === "chats" && Boolean(props.onCallDiscordContact);

              return (
                <div key={`${c.service}:${c.chatId || norm.chatName}`} style={{ padding: "2px 8px" }}>
                  <Focusable style={{ display: "flex", flexDirection: "row", gap: "6px", alignItems: "stretch" }}>
                    <DialogButton
                      style={{
                        flex: 1,
                        minWidth: 0,
                        padding: "8px 10px",
                        textAlign: "left",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "flex-start",
                        gap: "3px",
                        borderRadius: "10px",
                        background: isUnread
                          ? hexToRgba(svcAccent, 0.16)
                          : "rgba(255, 255, 255, 0.055)",
                        border: isUnread
                          ? `1px solid ${hexToRgba(svcAccent, 0.5)}`
                          : "1px solid rgba(255, 255, 255, 0.1)",
                        borderLeft: isUnread
                          ? `3px solid ${svcAccent}`
                          : `3px solid ${hexToRgba(svcAccent, 0.32)}`,
                      }}
                      onClick={() => props.onOpenChat({ ...c, chatName: norm.chatName }, props.serviceId)}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          width: "100%",
                          gap: "6px",
                        }}
                      >
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "6px",
                            minWidth: 0,
                            overflow: "hidden",
                          }}
                        >
                          {renderStatusDot(norm.status)}
                          <span
                            style={{
                              fontSize: "12.5px",
                              fontWeight: isUnread ? 700 : 600,
                              color: isUnread ? "#FFFFFF" : "rgba(255, 255, 255, 0.92)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {norm.chatName}
                          </span>
                        </span>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", flexShrink: 0 }}>
                          {isAll && (
                            <span
                              style={{
                                fontSize: "9.5px",
                                fontWeight: 700,
                                padding: "1px 5px",
                                borderRadius: "6px",
                                background: hexToRgba(svcAccent, 0.24),
                                color: "#F2F4F8",
                                letterSpacing: "0.02em",
                              }}
                            >
                              {svcLabel.slice(0, 10)}
                            </span>
                          )}
                          {isUnread && (
                            <span
                              style={{
                                fontSize: "10px",
                                fontWeight: 800,
                                padding: "1px 6px",
                                borderRadius: "10px",
                                background: "#F38BA8",
                                color: "#11111B",
                              }}
                            >
                              {c.unreadCount}
                            </span>
                          )}
                        </span>
                      </div>
                      <span
                        style={{
                          fontSize: "10.5px",
                          lineHeight: "1.25",
                          color: isUnread
                            ? "rgba(255, 255, 255, 0.86)"
                            : "rgba(255, 255, 255, 0.6)",
                          fontWeight: isUnread ? 500 : 400,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          maxWidth: "100%",
                        }}
                      >
                        {norm.preview || (showCallBtn ? "Kliknij, aby otworzyć DM" : "Kliknij, aby otworzyć rozmowę")}
                      </span>
                    </DialogButton>
                    {showCallBtn && (
                      <DialogButton
                        style={{
                          minWidth: "40px",
                          width: "40px",
                          padding: "0",
                          borderRadius: "10px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          background: "rgba(166, 227, 161, 0.2)",
                          border: "1px solid rgba(166, 227, 161, 0.55)",
                        }}
                        onClick={() => props.onCallDiscordContact && props.onCallDiscordContact({ ...c, chatName: norm.chatName })}
                      >
                        <FaPhone size={13} color="#A6E3A1" />
                      </DialogButton>
                    )}
                  </Focusable>
                </div>
              );
            })
          )}
        </PanelSection>
      )}
    </>
  );
}
