export type VoyaStayPrivacyNotice = Readonly<{ url: string; version: string }>;

export function readVoyaStayPrivacyNotice(value: unknown): VoyaStayPrivacyNotice | null {
  const row: unknown = Array.isArray(value) ? value[0] : value;
  if (!row || typeof row !== "object") return null;
  const config = row as Record<string, unknown>;
  if (config.requests_enabled !== true || typeof config.privacy_notice_url !== "string"
    || typeof config.privacy_notice_version !== "string"
    || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u.test(config.privacy_notice_version)) return null;
  try {
    const url = new URL(config.privacy_notice_url);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return { url: url.toString(), version: config.privacy_notice_version };
  } catch {
    return null;
  }
}

export function readVoyaStayRequestSecret(): string | null {
  const secret = process.env.VOYA_STAY_REQUEST_HMAC_SECRET?.trim();
  return secret && Buffer.byteLength(secret, "utf8") >= 32 ? secret : null;
}

export function isVoyaStayEdgeLimitConfigured(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.VOYA_STAY_EDGE_RATE_LIMIT_ENABLED === "1";
}
