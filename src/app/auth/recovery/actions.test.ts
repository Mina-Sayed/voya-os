import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  getUser: vi.fn(),
  getSession: vi.fn(),
  mfa: { getAuthenticatorAssuranceLevel: vi.fn() },
  updateUser: vi.fn(),
}));

vi.mock("@/lib/supabase/server-auth", () => ({
  createServerSupabaseClient: async () => ({ auth }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { updatePasswordAction } from "./actions";

beforeEach(() => {
  vi.resetAllMocks();
  auth.getUser.mockResolvedValue({ data: { user: { id: "test-user" } }, error: null });
  auth.getSession.mockResolvedValue({ data: { session: { access_token: "test-session" } }, error: null });
  auth.updateUser.mockResolvedValue({ error: null });
});

function update() {
  const form = new FormData();
  form.set("password", "replacement-test-password");
  form.set("password_confirmation", "replacement-test-password");
  return updatePasswordAction({ status: "idle", message: "" }, form);
}

describe("password recovery assurance", () => {
  it("requires MFA before changing a password when a factor is enrolled", async () => {
    auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal2" }, error: null });
    expect((await update()).status).toBe("retry");
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("leaves the password alone if assurance is unavailable", async () => {
    auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ error: new Error("auth unavailable") });
    expect((await update()).status).toBe("retry");
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it.each(["aal1", "aal2"])("allows a verified session at its available assurance level %s", async (level) => {
    auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: level, nextLevel: level }, error: null });
    expect((await update()).status).toBe("success");
    expect(auth.updateUser).toHaveBeenCalledOnce();
  });
});
