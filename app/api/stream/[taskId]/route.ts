import { BACKEND_URL } from "@/lib/backend";
import { proxyEventStream } from "@/lib/backend-proxy";

export async function GET(
  request: Request,
  context: { params: Promise<{ taskId: string }> }
) {
  const { taskId } = await context.params;

  return proxyEventStream(BACKEND_URL, `/stream/${encodeURIComponent(taskId)}`, request);
}
