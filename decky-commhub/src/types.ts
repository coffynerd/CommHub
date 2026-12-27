import { callable } from "@decky/api";

export interface HiddenChatEntry {
  key: string;
  service: string;
  chatId: string;
  chatName: string;
}

export interface QuickReplyItem {
  label: string;
  text: string;
}

export interface CommHubSettings {
  host: string;
  port: number;
  api_token?: string;
  update_repo?: string;
  toasts_enabled: boolean;
  call_toasts_enabled: boolean;
  auto_unmute_mic: boolean;
  show_home_voice_bar: boolean;
  spellcheck_enabled?: boolean;
  spellcheck_custom_words?: string[];
  audio_mix?: number;
  quick_replies: QuickReplyItem[];
  poll_interval: number;
  disabled_services: string[];
  hidden_chats: HiddenChatEntry[];
}

export interface CommHubService {
  id: string;
  name: string;
  enabled: boolean;
  enabledDesktop?: boolean;
  enabledGaming?: boolean;
  ready?: boolean;
  loggedIn?: boolean;
  authRequired?: boolean;
  authReason?: string;
  loading?: boolean;
  loadError?: string;
  unreadCount: number;
  color?: string;
}

export interface SteamScreenshot {
  path: string;
  filename: string;
  appId: string;
  gameName: string;
  timestamp: number;
  timeLabel: string;
  sizeBytes: number;
  thumbDataUrl?: string;
}

export interface ShareSource {
  id: string;
  name: string;
  isGamescope?: boolean;
  isBlack?: boolean;
}

export interface AudioMixState {
  ok?: boolean;
  mix: number;
  gameVol: number;
  discordVol: number;
  discordStreams: number;
  gameStreams: number;
  error?: string;
}

export interface SpellcheckIssue {
  word: string;
  offset: number;
  length: number;
  suggestions: string[];
}

export interface SpellcheckResponse {
  ok: boolean;
  disabled?: boolean;
  engine?: string;
  issues: SpellcheckIssue[];
  error?: string;
}

export interface SpotifyState {
  mode?: "soloist" | "mpris" | "standby" | "idle";
  active: boolean;
  localRunning?: boolean;
  localLauncher?: string;
  playing: boolean;
  track: string;
  artist: string;
  album?: string;
  device?: string;
  progress?: string;
  duration?: string;
  volume?: number;
  muted?: boolean;
  spotifydActive?: boolean;
  spotifydDeviceName?: string;
  soloistInstalled?: boolean;
  soloistConfigured?: boolean;
  soloistActive?: boolean;
  soloistDeviceName?: string;
  audioQuality?: string;
}

export interface ShareSourcesResponse {
  ok: boolean;
  detectedGame?: { id: string; name: string } | null;
  screens: ShareSource[];
  windows: ShareSource[];
  error?: string;
}

export interface CommHubNotif {
  id: string;
  service: string;
  chatName: string;
  body: string;
  unread: boolean;
  muted?: boolean;
}

export interface MutedChatEntry {
  key: string;
  service: string;
  chatId: string;
  chatName: string;
}

export interface NotificationPolicyState {
  profile?: string;
  scheduleActive?: boolean;
  effectiveDnd?: boolean;
  mutedChats?: MutedChatEntry[];
}

export interface VoiceChannelRef {
  id: string;
  guildId: string;
  guildName?: string;
  name: string;
}

export interface CommHubChat {
  service: string;
  chatId: string;
  chatName: string;
  preview: string;
  status?: string;
  unreadCount: number;
}

export interface ChatImage {
  key: string;
  path?: string;
  dataUrl?: string;
}

export interface ChatMessage {
  id: string;
  sender: string;
  text: string;
  time: string;
  dateLabel?: string;
  outgoing: boolean;
  images?: ChatImage[];
}

export interface ChatMessagesResponse {
  ok: boolean;
  sent?: boolean;
  service?: string;
  serviceName?: string;
  chatId?: string;
  chatName?: string;
  activeChat?: string;
  isGroup?: boolean;
  messages?: ChatMessage[];
  error?: string;
}

export interface IncomingCall {
  id: string;
  service: string;
  serviceName?: string;
  callerName: string;
  callType?: string;
}

export interface DiscordServer {
  guildId: string;
  name: string;
  active?: boolean;
}

export interface VoiceChannel {
  id: string;
  guildId: string;
  guildName?: string;
  name: string;
  usersCount: number;
  users?: string[];
}

