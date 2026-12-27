import {
  addEventListener,
  definePlugin,
  removeEventListener,
  toaster,
} from "@decky/api";
import {
  ButtonItem,
  DialogButton,
  Field,
  Focusable,
  PanelSection,
  PanelSectionRow,
  staticClasses,
} from "@decky/ui";
import { useEffect, useRef, useState } from "react";
import { FaComments } from "react-icons/fa";
import { AudioMixControl } from "./components/AudioMixControl";
import { VoiceControlBar } from "./components/VoiceControlBar";
import {
  applyAllSpellcheckSuggestions,
  applySpellcheckSuggestion,
  chatCacheKey,
  getBrandColor,
  hexToRgba,
  normalizeChatDisplay,
  renderServiceIcon,
} from "./helpers";
import {
  AudioMixState,
  ChatMessage,
  CommHubChat,
  CommHubService,
  CommHubSettings,
  CommHubState,
  DEFAULT_QUICK_REPLIES,
  DiagnosticsResponse,
  IncomingCall,
  ShareSourcesResponse,
  SpellcheckIssue,
  SteamScreenshot,
  UpdateCheckResult,
  UpdateStatusResult,
  ViewState,
  VoiceChannel,
  addSpellcheckWord,
  callAction,
  callDiscordContact,
  checkUpdates,
  discordAction,
  getAudioMix,
  getChatMessages,
  getServiceDiagnostics,
  getSettings,
  getState,
  getUpdateStatus,
  hideChat,
  joinLastVoice,
  listDiscordShareSources,
  listSteamScreenshots,
  localServiceControl,
  markAllRead,
  markChatRead,
  runUpdate,
  saveSettings,
  sendChatMessage,
  sendSteamScreenshot,
  setAudioMix,
  spellcheckText,
  toggleMuteChat,
  wakeService,
} from "./types";
import { AppView } from "./views/AppView";
import { ChatView } from "./views/ChatView";
import { DiagnosticsView } from "./views/DiagnosticsView";
import { SettingsView } from "./views/SettingsView";
import { SpotifyView } from "./views/SpotifyView";

function normalizeLoadedSettings(saved: CommHubSettings): CommHubSettings {
  return {
    ...saved,
    api_token: saved.api_token || "",
    show_home_voice_bar: saved.show_home_voice_bar !== false,
    spellcheck_enabled: saved.spellcheck_enabled !== false,
    quick_replies:
      Array.isArray(saved.quick_replies) && saved.quick_replies.length > 0
        ? saved.quick_replies
        : DEFAULT_QUICK_REPLIES,
    disabled_services: Array.isArray(saved.disabled_services) ? saved.disabled_services : [],
    hidden_chats: Array.isArray(saved.hidden_chats) ? saved.hidden_chats : [],
  };
}

