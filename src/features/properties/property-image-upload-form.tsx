"use client";

import { ImagePlus, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ChangeEvent, type FormEvent, useRef, useState } from "react";
import { maxPropertyPhotoUploadBytes, optimizePropertyPhoto } from "./optimize-property-photo";

export type PropertyImageUploadState = Readonly<{
  status: "idle" | "success" | "invalid" | "denied" | "retry";
  message: string;
  resetIdempotencyKey?: boolean;
}>;

export type PropertyImageUploadAction = (
  previousState: PropertyImageUploadState,
  formData: FormData,
) => Promise<PropertyImageUploadState>;

type SelectedImage = Readonly<{
  file: File;
  uploadFile?: File;
  key: string;
  status: "ready" | "saved" | "retry" | "invalid";
  message?: string;
}>;

const initialState: PropertyImageUploadState = { status: "idle", message: "" };
const acceptedTypes = ["image/jpeg", "image/png", "image/webp"];
const maxJpegSourceBytes = 10 * 1024 * 1024;
const maxPropertyImages = 20;

export function PropertyImageUploadForm({ propertyId, imageCount, uploadImage }: Readonly<{
  propertyId: string;
  imageCount: number;
  uploadImage: PropertyImageUploadAction;
}>) {
  const router = useRouter();
  const [images, setImages] = useState<SelectedImage[]>([]);
  const [isPending, setIsPending] = useState(false);
  const [selectionError, setSelectionError] = useState("");
  const uploading = useRef(false);
  const inputId = `property-image-${propertyId}`;
  const pendingImages = images.filter(({ status }) => status === "ready" || status === "retry");
  const savedCount = images.filter(({ status }) => status === "saved").length;
  const availableSlots = Math.max(0, maxPropertyImages - imageCount);

  function selectImages(event: ChangeEvent<HTMLInputElement>) {
    if (uploading.current) return;
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (files.length === 0) return;

    const selected = files.map((file): SelectedImage => {
      const key = crypto.randomUUID();
      const sizeLimit = file.type === "image/jpeg" ? maxJpegSourceBytes : maxPropertyPhotoUploadBytes;
      if (!acceptedTypes.includes(file.type) || file.size === 0 || file.size > sizeLimit) {
        return { file, key, status: "invalid", message: "الحد الأقصى لصورة JPEG هو 10 ميجابايت، ولصورة PNG أو WebP هو 4 ميجابايت." };
      }
      return { file, key, status: "ready" };
    });
    if (selected.filter(({ status }) => status === "ready").length > availableSlots) {
      setImages([]);
      setSelectionError(`يمكنك إضافة ${availableSlots} صور لهذا العقار قبل بلوغ الحد الأقصى (${maxPropertyImages}).`);
      return;
    }

    setSelectionError("");
    setImages(selected);
  }

  async function saveImages(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (uploading.current || pendingImages.length === 0) return;
    uploading.current = true;
    setIsPending(true);
    setSelectionError("");
    let refreshInventory = false;

    try {
      for (const image of pendingImages) {
        // Reuse the exact bytes on retry to preserve the server's idempotency check.
        const uploadFile = image.uploadFile ?? await optimizePropertyPhoto(image.file);
        if (uploadFile.size > maxPropertyPhotoUploadBytes) {
          setImages((current) => current.map((item) => item.key === image.key ? {
            ...item, status: "invalid", message: "تعذر تصغير الصورة إلى 4 ميجابايت. اختر نسخة أصغر.",
          } : item));
          continue;
        }
        const data = new FormData();
        data.set("property_id", propertyId);
        data.set("idempotency_key", image.key);
        data.set("file", uploadFile);
        let result: PropertyImageUploadState;
        try {
          result = await uploadImage(initialState, data);
        } catch {
          // A dropped response may follow a successful write.
          refreshInventory = true;
          result = { status: "retry", message: "تعذر إرسال الصورة. حاول مرة أخرى." };
        }

        refreshInventory ||= result.status === "success";
        const status = result.status === "success" ? "saved" : result.status === "invalid" && !result.resetIdempotencyKey ? "invalid" : "retry";
        const key = result.resetIdempotencyKey ? crypto.randomUUID() : image.key;
        setImages((current) => current.map((item) => item.key === image.key ? { ...item, uploadFile: status === "retry" ? uploadFile : undefined, key, status, message: result.message } : item));
      }
    } finally {
      uploading.current = false;
      setIsPending(false);
      if (refreshInventory) router.refresh();
    }
  }

  return (
    <form className="mt-4 border-t border-line pt-4" onSubmit={saveImages}>
      <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-dashed border-[#bfd1cb] bg-[#f8fbf9] px-3 py-3 text-xs font-bold text-harbor" htmlFor={inputId}>
        <span className="inline-flex items-center gap-2"><ImagePlus aria-hidden="true" className="size-4 text-tide" />اختيار صور خاصة</span>
        <span className="text-[10px] font-medium text-muted">JPEG · 10MB / PNG وWebP · 4MB</span>
      </label>
      <input accept={acceptedTypes.join(",")} className="sr-only" disabled={isPending || availableSlots === 0} id={inputId} multiple onChange={selectImages} type="file" />
      {availableSlots === 0 && images.length === 0 ? <p className="mt-2 text-xs text-muted">العقار وصل للحد الأقصى وهو {maxPropertyImages} صورة.</p> : null}
      {selectionError ? <p className="mt-2 text-xs text-coral" role="alert">{selectionError}</p> : null}
      {images.length > 0 ? <ul aria-label="الصور المختارة" className="mt-3 space-y-2 text-xs">
        {images.map((image) => <li className="break-all text-muted" key={image.key}>
          <bdi className="font-semibold text-harbor">{image.file.name}</bdi>
          {image.message ? <span className={image.status === "saved" ? "text-tide" : "text-coral"}> · {image.message}</span> : null}
        </li>)}
      </ul> : null}
      <button className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-lg bg-harbor px-3 text-xs font-bold text-white disabled:opacity-60" disabled={isPending || pendingImages.length === 0} type="submit">
        {isPending ? <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" /> : <ImagePlus aria-hidden="true" className="size-3.5" />}
        {isPending ? "جارٍ حفظ الصور…" : pendingImages.some(({ status }) => status === "retry") ? "إعادة محاولة الصور المتبقية" : "حفظ الصور"}
      </button>
      {savedCount > 0 ? <p className="mt-2 text-xs text-tide" role="status">تم حفظ {savedCount} من {images.length} صور.</p> : null}
    </form>
  );
}
