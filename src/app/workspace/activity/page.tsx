import { isSupportedTimezone } from "@/domain/time/timezone-contract";
import { requireWorkspaceMembership } from "@/features/auth/require-workspace-membership";
import { throwWorkspaceOperationError } from "@/features/auth/workspace-context";
import { AuditActivityPage, type AuditActivityFilters, type AuditActivityItem, type AuditMemberOption } from "@/features/audit/audit-activity-page";
import { WorkspaceShell } from "@/features/workspace/workspace-shell";
import { readOrganizationTimezone } from "@/lib/organizations/organization-timezone";
import { createServerSupabaseClient } from "@/lib/supabase/server-auth";

import { setAuditDemoAction } from "./actions";

type SearchParams = Readonly<Record<string, string | string[] | undefined>>;
type ServerSupabaseClient = Awaited<ReturnType<typeof createServerSupabaseClient>>;

type AuditRow = Readonly<{
  id: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  actor_type: string;
  actor_membership_id: string | null;
  actor_display_name: string;
  outcome: AuditActivityItem["outcome"];
  reason_code: string | null;
  before_delta: Record<string, unknown> | null;
  after_delta: Record<string, unknown> | null;
  created_at: string;
  is_demo: boolean;
  can_classify_demo: boolean;
}>;

type MemberRow = Readonly<{ id: string; display_name: string; role: string; status: string }>;

function firstParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return "";
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ? "" : value;
}

function validUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value) ? value : "";
}

function validFilter(value: string, maxLength: number) {
  return value.trim().slice(0, maxLength);
}

function parseFilters(searchParams: SearchParams, canManageDemo: boolean): AuditActivityFilters {
  const from = validDate(firstParam(searchParams.from));
  const to = validDate(firstParam(searchParams.to));
  const reverseRange = from !== "" && to !== "" && from > to;
  return {
    from: reverseRange ? to : from,
    to: reverseRange ? from : to,
    actorMembershipId: validUuid(validFilter(firstParam(searchParams.member), 80)),
    action: validFilter(firstParam(searchParams.action), 160),
    resourceType: validFilter(firstParam(searchParams.resource), 120),
    demoView: canManageDemo && firstParam(searchParams.demo) === "only" ? "only" : "exclude",
  };
}

async function loadAuditActivity(client: ServerSupabaseClient, organizationId: string, filters: AuditActivityFilters, timeZone: string) {
  const { data, error } = await client.rpc("list_audit_activity_workspace_v1", {
    p_organization_id: organizationId,
    p_limit: 100,
    // The RPC accepts timestamptz. PostgreSQL applies the timezone's DST rules
    // and the inclusive end bound retains all six fractional digits.
    p_from: filters.from ? `${filters.from} 00:00:00 ${timeZone}` : null,
    p_to: filters.to ? `${filters.to} 23:59:59.999999 ${timeZone}` : null,
    p_actor_membership_id: filters.actorMembershipId || null,
    p_action: filters.action || null,
    p_resource_type: filters.resourceType || null,
    p_demo_view: filters.demoView,
  });
  if (error) throwWorkspaceOperationError("workspace.read", error);
  return ((data ?? []) as AuditRow[]).map((item) => ({
    id: item.id,
    action: item.action,
    resourceType: item.resource_type,
    resourceId: item.resource_id,
    actorType: item.actor_type,
    actorMembershipId: item.actor_membership_id,
    actorDisplayName: item.actor_display_name,
    outcome: item.outcome,
    reasonCode: item.reason_code,
    beforeDelta: item.before_delta,
    afterDelta: item.after_delta,
    createdAt: item.created_at,
    isDemo: item.is_demo,
    canClassifyDemo: item.can_classify_demo,
  })) satisfies AuditActivityItem[];
}

async function loadAuditMembers(client: ServerSupabaseClient, organizationId: string) {
  const { data, error } = await client.rpc("list_organization_members", { p_organization_id: organizationId });
  if (error) throwWorkspaceOperationError("workspace.members.read", error);
  return ((data ?? []) as MemberRow[]).map((member) => ({ id: member.id, displayName: member.display_name, role: member.role, status: member.status })) satisfies AuditMemberOption[];
}

export default async function AuditActivityWorkspacePage({ searchParams }: Readonly<{ searchParams: Promise<SearchParams> }>) {
  const membership = await requireWorkspaceMembership(new Set(["owner", "manager", "sales_agent", "operations", "accountant"]));
  const canManageDemo = membership.role === "owner";
  const filters = parseFilters(await searchParams, canManageDemo);
  const client = await createServerSupabaseClient();
  const [timeZone, members] = await Promise.all([
    readOrganizationTimezone(client, membership.organizationId).catch((error: unknown) => {
      throwWorkspaceOperationError("workspace.organization.read", error);
    }),
    loadAuditMembers(client, membership.organizationId),
  ]);
  if (!timeZone || !isSupportedTimezone(timeZone)) {
    throwWorkspaceOperationError("workspace.organization.read", new Error("Organization timezone is unavailable."));
  }
  const events = await loadAuditActivity(client, membership.organizationId, filters, timeZone);
  return <WorkspaceShell activeHref="/workspace/activity" organizationName={membership.organizationName} role={membership.role}>
    <AuditActivityPage events={events} filters={filters} members={members} timeZone={timeZone} setDemo={canManageDemo ? setAuditDemoAction : undefined} />
  </WorkspaceShell>;
}
