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
import { FaExternalLinkAlt, FaEyeSlash, FaPaperPlane, FaPhone, FaSync } from "react-icons/fa";
import {
  extractUrls,
  formatLinkLabel,
  getBrandColor,
  getSenderColor,
  hexToRgba,
  isLikelyGroupChat,
  openExternalUrl,
  renderBackHeader,
  renderServiceIcon,
  splitTextWithSpellIssues,
} from "../helpers";
import { ChatMessage, DEFAULT_QUICK_REPLIES, QuickReplyItem, SpellcheckIssue, SteamScreenshot } from "../types";

export interface ChatViewProps {
  incomingCallSection: ReactNode;
  serviceId: string;
  chatId?: string;
  chatName: string;
  serviceName: string;
  serviceColor?: string;
  isGroup?: boolean;
  isUnread?: boolean;
  isMuted?: boolean;
  messages: ChatMessage[];
  loadingMsgs: boolean;
  chatError: string;
  replyDraft: string;
  sendingReply: boolean;
  expandedImgKey: string;
  quickReplies: QuickReplyItem[];
  showScreenshots: boolean;
  screenshots: SteamScreenshot[];
  loadingShots: boolean;
  sendingShotPath: string;
  shotsError: string;
  onBack: () => void;
  onRefresh: () => void;
  onReplyDraftChange: (val: string) => void;
  onSendReply: (text: string) => void;
  onToggleExpandImg: (key: string) => void;
  onToggleScreenshots: () => void;
  onReloadScreenshots: () => void;
  onSendScreenshot: (shot: SteamScreenshot) => void;
  onMarkChatRead?: () => void;
  onToggleMuteChat?: () => void;
  onHideChat: () => void;
  spellcheckEnabled?: boolean;
  spellIssues?: SpellcheckIssue[];
  onApplySpellSuggestion?: (issue: SpellcheckIssue, replacement: string) => void;
  onApplyAllSpellSuggestions?: () => void;
  onAddSpellWord?: (word: string) => void;
  onCallContact?: () => void;
}

