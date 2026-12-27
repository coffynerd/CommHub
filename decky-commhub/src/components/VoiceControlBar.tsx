import { toaster } from "@decky/api";
import { DialogButton, Focusable } from "@decky/ui";
import { useEffect, useRef, useState } from "react";
import {
  FaHeadphones,
  FaMicrophone,
  FaMicrophoneSlash,
  FaPhoneSlash,
  FaVolumeMute,
} from "react-icons/fa";
import { PowerState, discordAction, setPowerProfile } from "../types";

export interface VoiceControlBarProps {
  muted: boolean;
  deafened: boolean;
  power?: PowerState;
  onRefresh: () => void;
  compact?: boolean;
}

export function VoiceControlBar(props: VoiceControlBarProps) {
  const [busyAction, setBusyAction] = useState<string>("");
  const mountedRef = useRef(true);
  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const id of timersRef.current) {
        clearTimeout(id);
      }
      timersRef.current = [];
    };
  }, []);

  const scheduleRefresh = () => {
    for (const delay of [250, 650, 1300]) {
      const id = window.setTimeout(() => {
        timersRef.current = timersRef.current.filter((tid) => tid !== id);
        if (mountedRef.current) {
          props.onRefresh();
        }
      }, delay);
      timersRef.current.push(id);
    }
  };

  const runAction = async (action: "mute" | "deafen" | "leave") => {
    if (busyAction) return;
    setBusyAction(action);
    try {
      await discordAction(action);
      scheduleRefresh();
    } finally {
      const id = window.setTimeout(() => {
        timersRef.current = timersRef.current.filter((tid) => tid !== id);
        if (mountedRef.current) setBusyAction("");
      }, 450);
      timersRef.current.push(id);
    }
  };

  const isMuted = Boolean(props.muted || props.deafened);
  const isDeafened = Boolean(props.deafened);

  const activeStyle = {
    background: "rgba(243, 139, 168, 0.34)",
    border: "1px solid #F38BA8",
    color: "#FFFFFF",
  };
  const liveStyle = {
    background: "rgba(166, 227, 161, 0.14)",
    border: "1px solid rgba(166, 227, 161, 0.4)",
    color: "#FFFFFF",
  };
  const leaveStyle = {
    background: "rgba(243, 139, 168, 0.22)",
    border: "1px solid rgba(243, 139, 168, 0.45)",
    color: "#FFFFFF",
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: props.compact ? "4px" : "6px" }}>
      <div
        style={{
          display: "flex",
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          fontSize: "10px",
          fontWeight: 600,
          padding: "0 2px",
          gap: "8px",
        }}
      >
        <span style={{ color: isMuted ? "#F38BA8" : "#A6E3A1" }}>
          {isMuted ? "🔇 Wyciszony" : "🎙️ Mikrofon WŁ"}
        </span>
        <span style={{ color: isDeafened ? "#F38BA8" : "#A6E3A1" }}>
          {isDeafened ? "🔕 Ogłuszony" : "🎧 Dźwięk WŁ"}
        </span>
      </div>
      <Focusable style={{ display: "flex", flexDirection: "row", gap: "6px" }}>
        <DialogButton
          disabled={Boolean(busyAction)}
          style={{
            flex: 1,
            minWidth: 0,
            padding: props.compact ? "5px 4px" : "6px 4px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "4px",
            fontSize: "11px",
            fontWeight: isMuted ? 700 : 500,
            opacity: busyAction === "mute" ? 0.72 : 1,
            ...(isMuted ? activeStyle : liveStyle),
          }}
          onClick={() => runAction("mute")}
        >
          {isMuted ? (
            <FaMicrophoneSlash size={13} color="#F38BA8" />
          ) : (
            <FaMicrophone size={13} color="#A6E3A1" />
          )}
          {isMuted ? "Wyciszony" : "Mikrofon"}
        </DialogButton>
        <DialogButton
          disabled={Boolean(busyAction)}
          style={{
            flex: 1,
            minWidth: 0,
            padding: props.compact ? "5px 4px" : "6px 4px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "4px",
            fontSize: "11px",
            fontWeight: isDeafened ? 700 : 500,
            opacity: busyAction === "deafen" ? 0.72 : 1,
            ...(isDeafened ? activeStyle : liveStyle),
          }}
          onClick={() => runAction("deafen")}
        >
          {isDeafened ? (
            <FaVolumeMute size={13} color="#F38BA8" />
          ) : (
            <FaHeadphones size={13} color="#A6E3A1" />
          )}
          {isDeafened ? "Ogłuszony" : "Dźwięk"}
        </DialogButton>
        <DialogButton
          disabled={Boolean(busyAction)}
          style={{
            flex: 1,
            minWidth: 0,
            padding: props.compact ? "5px 4px" : "6px 4px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "4px",
            fontSize: "11px",
            opacity: busyAction === "leave" ? 0.72 : 1,
            ...leaveStyle,
          }}
          onClick={() => runAction("leave")}
        >
          <FaPhoneSlash size={13} />
          Rozłącz
        </DialogButton>
      </Focusable>
      {props.power && props.power.pipewireOk === false && (
        <div style={{ fontSize: "10px", color: "#F38BA8", fontWeight: 600, padding: "2px 2px 0 2px" }}>
          ⚠️ Brak PipeWire — sprawdź audio systemu
        </div>
      )}
      {props.power &&
        props.power.pipewireOk !== false &&
        props.power.effectiveMode === "battery" &&
        props.power.profile !== "performance" && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "6px",
              fontSize: "10px",
              color: "#F9E2AF",
              padding: "2px 2px 0 2px",
            }}
          >
            <span>🔋 Bateria (ochrona audio WŁ)</span>
            <DialogButton
              style={{
                minWidth: 0,
                padding: "2px 6px",
                fontSize: "10px",
                background: "rgba(249, 226, 175, 0.2)",
                border: "1px solid rgba(249, 226, 175, 0.5)",
              }}
              onClick={async () => {
                const res = await setPowerProfile("performance");
                if (res && res.ok) {
                  toaster.toast({ title: "CommHub Audio", body: "Wymuszono pełną wydajność audio" });
                }
                props.onRefresh();
              }}
            >
              🎙️ Wydajność
            </DialogButton>
          </div>
        )}
      {!props.compact &&
        props.power &&
        props.power.pipewireOk !== false &&
        !(props.power.effectiveMode === "battery" && props.power.profile !== "performance") && (
          <div style={{ fontSize: "10px", color: "#A6E3A1", opacity: 0.85, padding: "1px 2px 0 2px" }}>
            🟢 PipeWire • Pełna wydajność audio
          </div>
        )}
    </div>
  );
}
