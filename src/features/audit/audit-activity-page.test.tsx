import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AuditActivityPage } from "./audit-activity-page";
import type { AuditDemoAction } from "./audit-demo-selection-form";

describe("AuditActivityPage", () => {
  const filters = { from: "", to: "", actorMembershipId: "", action: "", resourceType: "", demoView: "exclude" } as const;
  const members = [{ id: "member-a", displayName: "Tenant A user", role: "owner", status: "active" }] as const;
  const event = {
    id: "audit-a",
    action: "availability_block.created",
    resourceType: "availability_block",
    resourceId: "resource-a",
    actorType: "user",
    actorMembershipId: "member-a",
    actorDisplayName: "Tenant A user",
    outcome: "success" as const,
    reasonCode: "user_edit",
    beforeDelta: { status: "open" },
    afterDelta: { status: "blocked" },
    createdAt: "2026-07-22T00:00:00.000Z",
    isDemo: false,
    canClassifyDemo: true,
  };

  it("renders a redacted successful operational event", () => {
    render(<AuditActivityPage events={[event]} filters={filters} members={members} timeZone="Africa/Cairo" />);
    expect(screen.getByRole("heading", { name: "سجل النشاط" })).toBeInTheDocument();
    expect(screen.getByText("إضافة حظر توفر")).toBeInTheDocument();
    expect(screen.getByText("نجح")).toBeInTheDocument();
    expect(screen.queryByText("إظهار نشاط الديمو فقط")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "مسح من العرض" })).not.toBeInTheDocument();
  });

  it("renders filter controls and redacted change details", () => {
    render(<AuditActivityPage events={[event]} filters={{ ...filters, action: "availability_block.created", from: "2026-07-22" }} members={members} timeZone="Africa/Cairo" />);
    expect(screen.getByRole("heading", { name: "تصفية سجل النشاط" })).toBeInTheDocument();
    expect(screen.getByDisplayValue("availability_block.created")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "العضو المنفذ" })).toHaveValue("");
    expect(screen.getByText("تفاصيل الحدث")).toBeInTheDocument();
    expect(screen.getByText("availability_block · Tenant A user")).toBeInTheDocument();
  });

  it("explains the absence of visible activity", () => {
    render(<AuditActivityPage events={[]} filters={filters} members={members} timeZone="Africa/Cairo" />);
    expect(screen.getByText("لا توجد أحداث مرئية ضمن الفلاتر والصلاحيات")).toBeInTheDocument();
  });

  it("lets the owner remove one eligible event without selecting it first", async () => {
    const setDemo = vi.fn<AuditDemoAction>(async () => ({ success: true, message: "" }));
    render(<AuditActivityPage
      events={[event, { ...event, id: "protected", canClassifyDemo: false }]}
      filters={filters}
      members={members} timeZone="Africa/Cairo"
      setDemo={setDemo}
    />);

    const remove = screen.getByRole<HTMLButtonElement>("button", { name: "مسح من العرض" });
    fireEvent.submit(remove.form!);
    await waitFor(() => expect(setDemo).toHaveBeenCalledOnce());
    const [, form] = setDemo.mock.calls[0];
    expect(form.getAll("eventId")).toEqual(["audit-a"]);
    expect(form.get("operation")).toBe("mark");
  });

  it("selects eligible events in the owner's demo view for restoration", () => {
    render(<AuditActivityPage
      events={[{ ...event, isDemo: true }, { ...event, id: "protected", canClassifyDemo: false }]}
      filters={{ ...filters, demoView: "only" }}
      members={members} timeZone="Africa/Cairo"
      setDemo={async () => ({ success: true, message: "" })}
    />);

    expect(screen.getByRole("checkbox", { name: "إظهار نشاط الديمو فقط" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "اختيار كل الأحداث المتاحة في الصفحة" }));
    const selection = screen.getByRole<HTMLInputElement>("checkbox", { name: "اختيار الحدث" });
    expect(selection).toBeChecked();
    expect(new FormData(selection.form!).getAll("eventId")).toEqual(["audit-a"]);
    const restore = screen.getByRole<HTMLButtonElement>("button", { name: "إرجاع للعرض" });
    expect(new FormData(restore.form!).get("operation")).toBe("restore");
    expect(screen.getByRole("button", { name: "إعادة المختار لسجل النشاط" })).toBeInTheDocument();
  });
});
