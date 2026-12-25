import { z } from "zod";

export const ENVELOPE_MAX_BYTES = 1024 * 1024;

const JsonRpcIdSchema = z.union([z.string(), z.number(), z.null()]).optional();

export const DirectEnvelopeSchema = z.object({
  jsonrpc: z.literal("2.0").optional(),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
  id: JsonRpcIdSchema,
});

export const NestedInnerRequestSchema = z.object({
  jsonrpc: z.literal("2.0").optional(),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
  id: JsonRpcIdSchema,
});

export const NestedServiceSchema = z.object({
  service: z.string().min(1),
  request: NestedInnerRequestSchema,
});

export const NestedEnvelopeSchema = z.object({
  jsonrpc: z.literal("2.0").optional(),
  method: z.literal("SendMessage"),
  id: JsonRpcIdSchema,
  params: z.object({
    message: z.object({
      role: z.string().optional(),
      parts: z.array(z.object({ text: z.string() })).min(1),
      messageId: z.string().optional(),
    }),
  }),
});

export type DecodedRequest = {
  format: "direct" | "nested";
  skill: string;
  params: Record<string, unknown>;
  requestId: string | number | null;
  outerId: string | number | null;
  innerId: string | number | null;
};

export type EnvelopeDecodeResult =
  | { ok: true; value: DecodedRequest }
  | { ok: false; error: string; code: number };

function toId(value: unknown): string | number | null {
  if (value === undefined) return null;
  if (value === null || typeof value === "string" || typeof value === "number") {
    return value as string | number | null;
  }
  return null;
}

export function decodeDirectEnvelope(input: unknown): EnvelopeDecodeResult {
  const parsed = DirectEnvelopeSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: "invalid_direct_envelope", code: -32600 };
  }
  const data = parsed.data;
  return {
    ok: true,
    value: {
      format: "direct",
      skill: data.method,
      params: data.params ?? {},
      requestId: toId(data.id),
      outerId: toId(data.id),
      innerId: null,
    },
  };
}

export function decodeNestedEnvelope(input: unknown): EnvelopeDecodeResult {
  const parsed = NestedEnvelopeSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: "invalid_nested_envelope", code: -32600 };
  }
  const data = parsed.data;
  const outerId = toId(data.id);

  let innerText: string;
  try {
    innerText = data.params.message.parts[0].text;
  } catch {
    return { ok: false, error: "invalid_nested_envelope", code: -32600 };
  }

  let innerJson: unknown;
  try {
    innerJson = JSON.parse(innerText);
  } catch {
    return { ok: false, error: "invalid_inner_json", code: -32700 };
  }

  const innerParsed = NestedServiceSchema.safeParse(innerJson);
  if (!innerParsed.success) {
    return { ok: false, error: "invalid_inner_envelope", code: -32600 };
  }
  const inner = innerParsed.data;

  if (inner.service !== inner.request.method) {
    return { ok: false, error: "service_method_mismatch", code: -32600 };
  }

  const innerId = toId(inner.request.id);
  const requestId = outerId ?? innerId;

  return {
    ok: true,
    value: {
      format: "nested",
      skill: inner.service,
      params: inner.request.params ?? {},
      requestId,
      outerId,
      innerId,
    },
  };
}

export function decodeRequestEnvelope(input: unknown): EnvelopeDecodeResult {
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      return { ok: false, error: "invalid_json", code: -32700 };
    }
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "invalid_envelope", code: -32600 };
  }
  const obj = input as Record<string, unknown>;

  // Nested SendMessage envelope: never fall through to the direct decoder.
  if (obj.method === "SendMessage") {
    return decodeNestedEnvelope(obj);
  }

  // A SendMessage-shaped envelope without an explicit method is still nested.
  const maybeParts = (obj.params as Record<string, unknown> | undefined)?.message;
  const hasNestedShape =
    typeof (maybeParts as Record<string, unknown> | undefined)?.parts !== "undefined" &&
    Array.isArray((maybeParts as { parts?: unknown })?.parts) &&
    Boolean((maybeParts as { parts?: { text?: string }[] })?.parts?.[0]?.text);
  if (hasNestedShape) {
    return decodeNestedEnvelope({ ...obj, method: "SendMessage" });
  }

  return decodeDirectEnvelope(obj);
}

// Aliases
export const decodeEnvelope = decodeRequestEnvelope;
export const parseRequestEnvelope = decodeRequestEnvelope;
export const decodeA2AEnvelope = decodeRequestEnvelope;
export const decodeSendMessageEnvelope = decodeNestedEnvelope;
export const decode = decodeRequestEnvelope;
export default decodeRequestEnvelope;