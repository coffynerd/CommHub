import { DialogButton, Focusable, PanelSectionRow, SliderField } from "@decky/ui";

export interface AudioMixControlProps {
  mix: number;
  gameVol: number;
  discordVol: number;
  gameStreams?: number;
  discordStreams?: number;
  compact?: boolean;
  onChange: (nextMix: number) => void;
}

export function AudioMixControl(props: AudioMixControlProps) {
  const mix = Math.max(-100, Math.min(100, Math.round(Number(props.mix) || 0)));
  const gameVol = Number.isFinite(props.gameVol) ? props.gameVol : mix > 0 ? Math.max(0, 100 - mix) : 100;
  const discordVol = Number.isFinite(props.discordVol) ? props.discordVol : mix < 0 ? Math.max(0, 100 + mix) : 100;

  if (props.compact) {
    const centerLabel =
      mix === 0 ? "50/50" : mix > 0 ? `DC +${mix}` : `Gra +${Math.abs(mix)}`;
    return (
      <Focusable
        style={{
          display: "flex",
          flexDirection: "row",
          gap: "5px",
          marginTop: "4px",
        }}
      >
        <DialogButton
          style={{
            flex: 1,
            minWidth: 0,
            padding: "4px 4px",
            fontSize: "10px",
            fontWeight: mix < 0 ? 700 : 500,
            background: mix < 0 ? "rgba(137, 180, 250, 0.28)" : "rgba(255, 255, 255, 0.06)",
            border: mix < 0 ? "1px solid #89B4FA" : "1px solid rgba(255, 255, 255, 0.14)",
          }}
          onClick={() => props.onChange(Math.max(-100, mix - 20))}
        >
          🎮 Gra
        </DialogButton>
        <DialogButton
          style={{
            flex: 1,
            minWidth: 0,
            padding: "4px 4px",
            fontSize: "10px",
            fontWeight: 600,
            background: mix === 0 ? "rgba(166, 227, 161, 0.18)" : "rgba(255, 255, 255, 0.06)",
            border: mix === 0 ? "1px solid rgba(166, 227, 161, 0.5)" : "1px solid rgba(255, 255, 255, 0.14)",
          }}
          onClick={() => props.onChange(0)}
        >
          {`⚖️ ${centerLabel}`}
        </DialogButton>
        <DialogButton
          style={{
            flex: 1,
            minWidth: 0,
            padding: "4px 4px",
            fontSize: "10px",
            fontWeight: mix > 0 ? 700 : 500,
            background: mix > 0 ? "rgba(88, 101, 242, 0.34)" : "rgba(255, 255, 255, 0.06)",
            border: mix > 0 ? "1px solid #5865F2" : "1px solid rgba(255, 255, 255, 0.14)",
          }}
          onClick={() => props.onChange(Math.min(100, mix + 20))}
        >
          🎙️ DC
        </DialogButton>
      </Focusable>
    );
  }

  const streamParts: string[] = [];
  if (typeof props.gameStreams === "number" && props.gameStreams > 0) {
    streamParts.push(`gry: ${props.gameStreams}`);
  }
  if (typeof props.discordStreams === "number" && props.discordStreams > 0) {
    streamParts.push(`DC: ${props.discordStreams}`);
  }
  const streamsHint = streamParts.length > 0 ? ` (${streamParts.join(", ")})` : "";

  const btnStyle = (active: boolean, activeBg: string, activeBorder: string) => ({
    flex: 1,
    minWidth: 0,
    padding: "4px 6px",
    fontSize: "11px",
    fontWeight: active ? 700 : 500,
    background: active ? activeBg : "rgba(255, 255, 255, 0.06)",
    border: active ? `1px solid ${activeBorder}` : "1px solid rgba(255, 255, 255, 0.14)",
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "4px", marginTop: "4px" }}>
      <PanelSectionRow>
        <SliderField
          label="🎚️ Balans: Gra ↔ Discord"
          description={`🎮 Gra ${gameVol}% • 🎙️ Discord ${discordVol}%${streamsHint}`}
          value={mix}
          min={-100}
          max={100}
          step={10}
          onChange={(val) => props.onChange(Math.max(-100, Math.min(100, Math.round(Number(val) || 0))))}
        />
      </PanelSectionRow>
      <Focusable style={{ display: "flex", flexDirection: "row", gap: "6px", padding: "0 4px" }}>
        <DialogButton
          style={btnStyle(mix <= -40, "rgba(137, 180, 250, 0.3)", "#89B4FA")}
          onClick={() => props.onChange(-50)}
        >
          🎮 Gra (-50)
        </DialogButton>
        <DialogButton
          style={btnStyle(mix === 0, "rgba(166, 227, 161, 0.22)", "#A6E3A1")}
          onClick={() => props.onChange(0)}
        >
          ⚖️ Równo
        </DialogButton>
        <DialogButton
          style={btnStyle(mix >= 40, "rgba(88, 101, 242, 0.35)", "#5865F2")}
          onClick={() => props.onChange(50)}
        >
          🎙️ Discord (+50)
        </DialogButton>
      </Focusable>
    </div>
  );
}
