import { Injectable } from "@nestjs/common";

/** In-process wake-up for the outbox dispatcher after a command committed events (latency only). */
@Injectable()
export class OutboxSignal {
  private listener: (() => void) | null = null;

  onKick(listener: () => void): void {
    this.listener = listener;
  }

  kick(): void {
    this.listener?.();
  }
}