export interface PowerState {
  profile?: string;
  onAc?: boolean;
  effectiveMode?: string;
  voiceBoostActive?: boolean;
  pipewireOk?: boolean;
}

export interface CommHubState {
  connected: boolean;
  error: string;
  version?: string;
  pluginVersion?: string;
  host: string;
  port: number;
  isLocal: boolean;
  localServiceActive: boolean | null;
  sessionMode?: string;
  dnd: boolean;
  notificationPolicy?: NotificationPolicyState;
  totalUnread: number;
  services: CommHubService[];
  notifications: CommHubNotif[];
  chats: CommHubChat[];
  incomingCall: IncomingCall | null;
  power?: PowerState;
  audioMix?: AudioMixState;
  spotify?: SpotifyState;
  discord: {
    inVoice?: boolean;
    voiceChannel?: string;
    voiceChannelId?: string;
    muted?: boolean;
    deafened?: boolean;
    camera?: boolean;
    streaming?: boolean;
    streamingSource?: string;
    currentGuildId?: string;
    currentGuildName?: string;
    servers?: DiscordServer[];
    voiceChannels?: VoiceChannel[];
    lastVoiceChannel?: VoiceChannelRef | null;
    favoriteVoiceChannels?: VoiceChannelRef[];
  };
}

export interface UpdateCheckResult {
  ok: boolean;
  repo: string;
  branch: string;
  commhubInstalled?: boolean;
  deckyNeedsSudo?: boolean;
  localDeckyVersion: string;
  remoteDeckyVersion: string;
  deckyUpdateAvailable: boolean;
  localCommhubVersion: string;
  remoteCommhubVersion: string;
  commhubUpdateAvailable: boolean;
  anyUpdateAvailable: boolean;
  error?: string;
}

export interface UpdateStatusResult {
  ok: boolean;
  state?: string;
  target?: string;
  step?: string;
  exitCode?: number;
  logPath?: string;
  deckyNeedsSudo?: boolean;
  tail?: string[];
  error?: string;
}

export interface RunUpdateResult {
  ok: boolean;
  started?: boolean;
  needsSudoPassword?: boolean;
  target?: string;
  repo?: string;
  branch?: string;
  logPath?: string;
  error?: string;
}

export interface ServiceDiagEntry {
  id: string;
  name: string;
  ready: boolean;
  loading: boolean;
  loggedIn: boolean;
  authRequired: boolean;
  authReason: string;
  authStreak: number;
  loadError: string;
  chatsCount: number;
  unreadCount: number;
  currentUrl: string;
  pageTitle: string;
  lastScrapeAgeSec: number | null;
  lastDomProbe?: {
    viewport?: { w: number; h: number };
    readyState?: string;
    visibilityState?: string;
    hidden?: boolean;
    bodyLen?: number;
    bodyTextSample?: string;
    headings?: string[];
  } | null;
  cookies?: {
    total: number;
    persistent: number;
    session: number;
    keyNames: string[];
  };
}

export interface DiagnosticsResponse {
  ok: boolean;
  version?: string;
  boot?: {
    passwordStoreSwitch?: string;
    userData?: string;
    isLowPower?: boolean;
    isForegroundApp?: boolean;
  };
  logPath?: string;
  services?: ServiceDiagEntry[];
  spotifyGamepad?: {
    mode?: string;
    localLauncher?: string;
    gamepadBridgeActive?: boolean;
    soloistActive?: boolean;
    logPath?: string;
    logTail?: string[];
  };
  events?: Array<{ ts?: string; category?: string; service?: string; event?: string; data?: any }>;
  error?: string;
}

export type ViewState =
  | { name: "home" }
  | { name: "app"; serviceId: string }
  | { name: "chat"; serviceId: string; chatId: string; chatName: string; returnTo: string }
  | { name: "settings" }
  | { name: "diagnostics" }
  | { name: "spotify" };

export const DEFAULT_QUICK_REPLIES: QuickReplyItem[] = [
  { label: "👍 OK", text: "OK 👍" },
  { label: "🎮 Gram", text: "Gram teraz, zaraz odpiszę 🎮" },
  { label: "⏳ Chwileczkę", text: "Chwileczkę, zaraz zerknę" },
  { label: "📞 Później", text: "Zadzwoń później 📞" },
];

export const BRAND_COLORS: Record<string, string> = {
  messenger: "#0084FF",
  whatsapp: "#25D366",
  discord: "#5865F2",
  teams: "#6264A7",
  spotify: "#1DB954",
};

