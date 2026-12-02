import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createServerSupabaseClient: vi.fn(),
  readOrganizationTimezone: vi.fn(),
  requireWorkspaceMembership: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@/features/auth/require-workspace-membership", () => ({
  requireWorkspaceMembership: mocks.requireWorkspaceMembership,
}));
vi.mock("@/features/workspace/workspace-shell", () => ({
  WorkspaceShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/supabase/server-auth", () => ({
  createServerSupabaseClient: mocks.createServerSupabaseClient,
}));
vi.mock("@/lib/organizations/organization-timezone", () => ({
  readOrganizationTimezone: mocks.readOrganizationTimezone,
}));
vi.mock("./actions", () => ({ setAuditDemoAction: vi.fn() }));

import AuditActivityWorkspacePage from "./page";

describe("activity dates", () => {
  it("filters and displays the same organization calendar date around midnight", async () => {
    const createdAt = "2026-12-01T22:15:00Z";
    mocks.requireWorkspaceMembership.mockResolvedValue({
      organizationId: "organization-a",
      organizationName: "فويا",
      role: "operations",
    });
    mocks.createServerSupabaseClient.mockResolvedValue({ rpc: mocks.rpc });
    mocks.readOrganizationTimezone.mockResolvedValue("Africa/Cairo");
    mocks.rpc.mockImplementation(async (name: string) => ({
      error: null,
      data: name === "list_audit_activity_workspace_v1"
        ? [{
          id: "event-a",
          action: "property.created",
          resource_type: "property",
          actor_display_name: "فريق التشغيل",
          outcome: "success",
          created_at: createdAt,
        }]
        : [],
    }));

    const { container } = render(await AuditActivityWorkspacePage({
      searchParams: Promise.resolve({ from: "2026-12-02", to: "2026-12-02", timeZone: "UTC" }),
    }));

    expect(mocks.rpc).toHaveBeenCalledWith("list_audit_activity_workspace_v1", expect.objectContaining({
      p_organization_id: "organization-a",
      p_from: "2026-12-02 00:00:00 Africa/Cairo",
      p_to: "2026-12-02 23:59:59.999999 Africa/Cairo",
    }));
    expect(screen.getByText(/التواريخ بتوقيت المؤسسة/u)).toBeVisible();
    const cairoWallTime = new Intl.DateTimeFormat("ar-EG", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    }).format(new Date("2026-12-02T00:15:00Z"));
    expect(container.querySelector("time")).toHaveTextContent(cairoWallTime);
    expect(container.querySelector("time")).toHaveAttribute("datetime", createdAt);
  });
});
