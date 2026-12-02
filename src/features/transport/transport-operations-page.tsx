"use client";
/* eslint-disable react-hooks/refs -- useCommandForm intentionally exposes a form ref for reset-after-command behavior. */

import { useActionState } from "react";
import { CarFront, CheckCircle2, CircleAlert, Clock3, MapPinned, Plus, Route, ShieldCheck, UserRound } from "lucide-react";
import { useCommandForm } from "@/features/shared/use-command-form";

export type VehicleItem = Readonly<{ id: string; displayName: string; vehicleType: "sedan" | "suv" | "van" | "bus" | "other"; registrationCode: string; passengerCapacity: number; status: "available" | "maintenance" | "inactive"; createdAt: string }>;
export type DriverItem = Readonly<{ id: string; displayName: string; phoneE164: string | null; status: "available" | "off_duty" | "inactive"; createdAt: string }>;
export type TransportRequestItem = Readonly<{ id: string; requestType: "airport_transfer" | "car_rental"; status: "requested" | "assigned" | "in_progress" | "completed" | "cancelled"; guestLabel: string; pickupLocation: string; dropoffLocation: string; pickupAt: string; returnAt: string | null; passengerCount: number; vehicleId: string | null; vehicleName: string | null; driverId: string | null; driverName: string | null; bookingId: string | null; notes: string | null; createdAt: string; updatedAt: string }>;

export type TransportActionState = Readonly<{ status: "idle" | "success" | "invalid" | "denied" | "retry"; message: string }>;
export type TransportAction = (previousState: TransportActionState, formData: FormData) => Promise<TransportActionState>;
export type UpdateTransportStatusAction = (requestId: string, status: string, idempotencyKey?: string) => Promise<TransportActionState>;

const initialState: TransportActionState = { status: "idle", message: "" };
const vehicleTypeLabel: Record<VehicleItem["vehicleType"], string> = { sedan: "سيدان", suv: "SUV", van: "فان", bus: "حافلة", other: "أخرى" };
const vehicleStatusLabel: Record<VehicleItem["status"], string> = { available: "متاحة", maintenance: "صيانة", inactive: "غير نشطة" };
const driverStatusLabel: Record<DriverItem["status"], string> = { available: "متاح", off_duty: "خارج الخدمة", inactive: "غير نشط" };
const requestTypeLabel: Record<TransportRequestItem["requestType"], string> = { airport_transfer: "تحويل مطار", car_rental: "تأجير سيارة" };
const requestStatusLabel: Record<TransportRequestItem["status"], string> = { requested: "مطلوب", assigned: "تم الإسناد", in_progress: "قيد التنفيذ", completed: "مكتمل", cancelled: "ملغى" };

