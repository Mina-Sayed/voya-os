import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MfaPage } from "./mfa-page";

const navigation = vi.hoisted(() => ({ replace: vi.fn() }));
const actions = vi.hoisted(() => ({ verify: vi.fn(), begin: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: navigation.replace }) }));
vi.mock("@/app/security/mfa/actions", () => ({
  beginMfaEnrollmentAction: actions.begin,
  verifyMfaAction: actions.verify,
}));

afterEach(() => {
  navigation.replace.mockReset();
  actions.verify.mockReset();
  actions.begin.mockReset();
});

describe("MfaPage", () => {
  it("uses client-side navigation after a successful challenge", async () => {
    actions.verify.mockResolvedValue({ status: "success", message: "تم التحقق." });
    render(<MfaPage reason="challenge" verifiedFactorId="factor-123456" />);

    fireEvent.change(screen.getByLabelText("رمز تطبيق المصادقة"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "تحقق وادخل مساحة العمل" }));

    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith("/workspace"));
  });

  it("continues password recovery only after verification succeeds", async () => {
    actions.verify
      .mockResolvedValueOnce({ status: "retry", message: "رمز التحقق غير صحيح أو انتهت صلاحيته." })
      .mockResolvedValueOnce({ status: "success", message: "تم التحقق." });
    render(<MfaPage reason="challenge" verifiedFactorId="factor-123456" continueToRecovery />);
    const submit = screen.getByRole("button", { name: "تحقق وتابع استعادة كلمة المرور" });

    fireEvent.change(screen.getByLabelText("رمز تطبيق المصادقة"), { target: { value: "123456" } });
    fireEvent.click(submit);
    await screen.findByText("رمز التحقق غير صحيح أو انتهت صلاحيته.");
    expect(navigation.replace).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("رمز تطبيق المصادقة"), { target: { value: "654321" } });
    fireEvent.click(submit);
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith("/auth/recovery"));
  });
});

describe("MfaPage backup factor", () => {
  it("shows the enrollment flow with a backup heading", () => {
    render(<MfaPage reason="backup" verifiedFactorId="factor-123456" />);
    expect(screen.getByRole("heading", { name: "إضافة تطبيق تحقق احتياطي" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ابدأ إعداد تطبيق المصادقة" })).toBeInTheDocument();
  });
});
