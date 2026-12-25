/**
 * SSE helpers for streaming coordination events to the browser.
 */

export function sseHeaders(): HeadersInit {
  return {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  };
}

export function sseData(data: unknown): string {
  const id =
    data !== null &&
    typeof data === "object" &&
    typeof (data as { id?: unknown }).id === "string"
      ? `id: ${(data as { id: string }).id}\n`
      : "";
  return `${id}data: ${JSON.stringify(data)}\n\n`;
}

export function sseComment(text: string): string {
  return `: ${text}\n\n`;
}
