"use client";

/**
 * Broadcast Studio (package 04): browser publishing to the media provider (LiveKit) with device
 * selection, preview, microphone level, camera/mic toggles and connection quality; OBS ingress
 * and recording for authorised staff. Broadcast state is separate from the auction state: the
 * server marks the broadcast LIVE only when the provider reports this publisher's tracks.
 */
import { createLocalAudioTrack, createLocalVideoTrack, type LocalAudioTrack, type LocalVideoTrack, Room, RoomEvent } from "livekit-client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { IngressInfoDto, MediaTokenDto } from "@find/contracts";
import { Badge, Button, Field, Notice, Panel, Stat } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api, ClientApiError } from "@/lib/client-api";
import { apiPath } from "@/lib/routes";
import { useStaffLive } from "./useLive";

export function BroadcastStudio({ locale, houseSlug, auctionSlug }: { locale: Locale; houseSlug: string; auctionSlug: string }) {
  const t = getDictionary(locale);
  const L = t.live;
  const base = apiPath.live(houseSlug, auctionSlug);
  const { data: d, reload } = useStaffLive(base);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [cams, setCams] = useState<MediaDeviceInfo[]>([]);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [cam, setCam] = useState("");
  const [mic, setMic] = useState("");
  const [vTrack, setVTrack] = useState<LocalVideoTrack | null>(null);
  const [aTrack, setATrack] = useState<LocalAudioTrack | null>(null);
  const [level, setLevel] = useState(0);
  const [camOn, setCamOn] = useState(true);
  const [micOn, setMicOn] = useState(true);
  const [room, setRoom] = useState<Room | null>(null);
  const [quality, setQuality] = useState<string>("—");
  const [msg, setMsg] = useState<{ tone: "error" | "success" | "warning"; text: string } | null>(null);
  const [ingress, setIngress] = useState<IngressInfoDto | null>(null);
  const [showKey, setShowKey] = useState(false);

  const fail = (e: unknown) => setMsg({ tone: "error", text: e instanceof ClientApiError ? (t.codes[e.code] ?? t.codes.generic) : e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "SecurityError") ? L.permissionDenied : e instanceof DOMException && e.name === "NotFoundError" ? L.noDevices : t.codes.generic });

  const listDevices = useCallback(async () => {
    const all = await navigator.mediaDevices.enumerateDevices();
    setCams(all.filter((x) => x.kind === "videoinput"));
    setMics(all.filter((x) => x.kind === "audioinput"));
  }, []);

  /** Camera/microphone preview (asks the browser for permission). */
  const preview = async () => {
    setMsg(null);
    try {
      vTrack?.stop();
      aTrack?.stop();
      const v = await createLocalVideoTrack(cam ? { deviceId: cam } : {});
      const a = await createLocalAudioTrack(mic ? { deviceId: mic, echoCancellation: true, noiseSuppression: true } : { echoCancellation: true, noiseSuppression: true });
      if (videoRef.current) v.attach(videoRef.current);
      setVTrack(v);
      setATrack(a);
      await listDevices();
    } catch (e) {
      fail(e);
    }
  };

  // Microphone input level (Web Audio analyser on the local track).
  useEffect(() => {
    if (!aTrack) return;
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(new MediaStream([aTrack.mediaStreamTrack]));
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    const buf = new Uint8Array(an.frequencyBinCount);
    let raf = 0;
    const tick = () => {
      an.getByteTimeDomainData(buf);
      let peak = 0;
      for (const x of buf) peak = Math.max(peak, Math.abs(x - 128));
      setLevel(Math.min(1, peak / 64));
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      cancelAnimationFrame(raf);
      void ctx.close();
    };
  }, [aTrack]);

  useEffect(() => () => {
    vTrack?.stop();
    aTrack?.stop();
    void room?.disconnect();
  }, [vTrack, aTrack, room]);

  const lifecycle = async (action: "START" | "STOP" | "PAUSE" | "RESUME") => {
    setMsg(null);
    try {
      if (action === "STOP" && room) {
        await room.disconnect();
        setRoom(null);
      }
      await api.post(`${base}/broadcast`, { action });
      await reload();
    } catch (e) {
      fail(e);
    }
  };

  const publish = async (takeover = false) => {
    setMsg(null);
    try {
      if (!vTrack || !aTrack) await preview();
      const token = await api.post<MediaTokenDto>(`${base}/broadcast/publisher-token`, { takeover });
      const r = new Room({ adaptiveStream: false, dynacast: true });
      r.on(RoomEvent.ConnectionQualityChanged, (q, p) => {
        if (p.isLocal) setQuality(String(q));
      })
        .on(RoomEvent.Reconnecting, () => void api.post(`${base}/broadcast/report`, { status: "RECONNECTING" }).catch(() => undefined))
        .on(RoomEvent.Reconnected, () => void api.post(`${base}/broadcast/report`, { status: "CONNECTING" }).catch(() => undefined))
        .on(RoomEvent.Disconnected, () => {
          setRoom(null);
          void reload();
        });
      await api.post(`${base}/broadcast/report`, { status: "CONNECTING" });
      await r.connect(token.url, token.token);
      const v = vTrack ?? (await createLocalVideoTrack(cam ? { deviceId: cam } : {}));
      const a = aTrack ?? (await createLocalAudioTrack(mic ? { deviceId: mic } : {}));
      await r.localParticipant.publishTrack(v, { simulcast: true });
      await r.localParticipant.publishTrack(a);
      setRoom(r);
      setTimeout(() => void reload(), 1500);
    } catch (e) {
      if (e instanceof ClientApiError && e.code === "PUBLISHER_ALREADY_CONNECTED" && window.confirm(L.publisherTakeover)) return publish(true);
      fail(e);
    }
  };

  const unpublish = async () => {
    await room?.disconnect();
    setRoom(null);
    await api.post(`${base}/broadcast/report`, { status: "RECONNECTING" }).catch(() => undefined);
    await reload();
  };

  const toggleCam = async () => {
    if (!vTrack) return;
    if (camOn) await vTrack.mute();
    else await vTrack.unmute();
    setCamOn(!camOn);
  };
  const toggleMic = async () => {
    if (!aTrack) return;
    if (micOn) await aTrack.mute();
    else await aTrack.unmute();
    setMicOn(!micOn);
  };
  const switchCam = async (id: string) => {
    setCam(id);
    if (room) await room.switchActiveDevice("videoinput", id).catch(fail);
    else if (vTrack) await vTrack.setDeviceId(id).catch(fail);
  };
  const switchMic = async (id: string) => {
    setMic(id);
    if (room) await room.switchActiveDevice("audioinput", id).catch(fail);
    else if (aTrack) await aTrack.setDeviceId(id).catch(fail);
  };

  const loadIngress = async () => {
    try {
      setIngress(await api.get<IngressInfoDto | null>(`${base}/broadcast/ingress`));
    } catch (e) {
      fail(e);
    }
  };
  const createIngress = async () => {
    try {
      const confirmSwitch = Boolean(room) ? window.confirm(L.switchToObs) : true;
      if (!confirmSwitch) return;
      if (room) await unpublish();
      setIngress(await api.post<IngressInfoDto>(`${base}/broadcast/ingress`, { inputType: "RTMP", confirmSwitch: true }));
      await reload();
    } catch (e) {
      fail(e);
    }
  };

  if (!d) return <Notice tone="info">{L.connection.connecting}</Notice>;
  if (!d.exists) return <Notice tone="info">{L.noSession}</Notice>;
  const bs = d.broadcast;
  const active = bs.status !== "OFFLINE" && bs.status !== "BROADCAST_ENDED";

  return (
    <div className="f-stack" data-testid="broadcast-studio" data-broadcast={bs.status}>
      <div className="f-inline">
        <Badge tone={bs.status === "LIVE" ? "live" : "neutral"}>
          <span data-testid="broadcast-status">{L.broadcast[bs.status]}</span>
        </Badge>
        {bs.publisher ? <span>{bs.publisher}</span> : null}
      </div>
      {!bs.available ? <Notice tone="warning">{L.video.notConfigured}</Notice> : null}
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}

      <div className="f-live__grid">
        <Panel title={L.previewCamera}>
          <div className="f-video">
            <video ref={videoRef} playsInline muted autoPlay aria-label={L.previewCamera} />
          </div>
          <div className="f-form-grid">
            <Field id="cam-select" label={L.camera}>
              <select id="cam-select" className="f-select-input" value={cam} onChange={(e) => void switchCam(e.target.value)}>
                <option value="">—</option>
                {cams.map((c) => (
                  <option key={c.deviceId} value={c.deviceId}>
                    {c.label || c.deviceId.slice(0, 8)}
                  </option>
                ))}
              </select>
            </Field>
            <Field id="mic-select" label={L.microphone}>
              <select id="mic-select" className="f-select-input" value={mic} onChange={(e) => void switchMic(e.target.value)}>
                <option value="">—</option>
                {mics.map((c) => (
                  <option key={c.deviceId} value={c.deviceId}>
                    {c.label || c.deviceId.slice(0, 8)}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="f-stack">
            <span>{L.micLevel}</span>
            <div className="f-meter" role="meter" aria-label={L.micLevel} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}>
              <span style={{ inlineSize: `${Math.round(level * 100)}%` }} />
            </div>
          </div>
          <div className="f-inline">
            <Button variant="outline" onClick={() => void preview()} data-testid="preview-devices">
              {L.previewCamera}
            </Button>
            <Button variant="soft" onClick={() => void toggleCam()} disabled={!vTrack} aria-pressed={!camOn}>
              {camOn ? L.cameraOn : L.cameraOff}
            </Button>
            <Button variant="soft" onClick={() => void toggleMic()} disabled={!aTrack} aria-pressed={!micOn}>
              {micOn ? L.micOn : L.micOff}
            </Button>
          </div>
        </Panel>

        <div className="f-stack">
          <Panel title={L.broadcastStudio}>
            <div className="f-inline">
              {!active ? (
                <Button onClick={() => void lifecycle("START")} disabled={!bs.available || !d.you.canBroadcast} data-testid="start-broadcast">
                  {L.startBroadcast}
                </Button>
              ) : (
                <>
                  {room ? (
                    <Button variant="outline" onClick={() => void unpublish()}>
                      {L.unpublish}
                    </Button>
                  ) : (
                    <Button onClick={() => void publish()} disabled={!d.you.canBroadcast || bs.mode === "INGRESS"} data-testid="publish">
                      {L.publish}
                    </Button>
                  )}
                  {bs.status === "BROADCAST_PAUSED" ? (
                    <Button variant="outline" onClick={() => void lifecycle("RESUME")}>
                      {L.resumeBroadcast}
                    </Button>
                  ) : (
                    <Button variant="outline" onClick={() => void lifecycle("PAUSE")}>
                      {L.pauseBroadcast}
                    </Button>
                  )}
                  <Button variant="soft" onClick={() => void lifecycle("STOP")}>
                    {L.stopBroadcast}
                  </Button>
                </>
              )}
            </div>
            <div className="f-studio__stats">
              <Stat label={L.connectionQuality} value={quality} />
              <Stat label={L.viewers} value={d.metrics.mediaViewers === null ? L.notMeasured : d.metrics.mediaViewers} />
            </div>
          </Panel>

          {d.you.canManage ? (
            <Panel title={L.obs}>
              {active ? (
                <div className="f-stack">
                  <div className="f-inline">
                    <Button variant="outline" onClick={() => void loadIngress()}>
                      {L.showKey}
                    </Button>
                    <Button variant="outline" onClick={() => void createIngress()}>
                      {ingress ? L.rotateIngress : L.createIngress}
                    </Button>
                    {ingress ? (
                      <Button variant="soft" onClick={() => void api.del(`${base}/broadcast/ingress`).then(() => setIngress(null)).catch(fail)}>
                        {L.revokeIngress}
                      </Button>
                    ) : null}
                  </div>
                  {ingress ? (
                    <dl className="f-kv">
                      <dt>{L.ingressUrl}</dt>
                      <dd>
                        <code>{ingress.url}</code>
                      </dd>
                      <dt>{L.streamKey}</dt>
                      <dd>
                        {showKey ? (
                          <code>{ingress.streamKey}</code>
                        ) : (
                          <Button size="sm" variant="soft" onClick={() => setShowKey(true)}>
                            {L.showKey}
                          </Button>
                        )}
                      </dd>
                    </dl>
                  ) : null}
                </div>
              ) : null}
              <p className="f-live__price-label">{L.obsNotConfigured}</p>
            </Panel>
          ) : null}

          {d.you.canManage && active ? (
            <Panel title={L.recording}>
              <div className="f-inline">
                <Button variant="outline" onClick={() => void api.post(`${base}/broadcast/recording`, { action: "START" }).catch(fail)}>
                  {L.startRecording}
                </Button>
                <Button variant="soft" onClick={() => void api.post(`${base}/broadcast/recording`, { action: "STOP" }).catch(fail)}>
                  {L.stopRecording}
                </Button>
              </div>
            </Panel>
          ) : null}
        </div>
      </div>
    </div>
  );
}
