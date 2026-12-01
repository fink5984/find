"use client";

/**
 * Embedded live auctioneer video (LiveKit WebRTC SFU, subscribe-only token from the API).
 *
 * - Mounted once per room: lot changes, bids and price updates never touch the media connection.
 * - Media state is independent of bidding: a weak video connection never disconnects bidding.
 * - "LIVE" is shown only when a track is actually received AND the server reports the broadcast LIVE.
 * - Autoplay with sound may be blocked by the browser → an explicit "enable sound" action.
 * - Audio-only mode unsubscribes the video track (bandwidth); quality is adaptive by default.
 */
import { ConnectionState, type RemoteTrack, type RemoteTrackPublication, Room, RoomEvent, Track, VideoQuality } from "livekit-client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BroadcastStateDto, MediaTokenDto } from "@find/contracts";
import { Badge, Button } from "@find/ui";
import type { Dictionary } from "@/i18n";

type Local = "idle" | "connecting" | "playing" | "reconnecting" | "offline";
type Quality = "auto" | "high" | "medium" | "low";

export function VideoPlayer({ t, broadcast, fetchToken, startMuted = false, sticky = false, testId = "video-player" }: { t: Dictionary; broadcast: BroadcastStateDto; fetchToken: () => Promise<MediaTokenDto>; startMuted?: boolean; sticky?: boolean; testId?: string }) {
  const v = t.live.video;
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const roomRef = useRef<Room | null>(null);
  const [local, setLocal] = useState<Local>("idle");
  const [hasVideo, setHasVideo] = useState(false);
  const [hasAudio, setHasAudio] = useState(false);
  const [muted, setMuted] = useState(startMuted);
  const [volume, setVolume] = useState(1);
  const [paused, setPaused] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [audioOnly, setAudioOnly] = useState(false);
  const [quality, setQuality] = useState<Quality>("auto");
  const [attempt, setAttempt] = useState(0);
  const serverActive = broadcast.available && (broadcast.status === "LIVE" || broadcast.status === "CONNECTING" || broadcast.status === "RECONNECTING" || broadcast.status === "BROADCAST_PAUSED");

  const videoPublications = useCallback((): RemoteTrackPublication[] => {
    const room = roomRef.current;
    if (!room) return [];
    return [...room.remoteParticipants.values()].flatMap((p) => [...p.trackPublications.values()].filter((pub) => pub.kind === Track.Kind.Video));
  }, []);

  /* Connection lifecycle: only depends on whether a broadcast exists and on explicit reconnects. */
  useEffect(() => {
    if (!serverActive) return;
    let cancelled = false;
    const room = new Room({ adaptiveStream: true, dynacast: true });
    roomRef.current = room;
    const onTrack = (track: RemoteTrack) => {
      if (track.kind === Track.Kind.Video && videoRef.current) {
        track.attach(videoRef.current);
        setHasVideo(true);
      }
      if (track.kind === Track.Kind.Audio && audioRef.current) {
        track.attach(audioRef.current);
        setHasAudio(true);
      }
      setLocal("playing");
    };
    const onUntrack = (track: RemoteTrack) => {
      track.detach();
      if (track.kind === Track.Kind.Video) setHasVideo(false);
      if (track.kind === Track.Kind.Audio) setHasAudio(false);
    };
    room
      .on(RoomEvent.TrackSubscribed, onTrack)
      .on(RoomEvent.TrackUnsubscribed, onUntrack)
      .on(RoomEvent.AudioPlaybackStatusChanged, () => setAudioBlocked(!room.canPlaybackAudio))
      .on(RoomEvent.ConnectionStateChanged, (state: ConnectionState) => {
        if (state === ConnectionState.Connecting) setLocal("connecting");
        if (state === ConnectionState.Reconnecting || state === ConnectionState.SignalReconnecting) setLocal("reconnecting");
        if (state === ConnectionState.Disconnected && !cancelled) setLocal("offline");
      });
    void (async () => {
      try {
        const token = await fetchToken();
        if (cancelled) return;
        await room.connect(token.url, token.token, { autoSubscribe: true });
        if (cancelled) return;
        setAudioBlocked(!room.canPlaybackAudio);
        setLocal(room.remoteParticipants.size ? "playing" : "connecting");
      } catch {
        if (!cancelled) setLocal("offline");
      }
    })();
    return () => {
      cancelled = true;
      roomRef.current = null;
      void room.disconnect();
      setHasVideo(false);
      setHasAudio(false);
    };
  }, [serverActive, fetchToken, attempt]);

  // Automatic media reconnection, independent of the bidding connection.
  useEffect(() => {
    if (local !== "offline" || !serverActive) return;
    const timer = setTimeout(() => setAttempt((a) => a + 1), 5_000);
    return () => clearTimeout(timer);
  }, [local, serverActive]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.muted = muted;
      audioRef.current.volume = volume;
    }
  }, [muted, volume, hasAudio]);

  useEffect(() => {
    for (const pub of videoPublications()) {
      pub.setSubscribed(!audioOnly);
      if (!audioOnly && quality !== "auto") pub.setVideoQuality(quality === "high" ? VideoQuality.HIGH : quality === "medium" ? VideoQuality.MEDIUM : VideoQuality.LOW);
    }
  }, [audioOnly, quality, videoPublications, hasVideo]);

  const enableSound = async () => {
    await roomRef.current?.startAudio().catch(() => undefined);
    setAudioBlocked(false);
    setMuted(false);
  };

  const togglePause = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => undefined);
    else el.pause();
    setPaused(!el.paused ? false : true);
  };

  const fullscreen = () => void wrapRef.current?.requestFullscreen?.().catch(() => undefined);
  const pip = () => {
    const el = videoRef.current as (HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> }) | null;
    void el?.requestPictureInPicture?.().catch(() => undefined);
  };
  const pipSupported = typeof document !== "undefined" && "pictureInPictureEnabled" in document && Boolean((document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled);

  const receiving = local === "playing" && (hasVideo || hasAudio);
  const showLive = receiving && broadcast.status === "LIVE";
  let overlay: string | null = null;
  if (!broadcast.available) overlay = v.notConfigured;
  else if (broadcast.status === "BROADCAST_PAUSED") overlay = t.live.broadcast.BROADCAST_PAUSED!;
  else if (broadcast.status === "BROADCAST_ENDED" || broadcast.status === "OFFLINE") overlay = t.live.broadcast[broadcast.status]!;
  else if (!receiving) overlay = local === "reconnecting" || broadcast.status === "RECONNECTING" ? t.live.broadcast.RECONNECTING! : local === "offline" ? v.unavailable : t.live.broadcast.CONNECTING!;
  else if (audioOnly || !hasVideo) overlay = v.audioOnlyActive;

  const badge = showLive ? (
    <Badge tone="live">{t.live.broadcast.LIVE}</Badge>
  ) : (
    <Badge tone="neutral">{receiving ? t.live.broadcast[broadcast.status] : local === "reconnecting" ? t.live.broadcast.RECONNECTING : !broadcast.available ? t.live.broadcast.OFFLINE : t.live.broadcast[broadcast.status === "LIVE" ? "CONNECTING" : broadcast.status]}</Badge>
  );

  return (
    <section aria-label={v.title} data-testid={testId} data-media-state={local} data-broadcast={broadcast.status}>
      <div ref={wrapRef} className={sticky ? "f-video f-video--sticky" : "f-video"}>
        <video ref={videoRef} playsInline autoPlay muted aria-label={v.title} />
        <audio ref={audioRef} autoPlay />
        <span className="f-video__status">{badge}</span>
        {overlay ? (
          <div className="f-video__overlay" role="status">
            <span>{overlay}</span>
            {broadcast.available && local === "offline" && serverActive ? (
              <Button size="sm" variant="soft" onClick={() => setAttempt((a) => a + 1)}>
                {v.reconnect}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="f-video__controls">
        {audioBlocked ? (
          <Button size="sm" onClick={() => void enableSound()} data-testid="enable-sound">
            {v.enableSound}
          </Button>
        ) : (
          <Button size="sm" variant="outline" onClick={() => setMuted((m) => !m)} aria-pressed={muted}>
            {muted ? v.unmute : v.mute}
          </Button>
        )}
        <label className="f-visually-hidden" htmlFor={`${testId}-volume`}>
          {v.volume}
        </label>
        <input id={`${testId}-volume`} type="range" min={0} max={1} step={0.05} value={volume} onChange={(e) => setVolume(Number(e.target.value))} aria-label={v.volume} />
        <Button size="sm" variant="outline" onClick={togglePause} disabled={!hasVideo}>
          {paused ? v.play : v.pause}
        </Button>
        <Button size="sm" variant="outline" onClick={() => setAudioOnly((a) => !a)} aria-pressed={audioOnly}>
          {v.audioOnly}
        </Button>
        <label className="f-visually-hidden" htmlFor={`${testId}-quality`}>
          {v.quality}
        </label>
        <select id={`${testId}-quality`} value={quality} onChange={(e) => setQuality(e.target.value as Quality)} aria-label={v.quality} disabled={audioOnly}>
          <option value="auto">{v.qualityAuto}</option>
          <option value="high">{v.qualityHigh}</option>
          <option value="medium">{v.qualityMedium}</option>
          <option value="low">{v.qualityLow}</option>
        </select>
        {pipSupported ? (
          <Button size="sm" variant="outline" onClick={pip} disabled={!hasVideo}>
            {v.pip}
          </Button>
        ) : null}
        <Button size="sm" variant="outline" onClick={fullscreen}>
          {v.fullscreen}
        </Button>
      </div>
    </section>
  );
}