export function ChatView(props: ChatViewProps) {
  const composerWrapRef = useRef<HTMLDivElement | null>(null);
  const brandAccent = props.serviceColor || getBrandColor(props.serviceId);
  const isGroupChat = isLikelyGroupChat(props.messages, props.chatName, props.isGroup);
  const templates =
    Array.isArray(props.quickReplies) && props.quickReplies.length > 0
      ? props.quickReplies
      : DEFAULT_QUICK_REPLIES;

  useEffect(() => {
    const root = composerWrapRef.current;
    if (!root) return;
    const applyAttrs = () => {
      const inputs = root.querySelectorAll("input, textarea");
      inputs.forEach((node) => {
        const el = node as HTMLInputElement | HTMLTextAreaElement;
        el.spellcheck = false;
        el.setAttribute("spellcheck", "false");
        el.setAttribute("autocorrect", "off");
        el.setAttribute("lang", "pl");
      });
    };
    applyAttrs();
    const timer = window.setTimeout(applyAttrs, 120);
    return () => clearTimeout(timer);
  }, [props.replyDraft, props.chatName]);

  const inlineSpellParts =
    props.spellcheckEnabled !== false &&
    Array.isArray(props.spellIssues) &&
    props.spellIssues.length > 0 &&
    props.replyDraft
      ? splitTextWithSpellIssues(props.replyDraft, props.spellIssues)
      : [];

  return (
    <>
      {props.incomingCallSection}
      {renderBackHeader(
        props.chatName,
        `${props.serviceName}${isGroupChat ? " • 👥 Grupa" : ""}`,
        props.onBack,
        <FaSync size={13} />,
        props.onRefresh,
        renderServiceIcon(props.serviceId, 16)
      )}

      {props.serviceId === "discord" && props.onCallContact && (
        <div style={{ padding: "2px 6px 4px 6px" }}>
          <PanelSectionRow>
            <ButtonItem layout="below" onClick={props.onCallContact}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: "8px", color: "#A6E3A1", fontWeight: 700 }}>
                <FaPhone size={12} />
                {`Zadzwoń do ${props.chatName}`}
              </span>
            </ButtonItem>
          </PanelSectionRow>
        </div>
      )}

      <PanelSection title="Wiadomości">
        {props.chatError && (
          <PanelSectionRow>
            <Field label="⚠️ Problem" description={props.chatError} />
          </PanelSectionRow>
        )}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "10px",
            padding: "6px 6px 10px 6px",
          }}
        >
          {props.loadingMsgs && props.messages.length === 0 ? (
            <div style={{ fontSize: "12px", opacity: 0.78, padding: "10px 4px", textAlign: "center" }}>
              ⏳ Wczytuję rozmowę...
            </div>
          ) : props.messages.length === 0 ? (
            <div style={{ fontSize: "12px", opacity: 0.75, padding: "10px 4px", textAlign: "center" }}>
              Brak odczytanych wiadomości. Kliknij 🔄 u góry, aby spróbować ponownie.
            </div>
          ) : (
            (() => {
              let lastShownDate = "";
              return props.messages.map((m) => {
                const urls = m.text ? extractUrls(m.text) : [];
                const isMine = Boolean(m.outgoing);
                const authorName = isMine ? "Ty" : String(m.sender || props.chatName || "Rozmówca").trim();
                const authorColor = isMine ? brandAccent : getSenderColor(authorName);
                const hasImgs =
                  Array.isArray(m.images) && m.images.some((im) => Boolean(im && im.dataUrl));
                const isImageOnly = hasImgs && !m.text && urls.length === 0;
                const curDate = String(m.dateLabel || "").trim();
                const showDateDivider = Boolean(curDate && curDate.toLowerCase() !== lastShownDate.toLowerCase());
                if (showDateDivider) {
                  lastShownDate = curDate;
                }

                return (
                  <div
                    key={m.id}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      width: "100%",
                      gap: "4px",
                    }}
                  >
                    {showDateDivider && (
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "8px",
                          margin: "4px 2px 2px 2px",
                        }}
                      >
                        <div style={{ flex: 1, height: "1px", background: "rgba(255, 255, 255, 0.14)" }} />
                        <span
                          style={{
                            fontSize: "10px",
                            fontWeight: 600,
                            letterSpacing: "0.02em",
                            color: "rgba(255, 255, 255, 0.78)",
                            background: "rgba(255, 255, 255, 0.08)",
                            border: "1px solid rgba(255, 255, 255, 0.14)",
                            borderRadius: "10px",
                            padding: "2px 8px",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {curDate}
                        </span>
                        <div style={{ flex: 1, height: "1px", background: "rgba(255, 255, 255, 0.14)" }} />
                      </div>
                    )}

                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: isMine ? "flex-end" : "flex-start",
                        width: "100%",
                      }}
                    >
                      <div
                        style={{
                          maxWidth: "86%",
                          background: isMine
                            ? `linear-gradient(135deg, ${hexToRgba(brandAccent, 0.44)}, ${hexToRgba(brandAccent, 0.24)})`
                            : "rgba(255, 255, 255, 0.095)",
                          border: isMine
                            ? `1px solid ${hexToRgba(brandAccent, 0.72)}`
                            : "1px solid rgba(255, 255, 255, 0.14)",
                          borderLeft:
                            !isMine && isGroupChat
                              ? `3px solid ${authorColor}`
                              : !isMine
                                ? "1px solid rgba(255, 255, 255, 0.14)"
                                : `1px solid ${hexToRgba(brandAccent, 0.72)}`,
                          borderRadius: isMine ? "14px 14px 4px 14px" : "14px 14px 14px 4px",
                          padding: isImageOnly ? "4px" : "8px 11px",
                          wordBreak: "break-word",
                          boxShadow: isMine
                            ? `0 2px 8px ${hexToRgba(brandAccent, 0.18)}`
                            : "0 1px 4px rgba(0, 0, 0, 0.22)",
                        }}
                      >
                        {Array.isArray(m.images) &&
                          m.images.map((img, idx) => {
                            if (!img || !img.dataUrl) return null;
                            const imgKey = `${m.id}_${img.key || idx}`;
                            const isExpanded = props.expandedImgKey === imgKey;
                            return (
                              <div
                                key={imgKey}
                                style={{
                                  marginBottom: m.text || urls.length > 0 ? "6px" : "0px",
                                  cursor: "pointer",
                                  position: "relative",
                                }}
                                onClick={() => props.onToggleExpandImg(isExpanded ? "" : imgKey)}
                              >
                                <img
                                  src={img.dataUrl}
                                  alt="Zdjęcie"
                                  style={{
                                    display: "block",
                                    width: "auto",
                                    maxWidth: "100%",
                                    maxHeight: isExpanded ? "460px" : "190px",
                                    borderRadius: "10px",
                                    objectFit: "contain",
                                  }}
                                />
                                {!isExpanded && (
                                  <span
                                    style={{
                                      position: "absolute",
                                      right: "6px",
                                      bottom: "6px",
                                      fontSize: "10px",
                                      lineHeight: "1",
                                      padding: "3px 5px",
                                      borderRadius: "8px",
                                      background: "rgba(0, 0, 0, 0.55)",
                                      color: "#FFFFFF",
                                      pointerEvents: "none",
                                    }}
                                  >
                                    🔍
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        {m.text && (
                          <div
                            style={{
                              fontSize: "12.5px",
                              lineHeight: "1.4",
                              color: isMine ? "#FFFFFF" : "#F2F4F8",
                              whiteSpace: "pre-wrap",
                            }}
                          >
                            {m.text}
                          </div>
                        )}
                        {urls.length > 0 && (
                          <Focusable
                            style={{
                              display: "flex",
                              flexDirection: "column",
                              gap: "4px",
                              marginTop: m.text ? "6px" : "0px",
                            }}
                          >
                            {urls.map((url) => {
                              const label = formatLinkLabel(url);
                              return (
                                <DialogButton
                                  key={url}
                                  style={{
                                    minWidth: 0,
                                    width: "100%",
                                    padding: "4px 8px",
                                    fontSize: "11px",
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "flex-start",
                                    gap: "6px",
                                    background: "rgba(137, 180, 250, 0.2)",
                                    border: "1px solid rgba(137, 180, 250, 0.45)",
                                    color: "#CDD6F4",
                                    textAlign: "left",
                                  }}
                                  onClick={() => {
                                    const opened = openExternalUrl(url);
                                    toaster.toast({
                                      title: opened ? "Otwieranie linku" : "Nie udało się otworzyć",
                                      body: label,
                                      duration: 3000,
                                    });
                                  }}
                                >
                                  <FaExternalLinkAlt size={10} style={{ flexShrink: 0 }} />
                                  <span
                                    style={{
                                      overflow: "hidden",
                                      textOverflow: "ellipsis",
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    {label}
                                  </span>
                                </DialogButton>
                              );
                            })}
                          </Focusable>
                        )}
                      </div>

                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: isMine ? "flex-end" : "flex-start",
                          gap: "5px",
                          marginTop: "3px",
                          padding: "0 4px",
                          maxWidth: "88%",
                        }}
                      >
                        {!isMine && isGroupChat && (
                          <span
                            style={{
                              display: "inline-block",
                              width: "6px",
                              height: "6px",
                              borderRadius: "50%",
                              flexShrink: 0,
                              background: authorColor,
                            }}
                          />
                        )}
                        <span
                          style={{
                            fontSize: "10.5px",
                            fontWeight: isGroupChat || isMine ? 700 : 600,
                            color: isMine
                              ? brandAccent
                              : isGroupChat
                                ? authorColor
                                : "rgba(255, 255, 255, 0.72)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {authorName}
                        </span>
                        {m.time && (
                          <span
                            style={{
                              fontSize: "10px",
                              color: "rgba(255, 255, 255, 0.56)",
                              whiteSpace: "nowrap",
                              flexShrink: 0,
                            }}
                          >
                            {`• ${m.time}`}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              });
            })()
          )}
        </div>
      </PanelSection>

      <PanelSection title="Odpowiedz">
        <div ref={composerWrapRef}>
          <PanelSectionRow>
            <TextField
              label="Wiadomość"
              value={props.replyDraft}
              onChange={(e) => props.onReplyDraftChange(e.target.value)}
            />
          </PanelSectionRow>
        </div>
        {props.spellcheckEnabled !== false &&
          Array.isArray(props.spellIssues) &&
          props.spellIssues.length > 0 && (
            <div
              style={{
                padding: "6px 8px",
                margin: "2px 6px 6px 6px",
                borderRadius: "8px",
                background: "rgba(249, 226, 175, 0.1)",
                border: "1px solid rgba(249, 226, 175, 0.35)",
                display: "flex",
                flexDirection: "column",
                gap: "6px",
              }}
            >
              <Focusable
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "6px",
                }}
              >
                <span style={{ fontSize: "11px", fontWeight: 700, color: "#F9E2AF" }}>
                  {`🔤 Pisownia (PL): ${props.spellIssues.length}`}
                </span>
                {props.onApplyAllSpellSuggestions &&
                  props.spellIssues.some((it) => it.suggestions && it.suggestions.length > 0) && (
                    <DialogButton
                      style={{
                        minWidth: 0,
                        padding: "2px 8px",
                        fontSize: "10px",
                        fontWeight: 600,
                        background: "rgba(166, 227, 161, 0.2)",
                        border: "1px solid rgba(166, 227, 161, 0.55)",
                      }}
                      onClick={props.onApplyAllSpellSuggestions}
                    >
                      ✨ Popraw wszystko
                    </DialogButton>
                  )}
              </Focusable>
              {inlineSpellParts.length > 0 && (
                <div
                  style={{
                    fontSize: "12px",
                    lineHeight: "1.4",
                    padding: "4px 6px",
                    borderRadius: "6px",
                    background: "rgba(0, 0, 0, 0.25)",
                    wordBreak: "break-word",
                  }}
                >
                  {inlineSpellParts.map((part, pi) =>
                    part.misspelled ? (
                      <span
                        key={`sp_${pi}`}
                        style={{
                          textDecoration: "underline wavy #F38BA8",
                          color: "#F38BA8",
                          fontWeight: 600,
                        }}
                      >
                        {part.text}
                      </span>
                    ) : (
                      <span key={`sp_${pi}`}>{part.text}</span>
                    )
                  )}
                </div>
              )}
              {props.spellIssues.slice(0, 4).map((issue, idx) => (
                <div key={`${issue.word}_${issue.offset}_${idx}`} style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                  <div style={{ fontSize: "10px", opacity: 0.85 }}>{`⚠️ „${issue.word}”`}</div>
                  <Focusable style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
                    {(issue.suggestions || []).slice(0, 3).map((sugg) => (
                      <DialogButton
                        key={`${issue.offset}_${sugg}`}
                        style={{
                          minWidth: 0,
                          padding: "3px 7px",
                          fontSize: "11px",
                          background: "rgba(137, 180, 250, 0.22)",
                          border: "1px solid rgba(137, 180, 250, 0.5)",
                        }}
                        onClick={() =>
                          props.onApplySpellSuggestion &&
                          props.onApplySpellSuggestion(issue, sugg)
                        }
                      >
                        {sugg}
                      </DialogButton>
                    ))}
                    {props.onAddSpellWord && (
                      <DialogButton
                        style={{
                          minWidth: "28px",
                          padding: "3px 7px",
                          fontSize: "11px",
                          background: "rgba(255, 255, 255, 0.08)",
                          border: "1px solid rgba(255, 255, 255, 0.2)",
                        }}
                        onClick={() => props.onAddSpellWord && props.onAddSpellWord(issue.word)}
                      >
                        {`+ ${issue.word}`}
                      </DialogButton>
                    )}
                  </Focusable>
                </div>
              ))}
            </div>
          )}
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            disabled={props.sendingReply || !props.replyDraft.trim()}
            onClick={() => props.onSendReply(props.replyDraft)}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
              <FaPaperPlane size={13} />
              {props.sendingReply ? "Wysyłanie..." : "Wyślij"}
            </span>
          </ButtonItem>
        </PanelSectionRow>
        <div style={{ padding: "2px 6px 4px 6px" }}>
          <Focusable
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(5, 1fr)",
              gap: "4px",
            }}
          >
            {["👍", "❤️", "😂", "🔥", "👀"].map((emoji) => (
              <DialogButton
                key={emoji}
                disabled={props.sendingReply}
                style={{ minWidth: 0, padding: "4px 0", fontSize: "15px" }}
                onClick={() => props.onSendReply(emoji)}
              >
                {emoji}
              </DialogButton>
            ))}
          </Focusable>
        </div>
        <div style={{ padding: "2px 6px 6px 6px" }}>
          <Focusable
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: "6px",
            }}
          >
            {templates.map((tpl, idx) => (
              <DialogButton
                key={`${tpl.label}_${idx}`}
                disabled={props.sendingReply}
                style={{ minWidth: 0, padding: "6px 8px", fontSize: "12px" }}
                onClick={() => props.onSendReply(tpl.text)}
              >
                {tpl.label}
              </DialogButton>
            ))}
          </Focusable>
        </div>
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            disabled={Boolean(props.sendingShotPath)}
            onClick={props.onToggleScreenshots}
          >
            {props.showScreenshots ? "✖ Zamknij zrzuty ekranu Steam" : "📸 Wyślij zrzut ekranu Steam"}
          </ButtonItem>
        </PanelSectionRow>
        {props.showScreenshots && (
          <div style={{ padding: "2px 6px 8px 6px", display: "flex", flexDirection: "column", gap: "6px" }}>
            <Focusable style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
              <span style={{ fontSize: "11px", opacity: 0.8 }}>
                {props.loadingShots ? "⏳ Szukam zrzutów..." : `Ostatnie zrzuty Steam (${props.screenshots.length})`}
              </span>
              <DialogButton
                style={{ minWidth: "34px", width: "34px", height: "28px", padding: "0", display: "flex", alignItems: "center", justifyContent: "center" }}
                disabled={props.loadingShots}
                onClick={props.onReloadScreenshots}
              >
                <FaSync size={11} />
              </DialogButton>
            </Focusable>
            {props.shotsError && (
              <div style={{ fontSize: "11px", color: "#F38BA8" }}>{props.shotsError}</div>
            )}
            {!props.loadingShots && props.screenshots.length === 0 && !props.shotsError && (
              <div style={{ fontSize: "11px", opacity: 0.72 }}>
                Nie znaleziono zrzutów ekranu Steam na tym urządzeniu.
              </div>
            )}
            {props.screenshots.map((shot) => {
              const isSendingThis = props.sendingShotPath === shot.path;
              return (
                <PanelSectionRow key={shot.path}>
                  <ButtonItem
                    layout="below"
                    disabled={Boolean(props.sendingShotPath)}
                    description={`${shot.timeLabel}${isSendingThis ? " • Wysyłanie..." : " • Kliknij, aby wysłać"}`}
                    onClick={() => props.onSendScreenshot(shot)}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", width: "100%" }}>
                      {shot.thumbDataUrl && (
                        <img
                          src={shot.thumbDataUrl}
                          alt={shot.gameName}
                          style={{ width: "64px", height: "36px", objectFit: "cover", borderRadius: "4px", flexShrink: 0 }}
                        />
                      )}
                      <span style={{ fontSize: "12px", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {shot.gameName}
                      </span>
                    </div>
                  </ButtonItem>
                </PanelSectionRow>
              );
            })}
          </div>
        )}
        {props.isUnread && props.onMarkChatRead && (
          <PanelSectionRow>
            <ButtonItem layout="below" onClick={props.onMarkChatRead}>
              ✅ Oznacz ten czat jako przeczytany
            </ButtonItem>
          </PanelSectionRow>
        )}
        {props.onToggleMuteChat && (
          <PanelSectionRow>
            <ButtonItem layout="below" onClick={props.onToggleMuteChat}>
              {props.isMuted
                ? "🔔 Włącz powiadomienia tego czatu"
                : "🔕 Wycisz powiadomienia tego czatu"}
            </ButtonItem>
          </PanelSectionRow>
        )}
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={props.onHideChat}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
              <FaEyeSlash size={13} />
              Ukryj ten czat w Decky
            </span>
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>
    </>
  );
}
