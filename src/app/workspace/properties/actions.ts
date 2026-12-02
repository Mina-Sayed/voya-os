"use server";

import { createHash, randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { currencyMinorDigits, isSupportedCurrency } from "@/domain/money/currency";
import { isSupportedTimezone } from "@/domain/time/timezone-contract";
import { loadActionWorkspaceMembership, reportWorkspaceActionFailure } from "@/features/auth/workspace-context";
import type { PropertyCreateState } from "@/features/properties/property-create-form";
import type { PropertyMutationState } from "@/features/properties/property-command-state";
import type { PropertyImageUploadState } from "@/features/properties/property-image-upload-form";
import { readPublicStayImageIds, transformStayImageForPublication } from "@/lib/stay/public-media";
import { SupabaseConfigurationError } from "@/lib/supabase/public-config";
import { createServiceRoleSupabaseClient, createServerSupabaseClient } from "@/lib/supabase/server-auth";

const deterministicPropertyErrors = new Set(["22003", "22008", "22023", "22P02", "23503", "23514", "23P01"]);
const stayPublicMediaBucket = "voya-stay-public-media";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function formValue(formData: FormData, key: string): string | null {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : null;
}

function optionalFormValue(formData: FormData, key: string): string | null {
  const value = formValue(formData, key);
  return value || null;
}

function integerValue(formData: FormData, key: string): number | null | "invalid" {
  const value = optionalFormValue(formData, key);
  if (value === null) return null;
  if (!/^\d+$/u.test(value)) return "invalid";
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : "invalid";
}

function decimalValue(formData: FormData, key: string, maxFractionDigits = 2): number | null | "invalid" {
  const value = optionalFormValue(formData, key);
  if (value === null) return null;
  const pattern = maxFractionDigits > 0
    ? new RegExp(`^(?:\\d+)(?:\\.\\d{1,${maxFractionDigits}})?$`, "u")
    : /^\d+$/u;
  if (!pattern.test(value)) return "invalid";
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1_000_000_000 ? parsed : "invalid";
}

function booleanValue(formData: FormData, key: string): boolean | null | "invalid" {
  const value = optionalFormValue(formData, key);
  if (value === null) return null;
  if (value !== "true" && value !== "false") return "invalid";
  return value === "true";
}

function amenitiesValue(formData: FormData): readonly string[] | null | "invalid" {
  const value = optionalFormValue(formData, "amenities");
  if (value === null) return null;
  const amenities = [...new Set(value.split(",").map((item) => item.trim()).filter(Boolean))];
  return amenities.length <= 50 && amenities.every((item) => item.length <= 160) ? amenities : "invalid";
}

type ExtendedPropertyInput = Readonly<{
  bathrooms: number | null;
  areaSqm: number | null;
  floor: string | null;
  furnished: boolean | null;
  district: string | null;
  rentDaily: boolean;
  rentWeekly: boolean;
  rentMonthly: boolean;
  dailyPrice: number | null;
  weeklyPrice: number | null;
  monthlyPrice: number | null;
  currency: string | null;
  amenities: readonly string[] | null;
  minimumStayNights: number | null;
  marketingDescription: string | null;
}>;

type ExtendedPropertyInputOptions = Readonly<{
  allowLegacyCurrency?: boolean;
}>;

function extendedPropertyInput(
  formData: FormData,
  { allowLegacyCurrency = false }: ExtendedPropertyInputOptions = {},
): ExtendedPropertyInput | null {
  const bathrooms = integerValue(formData, "bathrooms");
  const areaSqm = decimalValue(formData, "area_sqm");
  const furnished = booleanValue(formData, "furnished");
  const minimumStayNights = integerValue(formData, "minimum_stay_nights");
  const amenities = amenitiesValue(formData);
  const currency = optionalFormValue(formData, "currency");
  const supportedPriceDigits = currency === null ? 0 : currencyMinorDigits(currency);
  const priceDigits = supportedPriceDigits ?? (allowLegacyCurrency ? 3 : 0);
  const dailyPrice = decimalValue(formData, "daily_price", priceDigits);
  const weeklyPrice = decimalValue(formData, "weekly_price", priceDigits);
  const monthlyPrice = decimalValue(formData, "monthly_price", priceDigits);
  const hasUnsupportedCurrency = currency !== null && !isSupportedCurrency(currency);

  if (
    [bathrooms, areaSqm, furnished, dailyPrice, weeklyPrice, monthlyPrice, minimumStayNights, amenities]
      .some((value) => value === "invalid")
    || (hasUnsupportedCurrency && !allowLegacyCurrency)
  ) return null;

  return {
    bathrooms: bathrooms as number | null,
    areaSqm: areaSqm as number | null,
    floor: optionalFormValue(formData, "floor"),
    furnished: furnished as boolean | null,
    district: optionalFormValue(formData, "district"),
    rentDaily: formData.get("rent_daily") === "true",
    rentWeekly: formData.get("rent_weekly") === "true",
    rentMonthly: formData.get("rent_monthly") === "true",
    dailyPrice: dailyPrice as number | null,
    weeklyPrice: weeklyPrice as number | null,
    monthlyPrice: monthlyPrice as number | null,
    currency,
    amenities: amenities as readonly string[] | null,
    minimumStayNights: minimumStayNights as number | null,
    marketingDescription: optionalFormValue(formData, "marketing_description"),
  };
}

function invalidWithFreshKey(message: string) {
  return { status: "invalid" as const, message, resetIdempotencyKey: true as const };
}

function commandError(error: { code?: string }, invalidMessage: string): PropertyMutationState {
  if (error.code === "42501") return { status: "denied", message: "لا تملك صلاحية تعديل هذا العقار." };
  if (error.code === "23505") return invalidWithFreshKey(invalidMessage);
  if (error.code === "40001") return { status: "invalid", message: invalidMessage };
  if (deterministicPropertyErrors.has(error.code ?? "")) return { status: "invalid", message: invalidMessage };
  return { status: "retry", message: "تعذر حفظ بيانات العقار الآن. حاول مرة أخرى." };
}

export async function createPropertyAction(
  _previousState: PropertyCreateState,
  formData: FormData,
): Promise<PropertyCreateState> {
  const code = formValue(formData, "code");
  const name = formValue(formData, "name");
  const timezone = formValue(formData, "timezone");
  const address = optionalFormValue(formData, "address");
  const city = optionalFormValue(formData, "city");
  const unitLabel = optionalFormValue(formData, "unit_label");
  const operationalNotes = optionalFormValue(formData, "operational_notes");
  const bedrooms = integerValue(formData, "bedrooms");
  const maxGuests = integerValue(formData, "max_guests");
  const extended = extendedPropertyInput(formData);
  const idempotencyKey = formValue(formData, "idempotency_key");
  if (!code || !name || !isSupportedTimezone(timezone) || !idempotencyKey || bedrooms === "invalid" || maxGuests === "invalid" || !extended) return { status: "invalid", message: "أكمل بيانات العقار بصيغة صحيحة للمتابعة." };
  const requestId = randomUUID();

  try {
    const membership = await loadActionWorkspaceMembership();
    if (!membership) return { status: "denied", message: "لا تملك مساحة عمل نشطة لإضافة عقار." };
    const client = await createServerSupabaseClient();

    const { error } = await client.rpc("create_property_v1", {
      p_organization_id: membership.organizationId,
      p_code: code,
      p_name: name,
      p_timezone: timezone,
      p_address: address,
      p_city: city,
      p_unit_label: unitLabel,
      p_bedrooms: bedrooms,
      p_max_guests: maxGuests,
      p_operational_notes: operationalNotes,
      p_bathrooms: extended.bathrooms,
      p_area_sqm: extended.areaSqm,
      p_floor: extended.floor,
      p_furnished: extended.furnished,
      p_district: extended.district,
      p_rent_daily: extended.rentDaily,
      p_rent_weekly: extended.rentWeekly,
      p_rent_monthly: extended.rentMonthly,
      p_daily_price: extended.dailyPrice,
      p_weekly_price: extended.weeklyPrice,
      p_monthly_price: extended.monthlyPrice,
      p_currency: extended.currency,
      p_amenities: extended.amenities,
      p_minimum_stay_nights: extended.minimumStayNights,
      p_marketing_description: extended.marketingDescription,
      p_idempotency_key: idempotencyKey,
      p_request_id: requestId,
    });
    if (error) {
      if (error.code === "42501") return { status: "denied", message: "لا تملك صلاحية إضافة عقار." };
      if (error.code === "23505") return invalidWithFreshKey("تحقق من بيانات العقار ثم أعد المحاولة.");
      if (deterministicPropertyErrors.has(error.code ?? "")) return { status: "invalid", message: "تحقق من بيانات العقار ثم أعد المحاولة." };
      reportWorkspaceActionFailure("workspace.property.create", error, requestId);
      return { status: "retry", message: "تعذر حفظ العقار الآن. حاول مرة أخرى." };
    }
    revalidatePath("/workspace/properties");
    return { status: "success", message: "تمت إضافة العقار." };
  } catch (error) {
    reportWorkspaceActionFailure("workspace.property.create", error, requestId);
    if (error instanceof SupabaseConfigurationError) return { status: "retry", message: "الخدمة غير مهيأة في هذه البيئة." };
    return { status: "retry", message: "تعذر حفظ العقار الآن. حاول مرة أخرى." };
  }
}

export async function updatePropertyAction(
  _previousState: PropertyMutationState,
  formData: FormData,
): Promise<PropertyMutationState> {
  const propertyId = formValue(formData, "property_id");
  const code = formValue(formData, "code");
  const name = formValue(formData, "name");
  const timezone = formValue(formData, "timezone");
  const status = formValue(formData, "status");
  const expectedVersionRaw = formValue(formData, "expected_version");
  const idempotencyKey = formValue(formData, "idempotency_key");
  const bedrooms = integerValue(formData, "bedrooms");
  const maxGuests = integerValue(formData, "max_guests");
  const extended = extendedPropertyInput(formData, { allowLegacyCurrency: true });
  const expectedVersion = expectedVersionRaw && /^\d+$/u.test(expectedVersionRaw) ? Number(expectedVersionRaw) : null;
  const hasValidTimezoneShape = timezone !== null && timezone.length >= 1 && timezone.length <= 80;

  if (!propertyId || !uuidPattern.test(propertyId) || !code || !name || !hasValidTimezoneShape || !idempotencyKey || !expectedVersion || !["active", "inactive"].includes(status ?? "") || bedrooms === "invalid" || maxGuests === "invalid" || !extended) {
    return { status: "invalid", message: "أكمل بيانات العقار قبل الحفظ." };
  }
  const requestId = randomUUID();
  try {
    const membership = await loadActionWorkspaceMembership();
    if (!membership) return { status: "denied", message: "لا تملك مساحة عمل نشطة لتعديل العقار." };
    const client = await createServerSupabaseClient();
    const { error } = await client.rpc("update_property_v1", {
      p_organization_id: membership.organizationId,
      p_property_id: propertyId,
      p_code: code,
      p_name: name,
      p_timezone: timezone,
      p_address: optionalFormValue(formData, "address"),
      p_city: optionalFormValue(formData, "city"),
      p_unit_label: optionalFormValue(formData, "unit_label"),
      p_bedrooms: bedrooms,
      p_max_guests: maxGuests,
      p_operational_notes: optionalFormValue(formData, "operational_notes"),
      p_status: status,
      p_bathrooms: extended.bathrooms,
      p_area_sqm: extended.areaSqm,
      p_floor: extended.floor,
      p_furnished: extended.furnished,
      p_district: extended.district,
      p_rent_daily: extended.rentDaily,
      p_rent_weekly: extended.rentWeekly,
      p_rent_monthly: extended.rentMonthly,
      p_daily_price: extended.dailyPrice,
      p_weekly_price: extended.weeklyPrice,
      p_monthly_price: extended.monthlyPrice,
      p_currency: extended.currency,
      p_amenities: extended.amenities,
      p_minimum_stay_nights: extended.minimumStayNights,
      p_marketing_description: extended.marketingDescription,
      p_expected_version: expectedVersion,
      p_idempotency_key: idempotencyKey,
      p_request_id: requestId,
    });
    if (error) {
      const result = commandError(error, "تغيرت بيانات العقار أو لم تعد العملية صالحة. أعد تحميل الصفحة وحاول مرة أخرى.");
      if (result.status === "retry") reportWorkspaceActionFailure("workspace.property.update", error, requestId);
      return result;
    }
    revalidatePath("/workspace/properties");
    return { status: "success", message: "تم تحديث بيانات العقار." };
  } catch (error) {
    reportWorkspaceActionFailure("workspace.property.update", error, requestId);
    if (error instanceof SupabaseConfigurationError) return { status: "retry", message: "الخدمة غير مهيأة في هذه البيئة." };
    return { status: "retry", message: "تعذر حفظ بيانات العقار الآن. حاول مرة أخرى." };
  }
}

export async function archivePropertyAction(
  _previousState: PropertyMutationState,
  formData: FormData,
): Promise<PropertyMutationState> {
  const propertyId = formValue(formData, "property_id");
  const reason = formValue(formData, "reason");
  const expectedVersionRaw = formValue(formData, "expected_version");
  const idempotencyKey = formValue(formData, "idempotency_key");
  const expectedVersion = expectedVersionRaw && /^\d+$/u.test(expectedVersionRaw) ? Number(expectedVersionRaw) : null;
  if (!propertyId || !uuidPattern.test(propertyId) || !reason || !expectedVersion || !idempotencyKey) return { status: "invalid", message: "اكتب سبب الأرشفة قبل المتابعة." };
  const requestId = randomUUID();
  try {
    const membership = await loadActionWorkspaceMembership();
    if (!membership) return { status: "denied", message: "لا تملك مساحة عمل نشطة لأرشفة العقار." };
    const client = await createServerSupabaseClient();
    const { error } = await client.rpc("archive_property_v1", {
      p_organization_id: membership.organizationId,
      p_property_id: propertyId,
      p_reason: reason,
      p_expected_version: expectedVersion,
      p_idempotency_key: idempotencyKey,
      p_request_id: requestId,
    });
    if (error) {
      const result = commandError(error, "تغيرت بيانات العقار أو لم تعد الأرشفة صالحة.");
      if (result.status === "retry") reportWorkspaceActionFailure("workspace.property.archive", error, requestId);
      return result;
    }
    revalidatePath("/workspace/properties");
    return { status: "success", message: "تمت أرشفة العقار." };
  } catch (error) {
    reportWorkspaceActionFailure("workspace.property.archive", error, requestId);
    if (error instanceof SupabaseConfigurationError) return { status: "retry", message: "الخدمة غير مهيأة في هذه البيئة." };
    return { status: "retry", message: "تعذر أرشفة العقار الآن." };
  }
}

function isIsoDate(value: string | null): value is string {
  if (value === null || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export async function assignPropertyOwnerAction(
  _previousState: PropertyMutationState,
  formData: FormData,
): Promise<PropertyMutationState> {
  const propertyId = formValue(formData, "property_id");
  const propertyOwnerId = formValue(formData, "property_owner_id");
  const startDate = formValue(formData, "start_date");
  const endDate = formValue(formData, "end_date");
  const idempotencyKey = formValue(formData, "idempotency_key");
  if (!propertyId || !uuidPattern.test(propertyId) || !propertyOwnerId || !uuidPattern.test(propertyOwnerId) || !isIsoDate(startDate) || !isIsoDate(endDate) || startDate >= endDate || !idempotencyKey) {
    return { status: "invalid", message: "اختر المالك ونطاقًا زمنيًا صحيحًا للربط." };
  }
  const requestId = randomUUID();
  try {
    const membership = await loadActionWorkspaceMembership();
    if (!membership) return { status: "denied", message: "لا تملك مساحة عمل نشطة لربط المالك." };
    const client = await createServerSupabaseClient();
    const { error } = await client.rpc("assign_property_owner_v1", {
      p_organization_id: membership.organizationId,
      p_property_id: propertyId,
      p_property_owner_id: propertyOwnerId,
      p_start_date: startDate,
      p_end_date: endDate,
      p_is_primary_contact: formData.get("is_primary_contact") === "on",
      p_idempotency_key: idempotencyKey,
      p_request_id: requestId,
    });
    if (error) {
      const result = commandError(error, "لم يعد العقار أو المالك صالحًا لهذا الربط، أو يوجد نطاق متداخل.");
      if (result.status === "retry") reportWorkspaceActionFailure("workspace.property_owner.assign", error, requestId);
      return result;
    }
    revalidatePath("/workspace/properties");
    revalidatePath("/workspace/property-owners");
    return { status: "success", message: "تم ربط المالك بالعقار." };
  } catch (error) {
    reportWorkspaceActionFailure("workspace.property_owner.assign", error, requestId);
    if (error instanceof SupabaseConfigurationError) return { status: "retry", message: "الخدمة غير مهيأة في هذه البيئة." };
    return { status: "retry", message: "تعذر ربط المالك بالعقار الآن." };
  }
}

function imageExtension(mimeType: string): string | null {
  if (mimeType === "image/jpeg") return "jpg";
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/webp") return "webp";
  return null;
}

function deterministicPropertyImageObjectId(organizationId: string, propertyId: string, idempotencyKey: string): string {
  const uuidHex = createHash("sha256")
    .update("voya-property-image-v1")
    .update("\0")
    .update(organizationId)
    .update("\0")
    .update(propertyId)
    .update("\0")
    .update(idempotencyKey)
    .digest("hex")
    .slice(0, 32)
    .split("");
  uuidHex[12] = "8";
  uuidHex[16] = ((Number.parseInt(uuidHex[16] ?? "0", 16) & 0x3) | 0x8).toString(16);
  const value = uuidHex.join("");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

export async function uploadPropertyImageAction(
  _previousState: PropertyImageUploadState,
  formData: FormData,
): Promise<PropertyImageUploadState> {
  const propertyId = formValue(formData, "property_id");
  const idempotencyKey = formValue(formData, "idempotency_key");
  const file = formData.get("file");
  if (!propertyId || !uuidPattern.test(propertyId) || !idempotencyKey || !(file instanceof File) || file.size < 1 || file.size > 10 * 1024 * 1024) {
    return { status: "invalid", message: "اختر صورة JPEG أو PNG أو WebP بحجم لا يتجاوز 10MB." };
  }
  const imageFile = file;
  const mimeType = imageFile.type;
  const extension = imageExtension(mimeType);
  if (!extension) return { status: "invalid", message: "اختر صورة JPEG أو PNG أو WebP بحجم لا يتجاوز 10MB." };
  const requestId = randomUUID();
  try {
    const membership = await loadActionWorkspaceMembership();
    if (!membership || !["owner", "manager", "operations"].includes(membership.role)) return { status: "denied", message: "رفع الصور متاح لمدير المخزون فقط." };
    const objectId = deterministicPropertyImageObjectId(membership.organizationId, propertyId, idempotencyKey);
    const storagePath = `${membership.organizationId}/${propertyId}/${objectId}.${extension}`;
    const storageClient = createServiceRoleSupabaseClient();
    const imageBucket = storageClient.storage.from("property-images");
    const storageResult = await imageBucket.upload(storagePath, imageFile, { contentType: mimeType, upsert: false });
    if (storageResult.error) {
      const existingObject = await imageBucket.download(storagePath);
      if (existingObject.error || !existingObject.data) {
        reportWorkspaceActionFailure("workspace.property.image.upload", storageResult.error, requestId);
        return { status: "retry", message: "التخزين الخاص غير مهيأ أو تعذر رفع الصورة الآن." };
      }
      const existingBytes = Buffer.from(await existingObject.data.arrayBuffer());
      const requestedBytes = Buffer.from(await imageFile.arrayBuffer());
      if (!existingBytes.equals(requestedBytes)) {
        return invalidWithFreshKey("مفتاح المحاولة مستخدم لصورة مختلفة. أعد المحاولة بمفتاح جديد.");
      }
    }

    // Concurrent retries share this object. A failed attempt cannot prove exclusive
    // ownership, so retain it for retries instead of deleting another attempt's image.

    const client = await createServerSupabaseClient();
    const { error } = await client.rpc("register_property_image_v1", {
      p_organization_id: membership.organizationId,
      p_property_id: propertyId,
      p_storage_path: storagePath,
      p_mime_type: mimeType,
      p_byte_size: file.size,
      p_width_px: null,
      p_height_px: null,
      p_idempotency_key: idempotencyKey,
      p_request_id: requestId,
    });
    if (error) {
      if (error.code === "42501") return { status: "denied", message: "لا تملك صلاحية رفع صورة لهذا العقار." };
      if (error.code === "23505") return invalidWithFreshKey("الصورة أو العقار لم يعد صالحًا للحفظ.");
      if (["22023", "23503"].includes(error.code ?? "")) return { status: "invalid", message: "الصورة أو العقار لم يعد صالحًا للحفظ." };
      reportWorkspaceActionFailure("workspace.property.image.register", error, requestId);
      return { status: "retry", message: "تعذر تسجيل الصورة بعد رفعها. حاول مرة أخرى." };
    }
    // The batch form refreshes the inventory once after its uploads finish.
    return { status: "success", message: "تم حفظ الصورة في التخزين الخاص." };
  } catch (error) {
    reportWorkspaceActionFailure("workspace.property.image.upload", error, requestId);
    if (error instanceof SupabaseConfigurationError) return { status: "retry", message: "التخزين الخاص غير مهيأ في هذه البيئة." };
    return { status: "retry", message: "تعذر رفع الصورة الآن. حاول مرة أخرى." };
  }
}

type StaySourceImage = Readonly<{
  id: string;
  storage_bucket: string;
  storage_path: string;
  mime_type: string;
}>;

type StayMediaCleanupItem = Readonly<{ cleanup_id: string; storage_path: string }>;

async function drainStayMediaCleanup(
  serviceClient: ReturnType<typeof createServiceRoleSupabaseClient>,
  organizationId: string,
  listingId: string,
): Promise<boolean> {
  const { data, error } = await serviceClient.rpc("list_voya_stay_media_cleanup_v1", { p_organization_id: organizationId, p_listing_id: listingId });
  if (error) return false;

  for (const item of (data ?? []) as StayMediaCleanupItem[]) {
    if (!uuidPattern.test(item.cleanup_id) || !/^[0-9a-f-]{36}[.]webp$/iu.test(item.storage_path)) return false;
    const { error: removeError } = await serviceClient.storage.from(stayPublicMediaBucket).remove([item.storage_path]);
    if (removeError) return false;
    const { error: completeError } = await serviceClient.rpc("complete_voya_stay_media_cleanup_v1", { p_organization_id: organizationId, p_cleanup_id: item.cleanup_id });
    if (completeError) return false;
  }
  return true;
}

async function removeUploadedStayMedia(
  serviceClient: ReturnType<typeof createServiceRoleSupabaseClient>,
  uploadedPaths: readonly string[],
  requestId: ReturnType<typeof randomUUID>,
): Promise<boolean> {
  if (uploadedPaths.length === 0) return true;
  const { error } = await serviceClient.storage.from(stayPublicMediaBucket).remove([...uploadedPaths]);
  if (error) reportWorkspaceActionFailure("workspace.voya_stay.media.compensation", error, requestId);
  return error === null;
}

function stayAmenities(formData: FormData): readonly string[] | null {
  const value = optionalFormValue(formData, "amenities");
  if (!value) return [];
  const amenities = [...new Set(value.split(",").map((item) => item.trim()).filter(Boolean))];
  return amenities.length <= 20 && amenities.every((item) => item.length <= 50) ? amenities : null;
}

export async function publishPropertyOnStayAction(
  _previousState: PropertyMutationState,
  formData: FormData,
): Promise<PropertyMutationState> {
  const propertyId = formValue(formData, "property_id");
  const slug = formValue(formData, "slug");
  const title = formValue(formData, "title");
  const description = formValue(formData, "description");
  const areaLabel = formValue(formData, "area_label");
  const bedrooms = integerValue(formData, "bedrooms");
  const maxGuests = integerValue(formData, "max_guests");
  const amenities = stayAmenities(formData);
  const idempotencyKey = formValue(formData, "idempotency_key");
  const selectedImageIds = readPublicStayImageIds(formData);

  if (
    !propertyId || !uuidPattern.test(propertyId)
    || !slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(slug) || slug.length > 80
    || !title || title.length > 120
    || !description || description.length > 2500
    || !areaLabel || areaLabel.length > 100
    || bedrooms === "invalid" || bedrooms === null || bedrooms < 0 || bedrooms > 100
    || maxGuests === "invalid" || maxGuests === null || maxGuests < 1 || maxGuests > 50
    || amenities === null || !idempotencyKey || !selectedImageIds
  ) return { status: "invalid", message: "أكمل بيانات النشر واختر من صورة إلى 12 صورة معتمدة." };

  const requestId = randomUUID();
  const uploadedPaths: string[] = [];
  let serviceClient: ReturnType<typeof createServiceRoleSupabaseClient> | null = null;
  let publicationSucceeded = false;
  let publicationCallStarted = false;
  try {
    const membership = await loadActionWorkspaceMembership();
    if (!membership || !["owner", "manager"].includes(membership.role)) {
      return { status: "denied", message: "نشر الإقامة متاح لمالك المؤسسة أو مديرها فقط." };
    }

    const client = await createServerSupabaseClient();
    const { data: imageData, error: imageError } = await client.rpc("list_property_images_v1", {
      p_organization_id: membership.organizationId,
      p_property_id: propertyId,
    });
    if (imageError) {
      if (imageError.code === "42501") return { status: "denied", message: "لا تملك صلاحية قراءة صور هذا العقار." };
      reportWorkspaceActionFailure("workspace.voya_stay.source_images.read", imageError, requestId);
      return { status: "retry", message: "تعذر التحقق من صور العقار الآن." };
    }
    const availableImages = (imageData ?? []) as StaySourceImage[];
    const selectedImages = selectedImageIds.map((id) => availableImages.find((image) => image.id === id));
    if (selectedImages.some((image) => !image || image.storage_bucket !== "property-images" || !["image/jpeg", "image/png", "image/webp"].includes(image.mime_type))) {
      return { status: "invalid", message: "اختر صورًا خاصة نشطة من العقار نفسه." };
    }

    serviceClient = createServiceRoleSupabaseClient();
    const imagesToPublish: { source_image_id: string; public_storage_path: string; position: number }[] = [];
    for (const [position, image] of selectedImages.entries()) {
      if (!image) return { status: "invalid", message: "اختر صورًا خاصة نشطة من العقار نفسه." };
      const source = await serviceClient.storage.from("property-images").download(image.storage_path);
      if (source.error || !source.data) {
        if (source.error) reportWorkspaceActionFailure("workspace.voya_stay.source_image.read", source.error, requestId);
        return { status: "retry", message: "تعذر قراءة إحدى الصور الخاصة؛ لم يتم نشر العقار." };
      }
      const derivative = await transformStayImageForPublication(new Uint8Array(await source.data.arrayBuffer()));
      const publicPath = `${randomUUID().toLowerCase()}.webp`;
      const upload = await serviceClient.storage.from(stayPublicMediaBucket).upload(publicPath, derivative, {
        contentType: "image/webp",
        cacheControl: "3600",
        upsert: false,
      });
      if (upload.error) {
        reportWorkspaceActionFailure("workspace.voya_stay.public_image.upload", upload.error, requestId);
        return { status: "retry", message: "تعذر تجهيز صورة عامة؛ لم يتم نشر العقار." };
      }
      uploadedPaths.push(publicPath);
      imagesToPublish.push({ source_image_id: image.id, public_storage_path: publicPath, position });
    }

    publicationCallStarted = true;
    const { data, error } = await client.rpc("publish_voya_stay_public_listing_v1", {
      p_organization_id: membership.organizationId,
      p_property_id: propertyId,
      p_slug: slug,
      p_title: title,
      p_description: description,
      p_area_label: areaLabel,
      p_bedrooms: bedrooms,
      p_max_guests: maxGuests,
      p_amenities: amenities,
      p_images: imagesToPublish,
      p_idempotency_key: idempotencyKey,
      p_request_id: requestId,
    });
    if (error) {
      if (!error.code || !/^[0-9A-Z]{5}$/u.test(error.code)) {
        // A transport-level failure can arrive after PostgreSQL committed. Do
        // not delete objects that a committed listing might already reference.
        publicationSucceeded = true;
        revalidatePath("/workspace/properties");
        return {
          status: "retry",
          message: "تعذر تأكيد نتيجة النشر. حدّث الصفحة وراجع حالة الإقامة قبل المحاولة مرة أخرى.",
          resetIdempotencyKey: true,
        };
      }
      if (error.code === "42501") return { status: "denied", message: "لا تملك صلاحية النشر أو أن واجهة VOYA Stay غير مهيأة." };
      if (error.code === "23505") return { status: "invalid", message: "الرابط العام مستخدم أو تغيرت بيانات النشر؛ أعد المحاولة.", resetIdempotencyKey: true };
      if (deterministicPropertyErrors.has(error.code ?? "")) return { status: "invalid", message: "تحقق من بيانات النشر والصور المختارة." };
      reportWorkspaceActionFailure("workspace.voya_stay.publish", error, requestId);
      return { status: "retry", message: "تعذر نشر العقار الآن." };
    }
    const result = data as { listing_id?: unknown } | null;
    if (!result || typeof result.listing_id !== "string" || !uuidPattern.test(result.listing_id)) {
      publicationSucceeded = true;
      reportWorkspaceActionFailure("workspace.voya_stay.publish.result", new Error("Publication result is malformed."), requestId);
      revalidatePath("/workspace/properties");
      revalidatePath("/stay/search");
      return { status: "retry", message: "تعذر تأكيد نتيجة النشر. حدّث الصفحة وراجع حالة الإقامة قبل المحاولة مرة أخرى.", resetIdempotencyKey: true };
    }
    publicationSucceeded = true;
    const cleanupComplete = await drainStayMediaCleanup(serviceClient, membership.organizationId, result.listing_id);
    revalidatePath("/workspace/properties");
    revalidatePath("/stay/search");
    revalidatePath(`/stay/property/${slug}`);
    return {
      status: "success",
      message: cleanupComplete ? "تم نشر العقار على VOYA Stay." : "تم النشر، ويحتاج حذف صور قديمة إلى إعادة المحاولة.",
    };
  } catch (error) {
    reportWorkspaceActionFailure("workspace.voya_stay.publish", error, requestId);
    if (publicationCallStarted) {
      publicationSucceeded = true;
      revalidatePath("/workspace/properties");
      revalidatePath("/stay/search");
      return { status: "retry", message: "انقطع الاتصال أثناء النشر. حدّث الصفحة وراجع حالة الإقامة قبل المحاولة مرة أخرى.", resetIdempotencyKey: true };
    }
    if (error instanceof SupabaseConfigurationError) return { status: "retry", message: "الخدمة غير مهيأة في هذه البيئة." };
    return { status: "retry", message: "تعذر نشر العقار الآن؛ لم يتم تأكيده للضيوف." };
  } finally {
    if (!publicationSucceeded && serviceClient) {
      await removeUploadedStayMedia(serviceClient, uploadedPaths, requestId);
    }
  }
}

export async function unpublishPropertyFromStayAction(
  _previousState: PropertyMutationState,
  formData: FormData,
): Promise<PropertyMutationState> {
  const listingId = formValue(formData, "listing_id");
  const expectedVersionText = formValue(formData, "expected_version");
  const idempotencyKey = formValue(formData, "idempotency_key");
  const expectedVersion = expectedVersionText && /^\d+$/u.test(expectedVersionText) ? Number(expectedVersionText) : null;
  if (!listingId || !uuidPattern.test(listingId) || !expectedVersion || !idempotencyKey) {
    return { status: "invalid", message: "أعد تحميل بيانات النشر ثم حاول مرة أخرى." };
  }
  const requestId = randomUUID();
  try {
    const membership = await loadActionWorkspaceMembership();
    if (!membership || !["owner", "manager"].includes(membership.role)) {
      return { status: "denied", message: "إلغاء النشر متاح لمالك المؤسسة أو مديرها فقط." };
    }
    const client = await createServerSupabaseClient();
    const { data, error } = await client.rpc("unpublish_voya_stay_public_listing_v1", {
      p_organization_id: membership.organizationId,
      p_listing_id: listingId,
      p_expected_version: expectedVersion,
      p_idempotency_key: idempotencyKey,
      p_request_id: requestId,
    });
    if (error) {
      if (error.code === "42501") return { status: "denied", message: "لا تملك صلاحية إخفاء هذا العقار." };
      if (error.code === "40001") return { status: "invalid", message: "تغيرت بيانات النشر؛ أعد تحميل الصفحة ثم حاول مرة أخرى." };
      if (deterministicPropertyErrors.has(error.code ?? "")) return { status: "invalid", message: "تغيرت بيانات النشر؛ أعد تحميل الصفحة ثم حاول مرة أخرى." };
      reportWorkspaceActionFailure("workspace.voya_stay.unpublish", error, requestId);
      return { status: "retry", message: "تعذر إخفاء العقار الآن." };
    }
    const result = data as { listing_id?: unknown } | null;
    if (!result || typeof result.listing_id !== "string" || !uuidPattern.test(result.listing_id)) {
      reportWorkspaceActionFailure("workspace.voya_stay.unpublish.result", new Error("Unpublication result is malformed."), requestId);
      return { status: "retry", message: "تعذر تأكيد إخفاء العقار الآن." };
    }
    const cleanupComplete = await drainStayMediaCleanup(createServiceRoleSupabaseClient(), membership.organizationId, result.listing_id);
    revalidatePath("/workspace/properties");
    revalidatePath("/stay/search");
    return {
      status: "success",
      message: cleanupComplete ? "تم إخفاء العقار من VOYA Stay." : "تم إخفاء العقار؛ ويحتاج حذف صوره العامة إلى إعادة المحاولة.",
    };
  } catch (error) {
    reportWorkspaceActionFailure("workspace.voya_stay.unpublish", error, requestId);
    if (error instanceof SupabaseConfigurationError) return { status: "retry", message: "الخدمة غير مهيأة في هذه البيئة." };
    return { status: "retry", message: "تعذر إخفاء العقار الآن." };
  }
}

export async function retryVoyaStayMediaCleanupAction(
  _previousState: PropertyMutationState,
  formData: FormData,
): Promise<PropertyMutationState> {
  const listingId = formValue(formData, "listing_id");
  if (!listingId || !uuidPattern.test(listingId)) return { status: "invalid", message: "أعد تحميل حالة النشر ثم حاول مرة أخرى." };
  const requestId = randomUUID();
  try {
    const membership = await loadActionWorkspaceMembership();
    if (!membership || !["owner", "manager", "operations"].includes(membership.role)) {
      return { status: "denied", message: "لا تملك صلاحية تنظيف الصور العامة." };
    }
    const client = await createServerSupabaseClient();
    const { data, error } = await client.rpc("list_voya_stay_publication_states_v1", {
      p_organization_id: membership.organizationId,
    });
    if (error) {
      if (error.code === "42501") return { status: "denied", message: "لا تملك صلاحية تنظيف صور هذا العقار." };
      reportWorkspaceActionFailure("workspace.voya_stay.media_cleanup.state", error, requestId);
      return { status: "retry", message: "تعذر التحقق من حالة تنظيف الصور." };
    }
    const publication = ((data ?? []) as Readonly<{ listing_id: string; status: string; pending_media_cleanup: boolean }>[])
      .find((item) => item.listing_id === listingId);
    if (!publication) return { status: "denied", message: "لا يمكن الوصول إلى هذا العقار." };
    if (!publication.pending_media_cleanup) return { status: "success", message: "لا توجد صور عامة متبقية للحذف." };
    const cleanupComplete = await drainStayMediaCleanup(createServiceRoleSupabaseClient(), membership.organizationId, listingId);
    revalidatePath("/workspace/properties");
    return cleanupComplete
      ? { status: "success", message: "تم حذف الصور العامة المتبقية." }
      : { status: "retry", message: "بعض الصور العامة لم تُحذف بعد؛ يمكنك إعادة المحاولة." };
  } catch (error) {
    reportWorkspaceActionFailure("workspace.voya_stay.media_cleanup", error, requestId);
    if (error instanceof SupabaseConfigurationError) return { status: "retry", message: "الخدمة غير مهيأة في هذه البيئة." };
    return { status: "retry", message: "تعذر تنظيف الصور العامة الآن." };
  }
}
