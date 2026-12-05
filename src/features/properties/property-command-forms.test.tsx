import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import * as photoOptimization from "./optimize-property-photo";
import { PropertyArchiveForm } from "./property-archive-form";
import { PropertyEditForm } from "./property-edit-form";
import { PropertyImageUploadForm } from "./property-image-upload-form";
import { PropertyOwnerAssignmentForm } from "./property-owner-assignment-form";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const property = {
  id: "property-a",
  code: "NILE-202",
  name: "شقة النيل",
  timezone: "Africa/Cairo",
  address: "12 شارع النيل",
  city: "القاهرة",
  unitLabel: "A-202",
  bedrooms: 2,
  maxGuests: 4,
  operationalNotes: "دخول ذاتي",
  status: "active" as const,
  version: 3,
  createdAt: "2026-07-22T00:00:00.000Z",
  updatedAt: "2026-07-22T00:00:00.000Z",
  archivedAt: null,
  currentPropertyOwnerName: null,
  imageCount: 0,
  imageIds: [],
};

describe("property command forms", () => {
  it("renders guarded edit, assignment, image, and archive controls", () => {
    const action = vi.fn().mockResolvedValue({ status: "success", message: "تم الحفظ." });
    render(
      <div>
        <PropertyEditForm property={property} updateProperty={action} />
        <PropertyOwnerAssignmentForm propertyId="property-a" owners={[{ id: "owner-a", displayName: "شركة النخيل" }]} assignOwner={action} />
        <PropertyImageUploadForm imageCount={0} propertyId="property-a" uploadImage={action} />
        <PropertyArchiveForm propertyId="property-a" version={3} archiveProperty={action} />
      </div>,
    );

    expect(screen.getByDisplayValue("NILE-202")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "شركة النخيل" })).toBeInTheDocument();
    expect(screen.getByLabelText(/اختيار صور خاصة/u)).toHaveAttribute("multiple");
    expect(screen.getByText("سبب الأرشفة")).toBeInTheDocument();
  });

  it("uploads selected images individually and retries only the failed image with the same key", async () => {
    refresh.mockClear();
    const upload = vi.fn()
      .mockResolvedValueOnce({ status: "success", message: "تم حفظ الصورة." })
      .mockRejectedValueOnce(new Error("Connection lost"))
      .mockResolvedValueOnce({ status: "success", message: "تم حفظ الصورة." });
    render(<PropertyImageUploadForm imageCount={0} propertyId="property-a" uploadImage={upload} />);
    const first = new File(["one"], "one.png", { type: "image/png" });
    const second = new File(["two"], "two.webp", { type: "image/webp" });
    fireEvent.change(screen.getByLabelText(/اختيار صور خاصة/u), { target: { files: [first, second] } });
    fireEvent.click(screen.getByRole("button", { name: "حفظ الصور" }));

    const retry = await screen.findByRole("button", { name: "إعادة محاولة الصور المتبقية" });
    expect(screen.getByRole("status")).toHaveTextContent("تم حفظ 1 من 2 صور.");
    expect(upload.mock.calls.map(([, data]) => data.getAll("file"))).toEqual([[first], [second]]);
    expect(upload.mock.calls[0][1].get("idempotency_key")).not.toBe(upload.mock.calls[1][1].get("idempotency_key"));
    expect(refresh).toHaveBeenCalledTimes(1);

    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("تم حفظ 2 من 2 صور."));
    expect(upload).toHaveBeenCalledTimes(3);
    expect(upload.mock.calls[2][1].get("file")).toBe(second);
    expect(upload.mock.calls[2][1].get("idempotency_key")).toBe(upload.mock.calls[1][1].get("idempotency_key"));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("reports oversized images before calling the server", () => {
    const upload = vi.fn();
    render(<PropertyImageUploadForm imageCount={0} propertyId="property-a" uploadImage={upload} />);
    const oversized = new File([new Uint8Array(4 * 1024 * 1024 + 1)], "large.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText(/اختيار صور خاصة/u), { target: { files: [oversized] } });
    expect(screen.getByText(/ولصورة PNG أو WebP هو 4 ميجابايت/u)).toBeVisible();
    expect(screen.getByRole("button", { name: "حفظ الصور" })).toBeDisabled();
    expect(upload).not.toHaveBeenCalled();
  });

  it("uploads a smaller JPEG and reuses the same file on retry", async () => {
    const source = new File([new Uint8Array(5 * 1024 * 1024)], "camera.jpg", { type: "image/jpeg" });
    const optimized = new File(["smaller"], source.name, { type: source.type });
    const optimize = vi.spyOn(photoOptimization, "optimizePropertyPhoto").mockResolvedValue(optimized);
    const upload = vi.fn()
      .mockResolvedValueOnce({ status: "retry", message: "حاول مرة أخرى." })
      .mockResolvedValueOnce({ status: "success", message: "تم حفظ الصورة." });

    try {
      render(<PropertyImageUploadForm imageCount={0} propertyId="property-a" uploadImage={upload} />);
      fireEvent.change(screen.getByLabelText(/اختيار صور خاصة/u), { target: { files: [source] } });
      fireEvent.click(screen.getByRole("button", { name: "حفظ الصور" }));
      fireEvent.click(await screen.findByRole("button", { name: "إعادة محاولة الصور المتبقية" }));
      await screen.findByText("تم حفظ الصورة.", { exact: false });

      expect(optimize).toHaveBeenCalledExactlyOnceWith(source);
      expect(upload.mock.calls.map(([, data]) => data.get("file"))).toEqual([optimized, optimized]);
      expect(upload.mock.calls[1][1].get("idempotency_key")).toBe(upload.mock.calls[0][1].get("idempotency_key"));
    } finally {
      optimize.mockRestore();
    }
  });

  it("keeps a JPEG that cannot fit in the upload limit out of the server action", async () => {
    const upload = vi.fn();
    const source = new File([new Uint8Array(5 * 1024 * 1024)], "camera.jpg", { type: "image/jpeg" });
    const optimize = vi.spyOn(photoOptimization, "optimizePropertyPhoto").mockResolvedValue(source);

    try {
      render(<PropertyImageUploadForm imageCount={0} propertyId="property-a" uploadImage={upload} />);
      fireEvent.change(screen.getByLabelText(/اختيار صور خاصة/u), { target: { files: [source] } });
      fireEvent.click(screen.getByRole("button", { name: "حفظ الصور" }));
      await screen.findByText(/تعذر تصغير الصورة إلى 4 ميجابايت/u);
      expect(upload).not.toHaveBeenCalled();
    } finally {
      optimize.mockRestore();
    }
  });

  it("wires a valid archive submission to the supplied server action", async () => {
    const archiveProperty = vi.fn().mockResolvedValue({ status: "success", message: "تمت أرشفة العقار." });
    render(<PropertyArchiveForm propertyId="property-a" version={3} archiveProperty={archiveProperty} />);
    fireEvent.change(screen.getByRole("textbox", { name: "سبب الأرشفة" }), { target: { value: "لم يعد ضمن المخزون" } });
    fireEvent.click(screen.getByRole("button", { name: "تأكيد الأرشفة" }));

    await screen.findByText("تمت أرشفة العقار.");
    expect(archiveProperty).toHaveBeenCalledOnce();
  });
});
