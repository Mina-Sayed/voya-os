import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { LeadCreateForm } from "./lead-create-form";

test("requires a lead name before creating a CRM lead", () => {
  render(<LeadCreateForm createLead={vi.fn()} />);
  expect(screen.getByLabelText("اسم / عنوان الطلب")).toBeRequired();
  expect(screen.getByText(/وسيلة اتصال واحدة على الأقل/)).toBeInTheDocument();
});

test("preserves a failed submission and clears only after a successful retry", async () => {
  const createLead = vi.fn()
    .mockResolvedValueOnce({ status: "invalid", message: "أضف وسيلة اتصال." })
    .mockResolvedValueOnce({ status: "success", message: "تمت إضافة الطلب." });
  render(<LeadCreateForm createLead={createLead} />);

  const name = screen.getByLabelText("اسم / عنوان الطلب");
  const area = screen.getByLabelText("المنطقة المطلوبة");
  const submit = screen.getByRole("button", { name: "إضافة الطلب" });
  fireEvent.change(name, { target: { value: "طلب اختبار" } });
  fireEvent.change(area, { target: { value: "مدينة نصر" } });
  fireEvent.click(submit);
  expect(await screen.findByText("أضف وسيلة اتصال.")).toBeInTheDocument();
  expect(name).toHaveValue("طلب اختبار");
  expect(area).toHaveValue("مدينة نصر");

  fireEvent.change(screen.getByLabelText("البريد الإلكتروني"), { target: { value: "test@example.invalid" } });
  fireEvent.click(submit);
  expect(await screen.findByText("تمت إضافة الطلب.")).toBeInTheDocument();
  await waitFor(() => expect(name).toHaveValue(""));
  expect(area).toHaveValue("");
  expect(createLead.mock.calls[1]?.[1].get("requested_area")).toBe("مدينة نصر");
});
