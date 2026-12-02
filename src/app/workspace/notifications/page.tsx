import { requireWorkspaceMembership } from "@/features/auth/require-workspace-membership";
import { throwWorkspaceOperationError } from "@/features/auth/workspace-context";
import { NotificationsPage, type NotificationItem } from "@/features/notifications/notifications-page";
import { WorkspaceShell } from "@/features/workspace/workspace-shell";
import { readOrganizationTimezone } from "@/lib/organizations/organization-timezone";
import { createServerSupabaseClient } from "@/lib/supabase/server-auth";
import { markNotificationReadAction } from "./actions";

type NotificationRow = Readonly<{
  id: string;
  category: NotificationItem["category"];
  title: string;
  body: string;
  read_at: string | null;
  created_at: string;
}>;

export default async function NotificationsWorkspacePage() {
  const membership = await requireWorkspaceMembership();
  const client = await createServerSupabaseClient();
  const [result, timeZone] = await Promise.all([
    client.rpc("list_my_notifications", { p_organization_id: membership.organizationId, p_limit: 50 }),
    readOrganizationTimezone(client, membership.organizationId).catch((error: unknown) => {
      throwWorkspaceOperationError("workspace.organization.read", error);
    }),
  ]);
  if (result.error) throwWorkspaceOperationError("workspace.read", result.error);
  if (!timeZone) throwWorkspaceOperationError("workspace.organization.read", new Error("Organization timezone is unavailable."));

  const notifications = ((result.data ?? []) as NotificationRow[]).map((item) => ({
    id: item.id,
    category: item.category,
    title: item.title,
    body: item.body,
    readAt: item.read_at,
    createdAt: item.created_at,
  }));
  return (
    <WorkspaceShell activeHref="/workspace/notifications" organizationName={membership.organizationName} role={membership.role}>
      <NotificationsPage markRead={markNotificationReadAction} notifications={notifications} timeZone={timeZone} />
    </WorkspaceShell>
  );
}
