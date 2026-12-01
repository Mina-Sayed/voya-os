"use client";

import { useActionState } from "react";

export type AuditDemoActionState = Readonly<{ success: boolean; message: string }>;
export type AuditDemoAction = (previous: AuditDemoActionState, form: FormData) => Promise<AuditDemoActionState>;

export function AuditDemoSelectionForm({ action, formId, restore }: Readonly<{ action: AuditDemoAction; formId: string; restore: boolean }>) {
  const [state, formAction, pending] = useActionState(action, { success: false, message: "" });

  function selectVisibleEvents(button: HTMLButtonElement) {
    if (!button.form) return;
    for (const field of button.form.elements) {
      if (field instanceof HTMLInputElement && field.type === "checkbox" && field.name === "eventId") field.checked = true;
    }
  }

  return (
    <form action={formAction} className="mt-5 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface p-4" id={formId}>
      <input name="operation" type="hidden" value={restore ? "restore" : "mark"} />
      <button className="min-h-11 px-3 text-sm font-semibold text-harbor underline disabled:opacity-60" disabled={pending} onClick={(event) => selectVisibleEvents(event.currentTarget)} type="button">
        اختيار كل الأحداث المتاحة في الصفحة
      </button>
      <button className="min-h-11 rounded-xl border border-line px-4 text-sm font-bold text-tide disabled:opacity-60" disabled={pending} type="submit">
        {restore ? "إعادة المختار لسجل النشاط" : "تصنيف المختار كنشاط ديمو"}
      </button>
      {state.message ? <p className={state.success ? "text-sm text-tide" : "text-sm text-coral"} role={state.success ? "status" : "alert"}>{state.message}</p> : null}
    </form>
  );
}
