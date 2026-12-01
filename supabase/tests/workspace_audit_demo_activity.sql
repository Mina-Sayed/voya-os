\set ON_ERROR_STOP on
BEGIN;

DO $$
BEGIN
  IF has_table_privilege('authenticated', 'public.audit_event_demo_marks', 'SELECT, INSERT, UPDATE, DELETE')
     OR has_function_privilege('anon', 'public.set_audit_events_demo_v1(uuid, uuid[], boolean)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.list_audit_activity_workspace_v1(uuid, integer, timestamptz, timestamptz, uuid, text, text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'demo activity grants are unsafe';
  END IF;
END;
$$;

INSERT INTO auth.users (id, email) VALUES
 ('a0d17000-0000-4000-8000-000000000001', 'audit-demo-owner@example.test'),
 ('a0d17000-0000-4000-8000-000000000002', 'audit-demo-manager@example.test');
INSERT INTO public.organizations (id, name, slug) VALUES
 ('a0d17000-0000-4000-8000-000000000011', 'Audit demo A', 'audit-demo-a'),
 ('a0d17000-0000-4000-8000-000000000012', 'Audit demo B', 'audit-demo-b');
INSERT INTO public.organization_memberships (organization_id, user_id, role, status) VALUES
 ('a0d17000-0000-4000-8000-000000000011', 'a0d17000-0000-4000-8000-000000000001', 'owner', 'active'),
 ('a0d17000-0000-4000-8000-000000000011', 'a0d17000-0000-4000-8000-000000000002', 'manager', 'active');

INSERT INTO public.audit_events (id, organization_id, action, resource_type, actor_type, outcome, created_at, resource_id)
SELECT id::uuid, organization_id::uuid, action, resource_type, 'system', outcome, created_at::timestamptz, gen_random_uuid()
FROM (VALUES
 ('a0d17000-0000-4000-8000-000000000021', 'a0d17000-0000-4000-8000-000000000011', 'property.created', 'property', 'success', '2026-10-28T04:00:00Z'),
 ('a0d17000-0000-4000-8000-000000000022', 'a0d17000-0000-4000-8000-000000000011', 'property.updated', 'property', 'success', '2026-10-28T03:00:00Z'),
 ('a0d17000-0000-4000-8000-000000000023', 'a0d17000-0000-4000-8000-000000000012', 'property.created', 'property', 'success', '2026-10-28T04:00:00Z'),
 ('a0d17000-0000-4000-8000-000000000024', 'a0d17000-0000-4000-8000-000000000011', 'member.role_changed', 'organization_membership', 'success', '2026-10-28T04:00:00Z'),
 ('a0d17000-0000-4000-8000-000000000025', 'a0d17000-0000-4000-8000-000000000011', 'property.deleted', 'property', 'denied', '2026-10-28T02:00:00Z')
) AS fixture(id, organization_id, action, resource_type, outcome, created_at);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'a0d17000-0000-4000-8000-000000000001', true);
SELECT set_config('request.jwt.claim.aal', 'aal2', true);

DO $$
DECLARE
  tenant uuid := 'a0d17000-0000-4000-8000-000000000011';
  demo_id uuid := 'a0d17000-0000-4000-8000-000000000021';
  real_id uuid := 'a0d17000-0000-4000-8000-000000000022';
  foreign_id uuid := 'a0d17000-0000-4000-8000-000000000023';
  protected_id uuid := 'a0d17000-0000-4000-8000-000000000024';
  denied_id uuid := 'a0d17000-0000-4000-8000-000000000025';
BEGIN
  BEGIN
    PERFORM public.set_audit_events_demo_v1(tenant, ARRAY[demo_id, foreign_id], true);
    RAISE EXCEPTION 'cross-tenant batch accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.set_audit_events_demo_v1(tenant, ARRAY[protected_id], true);
    RAISE EXCEPTION 'membership event was classified';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.set_audit_events_demo_v1(tenant, ARRAY[denied_id], true);
    RAISE EXCEPTION 'denied event was classified';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  IF public.set_audit_events_demo_v1(tenant, ARRAY[demo_id, demo_id], true) <> 1 THEN
    RAISE EXCEPTION 'duplicate selection did not mark precisely one event';
  END IF;
  IF public.set_audit_events_demo_v1(tenant, ARRAY[demo_id], true) <> 0 THEN
    RAISE EXCEPTION 'retry should be a no-op';
  END IF;

  IF (SELECT id FROM public.list_audit_activity_workspace_v1(tenant, 1, p_resource_type => 'property')) IS DISTINCT FROM real_id THEN
    RAISE EXCEPTION 'demo filter must apply before the result limit';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.list_audit_activity_workspace_v1(tenant, p_demo_view => 'only')
    WHERE id = demo_id AND is_demo AND can_classify_demo) THEN
    RAISE EXCEPTION 'owner demo view does not return the marked event';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.list_audit_activity_workspace_v1(tenant) WHERE id = protected_id) THEN
    RAISE EXCEPTION 'membership event disappeared';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', 'a0d17000-0000-4000-8000-000000000002', true);
  IF EXISTS (SELECT 1 FROM public.list_audit_activity_workspace_v1(tenant) WHERE id = demo_id OR can_classify_demo) THEN
    RAISE EXCEPTION 'manager workspace view leaked demo events or classification controls';
  END IF;
  BEGIN
    PERFORM public.list_audit_activity_workspace_v1(tenant, p_demo_view => 'only');
    RAISE EXCEPTION 'manager received owner demo view';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.set_audit_events_demo_v1(tenant, ARRAY[demo_id], false);
    RAISE EXCEPTION 'manager restored a demo event';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  PERFORM set_config('request.jwt.claim.sub', 'a0d17000-0000-4000-8000-000000000001', true);
  PERFORM set_config('request.jwt.claim.aal', 'aal1', true);
  BEGIN
    PERFORM public.set_audit_events_demo_v1(tenant, ARRAY[demo_id], false);
    RAISE EXCEPTION 'AAL1 owner restored a demo event';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claim.aal', 'aal2', true);

  IF public.set_audit_events_demo_v1(tenant, ARRAY[demo_id], false) <> 1 THEN
    RAISE EXCEPTION 'owner failed to restore the event';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.list_audit_activity_workspace_v1(tenant) WHERE id = demo_id AND NOT is_demo)
    OR (SELECT count(*) FROM public.list_audit_activity_workspace_v1(tenant) WHERE action IN ('audit.demo_marked', 'audit.demo_restored')) <> 2 THEN
    RAISE EXCEPTION 'classification did not preserve and audit the original event';
  END IF;
END;
$$;

ROLLBACK;
