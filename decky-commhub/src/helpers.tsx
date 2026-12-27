import { DialogButton, Focusable, Navigation } from "@decky/ui";
import { ReactNode } from "react";
import {
  FaArrowLeft,
  FaDiscord,
  FaFacebookMessenger,
  FaGlobe,
  FaMicrosoft,
  FaSpotify,
  FaWhatsapp,
} from "react-icons/fa";
import { BRAND_COLORS, ChatMessage, CommHubChat, SpellcheckIssue } from "./types";

export function getBrandColor(serviceId: string, customColor?: string): string {
  const key = String(serviceId || "").toLowerCase();
  return BRAND_COLORS[key] || customColor || "#89B4FA";
}

export function hexToRgba(hex: string, alpha: number): string {
  const clean = String(hex || "").replace("#", "");
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  }
  return `rgba(137, 180, 250, ${alpha})`;
}

export function renderServiceIcon(serviceId: string, size = 18) {
  const key = String(serviceId || "").toLowerCase();
  if (key.includes("messenger") || key.includes("facebook")) {
    return <FaFacebookMessenger size={size} color="#0084FF" />;
  }
  if (key.includes("whatsapp")) {
    return <FaWhatsapp size={size} color="#25D366" />;
  }
  if (key.includes("discord")) {
    return <FaDiscord size={size} color="#5865F2" />;
  }
  if (key.includes("teams")) {
    return <FaMicrosoft size={size} color="#7B83EB" />;
  }
  if (key.includes("spotify")) {
    return <FaSpotify size={size} color="#1DB954" />;
  }
  return <FaGlobe size={size} color="#89B4FA" />;
}

const STATUS_ONLY_NAME_RE =
  /^(?:status:\s*)?(?:aktywn[yae](?:\(a\)|\/a|-a)?\s+teraz|active\s+now|dostępn[yae]|online)$/i;

export function normalizeChatDisplay(c: CommHubChat): {
  chatName: string;
  preview: string;
  status: string;
} {
  const rawName = String(c.chatName || "").trim();
  const rawPreview = String(c.preview || "").trim();
  const rawStatus = String(c.status || "").trim();
  if (STATUS_ONLY_NAME_RE.test(rawName) && rawPreview) {
    return {
      chatName: rawPreview,
      preview: "",
      status: rawStatus || "online",
    };
  }
  return {
    chatName: rawName,
    preview: rawPreview,
    status: rawStatus,
  };
}

export function renderStatusDot(status?: string) {
  const s = String(status || "").toLowerCase();
  let bg = "";
  let shadow = "";
  if (s === "online") {
    bg = "#43B581";
    shadow = "0 0 4px rgba(67, 181, 129, 0.75)";
  } else if (s === "idle") {
    bg = "#FAA61A";
  } else if (s === "dnd") {
    bg = "#F04747";
  } else if (s === "offline") {
    bg = "#747F8D";
  } else {
    return null;
  }
  return (
    <span
      title={s}
      style={{
        display: "inline-block",
        width: "7px",
        height: "7px",
        borderRadius: "50%",
        flexShrink: 0,
        background: bg,
        boxShadow: shadow || undefined,
      }}
    />
  );
}

export function chatCacheKey(service: string, chatId: string, chatName: string): string {
  return `${service.toLowerCase()}::${(chatId || chatName).toLowerCase()}`;
}

