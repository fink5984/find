"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MEDIA_LIMITS, type ManageLotDto, type MatchResultDto, type MediaAssetDto, type PageDto, type UploadSlotDto } from "@find/contracts";
import { Art, Badge, Button, Icon, Notice, Panel } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api, errorMessage } from "@/lib/client-api";
import { apiPath } from "@/lib/routes";

type QueueStatus = "queued" | "uploading" | "processing" | "ready" | "rejected" | "failed";

interface QueueItem {
  key: string;
  file: File;
  kind: "image" | "zip";
  status: QueueStatus;
  progress: number;
  note?: string;
}

const isZip = (f: File) => /\.zip$/i.test(f.name) || f.type === "application/zip" || f.type === "application/x-zip-compressed";
const CONCURRENCY = 3;

/** PUT to the signed URL with progress (fetch has no upload progress). */
function putWithProgress(url: string, headers: Record<string, string>, file: File, onProgress: (p: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(String(xhr.status))));
    xhr.onerror = () => reject(new Error("network"));
    xhr.send(file);
  });
}

export function MediaManager({ locale, houseSlug, auctionSlug, canUpload, canEdit }: { locale: Locale; houseSlug: string; auctionSlug: string; canUpload: boolean; canEdit: boolean }) {
  const t = getDictionary(locale);
  const m = t.media;
  const house = apiPath.house(houseSlug);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [library, setLibrary] = useState<MediaAssetDto[]>([]);
  const [onlyUnattached, setOnlyUnattached] = useState(true);
  const [lots, setLots] = useState<{ id: string; lotNumber: string }[]>([]);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const running = useRef(0);

  const fetchLibrary = useCallback(() => api.get<PageDto<MediaAssetDto>>(`${house}/media?pageSize=60${onlyUnattached ? "&unattached=true" : ""}`).then((r) => r.items), [house, onlyUnattached]);
  const loadLibrary = useCallback(() => fetchLibrary().then(setLibrary), [fetchLibrary]);

  useEffect(() => {
    let active = true;
    fetchLibrary()
      .then((items) => active && setLibrary(items))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [fetchLibrary]);

  useEffect(() => {
    api
      .get<PageDto<ManageLotDto>>(`${apiPath.auction(houseSlug, auctionSlug)}/lots?pageSize=200`)
      .then((r) => setLots(r.items.map((l) => ({ id: l.id, lotNumber: l.lotNumber }))))
      .catch(() => undefined);
  }, [houseSlug, auctionSlug]);

  const update = (key: string, patch: Partial<QueueItem>) => setQueue((q) => q.map((it) => (it.key === key ? { ...it, ...patch } : it)));

  const processItem = useCallback(
    async (item: QueueItem) => {
      update(item.key, { status: "uploading", progress: 0, note: undefined });
      try {
        const contentType = item.kind === "zip" ? "application/zip" : item.file.type;
        const slot = await api.post<UploadSlotDto>(`${house}/media/uploads`, { filename: item.file.name, contentType, byteSize: item.file.size, kind: item.kind });
        await putWithProgress(slot.upload.url, slot.upload.headers, item.file, (p) => update(item.key, { progress: p }));
        update(item.key, { status: "processing", progress: 100 });
        if (item.kind === "zip") {
          const res = await api.post<{ created: MediaAssetDto[]; skipped: { name: string; reason: string }[] }>(`${house}/media/${slot.asset.id}/extract`, {});
          update(item.key, { status: "ready", note: `${res.created.length} ✓${res.skipped.length ? ` · ${res.skipped.length} ✕` : ""}` });
        } else {
          const asset = await api.post<MediaAssetDto>(`${house}/media/${slot.asset.id}/complete`, {});
          update(item.key, asset.status === "READY" ? { status: "ready" } : { status: "rejected", note: m.reasons[asset.rejectReason ?? ""] ?? asset.rejectReason ?? undefined });
        }
      } catch (e) {
        update(item.key, { status: "failed", note: errorMessage(e, t.codes) });
      }
    },
    [house, m.reasons, t.codes],
  );

  // Simple worker pool over the queue.
  useEffect(() => {
    const next = queue.filter((q) => q.status === "queued");
    while (running.current < CONCURRENCY && next.length) {
      const item = next.shift()!;
      running.current++;
      update(item.key, { status: "uploading" });
      void processItem(item).finally(() => {
        running.current--;
        void loadLibrary().catch(() => undefined);
      });
    }
  }, [queue, processItem, loadLibrary]);

  const addFiles = (files: FileList | File[]) => {
    const items: QueueItem[] = [...files].map((file) => {
      const zip = isZip(file);
      const tooBig = file.size > (zip ? MEDIA_LIMITS.maxZipBytes : MEDIA_LIMITS.maxImageBytes);
      const badType = !zip && !(MEDIA_LIMITS.acceptedImageTypes as readonly string[]).includes(file.type);
      return {
        key: `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`,
        file,
        kind: zip ? "zip" : "image",
        status: tooBig || badType ? "rejected" : "queued",
        progress: 0,
        note: tooBig ? m.reasons.FILE_TOO_LARGE : badType ? m.reasons.UNSUPPORTED_TYPE : undefined,
      };
    });
    setQueue((q) => [...items, ...q]);
  };

  const autoMatch = async () => {
    try {
      const res = await api.post<MatchResultDto>(`${apiPath.auction(houseSlug, auctionSlug)}/media/auto-match`, {});
      setMessage({ tone: "success", text: m.matched(res.matched.length, res.unmatched.length) });
      await loadLibrary();
    } catch (e) {
      setMessage({ tone: "error", text: errorMessage(e, t.codes) });
    }
  };

  const assign = async (assetId: string, lotId: string) => {
    try {
      await api.post(`${apiPath.auction(houseSlug, auctionSlug)}/lots/${lotId}/images`, { assetId });
      await loadLibrary();
    } catch (e) {
      setMessage({ tone: "error", text: errorMessage(e, t.codes) });
    }
  };

  const remove = async (assetId: string) => {
    try {
      await api.del(`${house}/media/${assetId}`);
      await loadLibrary();
    } catch (e) {
      setMessage({ tone: "error", text: errorMessage(e, t.codes) });
    }
  };

  const STATUS_LABEL: Record<QueueStatus, string> = { queued: m.uploading, uploading: m.uploading, processing: m.processing, ready: m.ready, rejected: m.rejected, failed: m.failed };
  const STATUS_TONE = { queued: "neutral", uploading: "brand", processing: "brand", ready: "positive", rejected: "negative", failed: "negative" } as const;

  return (
    <div className="f-stack" data-testid="media-manager">
      <p className="f-muted">{m.lead}</p>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      {canUpload ? (
        <div
          className="f-dropzone"
          data-active={drag}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            addFiles(e.dataTransfer.files);
          }}
        >
          <Icon name="upload" size={26} />
          <div>
            {m.drop}{" "}
            <button type="button" className="f-textbtn" onClick={() => input.current?.click()}>
              {m.choose}
            </button>
          </div>
          <div className="f-meta">{m.accepted}</div>
          <input
            ref={input}
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp,.zip,application/zip"
            className="f-visually-hidden"
            aria-label={m.choose}
            data-testid="media-input"
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
      ) : null}

      {queue.length ? (
        <ul className="f-list" aria-live="polite" data-testid="upload-queue">
          {queue.map((item) => (
            <li key={item.key}>
              <div style={{ minInlineSize: 0, flex: 1 }}>
                <div className="f-media-card__name">{item.file.name}</div>
                {item.status === "uploading" || item.status === "processing" ? (
                  <div className="f-progress" role="progressbar" aria-valuenow={item.progress} aria-valuemin={0} aria-valuemax={100} aria-label={item.file.name}>
                    <span style={{ inlineSize: `${item.progress}%` }} />
                  </div>
                ) : null}
                {item.note ? <div className="f-meta">{item.note}</div> : null}
              </div>
              <div className="f-inline">
                <Badge tone={STATUS_TONE[item.status]}>{STATUS_LABEL[item.status]}</Badge>
                {item.status === "failed" ? (
                  <Button size="sm" variant="outline" onClick={() => update(item.key, { status: "queued", note: undefined })}>
                    {m.retry}
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {canEdit ? (
        <div className="f-form-actions">
          <Button onClick={() => void autoMatch()} data-testid="auto-match">
            {m.autoMatch}
          </Button>
        </div>
      ) : null}

      <Panel
        title={m.library}
        id="library-title"
        action={
          <div className="f-segmented" role="group" aria-label={m.library}>
            <button type="button" aria-pressed={onlyUnattached} onClick={() => setOnlyUnattached(true)}>
              {m.unattached}
            </button>
            <button type="button" aria-pressed={!onlyUnattached} onClick={() => setOnlyUnattached(false)}>
              {m.all}
            </button>
          </div>
        }
      >
        {library.length === 0 ? (
          <Notice>{m.empty}</Notice>
        ) : (
          <ul className="f-media-grid" data-testid="media-library">
            {library.map((a) => (
              <li key={a.id} className="f-media-card">
                <Art image={a.thumbnailUrl && a.width && a.height ? { url: a.thumbnailUrl, width: a.width, height: a.height, alt: "" } : null} emptyLabel={a.status === "REJECTED" ? m.rejected : m.processing} alt="" />
                <div className="f-media-card__body">
                  <div className="f-media-card__name" title={a.originalFilename}>
                    {a.originalFilename}
                  </div>
                  {a.status === "REJECTED" ? <Badge tone="negative">{m.reasons[a.rejectReason ?? ""] ?? m.rejected}</Badge> : null}
                  {a.usedBy.length ? <span className="f-meta">{m.usedBy(a.usedBy.map((u) => u.lotNumber).join(", "))}</span> : a.suggestedLotNumber ? <span className="f-meta">{m.suggested(a.suggestedLotNumber)}</span> : null}
                  {canEdit && a.status === "READY" && lots.length ? (
                    <select
                      className="f-select-input"
                      aria-label={`${m.assignTo} — ${a.originalFilename}`}
                      value=""
                      onChange={(e) => e.target.value && void assign(a.id, e.target.value)}
                    >
                      <option value="">{m.assignTo}</option>
                      {lots.map((l) => (
                        <option key={l.id} value={l.id}>
                          {t.common.lot(l.lotNumber)}
                        </option>
                      ))}
                    </select>
                  ) : null}
                  {canUpload && a.usedBy.length === 0 ? (
                    <button type="button" className="f-textbtn" onClick={() => void remove(a.id)}>
                      {m.remove}
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