function formatDate(value: string | null, timeZone: string) {
  if (!value) return "بدون موعد عودة";
  try {
    return new Intl.DateTimeFormat("ar-EG", { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(value));
  } catch {
    return "توقيت غير صالح";
  }
}

function Feedback({ state }: Readonly<{ state: TransportActionState }>) {
  if (state.status === "idle" || !state.message) return null;
  return <p aria-live="polite" className={`mt-3 text-[11px] font-semibold ${state.status === "success" ? "text-tide" : state.status === "denied" ? "text-coral" : "text-[#85652e]"}`}><CircleAlert aria-hidden="true" className="me-1 inline size-3.5" />{state.message}</p>;
}

function Field({ children, htmlFor, label }: Readonly<{ children: React.ReactNode; htmlFor: string; label: React.ReactNode }>) {
  const normalizedLabel = typeof label === "string" ? label.replaceAll("<span>", "").replaceAll("</span>", "") : label;
  return <label className="text-[11px] font-bold text-harbor" htmlFor={htmlFor}>{normalizedLabel}{children}</label>;
}
const inputClass = "mt-2 h-11 w-full rounded-xl border border-[#c9d9d3] bg-white px-3 text-xs text-ink outline-none focus:border-tide focus:ring-4 focus:ring-sea-glass/35";

function FleetForms({ createDriver, createVehicle }: Readonly<{ createDriver: TransportAction; createVehicle: TransportAction }>) {
  const [vehicleState, vehicleAction, vehiclePending] = useActionState(createVehicle, initialState);
  const [driverState, driverAction, driverPending] = useActionState(createDriver, initialState);
  const vehicleForm = useCommandForm(vehicleState);
  const driverForm = useCommandForm(driverState);
  return <section aria-labelledby="fleet-setup-heading" className="mt-6 grid gap-5 xl:grid-cols-2">
    <h2 className="sr-only" id="fleet-setup-heading">إعداد الأسطول</h2>
    <form action={vehicleAction} className="rounded-[1.5rem] border border-[#d4dfda] bg-surface p-5" ref={vehicleForm.formRef}>
      <input name="idempotency_key" type="hidden" value={vehicleForm.idempotencyKey} />
      <div className="flex items-center gap-3"><div className="grid size-10 place-items-center rounded-xl bg-harbor text-sea-glass"><CarFront aria-hidden="true" className="size-5" /></div><div><h3 className="text-base font-extrabold text-harbor">إضافة مركبة</h3><p className="mt-1 text-[11px] text-muted">تعريف تشغيلي فقط، بلا أسعار أو مزود دفع.</p></div></div>
      <div className="mt-5 grid gap-4 sm:grid-cols-2"><Field htmlFor="vehicle-name" label="اسم المركبة"><input className={inputClass} disabled={vehiclePending} id="vehicle-name" maxLength={120} name="display_name" placeholder="فان المطار 1" required /></Field><Field htmlFor="vehicle-type" label="النوع"><select className={inputClass} defaultValue="van" disabled={vehiclePending} id="vehicle-type" name="vehicle_type"><option value="sedan">سيدان</option><option value="suv">SUV</option><option value="van">فان</option><option value="bus">حافلة</option><option value="other">أخرى</option></select></Field></div>
      <div className="mt-4 grid gap-4 sm:grid-cols-2"><Field htmlFor="vehicle-registration" label="رمز التسجيل"><input className={inputClass} disabled={vehiclePending} id="vehicle-registration" maxLength={40} name="registration_code" placeholder="EG-TR-001" required /></Field><Field htmlFor="vehicle-capacity" label="عدد الركاب"><input className={inputClass} defaultValue="4" disabled={vehiclePending} id="vehicle-capacity" max={80} min={1} name="passenger_capacity" required type="number" /></Field></div>
      <button className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-xl bg-harbor px-4 text-xs font-bold text-white hover:bg-tide disabled:opacity-50" disabled={vehiclePending} type="submit"><Plus aria-hidden="true" className="size-4" />حفظ المركبة</button><Feedback state={vehicleState} />
    </form>
    <form action={driverAction} className="rounded-[1.5rem] border border-[#d4dfda] bg-surface p-5" ref={driverForm.formRef}>
      <input name="idempotency_key" type="hidden" value={driverForm.idempotencyKey} />
      <div className="flex items-center gap-3"><div className="grid size-10 place-items-center rounded-xl bg-sea-glass text-tide"><UserRound aria-hidden="true" className="size-5" /></div><div><h3 className="text-base font-extrabold text-harbor">إضافة سائق</h3><p className="mt-1 text-[11px] text-muted">رقم الهاتف اختياري ويُحفظ بصيغة دولية فقط.</p></div></div>
      <div className="mt-5 grid gap-4 sm:grid-cols-2"><Field htmlFor="driver-name" label="اسم السائق"><input className={inputClass} disabled={driverPending} id="driver-name" maxLength={160} name="display_name" placeholder="سائق الاختبار" required /></Field><Field htmlFor="driver-phone" label="الهاتف <span>(اختياري)</span>"><input className={inputClass} dir="ltr" disabled={driverPending} id="driver-phone" name="phone_e164" pattern="\+[1-9][0-9]{4,31}" placeholder="+201001234567" type="tel" /></Field></div>
      <button className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-xl border border-[#bfd1cb] bg-white px-4 text-xs font-bold text-tide hover:bg-sea-glass/40 disabled:opacity-50" disabled={driverPending} type="submit"><Plus aria-hidden="true" className="size-4" />حفظ السائق</button><Feedback state={driverState} />
    </form>
  </section>;
}

function RequestForm({ createRequest, organizationTimezone }: Readonly<{ createRequest: TransportAction; organizationTimezone: string }>) {
  const [state, action, pending] = useActionState(createRequest, initialState);
  const form = useCommandForm(state);
  return <form action={action} className="rounded-[1.6rem] border border-[#cfe3d9] bg-[#f0f7f4] p-5 shadow-[0_12px_30px_rgba(16,33,38,0.04)] sm:p-6" ref={form.formRef}>
    <input name="idempotency_key" type="hidden" value={form.idempotencyKey} />
    <div className="flex items-start gap-3"><div className="grid size-10 place-items-center rounded-xl bg-harbor text-sea-glass"><Route aria-hidden="true" className="size-5" /></div><div><h2 className="text-xl font-extrabold tracking-[-0.07em] text-harbor">طلب نقل جديد</h2><p className="mt-1 text-xs leading-6 text-muted">سجّل الطلب ليظهر للفريق. لا يتم احتساب سعر أو إرسال خارجي تلقائياً.</p><p className="mt-1 text-[11px] leading-5 text-tide">المواعيد حسب <bdi dir="ltr">{organizationTimezone}</bdi> وتُحفظ كوقت UTC.</p></div></div>
    <div className="mt-5 grid gap-4 sm:grid-cols-2"><Field htmlFor="transport-type" label="نوع الطلب"><select className={inputClass} defaultValue="airport_transfer" disabled={pending} id="transport-type" name="request_type"><option value="airport_transfer">تحويل مطار</option><option value="car_rental">تأجير سيارة</option></select></Field><Field htmlFor="transport-guest" label="اسم الضيف أو المرجع"><input className={inputClass} disabled={pending} id="transport-guest" maxLength={160} name="guest_label" placeholder="ضيف الحجز" required /></Field></div>
    <div className="mt-4 grid gap-4 sm:grid-cols-2"><Field htmlFor="transport-pickup" label="نقطة الالتقاط"><input className={inputClass} disabled={pending} id="transport-pickup" maxLength={240} name="pickup_location" placeholder="مطار القاهرة" required /></Field><Field htmlFor="transport-dropoff" label="نقطة الوصول"><input className={inputClass} disabled={pending} id="transport-dropoff" maxLength={240} name="dropoff_location" placeholder="العقار أو العنوان" required /></Field></div>
    <div className="mt-4 grid gap-4 sm:grid-cols-3"><Field htmlFor="transport-pickup-at" label="موعد الالتقاط"><input className={inputClass} disabled={pending} id="transport-pickup-at" name="pickup_at" required type="datetime-local" /></Field><Field htmlFor="transport-return-at" label="العودة <span>(اختياري)</span>"><input className={inputClass} disabled={pending} id="transport-return-at" name="return_at" type="datetime-local" /></Field><Field htmlFor="transport-passengers" label="الركاب"><input className={inputClass} defaultValue="1" disabled={pending} id="transport-passengers" max={80} min={1} name="passenger_count" required type="number" /></Field></div>
    <Field htmlFor="transport-notes" label="ملاحظات <span>(اختياري)</span>"><textarea className="mt-2 min-h-20 w-full rounded-xl border border-[#c9d9d3] bg-white p-3 text-xs text-ink outline-none focus:border-tide focus:ring-4 focus:ring-sea-glass/35" disabled={pending} id="transport-notes" maxLength={2000} name="notes" placeholder="تفاصيل يدوية للفريق" /></Field>
    <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[#d4dfda] pt-4"><p className="text-[11px] text-muted">الطلب ينتظر الإسناد والمراجعة البشرية.</p><button className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-harbor px-5 text-xs font-bold text-white hover:bg-tide disabled:opacity-50" disabled={pending} type="submit"><Plus aria-hidden="true" className="size-4" />إضافة الطلب</button></div><Feedback state={state} />
  </form>;
}

function FleetCard({ vehicle }: Readonly<{ vehicle: VehicleItem }>) { return <article className="rounded-[1.2rem] border border-line bg-surface p-4"><div className="flex items-start justify-between gap-3"><div className="flex min-w-0 items-center gap-3"><div className="grid size-9 place-items-center rounded-xl bg-sea-glass text-tide"><CarFront aria-hidden="true" className="size-4" /></div><div className="min-w-0"><h3 className="truncate text-sm font-extrabold text-harbor">{vehicle.displayName}</h3><p className="mt-1 font-mono text-[10px] text-muted" dir="ltr">{vehicle.registrationCode}</p></div></div><span className={`rounded-full px-2 py-1 text-[10px] font-bold ${vehicle.status === "available" ? "bg-sea-glass text-tide" : "bg-[#fff8e9] text-[#85652e]"}`}>{vehicleStatusLabel[vehicle.status]}</span></div><div className="mt-4 flex justify-between border-t border-line pt-3 text-[11px] text-muted"><span>{vehicleTypeLabel[vehicle.vehicleType]}</span><bdi className="font-mono text-ink" dir="ltr">{vehicle.passengerCapacity} ركاب</bdi></div></article>; }
function DriverCard({ driver }: Readonly<{ driver: DriverItem }>) { return <article className="rounded-[1.2rem] border border-line bg-surface p-4"><div className="flex items-start justify-between gap-3"><div className="flex min-w-0 items-center gap-3"><div className="grid size-9 place-items-center rounded-xl bg-[#fff8e9] text-[#85652e]"><UserRound aria-hidden="true" className="size-4" /></div><div className="min-w-0"><h3 className="truncate text-sm font-extrabold text-harbor">{driver.displayName}</h3><p className="mt-1 font-mono text-[10px] text-muted" dir="ltr">{driver.phoneE164 ?? "بدون هاتف"}</p></div></div><span className={`rounded-full px-2 py-1 text-[10px] font-bold ${driver.status === "available" ? "bg-sea-glass text-tide" : "bg-[#fff8e9] text-[#85652e]"}`}>{driverStatusLabel[driver.status]}</span></div></article>; }

function AssignForm({ request, vehicles, drivers, assignRequest }: Readonly<{ request: TransportRequestItem; vehicles: readonly VehicleItem[]; drivers: readonly DriverItem[]; assignRequest: TransportAction }>) {
  const [state, action, pending] = useActionState(assignRequest, initialState);
  const form = useCommandForm(state);
  return <form action={action} className="mt-4 rounded-xl border border-[#d4dfda] bg-[#f6faf7] p-3" ref={form.formRef}><input name="idempotency_key" type="hidden" value={form.idempotencyKey} /><input name="request_id" type="hidden" value={request.id} /><div className="grid gap-3 sm:grid-cols-2"><label className="text-[10px] font-bold text-harbor" htmlFor={`vehicle-${request.id}`}>المركبة<select className={inputClass} defaultValue={request.vehicleId ?? ""} disabled={pending} id={`vehicle-${request.id}`} key={request.vehicleId} name="vehicle_id"><option value="">بدون إسناد</option>{request.vehicleId && !vehicles.some((vehicle) => vehicle.id === request.vehicleId) ? <option value={request.vehicleId}>{request.vehicleName ?? "المركبة المسندة حاليًا"}</option> : null}{vehicles.filter((vehicle) => vehicle.id === request.vehicleId || (vehicle.status === "available" && vehicle.passengerCapacity >= request.passengerCount)).map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.displayName} · {vehicle.registrationCode} · {vehicle.passengerCapacity} مقاعد</option>)}</select></label><label className="text-[10px] font-bold text-harbor" htmlFor={`driver-${request.id}`}>السائق<select className={inputClass} defaultValue={request.driverId ?? ""} disabled={pending} id={`driver-${request.id}`} key={request.driverId} name="driver_id"><option value="">بدون إسناد</option>{request.driverId && !drivers.some((driver) => driver.id === request.driverId) ? <option value={request.driverId}>{request.driverName ?? "السائق المسند حاليًا"}</option> : null}{drivers.filter((driver) => driver.id === request.driverId || driver.status === "available").map((driver) => <option key={driver.id} value={driver.id}>{driver.displayName}</option>)}</select></label></div><button className="mt-3 min-h-10 rounded-xl border border-[#bfd1cb] bg-white px-3 text-[11px] font-bold text-tide hover:bg-sea-glass/40 disabled:opacity-50" disabled={pending} type="submit">حفظ الإسناد</button><Feedback state={state} /></form>;
}

function StatusCommand({ action, requestId, status, children, tone }: Readonly<{ action: UpdateTransportStatusAction; requestId: string; status: TransportRequestItem["status"]; children: React.ReactNode; tone: string }>) {
  const run: TransportAction = async (_previousState, formData) => {
    const raw = formData.get("idempotency_key");
    return action(requestId, status, typeof raw === "string" ? raw : undefined);
  };
  const [state, formAction, pending] = useActionState(run, initialState);
  const form = useCommandForm(state);
  return <form action={formAction} className="inline-flex flex-col items-start" ref={form.formRef}><input name="idempotency_key" type="hidden" value={form.idempotencyKey} /><button className={`min-h-10 rounded-xl px-3 text-[11px] font-bold disabled:opacity-50 ${tone}`} disabled={pending} type="submit">{children}</button><Feedback state={state} /></form>;
}

function RequestCard({ request, vehicles, drivers, assignRequest, canManageFleet, organizationTimezone, updateStatus }: Readonly<{ request: TransportRequestItem; vehicles: readonly VehicleItem[]; drivers: readonly DriverItem[]; assignRequest: TransportAction; canManageFleet: boolean; organizationTimezone: string; updateStatus: UpdateTransportStatusAction }>) {
  const active = request.status !== "completed" && request.status !== "cancelled";
  return <article className={`rounded-[1.35rem] border bg-surface p-5 ${active ? "border-[#d4dfda]" : "border-line opacity-75"}`}>
    <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-[10px] font-bold text-tide">{requestTypeLabel[request.requestType]}</p><h3 className="mt-2 text-base font-extrabold tracking-[-0.05em] text-harbor">{request.guestLabel}</h3></div><span className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${request.status === "completed" ? "bg-sea-glass text-tide" : request.status === "cancelled" ? "bg-[#f1f0ed] text-muted" : "bg-[#fff8e9] text-[#85652e]"}`}>{requestStatusLabel[request.status]}</span></div>
    <div className="mt-5 grid gap-2 border-t border-line pt-3 text-[11px] text-muted sm:grid-cols-2"><span className="inline-flex items-center gap-1.5"><MapPinned aria-hidden="true" className="size-3.5 text-tide" />{request.pickupLocation} ← {request.dropoffLocation}</span><span className="inline-flex items-center gap-1.5"><Clock3 aria-hidden="true" className="size-3.5 text-tide" />{formatDate(request.pickupAt, organizationTimezone)}</span></div>
    <div className="mt-3 grid gap-2 text-[11px] text-muted sm:grid-cols-2"><span>الركاب: <bdi className="font-mono text-ink" dir="ltr">{request.passengerCount}</bdi></span><span>{request.vehicleName ?? "لم تُسند مركبة"} · {request.driverName ?? "لم يُسند سائق"}</span></div>
    {request.notes ? <p className="mt-4 rounded-xl bg-[#f6faf7] p-3 text-[11px] leading-5 text-muted">{request.notes}</p> : null}
    {canManageFleet && active ? <AssignForm assignRequest={assignRequest} drivers={drivers} request={request} vehicles={vehicles} /> : null}
    {canManageFleet && active ? <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-3">
      {request.status === "requested" || request.status === "assigned" ? <StatusCommand action={updateStatus} requestId={request.id} status="in_progress" tone="border border-[#bfd1cb] bg-white text-tide hover:bg-sea-glass/40">بدء التنفيذ</StatusCommand> : null}
      {request.status === "in_progress" ? <StatusCommand action={updateStatus} requestId={request.id} status="completed" tone="bg-tide text-white hover:bg-harbor"><span className="inline-flex items-center gap-1.5"><CheckCircle2 aria-hidden="true" className="size-3.5" />إكمال</span></StatusCommand> : null}
      <StatusCommand action={updateStatus} requestId={request.id} status="cancelled" tone="border border-[#e8c8bf] bg-white text-coral hover:bg-[#fbe9e4]">إلغاء الطلب</StatusCommand>
    </div> : null}
  </article>;
}

export function TransportOperationsPage({ vehicles, drivers, requests, canManageFleet, createVehicle, createDriver, createRequest, assignRequest, organizationTimezone, updateStatus }: Readonly<{ vehicles: readonly VehicleItem[]; drivers: readonly DriverItem[]; requests: readonly TransportRequestItem[]; canManageFleet: boolean; createVehicle: TransportAction; createDriver: TransportAction; createRequest: TransportAction; assignRequest: TransportAction; organizationTimezone: string; updateStatus: UpdateTransportStatusAction }>) {
  const activeRequests = requests.filter((request) => !["completed", "cancelled"].includes(request.status)).length;
  const availableVehicles = vehicles.filter((vehicle) => vehicle.status === "available").length;
  const availableDrivers = drivers.filter((driver) => driver.status === "available").length;
  return <main className="min-h-[calc(100vh-74px)] bg-canvas px-4 py-6 text-ink sm:px-7 sm:py-8 lg:px-9 lg:py-10"><div className="mx-auto max-w-[1240px]">
    <header className="rounded-[2rem] border border-[#d4dfda] bg-[#f0f7f4] px-6 py-7 shadow-[0_18px_44px_rgba(16,33,38,0.05)] sm:px-9 sm:py-9"><div className="flex flex-wrap items-start justify-between gap-5"><div className="flex gap-4"><div className="grid size-12 shrink-0 place-items-center rounded-2xl bg-harbor text-sea-glass"><Route aria-hidden="true" className="size-6" /></div><div><p className="text-[11px] font-bold tracking-[0.08em] text-tide">التنقل التشغيلي</p><h1 className="mt-2 text-3xl font-bold tracking-[-0.09em] text-harbor sm:text-4xl">السيارات والتحويلات</h1><p className="mt-3 max-w-2xl text-sm leading-7 text-muted">نظّم المركبات والسائقين وطلبات المطار داخل مؤسستك. الأسعار، الدفع، والاتصال الخارجي ليست مفعّلة في هذه المرحلة.</p></div></div><div className="flex items-center gap-2 rounded-xl border border-[#d4dfda] bg-white/70 px-3 py-2 text-[11px] font-semibold text-tide"><ShieldCheck aria-hidden="true" className="size-4" />تشغيل يدوي ومراقَب</div></div><div className="mt-7 grid gap-3 border-t border-[#d4dfda] pt-5 sm:grid-cols-3"><div><p className="font-mono text-3xl font-medium text-harbor">{activeRequests}</p><p className="mt-1 text-xs text-muted">طلبات نشطة</p></div><div><p className="font-mono text-3xl font-medium text-tide">{availableVehicles}</p><p className="mt-1 text-xs text-muted">مركبات متاحة</p></div><div><p className="font-mono text-3xl font-medium text-[#85652e]">{availableDrivers}</p><p className="mt-1 text-xs text-muted">سائقون متاحون</p></div></div></header>
    <RequestForm createRequest={createRequest} organizationTimezone={organizationTimezone} />
    {canManageFleet ? <FleetForms createDriver={createDriver} createVehicle={createVehicle} /> : null}
    <section aria-labelledby="fleet-inventory-heading" className="mt-10 grid gap-6 xl:grid-cols-2"><div><div className="flex items-end justify-between gap-3"><div><p className="text-[11px] font-bold text-tide">الموارد</p><h2 className="mt-2 text-2xl font-extrabold tracking-[-0.08em] text-harbor" id="fleet-inventory-heading">المركبات</h2></div><span className="rounded-full bg-sea-glass px-3 py-1.5 text-[11px] font-bold text-tide">{vehicles.length} إجمالي</span></div>{vehicles.length === 0 ? <div className="mt-5 rounded-[1.4rem] border border-dashed border-[#bfd1cb] bg-surface px-6 py-12 text-center"><CarFront aria-hidden="true" className="mx-auto size-7 text-tide" /><p className="mt-3 text-sm font-bold text-harbor">لا توجد مركبات</p></div> : <div className="mt-5 space-y-3">{vehicles.map((vehicle) => <FleetCard key={vehicle.id} vehicle={vehicle} />)}</div>}</div><div><div className="flex items-end justify-between gap-3"><div><p className="text-[11px] font-bold text-tide">الفريق</p><h2 className="mt-2 text-2xl font-extrabold tracking-[-0.08em] text-harbor">السائقون</h2></div><span className="rounded-full bg-[#fff8e9] px-3 py-1.5 text-[11px] font-bold text-[#85652e]">{drivers.length} إجمالي</span></div>{drivers.length === 0 ? <div className="mt-5 rounded-[1.4rem] border border-dashed border-[#d9d3bd] bg-surface px-6 py-12 text-center"><UserRound aria-hidden="true" className="mx-auto size-7 text-[#85652e]" /><p className="mt-3 text-sm font-bold text-harbor">لا يوجد سائقون</p></div> : <div className="mt-5 space-y-3">{drivers.map((driver) => <DriverCard driver={driver} key={driver.id} />)}</div>}</div></section>
    <section aria-labelledby="transport-queue-heading" className="mt-10"><div className="flex items-end justify-between gap-3"><div><p className="text-[11px] font-bold text-tide">قائمة اليوم</p><h2 className="mt-2 text-2xl font-extrabold tracking-[-0.08em] text-harbor" id="transport-queue-heading">طلبات النقل</h2></div><span className="rounded-full border border-line bg-surface px-3 py-1.5 text-[11px] font-bold text-muted">{requests.length} إجمالي</span></div>{requests.length === 0 ? <div className="mt-5 rounded-[1.6rem] border border-dashed border-[#bfd1cb] bg-surface px-6 py-14 text-center"><Route aria-hidden="true" className="mx-auto size-7 text-tide" /><h3 className="mt-4 text-lg font-extrabold text-harbor">لا توجد طلبات نقل بعد</h3><p className="mx-auto mt-2 max-w-md text-sm leading-7 text-muted">سجّل أول تحويل أو تأجير ليظهر في قائمة التشغيل.</p></div> : <div className="mt-5 grid gap-4 lg:grid-cols-2">{requests.map((request) => <RequestCard assignRequest={assignRequest} canManageFleet={canManageFleet} drivers={drivers} key={request.id} organizationTimezone={organizationTimezone} request={request} updateStatus={updateStatus} vehicles={vehicles} />)}</div>}</section>
  </div></main>;
}