const URL_MATCH_RE = /https?:\/\/[^\s<>"'`]+/gi;
const URL_VALID_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;

export function extractUrls(text: string): string[] {
  const raw = String(text || "");
  if (!raw || !/https?:\/\//i.test(raw)) return [];
  const matches = raw.match(URL_MATCH_RE) || [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < matches.length && out.length < 4; i += 1) {
    let url = matches[i].trim();
    while (/[.,!?;:…]$/.test(url)) {
      url = url.slice(0, -1);
    }
    const trimUnmatched = (openCh: string, closeCh: string) => {
      while (url.endsWith(closeCh)) {
        const opens = url.split(openCh).length - 1;
        const closes = url.split(closeCh).length - 1;
        if (closes > opens) {
          url = url.slice(0, -1);
          while (/[.,!?;:…]$/.test(url)) {
            url = url.slice(0, -1);
          }
        } else {
          break;
        }
      }
    };
    trimUnmatched("(", ")");
    trimUnmatched("[", "]");
    trimUnmatched("{", "}");
    if (!URL_VALID_RE.test(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

export function formatLinkLabel(url: string): string {
  const raw = String(url || "").trim();
  let label = raw;
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.replace(/^www\./i, "");
    const pathPart = (parsed.pathname || "") === "/" ? "" : parsed.pathname;
    const queryPart = parsed.search || "";
    label = `${host}${pathPart}${queryPart}`;
  } catch {
    label = raw.replace(/^https?:\/\/(?:www\.)?/i, "");
  }
  if (label.length > 38) {
    return `${label.slice(0, 35)}...`;
  }
  return label;
}

export function openExternalUrl(url: string): boolean {
  const target = String(url || "").trim();
  if (!/^https?:\/\//i.test(target)) return false;
  try {
    if (Navigation && typeof Navigation.NavigateToExternalWeb === "function") {
      Navigation.NavigateToExternalWeb(target);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof window !== "undefined" && typeof window.open === "function") {
      window.open(target, "_blank", "noopener,noreferrer");
      return true;
    }
  } catch {
    // Ignore
  }
  return false;
}

export function renderBackHeader(
  title: string,
  subtitle: string,
  onBack: () => void,
  rightIcon?: ReactNode,
  onRight?: () => void,
  icon?: ReactNode
) {
  return (
    <div style={{ padding: "6px 8px 2px 8px" }}>
      <Focusable
        style={{
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          gap: "6px",
        }}
      >
        <DialogButton
          style={{
            flex: 1,
            minWidth: 0,
            padding: "6px 10px",
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-start",
            gap: "6px",
            fontSize: "12px",
            fontWeight: 600,
          }}
          onClick={onBack}
        >
          <FaArrowLeft size={11} />
          <span>Wróć</span>
        </DialogButton>
        {rightIcon && onRight && (
          <DialogButton
            style={{
              minWidth: "36px",
              width: "36px",
              padding: "6px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
            onClick={onRight}
          >
            {rightIcon}
          </DialogButton>
        )}
      </Focusable>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          padding: "8px 4px 2px 4px",
        }}
      >
        {icon && <span style={{ display: "inline-flex", flexShrink: 0 }}>{icon}</span>}
        <div style={{ minWidth: 0 }}>
          <div
            style={{
              fontSize: "14px",
              fontWeight: 700,
              color: "#FFFFFF",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {title}
          </div>
          {subtitle && (
            <div style={{ fontSize: "11px", opacity: 0.72 }}>{subtitle}</div>
          )}
        </div>
      </div>
    </div>
  );
}

const SENDER_PALETTE = [
  "#89B4FA",
  "#A6E3A1",
  "#F9E2AF",
  "#F38BA8",
  "#CBA6F7",
  "#94E2D5",
  "#FAB387",
  "#74C7EC",
  "#F5C2E7",
  "#B4BEFE",
];

export function getSenderColor(name: string): string {
  const key = String(name || "").trim().toLowerCase();
  if (!key) return SENDER_PALETTE[0];
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) | 0;
  }
  const idx = Math.abs(hash) % SENDER_PALETTE.length;
  return SENDER_PALETTE[idx];
}

export function isLikelyGroupChat(
  messages: ChatMessage[],
  chatName: string,
  apiIsGroup?: boolean
): boolean {
  if (apiIsGroup === true) return true;
  if (!Array.isArray(messages) || messages.length === 0) return false;
  const cleanChat = String(chatName || "").trim().toLowerCase();
  const distinct = new Set<string>();
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (!m || m.outgoing) continue;
    const s = String(m.sender || "").trim().toLowerCase();
    if (!s || s === "ty" || s === "you" || s === "rozmówca" || s === "użytkownik") continue;
    distinct.add(s);
    if (distinct.size >= 2) return true;
    if (cleanChat && s !== cleanChat) return true;
  }
  return false;
}

export function applySpellcheckSuggestion(
  text: string,
  issue: SpellcheckIssue,
  replacement: string
): string {
  const src = String(text || "");
  const rep = String(replacement || "");
  const start = Number(issue.offset);
  const len = Number(issue.length);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(len) ||
    start < 0 ||
    len < 0 ||
    start + len > src.length
  ) {
    return src;
  }
  return src.slice(0, start) + rep + src.slice(start + len);
}

export function applyAllSpellcheckSuggestions(
  text: string,
  issues: SpellcheckIssue[]
): string {
  let out = String(text || "");
  if (!Array.isArray(issues) || issues.length === 0) return out;
  const sorted = issues
    .filter((it) => it && Array.isArray(it.suggestions) && it.suggestions.length > 0)
    .slice()
    .sort((a, b) => b.offset - a.offset);
  for (const it of sorted) {
    out = applySpellcheckSuggestion(out, it, it.suggestions[0]);
  }
  return out;
}

export function normalizeSearchText(text: string): string {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ł/g, "l")
    .trim();
}

export function splitTextWithSpellIssues(
  text: string,
  issues: SpellcheckIssue[]
): Array<{ text: string; misspelled: boolean }> {
  const src = String(text || "");
  if (!src || !Array.isArray(issues) || issues.length === 0) {
    return src ? [{ text: src, misspelled: false }] : [];
  }
  const sorted = issues
    .filter((it) => it && Number.isFinite(it.offset) && Number.isFinite(it.length) && it.length > 0)
    .slice()
    .sort((a, b) => a.offset - b.offset);
  const parts: Array<{ text: string; misspelled: boolean }> = [];
  let cursor = 0;
  for (const it of sorted) {
    const start = Math.max(0, Math.min(src.length, it.offset));
    const end = Math.max(start, Math.min(src.length, start + it.length));
    if (start < cursor) continue;
    if (start > cursor) {
      parts.push({ text: src.slice(cursor, start), misspelled: false });
    }
    if (end > start) {
      parts.push({ text: src.slice(start, end), misspelled: true });
    }
    cursor = end;
  }
  if (cursor < src.length) {
    parts.push({ text: src.slice(cursor), misspelled: false });
  }
  return parts;
}
