"use server";

import { revalidatePath } from "next/cache";
import { loadActionWorkspaceMembership, reportWorkspaceActionFailure } from "@/features/auth/workspace-context";
import type { AuditDemoActionState } from "@/features/audit/audit-demo-selection-form";
import { createServerSupabaseClient } from "@/lib/supabase/server-auth";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export async function setAuditDemoAction(_previous: AuditDemoActionState, form: FormData): Promise<AuditDemoActionState> {
  const ids = form.getAll("eventId");
  const operation = form.get("operation");
  if (!ids.length || ids.length > 100 || !ids.every((id): id is string => typeof id === "string" && uuidPattern.test(id))
    || (operation !== "mark" && operation !== "restore")) {
    return { success: false, message: "اختار حدثًا واحدًا على الأقل من القائمة." };
  }

  try {
    const membership = await loadActionWorkspaceMembership();
    if (membership?.role !== "owner") return { success: false, message: "تصنيف نشاط الديمو متاح لمالك المؤسسة فقط." };

    const client = await createServerSupabaseClient();
    const { data, error } = await client.rpc("set_audit_events_demo_v1", {
      p_organization_id: membership.organizationId,
      p_event_ids: ids,
      p_is_demo: operation === "mark",
    });
    if (error) {
      if (error.code === "42501" || error.code === "22023") {
        return { success: false, message: "بعض الأحداث المختارة غير متاحة للتصنيف. حدّث الصفحة وحاول مرة أخرى." };
      }
      reportWorkspaceActionFailure("workspace.audit.demo", error);
      return { success: false, message: "تعذر حفظ التصنيف الآن." };
    }

    revalidatePath("/workspace/activity");
    return { success: true, message: data === 0 ? "التصنيف محدّث بالفعل." : operation === "mark" ? "تم تصنيف الأحداث المختارة كنشاط ديمو." : "تمت إعادة الأحداث المختارة إلى سجل النشاط." };
  } catch (error) {
    reportWorkspaceActionFailure("workspace.audit.demo", error);
    return { success: false, message: "تعذر حفظ التصنيف الآن." };
  }
}
