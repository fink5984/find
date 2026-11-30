/**
 * Server-sent-event client over fetch (so it can send headers such as X-Display-Token, which the
 * native EventSource cannot). Reconnects with capped exponential backoff and reports its status.
 * Notification transport only: callers recover authoritative state from snapshots.
 */
export type StreamStatus = "connecting" | "live" | "reconnecting" | "offline";

export interface StreamMessage {
  type: string;
  data: unknown;
}

/** Parses one SSE block ("event:", "data:" lines). Exported for unit tests. */
export function parseSseBlock(block: string): StreamMessage | null {
  let type = "message";
  const data: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith(":")) continue;
    if (line.startsWith("event:")) type = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
  }
  if (!data.length) return null;
  try {
    return { type, data: JSON.parse(data.join("\n")) };
  } catch {
    return null;
  }
}

export function openEventStream(url: string, opts: { headers?: Record<string, string>; onMessage: (m: StreamMessage) => void; onStatus: (s: StreamStatus) => void; onReconnected?: () => void }): () => void {
  let stopped = false;
  let controller: AbortController | null = null;
  let attempt = 0;
  let everConnected = false;

  const run = async (): Promise<void> => {
    while (!stopped) {
      controller = new AbortController();
      opts.onStatus(everConnected ? "reconnecting" : "connecting");
      try {
        const res = await fetch(url, { headers: { accept: "text/event-stream", ...(opts.headers ?? {}) }, credentials: "same-origin", cache: "no-store", signal: controller.signal });
        if (!res.ok || !res.body) throw new Error(String(res.status));
        const reconnect = everConnected;
        everConnected = true;
        attempt = 0;
        opts.onStatus("live");
        if (reconnect) opts.onReconnected?.();
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx: number;
          while ((idx = buffer.search(/\r?\n\r?\n/)) >= 0) {
            const block = buffer.slice(0, idx);
            buffer = buffer.slice(idx).replace(/^\r?\n\r?\n/, "");
            const m = parseSseBlock(block);
            if (m) opts.onMessage(m);
          }
        }
      } catch {
        if (stopped) return;
      }
      if (stopped) return;
      opts.onStatus(attempt >= 4 ? "offline" : "reconnecting");
      const delay = Math.min(15_000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250);
      attempt += 1;
      await new Promise((r) => setTimeout(r, delay));
    }
  };
  void run();
  return () => {
    stopped = true;
    controller?.abort();
  };
}
