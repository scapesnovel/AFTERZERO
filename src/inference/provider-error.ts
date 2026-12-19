/** Only structured transport evidence can change providers. Never relay a response body. */
const QUOTA_CODES = new Set(["insufficient_quota", "quota_exceeded", "rate_limit_exceeded", "resource_exhausted"]);
const TRANSIENT = new Set([500, 502, 503, 504]);

type Fields = Record<string, unknown>;
function fields(value: unknown): Fields {
  return value && typeof value === "object" ? value as Fields : {};
}

function retryTime(headers: unknown): number | undefined {
  const raw = headers instanceof Headers ? headers.get("retry-after")
    : fields(headers)["retry-after"] ?? fields(headers)["Retry-After"];
  if (typeof raw !== "string") return;
  const value = raw.trim();
  const now = Date.now();
  const seconds = /^\d+$/.test(value);
  const until = seconds ? now + Number(value) * 1000 : Date.parse(value);
  if (!Number.isSafeInteger(until) || until <= now || until > 8.64e15) return;
  if (seconds || new Date(until).toUTCString() === value) return until;
}

export function classifyFailure(error: unknown) {
  const outer = fields(error);
  const response = fields(outer.response);
  const body = fields(outer.error);
  const raw = outer.status ?? response.status ?? fields(outer.cause).status;
  const status = typeof raw === "number" && Number.isInteger(raw) && raw >= 400 && raw <= 599 ? raw : undefined;
  const quota = status === 429 || ((status === 402 || raw === undefined) &&
    [outer.code, body.code, body.type, body.status].some(code => typeof code === "string" && QUOTA_CODES.has(code.toLowerCase())));
  const transient = status !== undefined && TRANSIENT.has(status);
  const retryAt = retryTime(outer.headers ?? response.headers);
  return {
    cooldown: quota || (transient && retryAt !== undefined),
    retryAt,
    transient,
    safe: new Error(status ? `Inference provider returned HTTP ${status}` : "Inference provider request failed"),
  };
}