export const getSettings = callable<[], CommHubSettings>("get_settings");
export const saveSettings = callable<[patch: Partial<CommHubSettings>], CommHubSettings>("save_settings");
export const getState = callable<[], CommHubState>("get_state");
export const callAction = callable<[action: string, service?: string], { ok: boolean; micUnmuted?: boolean }>("call_action");
export const markAllRead = callable<[service?: string], { ok: boolean }>("mark_all_read");
export const markChatRead = callable<
  [service: string, chat_id?: string, chat_name?: string],
  { ok: boolean; totalUnread?: number; error?: string }
>("mark_chat_read");
export const toggleMuteChat = callable<
  [service: string, chat_id?: string, chat_name?: string, muted?: boolean | null],
  { ok: boolean; muted?: boolean; mutedChats?: MutedChatEntry[]; error?: string }
>("toggle_mute_chat");
export const setNotificationProfile = callable<
  [profile: string],
  { ok: boolean; notificationPolicy?: NotificationPolicyState; error?: string }
>("set_notification_profile");
export const toggleFavoriteVoiceChannel = callable<
  [guild_id: string, channel_id: string, channel_name: string, guild_name?: string],
  { ok: boolean; favorited?: boolean; favoriteVoiceChannels?: VoiceChannelRef[]; error?: string }
>("toggle_favorite_voice_channel");
export const joinLastVoice = callable<[], { ok: boolean; error?: string }>("join_last_voice");
export const toggleDnd = callable<[], { ok: boolean; dnd?: boolean }>("toggle_dnd");
export const setPowerProfile = callable<[profile: string], { ok: boolean; power?: any; error?: string }>("set_power_profile");
export const getAudioMix = callable<[], AudioMixState>("get_audio_mix");
export const setAudioMix = callable<[mix: number], AudioMixState>("set_audio_mix");
export const spellcheckText = callable<[text: string], SpellcheckResponse>("spellcheck_text");
export const addSpellcheckWord = callable<[word: string], { ok: boolean; word?: string; error?: string }>("add_spellcheck_word");
export const callDiscordContact = callable<
  [chat_id?: string, chat_name?: string],
  { ok: boolean; micUnmuted?: boolean; error?: string }
>("call_discord_contact");
export const spotifyAction = callable<
  [action: string, params?: Record<string, any>],
  { ok: boolean; action?: string; active?: boolean; error?: string }
>("spotify_action");
export const discordAction = callable<
  [action: string, params?: Record<string, any>],
  { ok: boolean; action?: string; sourceName?: string; mode?: string; fallbackReason?: string; error?: string }
>("discord_action");
export const localServiceControl = callable<[action: string], { ok: boolean; active?: boolean | null; error?: string }>("local_service_control");
export const getChatMessages = callable<
  [service: string, chat_id?: string, chat_name?: string, limit?: number],
  ChatMessagesResponse
>("get_chat_messages");
export const sendChatMessage = callable<
  [service: string, text: string, chat_id?: string, chat_name?: string],
  ChatMessagesResponse
>("send_chat_message");
export const setServiceDeckyEnabled = callable<[service_id: string, enabled: boolean], CommHubSettings>("set_service_decky_enabled");
export const hideChat = callable<[service: string, chat_id?: string, chat_name?: string], CommHubSettings>("hide_chat");
export const unhideChat = callable<[key: string], CommHubSettings>("unhide_chat");
export const toggleCommhubService = callable<[service_id: string, enabled: boolean, mode?: string], { ok: boolean; error?: string }>("toggle_commhub_service");
export const wakeService = callable<[service_id: string, reload?: boolean], { ok: boolean; reloaded?: boolean; error?: string }>("wake_service");
export const checkUpdates = callable<[], UpdateCheckResult>("check_updates");
export const getUpdateStatus = callable<[], UpdateStatusResult>("get_update_status");
export const runUpdate = callable<[target?: string, sudo_password?: string], RunUpdateResult>("run_update");
export const listSteamScreenshots = callable<[limit?: number], { ok: boolean; screenshots: SteamScreenshot[]; error?: string }>("list_steam_screenshots");
export const sendSteamScreenshot = callable<
  [service: string, screenshot_path: string, chat_id?: string, chat_name?: string, caption?: string],
  ChatMessagesResponse
>("send_steam_screenshot");
export const listDiscordShareSources = callable<[], ShareSourcesResponse>("list_discord_share_sources");
export const getServiceDiagnostics = callable<[], DiagnosticsResponse>("get_service_diagnostics");
