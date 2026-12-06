import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest, type NextResponse } from "next/server";
import { SupabaseConfigurationError } from "@/lib/supabase/public-config";

const mocks = vi.hoisted(() => ({
  createRouteClient: vi.fn(),
}));

vi.mock("@/lib/supabase/route-client", () => ({
  createRouteSupabaseClient: mocks.createRouteClient,
}));

import { GET } from "./route";

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("GET /auth/callback", () => {
  it("redirects an internal production callback to the configured application origin", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VOYA_APP_URL", "https://app.voya.example");

    const response = await GET(new NextRequest("http://internal:3000/auth/callback"));

    expect(response.headers.get("location")).toBe("https://app.voya.example/access-pending");
  });

  it.each(["", "&type=recovery"])("routes a regular PKCE sign-in to workspace (%s)", async (query) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VOYA_APP_URL", "https://app.voya.example");
    const limit = vi.fn().mockResolvedValue({ data: [{ id: "membership" }], error: null });
    const byStatus = vi.fn().mockReturnValue({ limit });
    const byUser = vi.fn().mockReturnValue({ eq: byStatus });
    mocks.createRouteClient.mockReturnValue({
      auth: {
        exchangeCodeForSession: vi.fn().mockResolvedValue({ data: { redirectType: null }, error: null }),
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user" } }, error: null }),
      },
      from: vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ eq: byUser }) }),
    });

    const response = await GET(new NextRequest(`http://internal:3000/auth/callback?code=callback-code${query}`));

    expect(byStatus).toHaveBeenCalledWith("status", "active");
    expect(limit).toHaveBeenCalledWith(1);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://app.voya.example/workspace");
  });

  it.each([
    ["aal1", "/auth/recovery"],
    ["aal2", "/security/mfa?reason=challenge&continue=recovery"],
  ])("routes a code-only PKCE recovery callback with next assurance level %s", async (nextLevel, destination) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VOYA_APP_URL", "https://app.voya.example");
    const getUser = vi.fn();
    const exchangeCodeForSession = vi.fn().mockResolvedValue({
      data: { redirectType: "recovery", session: { access_token: "recovery-session" } },
      error: null,
    });
    const getAuthenticatorAssuranceLevel = vi.fn().mockResolvedValue({ data: { currentLevel: "aal1", nextLevel }, error: null });
    mocks.createRouteClient.mockImplementation((_request: NextRequest, response: NextResponse) => {
      response.cookies.set("test-session", "synthetic");
      return { auth: { exchangeCodeForSession, getUser, mfa: { getAuthenticatorAssuranceLevel } } };
    });

    const response = await GET(new NextRequest("http://internal:3000/auth/callback?code=callback-code"));

    expect(exchangeCodeForSession).toHaveBeenCalledWith("callback-code");
    expect(getAuthenticatorAssuranceLevel).toHaveBeenCalledWith("recovery-session");
    expect(getUser).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(`https://app.voya.example${destination}`);
    expect(response.cookies.get("test-session")?.value).toBe("synthetic");
  });

  it.each([
    ["aal1", "/auth/recovery"],
    ["aal2", "/security/mfa?reason=challenge&continue=recovery"],
  ])("routes a recovery OTP callback with next assurance level %s", async (nextLevel, destination) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VOYA_APP_URL", "https://app.voya.example");
    const verifyOtp = vi.fn().mockResolvedValue({ data: { session: { access_token: "otp-session" } }, error: null });
    const getAuthenticatorAssuranceLevel = vi.fn().mockResolvedValue({ data: { currentLevel: "aal1", nextLevel }, error: null });
    mocks.createRouteClient.mockReturnValue({ auth: { verifyOtp, mfa: { getAuthenticatorAssuranceLevel } } });

    const response = await GET(new NextRequest("https://app.voya.example/auth/callback?token_hash=test-token&type=recovery"));

    expect(verifyOtp).toHaveBeenCalledWith({ token_hash: "test-token", type: "recovery" });
    expect(getAuthenticatorAssuranceLevel).toHaveBeenCalledWith("otp-session");
    expect(response.headers.get("location")).toBe(`https://app.voya.example${destination}`);
  });

  it("returns pending and logs safe metadata when recovery MFA assurance is unavailable", async () => {
    vi.stubEnv("VOYA_APP_URL", "https://app.voya.example");
    const exchangeCodeForSession = vi.fn().mockResolvedValue({
      data: { redirectType: "recovery", session: { access_token: "test-session" } }, error: null,
    });
    const getAuthenticatorAssuranceLevel = vi.fn().mockResolvedValue({ error: new Error("private provider detail") });
    mocks.createRouteClient.mockReturnValue({ auth: { exchangeCodeForSession, mfa: { getAuthenticatorAssuranceLevel } } });
    const write = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await GET(new NextRequest("https://app.voya.example/auth/callback?code=test-code"));

    expect(response.headers.get("location")).toBe("https://app.voya.example/access-pending");
    expect(write).toHaveBeenCalledWith(expect.stringContaining('"code":"callback_mfa_assurance_failed"'));
    expect(write.mock.calls.flat().join(" ")).not.toContain("private provider detail");
  });

  it("returns an authenticated invitation callback to the invitation route", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VOYA_APP_URL", "https://app.voya.example");
    mocks.createRouteClient.mockReturnValue({
      auth: {
        exchangeCodeForSession: vi.fn().mockResolvedValue({ error: null }),
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user" } }, error: null }),
      },
    });
    const invitationToken = "d".repeat(64);

    const response = await GET(new NextRequest(`http://internal:3000/auth/callback?code=callback-code&invite_token=${invitationToken}`));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`https://app.voya.example/invite?token=${invitationToken}`);
  });

  it("rejects the removed magic-link login path without verifying the token", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VOYA_APP_URL", "https://app.voya.example");
    const verifyOtp = vi.fn().mockResolvedValue({ error: null });
    mocks.createRouteClient.mockReturnValue({
      auth: { verifyOtp },
    });

    const response = await GET(new NextRequest("http://internal:3000/auth/callback?token_hash=token-hash&type=magiclink"));

    expect(verifyOtp).not.toHaveBeenCalled();
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://app.voya.example/access-pending");
  });

  it("falls back to the email token type and returns pending when OTP verification fails", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VOYA_APP_URL", "https://app.voya.example");
    const verifyOtp = vi.fn().mockResolvedValue({ error: new Error("token=secret") });
    mocks.createRouteClient.mockReturnValue({ auth: { verifyOtp } });
    const write = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await GET(new NextRequest("http://internal:3000/auth/callback?token_hash=token-hash&type=unknown"));

    expect(verifyOtp).toHaveBeenCalledWith({ token_hash: "token-hash", type: "email" });
    expect(response.headers.get("location")).toBe("https://app.voya.example/access-pending");
    expect(write).toHaveBeenCalledWith(expect.stringContaining('"operation":"auth.callback.verify"'));
    expect(write.mock.calls.flat().join(" ")).not.toContain("secret");
  });

  it("preserves the loopback request origin during local development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VOYA_APP_URL", "");

    const request = new NextRequest("http://127.0.0.1:3000/auth/callback");
    Object.defineProperty(request, "url", { value: "http://127.0.0.1:3000/auth/callback" });
    const response = await GET(request);

    expect(response.headers.get("location")).toBe("http://127.0.0.1:3000/access-pending");
  });

  it("logs safe metadata and uses a fixed pending path when production origin configuration fails", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VOYA_APP_URL", "https://operator:secret@app.voya.example");
    const write = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await GET(new NextRequest("http://internal:3000/auth/callback?code=code-secret"));

    expect(response.headers.get("location")).toBe("/access-pending");
    expect(write).toHaveBeenCalledWith(expect.stringContaining('"code":"callback_configuration_failed"'));
    expect(write.mock.calls.flat().join(" ")).not.toContain("secret");
  });

  it("logs a sanitized exchange dependency failure before returning access pending", async () => {
    mocks.createRouteClient.mockReturnValue({
      auth: {
        exchangeCodeForSession: vi.fn().mockResolvedValue({ error: new Error("code=secret customer@example.com") }),
      },
    });
    const write = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await GET(new NextRequest("https://app.example.com/auth/callback?code=secret"));

    expect(response.headers.get("location")).toBe("https://app.example.com/access-pending");
    expect(write).toHaveBeenCalledWith(expect.stringContaining('"operation":"auth.callback.exchange"'));
    expect(write.mock.calls.flat().join(" ")).not.toContain("secret");
    expect(write.mock.calls.flat().join(" ")).not.toContain("customer@example.com");
  });

  it("returns access pending when the exchanged session has no user", async () => {
    mocks.createRouteClient.mockReturnValue({
      auth: {
        exchangeCodeForSession: vi.fn().mockResolvedValue({ error: null }),
        getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null }),
      },
    });

    const response = await GET(new NextRequest("https://app.example.com/auth/callback?code=callback-code"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://app.example.com/access-pending");
  });

  it("routes a verified user with no membership to MFA enrollment", async () => {
    const limit = vi.fn().mockResolvedValue({ data: [], error: null });
    const byStatus = vi.fn().mockReturnValue({ limit });
    const byUser = vi.fn().mockReturnValue({ eq: byStatus });
    mocks.createRouteClient.mockReturnValue({
      auth: {
        exchangeCodeForSession: vi.fn().mockResolvedValue({ error: null }),
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user" } }, error: null }),
      },
      from: vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ eq: byUser }) }),
    });

    const response = await GET(new NextRequest("https://app.example.com/auth/callback?code=callback-code"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://app.example.com/security/mfa?reason=enrollment");
  });

  it("logs a sanitized Supabase configuration failure from route-client construction", async () => {
    const configurationError = new SupabaseConfigurationError("Supabase project URL is invalid.");
    mocks.createRouteClient.mockImplementation(() => {
      throw configurationError;
    });
    const write = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await GET(new NextRequest("https://app.example.com/auth/callback?code=callback-code"));

    expect(response.headers.get("location")).toBe("https://app.example.com/access-pending");
    expect(write).toHaveBeenCalledWith(expect.stringContaining('"operation":"auth.callback.client"'));
    expect(write.mock.calls.flat().join(" ")).not.toContain("callback-code");
  });

  it.each([
    ["user", "auth.callback.user", () => ({
      auth: {
        exchangeCodeForSession: vi.fn().mockResolvedValue({ error: null }),
        getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: new Error("token=secret") }),
      },
    })],
    ["memberships", "auth.callback.memberships", () => {
      const limit = vi.fn().mockResolvedValue({ data: null, error: new Error("customer@example.com") });
      const byStatus = vi.fn().mockReturnValue({ limit });
      const byUser = vi.fn().mockReturnValue({ eq: byStatus });
      return {
        auth: {
          exchangeCodeForSession: vi.fn().mockResolvedValue({ error: null }),
          getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user" } }, error: null }),
        },
        from: vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ eq: byUser }) }),
      };
    }],
  ])("logs a sanitized %s dependency failure", async (_stage, operation, createClient) => {
    mocks.createRouteClient.mockReturnValue(createClient());
    const write = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await GET(new NextRequest("https://app.example.com/auth/callback?code=secret"));

    expect(write).toHaveBeenCalledWith(expect.stringContaining(`"operation":"${operation}"`));
    expect(write.mock.calls.flat().join(" ")).not.toContain("secret");
    expect(write.mock.calls.flat().join(" ")).not.toContain("customer@example.com");
  });

  it("logs a sanitized thrown dependency failure", async () => {
    mocks.createRouteClient.mockImplementation(() => { throw new Error("code=secret"); });
    const write = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await GET(new NextRequest("https://app.example.com/auth/callback?code=secret"));

    expect(write).toHaveBeenCalledWith(expect.stringContaining('"operation":"auth.callback.dependency"'));
    expect(write.mock.calls.flat().join(" ")).not.toContain("secret");
  });
});
