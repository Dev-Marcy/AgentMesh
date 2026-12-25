/**
 * Best-effort redaction for free text that leaves the runtime boundary:
 * exported task reports and the event inspector. Model output and provider
 * payloads are untrusted, so secret-shaped values are removed before display
 * or export rather than trusted to be harmless.
 */

export const REDACTED = "[redacted]";

type RedactionRule = { pattern: RegExp; replacement: string };

const RULES: RedactionRule[] = [
  // Stellar secret seeds (S...).
  { pattern: /\bS[A-Z2-7]{55}\b/g, replacement: "[redacted-secret-seed]" },
  // Provider-style API keys and tokens.
  { pattern: /\b(?:sk|pk|rk|api|tok)[-_][A-Za-z0-9_-]{8,}\b/gi, replacement: REDACTED },
  // Authorization headers.
  { pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, replacement: `Bearer ${REDACTED}` },
  // Credentials embedded in URLs.
  { pattern: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, replacement: `$1${REDACTED}@` },
  // Labelled secrets such as api_key=..., secret: ..., password=...
  {
    pattern:
      /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|secret|seed|private[_-]?key|password|passphrase)\b(\s*[:=]\s*)(["']?)[^\s"',;]{3,}\3/gi,
    replacement: `$1$2$3${REDACTED}$3`,
  },
  // Long hex digests, signatures and base64 blobs.
  { pattern: /\b[A-Fa-f0-9]{64,}\b/g, replacement: REDACTED },
  { pattern: /\b[A-Za-z0-9+/]{64,}={0,2}\b/g, replacement: REDACTED },
];

/** Removes control characters that could corrupt terminal or log output. */
function stripControlCharacters(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ");
}

/**
 * Returns plain text with secret-shaped values replaced and the length bounded.
 * The result is always a string and is safe to render as a React text node.
 */
export function redactText(value: string, maxLength = 600): string {
  if (!value) return "";
  let output = stripControlCharacters(value);
  for (const rule of RULES) {
    output = output.replace(rule.pattern, rule.replacement);
  }
  output = output.trim();
  if (output.length > maxLength) {
    output = `${output.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
  }
  return output;
}

/** Redacts a JSON-compatible value and returns a bounded JSON string. */
export function redactJson(value: unknown, maxLength = 1200): string {
  if (value === undefined) return "";
  let serialized: string;
  try {
    serialized = JSON.stringify(value, null, 2) ?? "";
  } catch {
    serialized = String(value);
  }
  return redactText(serialized, maxLength);
}
