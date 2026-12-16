function firstHeaderValue(value: string | null): string {
  return (value ?? "").split(",")[0]?.trim() ?? "";
}

function normalizeOrigin(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const isDefaultPort =
      (parsed.protocol === "https:" && parsed.port === "443") ||
      (parsed.protocol === "http:" && parsed.port === "80");
    const port = isDefaultPort || !parsed.port ? "" : `:${parsed.port}`;
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${port}`;
  } catch {
    return null;
  }
}

function parseForwardedHeader(header: string | null): { proto?: string; host?: string } {
  if (!header) return {};
  const firstSegment = header.split(",")[0] ?? "";
  const protoMatch = firstSegment.match(/(?:^|;)\s*proto=([^;,\s]+)/i);
  const hostMatch = firstSegment.match(/(?:^|;)\s*host=([^;,\s]+)/i);
  const clean = (v?: string) => v?.replace(/^"|"$/g, "").trim();
  return {
    proto: clean(protoMatch?.[1])?.toLowerCase(),
    host: clean(hostMatch?.[1]),
  };
}

function buildAllowedOrigins(request: Request): Set<string> {
  const allowed = new Set<string>();

  const directOrigin = normalizeOrigin(request.url);
  if (directOrigin) allowed.add(directOrigin);

  for (const envUrl of [process.env.APP_URL, process.env.NEXT_PUBLIC_APP_URL]) {
    if (envUrl) {
      const normalized = normalizeOrigin(envUrl.trim());
      if (normalized) allowed.add(normalized);
    }
  }

  const forwarded = parseForwardedHeader(request.headers.get("forwarded"));
  const rawProto =
    firstHeaderValue(request.headers.get("x-forwarded-proto")).toLowerCase() ||
    forwarded.proto ||
    "";
  const forwardedPort = firstHeaderValue(request.headers.get("x-forwarded-port"));
  const candidateHosts = [
    firstHeaderValue(request.headers.get("x-forwarded-host")),
    forwarded.host ?? "",
    firstHeaderValue(request.headers.get("host")),
  ].filter(Boolean);

  let reqProtocol = "http";
  try {
    reqProtocol = new URL(request.url).protocol.replace(":", "").toLowerCase();
  } catch {
    // keep default
  }

  const proto =
    rawProto === "https" || rawProto === "http"
      ? rawProto
      : forwardedPort === "443"
        ? "https"
        : reqProtocol;

  for (const host of candidateHosts) {
    const normalized = normalizeOrigin(`${proto}://${host}`);
    if (normalized) allowed.add(normalized);
    if (!rawProto && !forwardedPort && proto === "http") {
      const httpsAlt = normalizeOrigin(`https://${host}`);
      if (httpsAlt) allowed.add(httpsAlt);
    }
  }

  return allowed;
}

export function isSameOriginMutation(request: Request): boolean {
  if (request.headers.get("sec-fetch-site") === "cross-site") return false;

  const originHeader = request.headers.get("origin");
  if (originHeader) {
    if (originHeader === "null") return false;
    const normalizedOrigin = normalizeOrigin(originHeader);
    if (!normalizedOrigin) return false;
    return buildAllowedOrigins(request).has(normalizedOrigin);
  }

  const refererHeader = request.headers.get("referer");
  if (refererHeader) {
    const normalizedReferer = normalizeOrigin(refererHeader);
    if (!normalizedReferer) return false;
    return buildAllowedOrigins(request).has(normalizedReferer);
  }

  return true;
}