function Content() {
  const [state, setState] = useState<CommHubState | null>(null);
  const [settings, setSettings] = useState<CommHubSettings>({
    host: "127.0.0.1",
    port: 17321,
    api_token: "",
    update_repo: "coffynerd/CommHub",
    toasts_enabled: true,
    call_toasts_enabled: true,
    auto_unmute_mic: true,
    show_home_voice_bar: true,
    spellcheck_enabled: true,
    quick_replies: DEFAULT_QUICK_REPLIES,
    poll_interval: 3.0,
    disabled_services: [],
    hidden_chats: [],
  });

  const [view, setView] = useState<ViewState>({ name: "home" });
  const [discordMode, setDiscordMode] = useState<"voice" | "chats">("voice");
  const [selectedGuildId, setSelectedGuildId] = useState<string>("all");
  const [scanningGuildId, setScanningGuildId] = useState<string>("");
  const [unreadOnlyFilter, setUnreadOnlyFilter] = useState<boolean>(false);
  const [chatSearch, setChatSearch] = useState<string>("");

  const [hostDraft, setHostDraft] = useState("127.0.0.1");
  const [portDraft, setPortDraft] = useState("17321");
  const [tokenDraft, setTokenDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatIsGroup, setChatIsGroup] = useState<boolean>(false);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [chatError, setChatError] = useState("");
  const [replyDraft, setReplyDraft] = useState("");
  const [sendingReply, setSendingReply] = useState(false);
  const [expandedImgKey, setExpandedImgKey] = useState<string>("");
  const [spellIssues, setSpellIssues] = useState<SpellcheckIssue[]>([]);
  const spellReqSeqRef = useRef(0);

  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [runningUpdate, setRunningUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatusResult | null>(null);
  const [updateMsg, setUpdateMsg] = useState<string>("");
  const [sudoPassword, setSudoPassword] = useState<string>("");
  const [showSudoField, setShowSudoField] = useState<boolean>(false);
  const [showEngineServices, setShowEngineServices] = useState(false);

  const [showScreenshots, setShowScreenshots] = useState(false);
  const [screenshots, setScreenshots] = useState<SteamScreenshot[]>([]);
  const [loadingShots, setLoadingShots] = useState(false);
  const [sendingShotPath, setSendingShotPath] = useState("");
  const [shotsError, setShotsError] = useState("");

  const [showShareSources, setShowShareSources] = useState(false);
  const [shareSources, setShareSources] = useState<ShareSourcesResponse | null>(null);
  const [loadingSources, setLoadingSources] = useState(false);

  const [diagData, setDiagData] = useState<DiagnosticsResponse | null>(null);
  const [loadingDiag, setLoadingDiag] = useState(false);
  const [audioMixState, setAudioMixState] = useState<AudioMixState>({
    mix: 0,
    gameVol: 100,
    discordVol: 100,
    discordStreams: 0,
    gameStreams: 0,
  });

  const activeChatRef = useRef<{ serviceId: string; chatId: string; chatName: string } | null>(null);
  activeChatRef.current =
    view.name === "chat"
      ? { serviceId: view.serviceId, chatId: view.chatId, chatName: view.chatName }
      : null;
  const msgCacheRef = useRef<Record<string, { messages: ChatMessage[]; isGroup: boolean }>>({});

  const refresh = async () => {
    try {
      const snap = await getState();
      setState(snap);
    } catch {
      // ignore transient errors
    }
  };

  useEffect(() => {
    (async () => {
      try {
        const s = await getSettings();
        const norm = normalizeLoadedSettings(s);
        setSettings(norm);
        setHostDraft(norm.host);
        setPortDraft(String(norm.port));
        setTokenDraft(norm.api_token || "");
      } catch {
        // ignore
      }
      await refresh();
    })();

    const onState = (snap: CommHubState) => {
      setState(snap);
      if (snap && snap.audioMix && typeof snap.audioMix.mix === "number") {
        setAudioMixState(snap.audioMix);
      }
    };
    getAudioMix()
      .then((m) => {
        if (m && typeof m.mix === "number") setAudioMixState(m);
      })
      .catch(() => {});
    addEventListener<[CommHubState]>("commhub_state", onState);
    return () => {
      removeEventListener("commhub_state", onState);
    };
  }, []);

  useEffect(() => {
    if (view.name !== "settings") return;
    let cancelled = false;
    const pollStatus = async () => {
      try {
        const st = await getUpdateStatus();
        if (!cancelled && st) {
          setUpdateStatus(st);
          if (st.state === "running") {
            setUpdateMsg(`⏳ ${st.step || "Trwa instalacja w tle..."}`);
          } else if (st.state === "done" && runningUpdate) {
            setRunningUpdate(false);
            setUpdateMsg(`✅ ${st.step || "Zakończono pomyślnie"}`);
          } else if (st.state === "error" && st.exitCode) {
            setUpdateMsg(`⚠️ ${st.step || "Błąd aktualizacji"} (kod ${st.exitCode})`);
          }
        }
      } catch {
        // ignore transient RPC errors
      }
    };
    pollStatus();
    const t = setInterval(pollStatus, 2500);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [view.name, runningUpdate]);

  const fetchMessages = async (
    target: { serviceId: string; chatId: string; chatName: string },
    silent = false
  ) => {
    const ckey = chatCacheKey(target.serviceId, target.chatId, target.chatName);
    if (!silent) {
      const cached = msgCacheRef.current[ckey];
      if (cached && cached.messages.length > 0) {
        setMessages(cached.messages);
        setChatIsGroup(Boolean(cached.isGroup));
      }
      setLoadingMsgs(true);
      setChatError("");
    }
    try {
      const res = await getChatMessages(target.serviceId, target.chatId, target.chatName, 25);
      const cur = activeChatRef.current;
      if (
        !cur ||
        cur.serviceId !== target.serviceId ||
        (cur.chatId !== target.chatId && cur.chatName !== target.chatName)
      ) {
        return;
      }
      if (res && res.ok) {
        const nextMsgs = Array.isArray(res.messages) ? res.messages : [];
        const nextIsGroup = Boolean(res.isGroup);
        msgCacheRef.current[ckey] = { messages: nextMsgs, isGroup: nextIsGroup };
        setMessages(nextMsgs);
        setChatIsGroup(nextIsGroup);
        setChatError(res.error || "");
        if (!silent && nextMsgs.some((m) => Array.isArray(m.images) && m.images.some((im) => !im.dataUrl && im.path))) {
          setTimeout(() => fetchMessages(target, true), 1000);
        }
      } else if (!silent) {
        setChatError((res && res.error) || "Nie udało się pobrać wiadomości");
      }
    } catch (e: any) {
      if (!silent) {
        setChatError(String(e?.message || e || "Błąd odczytu czatu"));
      }
    } finally {
      if (!silent) setLoadingMsgs(false);
    }
  };

  useEffect(() => {
    if (view.name !== "chat") return;
    const t = setInterval(() => {
      fetchMessages({ serviceId: view.serviceId, chatId: view.chatId, chatName: view.chatName }, true);
    }, 4500);
    return () => clearInterval(t);
  }, [view.name, view.name === "chat" ? `${view.serviceId}:${view.chatId}:${view.chatName}` : ""]);

  useEffect(() => {
    if (view.name !== "chat" || settings.spellcheck_enabled === false) {
      setSpellIssues([]);
      return;
    }
    const text = replyDraft;
    if (text.trim().length < 2) {
      setSpellIssues([]);
      return;
    }
    const seq = ++spellReqSeqRef.current;
    const timer = window.setTimeout(async () => {
      try {
        const res = await spellcheckText(text);
        if (spellReqSeqRef.current !== seq) return;
        if (res && res.ok && Array.isArray(res.issues)) {
          setSpellIssues(res.issues);
        } else {
          setSpellIssues([]);
        }
      } catch {
        if (spellReqSeqRef.current === seq) setSpellIssues([]);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [replyDraft, view.name, settings.spellcheck_enabled]);

  const disabledSet = new Set((settings.disabled_services || []).map((x) => x.toLowerCase()));
  const hiddenChatsList = Array.isArray(settings.hidden_chats) ? settings.hidden_chats : [];

  const isChatHiddenLocal = (service: string, chatId: string, chatName: string) => {
    const svc = service.toLowerCase();
    const cid = (chatId || "").toLowerCase();
    const cname = (chatName || "").toLowerCase();
    return hiddenChatsList.some((h) => {
      if ((h.service || "").toLowerCase() !== svc) return false;
      const hcid = (h.chatId || "").toLowerCase();
      const hcname = (h.chatName || "").toLowerCase();
      if (cid && hcid && cid === hcid) return true;
      if (cname && hcname && cname === hcname) return true;
      return false;
    });
  };

  const allServices = state?.services || [];
  const enabledServices = allServices.filter((s) => s.enabled && s.id !== "spotify");
  const visibleServices = enabledServices.filter((s) => !disabledSet.has(s.id.toLowerCase()));
  const visibleServiceIds = new Set(visibleServices.map((s) => s.id));
  const visibleTotalUnread = visibleServices.reduce((acc, s) => acc + (s.unreadCount || 0), 0);

  const serviceNameById: Record<string, string> = {};
  const serviceColorById: Record<string, string> = {};
  for (const s of allServices) {
    serviceNameById[s.id] = s.name;
    serviceColorById[s.id] = getBrandColor(s.id, s.color);
  }

  const chatMap = new Map<string, CommHubChat>();
  for (const c of state?.chats || []) {
    if (!c.service) continue;
    if (disabledSet.has(c.service.toLowerCase())) continue;
    if (isChatHiddenLocal(c.service, c.chatId || "", c.chatName || "")) continue;
    const key = `${c.service}::${(c.chatId || c.chatName || "").toLowerCase()}`;
    if (!chatMap.has(key)) chatMap.set(key, c);
  }
  for (const n of state?.notifications || []) {
    if (!n.service || !n.chatName) continue;
    if (disabledSet.has(n.service.toLowerCase())) continue;
    if (isChatHiddenLocal(n.service, "", n.chatName)) continue;
    const key = `${n.service}::${n.chatName.toLowerCase()}`;
    if (!chatMap.has(key)) {
      chatMap.set(key, {
        service: n.service,
        chatId: "",
        chatName: n.chatName,
        preview: n.body || "",
        unreadCount: n.unread ? 1 : 0,
      });
    }
  }
  const allChats = Array.from(chatMap.values());
  const latestUnreadChat = allChats.find((c) => (c.unreadCount || 0) > 0) || null;
  const dc = state?.discord || {};
  const vcs = dc.voiceChannels || [];
  const localRunning = Boolean(state?.localServiceActive || state?.connected);

  const persistSettings = async (patch: Partial<CommHubSettings>) => {
    const saved = await saveSettings(patch);
    const norm = normalizeLoadedSettings(saved);
    setSettings(norm);
    setHostDraft(norm.host);
    setPortDraft(String(norm.port));
    setTokenDraft(norm.api_token || "");
    toaster.toast({ title: "CommHub", body: "Zapisano ustawienia" });
    await refresh();
  };

  const handleCall = async (action: "accept" | "reject") => {
    setBusy(true);
    try {
      const res = await callAction(action, state?.incomingCall?.service || "");
      const msg =
        action === "accept"
          ? res && res.micUnmuted
            ? "Odebrano połączenie (mikrofon odciszony)"
            : "Odebrano połączenie"
          : "Odrzucono połączenie";
      toaster.toast({ title: "CommHub", body: msg });
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const handleChangeAudioMix = async (nextMix: number) => {
    const clamped = Math.max(-100, Math.min(100, Math.round(Number(nextMix) || 0)));
    const gameVol = clamped > 0 ? Math.max(0, 100 - clamped) : 100;
    const discordVol = clamped < 0 ? Math.max(0, 100 + clamped) : 100;
    setAudioMixState((prev) => ({
      ...prev,
      mix: clamped,
      gameVol,
      discordVol,
    }));
    try {
      const res = await setAudioMix(clamped);
      if (res && typeof res.mix === "number") {
        setAudioMixState(res);
      }
    } catch {
      // ignore transient errors
    }
  };

  const openApp = (serviceId: string) => {
    setUnreadOnlyFilter(false);
    setChatSearch("");
    setView({ name: "app", serviceId });
    if (serviceId === "discord") {
      setDiscordMode(dc.inVoice || vcs.length > 0 ? "voice" : "chats");
    }
    if (serviceId !== "all") {
      const targetSvc = allServices.find((s) => s.id === serviceId);
      if (targetSvc && !targetSvc.loggedIn && !targetSvc.loading) {
        wakeService(serviceId, false).catch(() => {});
        setTimeout(refresh, 1500);
      }
    }
  };

  const handleCallDiscordContact = async (c: { chatId?: string; chatName: string }) => {
    const res = await callDiscordContact(c.chatId || "", c.chatName || "");
    if (res && res.ok) {
      toaster.toast({
        title: "Discord",
        body: res.micUnmuted
          ? `📞 Dzwonienie do: ${c.chatName} (mikrofon WŁ)`
          : `📞 Dzwonienie do: ${c.chatName}`,
      });
    } else {
      toaster.toast({
        title: "Discord — błąd",
        body: (res && res.error) || "Nie udało się zadzwonić",
      });
    }
    setTimeout(refresh, 900);
    setTimeout(refresh, 2200);
  };

  const openChat = (c: CommHubChat, returnTo: string) => {
    const target = {
      serviceId: c.service,
      chatId: c.chatId || "",
      chatName: c.chatName || "Czat",
    };
    const ckey = chatCacheKey(target.serviceId, target.chatId, target.chatName);
    const cached = msgCacheRef.current[ckey];
    setMessages(cached ? cached.messages : []);
    setChatIsGroup(cached ? Boolean(cached.isGroup) : false);
    setChatError("");
    setReplyDraft("");
    setExpandedImgKey("");
    setView({ name: "chat", ...target, returnTo });
    fetchMessages(target, false);
  };

  const handleSendReply = async (rawText: string) => {
    if (view.name !== "chat") return;
    const text = rawText.trim();
    if (!text) return;
    setSendingReply(true);
    setChatError("");
    try {
      const res = await sendChatMessage(view.serviceId, text, view.chatId, view.chatName);
      if (res && res.ok && res.sent !== false) {
        setReplyDraft("");
        setSpellIssues([]);
        if (Array.isArray(res.messages) && res.messages.length > 0) {
          const ckey = chatCacheKey(view.serviceId, view.chatId, view.chatName);
          const nextIsGroup = Boolean(res.isGroup ?? chatIsGroup);
          msgCacheRef.current[ckey] = { messages: res.messages, isGroup: nextIsGroup };
          setMessages(res.messages);
          setChatIsGroup(nextIsGroup);
        }
        toaster.toast({ title: "CommHub", body: `Wysłano do: ${view.chatName}` });
      } else {
        const err = (res && res.error) || "Nie udało się wysłać wiadomości";
        setChatError(err);
        toaster.toast({ title: "CommHub — błąd", body: err });
      }
    } catch (e: any) {
      setChatError(String(e?.message || e || "Błąd wysyłania"));
    } finally {
      setSendingReply(false);
    }
  };

  const loadScreenshots = async () => {
    setLoadingShots(true);
    setShotsError("");
    try {
      const res = await listSteamScreenshots(12);
      if (res && res.ok) {
        setScreenshots(Array.isArray(res.screenshots) ? res.screenshots : []);
      } else {
        setShotsError((res && res.error) || "Nie znaleziono zrzutów ekranu");
      }
    } catch (e: any) {
      setShotsError(String(e?.message || e || "Błąd odczytu zrzutów"));
    } finally {
      setLoadingShots(false);
    }
  };

  const handleSendScreenshot = async (shot: SteamScreenshot) => {
    if (view.name !== "chat" || sendingShotPath) return;
    setSendingShotPath(shot.path);
    setChatError("");
    try {
      const res = await sendSteamScreenshot(
        view.serviceId,
        shot.path,
        view.chatId,
        view.chatName,
        replyDraft.trim()
      );
      if (res && res.ok && res.sent !== false) {
        setReplyDraft("");
        setSpellIssues([]);
        setShowScreenshots(false);
        if (Array.isArray(res.messages) && res.messages.length > 0) {
          const ckey = chatCacheKey(view.serviceId, view.chatId, view.chatName);
          const nextIsGroup = Boolean(res.isGroup ?? chatIsGroup);
          msgCacheRef.current[ckey] = { messages: res.messages, isGroup: nextIsGroup };
          setMessages(res.messages);
          setChatIsGroup(nextIsGroup);
        }
        toaster.toast({ title: "CommHub", body: `Wysłano zrzut ekranu (${shot.gameName})` });
      } else {
        const err = (res && res.error) || "Nie udało się wysłać zrzutu ekranu";
        setChatError(err);
        toaster.toast({ title: "CommHub — błąd", body: err });
      }
    } catch (e: any) {
      setChatError(String(e?.message || e || "Błąd wysyłania zrzutu"));
    } finally {
      setSendingShotPath("");
    }
  };

  const loadShareSources = async () => {
    setLoadingSources(true);
    try {
      const res = await listDiscordShareSources();
      setShareSources(res);
    } catch (e: any) {
      setShareSources({ ok: false, screens: [], windows: [], error: String(e?.message || e) });
    } finally {
      setLoadingSources(false);
    }
  };

  const loadDiagnostics = async () => {
    setLoadingDiag(true);
    try {
      const res = await getServiceDiagnostics();
      setDiagData(res);
    } catch (e: any) {
      setDiagData({ ok: false, error: String(e?.message || e) });
    } finally {
      setLoadingDiag(false);
    }
  };

  const handleHideActiveChat = async () => {
    if (view.name !== "chat") return;
    const saved = await hideChat(view.serviceId, view.chatId, view.chatName);
    setSettings(normalizeLoadedSettings(saved));
    toaster.toast({ title: "CommHub", body: `Ukryto czat: ${view.chatName}` });
    setView(view.returnTo === "home" ? { name: "home" } : { name: "app", serviceId: view.returnTo });
  };

  const handleLocalControl = async () => {
    setBusy(true);
    try {
      const action = localRunning ? "stop" : "start";
      const res = await localServiceControl(action);
      if (res && res.ok) {
        toaster.toast({
          title: "CommHub",
          body: action === "start" ? "Uruchomiono lokalny CommHub" : "Zatrzymano lokalny CommHub",
        });
      } else {
        toaster.toast({
          title: "CommHub — błąd",
          body: (res && res.error) || "Nie udało się wykonać akcji",
        });
      }
      setTimeout(refresh, 1500);
      setTimeout(refresh, 4000);
    } finally {
      setBusy(false);
    }
  };

  const handleScanGuild = async (guildId: string, guildName?: string) => {
    setScanningGuildId(guildId);
    try {
      await discordAction("scan_server", { guildId, guildName });
      setTimeout(refresh, 900);
      setTimeout(refresh, 2200);
    } finally {
      setTimeout(() => setScanningGuildId(""), 1200);
    }
  };

  const handleJoinVoice = async (vc: VoiceChannel) => {
    const isConnectedHere = Boolean(dc.inVoice && dc.voiceChannelId === vc.id);
    await discordAction("join_voice", {
      guildId: vc.guildId,
      channelId: vc.id,
      channelName: vc.name,
    });
    toaster.toast({
      title: "Discord",
      body: isConnectedHere ? `Rozłączanie: ${vc.name}` : `Dołączanie: ${vc.name}`,
    });
    setTimeout(refresh, 900);
  };

  const handleCheckUpdates = async () => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    setUpdateMsg("Sprawdzanie repozytorium GitHub...");
    try {
      const res = await checkUpdates();
      setUpdateInfo(res);
      if (!res || !res.ok) {
        setUpdateMsg(`❌ Błąd: ${(res && res.error) || "brak połączenia z GitHub"}`);
      } else if (res.anyUpdateAvailable) {
        setUpdateMsg("🆕 Dostępna nowa wersja na GitHubie!");
      } else {
        setUpdateMsg("✅ Wszystko jest aktualne.");
      }
    } catch (e: any) {
      setUpdateMsg(`❌ Błąd: ${String(e?.message || e)}`);
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleRunUpdate = async (target: "commhub" | "decky" | "both") => {
    if (runningUpdate) return;
    const pwd = target === "decky" || target === "both" ? sudoPassword : "";
    setSudoPassword("");
    setRunningUpdate(true);
    setUpdateMsg(`⏳ Pobieranie i uruchamianie (${target})...`);
    try {
      const res = await runUpdate(target, pwd);
      if (res && res.ok) {
        setShowSudoField(false);
        setUpdateStatus({
          ok: true,
          state: "running",
          target,
          step: "Uruchamianie instalatora w tle...",
          logPath: res.logPath,
        });
        setUpdateMsg(`⏳ Uruchomiono (${target}) w tle! Log: ${res.logPath || "~/.config/commhub/update.log"}`);
        toaster.toast({ title: "CommHub", body: `Uruchomiono instalację / aktualizację (${target})` });
      } else if (res && res.needsSudoPassword) {
        setShowSudoField(true);
        setUpdateMsg(`🔐 ${res.error || "Wpisz hasło sudo i spróbuj ponownie."}`);
        toaster.toast({
          title: "CommHub — wymagane hasło sudo",
          body: res.error || "Wpisz hasło w polu powyżej",
        });
        setRunningUpdate(false);
      } else {
        setUpdateMsg(`❌ Błąd: ${(res && res.error) || "nie udało się uruchomić"}`);
        setRunningUpdate(false);
      }
    } catch (e: any) {
      setUpdateMsg(`❌ Błąd: ${String(e?.message || e)}`);
      setRunningUpdate(false);
    }
  };

  const getServiceStatusSummary = (svc: CommHubService) => {
    const hasChatsForSvc = allChats.some((c) => c.service === svc.id);
    if (svc.unreadCount > 0) {
      return { badge: `${svc.unreadCount}`, detail: `${svc.unreadCount} nieprzeczytane` };
    }
    if (svc.loadError) {
      return { badge: "⚠️", detail: `Błąd: ${svc.loadError}` };
    }
    if (svc.authRequired) {
      return { badge: "🔒", detail: svc.authReason || "Wymaga logowania w CommHub" };
    }
    if (svc.loading || !svc.ready || (!svc.loggedIn && !hasChatsForSvc)) {
      return { badge: "⏳", detail: "Synchronizacja..." };
    }
    if (svc.id === "discord" && dc.inVoice) {
      return { badge: "🔊", detail: `Na kanale: ${dc.voiceChannel || "głosowy"}` };
    }
    return { badge: "", detail: "Online" };
  };

  const incomingCallSection = state?.incomingCall ? (
    <PanelSection title="📞 Połączenie przychodzące">
      <PanelSectionRow>
        <Field
          label={state.incomingCall.callerName || "Nieznany"}
          description={`${state.incomingCall.serviceName || state.incomingCall.service}${state.incomingCall.callType === "video" ? " • Wideo" : " • Głosowe"}`}
        />
      </PanelSectionRow>
      <PanelSectionRow>
        <ButtonItem layout="below" disabled={busy} onClick={() => handleCall("accept")}>
          ✅ Odbierz
        </ButtonItem>
      </PanelSectionRow>
      <PanelSectionRow>
        <ButtonItem layout="below" disabled={busy} onClick={() => handleCall("reject")}>
          ✖ Odrzuć
        </ButtonItem>
      </PanelSectionRow>
    </PanelSection>
  ) : null;

  if (view.name === "chat") {
    const activeChatSummary = allChats.find(
      (c) =>
        c.service === view.serviceId &&
        ((view.chatId && c.chatId === view.chatId) ||
          (view.chatName && c.chatName.toLowerCase() === view.chatName.toLowerCase()))
    );
    const mutedChatsList = state?.notificationPolicy?.mutedChats || [];
    const isChatMutedNow = mutedChatsList.some(
      (m) =>
        m.service === view.serviceId.toLowerCase() &&
        ((view.chatId && m.chatId && m.chatId.toLowerCase() === view.chatId.toLowerCase()) ||
          (view.chatName && m.chatName && m.chatName.toLowerCase() === view.chatName.toLowerCase()))
    );
    return (
      <ChatView
        incomingCallSection={incomingCallSection}
        serviceId={view.serviceId}
        chatId={view.chatId}
        chatName={view.chatName}
        serviceName={serviceNameById[view.serviceId] || view.serviceId.toUpperCase()}
        serviceColor={serviceColorById[view.serviceId]}
        isGroup={chatIsGroup}
        isUnread={Boolean(activeChatSummary && (activeChatSummary.unreadCount || 0) > 0)}
        isMuted={isChatMutedNow}
        messages={messages}
        loadingMsgs={loadingMsgs}
        chatError={chatError}
        replyDraft={replyDraft}
        sendingReply={sendingReply}
        expandedImgKey={expandedImgKey}
        quickReplies={settings.quick_replies || DEFAULT_QUICK_REPLIES}
        showScreenshots={showScreenshots}
        screenshots={screenshots}
        loadingShots={loadingShots}
        sendingShotPath={sendingShotPath}
        shotsError={shotsError}
        onBack={() => {
          setMessages([]);
          setChatIsGroup(false);
          setChatError("");
          setReplyDraft("");
          setSpellIssues([]);
          setExpandedImgKey("");
          setView(view.returnTo === "home" ? { name: "home" } : { name: "app", serviceId: view.returnTo });
          refresh();
        }}
        onRefresh={() =>
          fetchMessages({ serviceId: view.serviceId, chatId: view.chatId, chatName: view.chatName }, false)
        }
        onReplyDraftChange={setReplyDraft}
        onSendReply={handleSendReply}
        spellcheckEnabled={settings.spellcheck_enabled !== false}
        spellIssues={spellIssues}
        onApplySpellSuggestion={(issue, replacement) => {
          setReplyDraft((prev) => applySpellcheckSuggestion(prev, issue, replacement));
          setSpellIssues((prev) => prev.filter((it) => !(it.offset === issue.offset && it.word === issue.word)));
        }}
        onApplyAllSpellSuggestions={() => {
          setReplyDraft((prev) => applyAllSpellcheckSuggestions(prev, spellIssues));
          setSpellIssues([]);
        }}
        onAddSpellWord={async (word) => {
          await addSpellcheckWord(word);
          setSpellIssues((prev) => prev.filter((it) => it.word.toLowerCase() !== word.toLowerCase()));
          toaster.toast({ title: "Słownik PL", body: `Dodano słowo: ${word}` });
        }}
        onToggleExpandImg={setExpandedImgKey}
        onToggleScreenshots={() => {
          const next = !showScreenshots;
          setShowScreenshots(next);
          if (next && screenshots.length === 0) loadScreenshots();
        }}
        onReloadScreenshots={loadScreenshots}
        onSendScreenshot={handleSendScreenshot}
        onMarkChatRead={async () => {
          await markChatRead(view.serviceId, view.chatId, view.chatName);
          toaster.toast({ title: "CommHub", body: `Oznaczono jako przeczytane: ${view.chatName}` });
          await refresh();
        }}
        onToggleMuteChat={async () => {
          const res = await toggleMuteChat(view.serviceId, view.chatId, view.chatName);
          if (res && res.ok) {
            toaster.toast({
              title: "CommHub",
              body: res.muted ? `Wyciszono: ${view.chatName}` : `Odciszono: ${view.chatName}`,
            });
          }
          await refresh();
        }}
        onHideChat={handleHideActiveChat}
        onCallContact={
          view.serviceId === "discord"
            ? () => handleCallDiscordContact({ chatId: view.chatId, chatName: view.chatName })
            : undefined
        }
      />
    );
  }

  if (view.name === "diagnostics") {
    return (
      <DiagnosticsView
        incomingCallSection={incomingCallSection}
        state={state}
        diagData={diagData}
        loadingDiag={loadingDiag}
        onBack={() => setView({ name: "home" })}
        onReload={loadDiagnostics}
      />
    );
  }

  if (view.name === "spotify") {
    return (
      <SpotifyView
        incomingCallSection={incomingCallSection}
        spotify={state?.spotify}
        onBack={() => setView({ name: "home" })}
        onRefresh={refresh}
      />
    );
  }

  if (view.name === "settings") {
    return (
      <SettingsView
        incomingCallSection={incomingCallSection}
        state={state}
        settings={settings}
        allServices={allServices}
        enabledServices={enabledServices}
        disabledSet={disabledSet}
        hiddenChatsList={hiddenChatsList}
        hostDraft={hostDraft}
        setHostDraft={setHostDraft}
        portDraft={portDraft}
        setPortDraft={setPortDraft}
        tokenDraft={tokenDraft}
        setTokenDraft={setTokenDraft}
        busy={busy}
        localRunning={localRunning}
        checkingUpdate={checkingUpdate}
        runningUpdate={runningUpdate}
        updateInfo={updateInfo}
        updateStatus={updateStatus}
        updateMsg={updateMsg}
        sudoPassword={sudoPassword}
        setSudoPassword={setSudoPassword}
        showSudoField={showSudoField}
        showEngineServices={showEngineServices}
        setShowEngineServices={setShowEngineServices}
        onBack={() => setView({ name: "home" })}
        onRefresh={refresh}
        onPersistSettings={persistSettings}
        onSettingsReplaced={(saved) => setSettings(normalizeLoadedSettings(saved))}
        onLocalControl={handleLocalControl}
        onCheckUpdates={handleCheckUpdates}
        onRunUpdate={handleRunUpdate}
        onOpenDiagnostics={() => {
          setView({ name: "diagnostics" });
          loadDiagnostics();
        }}
      />
    );
  }

  if (view.name === "app") {
    const isAll = view.serviceId === "all";
    const svc = !isAll ? allServices.find((s) => s.id === view.serviceId) : undefined;
    const appSubtitle = isAll
      ? `${visibleTotalUnread > 0 ? `${visibleTotalUnread} nieprzeczytane` : "Skrzynka zbiorcza"}`
      : svc
        ? getServiceStatusSummary(svc).detail
        : "";
    return (
      <AppView
        incomingCallSection={incomingCallSection}
        serviceId={view.serviceId}
        state={state}
        svc={svc}
        allChats={allChats}
        visibleServiceIds={visibleServiceIds}
        visibleTotalUnread={visibleTotalUnread}
        serviceNameById={serviceNameById}
        appSubtitle={appSubtitle}
        discordMode={discordMode}
        setDiscordMode={setDiscordMode}
        selectedGuildId={selectedGuildId}
        setSelectedGuildId={setSelectedGuildId}
        scanningGuildId={scanningGuildId}
        showShareSources={showShareSources}
        setShowShareSources={setShowShareSources}
        shareSources={shareSources}
        loadingSources={loadingSources}
        unreadOnlyFilter={unreadOnlyFilter}
        setUnreadOnlyFilter={setUnreadOnlyFilter}
        onBack={() => {
          setChatSearch("");
          setView({ name: "home" });
        }}
        onRefresh={refresh}
        onOpenChat={openChat}
        onScanGuild={handleScanGuild}
        onJoinVoice={handleJoinVoice}
        onLoadShareSources={loadShareSources}
        audioMix={audioMixState}
        onChangeAudioMix={handleChangeAudioMix}
        chatSearch={chatSearch}
        setChatSearch={setChatSearch}
        onCallDiscordContact={handleCallDiscordContact}
      />
    );
  }

  // HOME VIEW
  const deckyHomeVer = state?.pluginVersion || "2.14.1";
  const connLabel = state?.connected
    ? `🟢 Połączono${state.version ? ` v${state.version}` : ""} • Decky v${deckyHomeVer}`
    : `🔴 Brak połączenia • Decky v${deckyHomeVer}`;
  const connDesc = state?.connected
    ? visibleTotalUnread > 0
      ? `Nieprzeczytane: ${visibleTotalUnread}`
      : state.isLocal
        ? "Tryb lokalny (SteamOS)"
        : `Zdalnie (${state.host}:${state.port})`
    : state?.error || "Uruchom CommHub lub sprawdź IP w Ustawieniach.";

  const latestUnreadNorm = latestUnreadChat ? normalizeChatDisplay(latestUnreadChat) : null;

  return (
    <>
      {incomingCallSection}

      {state?.connected && settings.show_home_voice_bar !== false && dc.inVoice && (
        <PanelSection title={`🔊 Discord: ${dc.voiceChannel || "Kanał głosowy"}`}>
          <div style={{ padding: "2px 6px 4px 6px" }}>
            <VoiceControlBar
              muted={Boolean(dc.muted)}
              deafened={Boolean(dc.deafened)}
              power={state?.power}
              onRefresh={refresh}
              compact
            />
            <AudioMixControl
              mix={audioMixState.mix}
              gameVol={audioMixState.gameVol}
              discordVol={audioMixState.discordVol}
              gameStreams={audioMixState.gameStreams}
              discordStreams={audioMixState.discordStreams}
              compact
              onChange={handleChangeAudioMix}
            />
          </div>
        </PanelSection>
      )}

      {state?.connected &&
        visibleServiceIds.has("discord") &&
        !dc.inVoice &&
        ((Array.isArray(dc.favoriteVoiceChannels) && dc.favoriteVoiceChannels.length > 0) ||
          Boolean(dc.lastVoiceChannel)) && (
          <PanelSection title="Szybki głos (Discord)">
            {(dc.favoriteVoiceChannels || []).slice(0, 2).map((fav) => (
              <PanelSectionRow key={`qfav_${fav.guildId}_${fav.id}`}>
                <ButtonItem
                  layout="below"
                  description={fav.guildName || "Ulubiony kanał"}
                  onClick={() =>
                    handleJoinVoice({
                      id: fav.id,
                      guildId: fav.guildId,
                      guildName: fav.guildName,
                      name: fav.name,
                      usersCount: 0,
                    })
                  }
                >
                  {`⭐ ${fav.name}`}
                </ButtonItem>
              </PanelSectionRow>
            ))}
            {dc.lastVoiceChannel &&
              !(dc.favoriteVoiceChannels || []).some(
                (f) => f.id === dc.lastVoiceChannel?.id && f.guildId === dc.lastVoiceChannel?.guildId
              ) && (
                <PanelSectionRow>
                  <ButtonItem
                    layout="below"
                    description={dc.lastVoiceChannel.guildName || "Ostatni kanał głosowy"}
                    onClick={async () => {
                      await joinLastVoice();
                      toaster.toast({
                        title: "Discord",
                        body: `Dołączanie: ${dc.lastVoiceChannel?.name || "ostatni kanał"}`,
                      });
                      setTimeout(refresh, 900);
                    }}
                  >
                    {`🔊 Ostatni: ${dc.lastVoiceChannel.name}`}
                  </ButtonItem>
                </PanelSectionRow>
              )}
          </PanelSection>
        )}

      {state?.connected && latestUnreadChat && latestUnreadNorm && (
        <PanelSection title="Szybka odpowiedź">
          <PanelSectionRow>
            <ButtonItem
              layout="below"
              description={`${serviceNameById[latestUnreadChat.service] || latestUnreadChat.service}: ${latestUnreadNorm.preview || "otwórz rozmowę"}`}
              onClick={() => openChat({ ...latestUnreadChat, chatName: latestUnreadNorm.chatName }, "home")}
            >
              {`💬 Odpisz: ${latestUnreadNorm.chatName}`}
            </ButtonItem>
          </PanelSectionRow>
        </PanelSection>
      )}

      <PanelSection title="Status">
        <PanelSectionRow>
          <Field label={connLabel} description={connDesc} />
        </PanelSectionRow>
        {state?.isLocal && !localRunning && (
          <PanelSectionRow>
            <ButtonItem layout="below" disabled={busy} onClick={handleLocalControl}>
              ▶ Uruchom lokalny CommHub
            </ButtonItem>
          </PanelSectionRow>
        )}
      </PanelSection>

      {state?.connected && (
        <PanelSection title="Komunikatory">
          {visibleServices.length === 0 ? (
            <PanelSectionRow>
              <Field
                label="Brak aktywnych komunikatorów"
                description="Włącz Messenger, WhatsApp lub Discord w Ustawieniach."
              />
            </PanelSectionRow>
          ) : (
            visibleServices.map((svc) => {
              const info = getServiceStatusSummary(svc);
              const latestChat = allChats.find((c) => c.service === svc.id);
              const latestNorm = latestChat ? normalizeChatDisplay(latestChat) : null;
              const desc =
                svc.loadError ||
                (svc.authRequired
                  ? svc.authReason || "Wymaga logowania w CommHub"
                  : svc.loading || !svc.ready || (!svc.loggedIn && !latestChat)
                    ? "Synchronizacja..."
                    : svc.id === "discord" && dc.inVoice
                      ? `🔊 Na kanale: ${dc.voiceChannel || "głosowy"}`
                      : latestNorm
                        ? `${latestNorm.chatName}: ${latestNorm.preview || "otwórz"}`
                        : info.detail);

              const svcAccent = getBrandColor(svc.id, svc.color);
              const isSvcUnread = svc.unreadCount > 0;
              return (
                <div key={svc.id} style={{ padding: "2px 8px" }}>
                  <DialogButton
                    style={{
                      width: "100%",
                      minWidth: 0,
                      padding: "9px 11px",
                      textAlign: "left",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "flex-start",
                      gap: "3px",
                      borderRadius: "10px",
                      background: isSvcUnread
                        ? hexToRgba(svcAccent, 0.16)
                        : "rgba(255, 255, 255, 0.055)",
                      border: isSvcUnread
                        ? `1px solid ${hexToRgba(svcAccent, 0.52)}`
                        : "1px solid rgba(255, 255, 255, 0.1)",
                      borderLeft: `3px solid ${svcAccent}`,
                    }}
                    onClick={() => openApp(svc.id)}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        width: "100%",
                        gap: "8px",
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
                        {renderServiceIcon(svc.id, 18)}
                        <span style={{ fontSize: "13px", fontWeight: 700, color: "#FFFFFF" }}>{svc.name}</span>
                      </span>
                      {info.badge && (
                        <span
                          style={{
                            fontSize: "10.5px",
                            fontWeight: 800,
                            padding: "1px 7px",
                            borderRadius: "10px",
                            background: isSvcUnread ? "#F38BA8" : "rgba(255, 255, 255, 0.12)",
                            color: isSvcUnread ? "#11111B" : "#FFFFFF",
                            flexShrink: 0,
                          }}
                        >
                          {info.badge}
                        </span>
                      )}
                    </div>
                    <span
                      style={{
                        fontSize: "11px",
                        lineHeight: "1.25",
                        color: isSvcUnread
                          ? "rgba(255, 255, 255, 0.88)"
                          : "rgba(255, 255, 255, 0.62)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        maxWidth: "100%",
                      }}
                    >
                      {desc}
                    </span>
                  </DialogButton>
                </div>
              );
            })
          )}
        </PanelSection>
      )}

      {state?.connected && (
        <PanelSection title="Muzyka">
          <PanelSectionRow>
            <ButtonItem
              layout="below"
              description={
                state.spotify?.active
                  ? state.spotify.track
                    ? `${state.spotify.playing ? "▶" : "⏸"} ${state.spotify.track}${state.spotify.artist ? ` — ${state.spotify.artist}` : ""}${state.spotify.device ? ` (📱 ${state.spotify.device})` : ""}`
                    : state.spotify.mode === "standby"
                      ? state.spotify.soloistActive
                        ? `🟢 Soloist gotowy — wybierz „${state.spotify.soloistDeviceName || "Steam Deck"}” w telefonie`
                        : `🟢 spotifyd gotowy — wybierz „${state.spotify.spotifydDeviceName || "Steam Deck"}” w telefonie`
                      : "Lokalny Spotify gotowy"
                  : state.spotify?.soloistConfigured
                    ? "💤 Soloist wyłączony — kliknij, aby uruchomić"
                    : "💤 Wyłączony (0% RAM) — kliknij, aby uruchomić Spotify"
              }
              onClick={() => setView({ name: "spotify" })}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px", width: "100%" }}>
                {renderServiceIcon("spotify", 18)}
                <span style={{ fontWeight: 600 }}>Spotify</span>
              </div>
            </ButtonItem>
          </PanelSectionRow>
        </PanelSection>
      )}

      <PanelSection title="Akcje">
        {state?.connected && visibleServices.length >= 2 && (
          <PanelSectionRow>
            <ButtonItem layout="below" onClick={() => openApp("all")}>
              {`📥 Wszystkie rozmowy${visibleTotalUnread > 0 ? ` [${visibleTotalUnread}]` : ""}`}
            </ButtonItem>
          </PanelSectionRow>
        )}
        {state?.connected && visibleTotalUnread > 0 && (
          <PanelSectionRow>
            <ButtonItem
              layout="below"
              onClick={async () => {
                await markAllRead("");
                toaster.toast({ title: "CommHub", body: "Oznaczono wszystko jako przeczytane" });
                await refresh();
              }}
            >
              ✅ Oznacz wszystko jako przeczytane
            </ButtonItem>
          </PanelSectionRow>
        )}
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            onClick={() => {
              setView({ name: "diagnostics" });
              loadDiagnostics();
            }}
          >
            🩺 Diagnostyka usług
          </ButtonItem>
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={() => setView({ name: "settings" })}>
            ⚙️ Ustawienia i Aktualizacje
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>
    </>
  );
}

export default definePlugin(() => {
  const onNotif = (payload: { serviceName?: string; chatName?: string; body?: string }) => {
    toaster.toast({
      title: `${payload.chatName || "Wiadomość"} (${payload.serviceName || "CommHub"})`,
      body: payload.body || "Nowa wiadomość",
      duration: 5000,
    });
  };

  const onIncomingCall = (call: IncomingCall) => {
    toaster.toast({
      title: `📞 ${call.callerName || "Połączenie"} (${call.serviceName || call.service})`,
      body: "Otwórz Decky → CommHub, aby odebrać lub odrzucić",
      duration: 10000,
    });
  };

  addEventListener("commhub_notification", onNotif);
  addEventListener("commhub_incoming_call", onIncomingCall);

  return {
    name: "CommHub",
    titleView: <div className={staticClasses.Title}>CommHub</div>,
    content: <Content />,
    icon: <FaComments />,
    onDismount() {
      removeEventListener("commhub_notification", onNotif);
      removeEventListener("commhub_incoming_call", onIncomingCall);
    },
  };
});
