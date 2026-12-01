-- Demo suppression is a workspace view preference. Audit events remain append-only.
CREATE TABLE public.audit_event_demo_marks (
  organization_id uuid NOT NULL,
  audit_event_id uuid NOT NULL,
  PRIMARY KEY (organization_id, audit_event_id),
  FOREIGN KEY (organization_id, audit_event_id)
    REFERENCES public.audit_events (organization_id, id) ON DELETE RESTRICT
);

ALTER TABLE public.audit_event_demo_marks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_event_demo_marks FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.audit_event_demo_marks FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.is_audit_demo_candidate_v1(p_resource_type text, p_outcome text)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT p_outcome = 'success' AND p_resource_type IN (
    'property', 'property_owner', 'property_image', 'property_ownership_period',
    'booking', 'availability_block', 'lead', 'client', 'operations_task',
    'fleet_vehicle', 'fleet_driver', 'transport_request',
    'ai_run', 'ai_data_entry_draft', 'ai_data_entry_input',
    'whatsapp_message_event', 'whatsapp_conversation', 'whatsapp_reply_draft'
  );
$$;

REVOKE ALL ON FUNCTION public.is_audit_demo_candidate_v1(text, text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.list_audit_activity_workspace_v1(
  p_organization_id uuid,
  p_limit integer DEFAULT 50,
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_actor_membership_id uuid DEFAULT NULL,
  p_action text DEFAULT NULL,
  p_resource_type text DEFAULT NULL,
  p_demo_view text DEFAULT 'exclude'
)
RETURNS TABLE (
  id uuid,
  action text,
  resource_type text,
  resource_id uuid,
  actor_type text,
  actor_membership_id uuid,
  actor_display_name text,
  outcome text,
  reason_code text,
  before_delta jsonb,
  after_delta jsonb,
  created_at timestamptz,
  is_demo boolean,
  can_classify_demo boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor_membership_id uuid;
  v_actor_role text;
  v_action text := NULLIF(btrim(p_action), '');
  v_resource_type text := NULLIF(btrim(p_resource_type), '');
BEGIN
  PERFORM public.require_workspace_aal2_v1();
  IF p_demo_view IS NULL OR p_demo_view NOT IN ('exclude', 'only') THEN
    RAISE EXCEPTION 'invalid audit demo filter' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
    OR (p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to)
    OR char_length(coalesce(v_action, '')) > 160
    OR char_length(coalesce(v_resource_type, '')) > 120 THEN
    RAISE EXCEPTION 'audit activity filter is invalid' USING ERRCODE = '22023';
  END IF;

  SELECT membership.id, membership.role INTO v_actor_membership_id, v_actor_role
  FROM public.organization_memberships AS membership
  WHERE membership.organization_id = p_organization_id
    AND membership.user_id = auth.uid()
    AND membership.status = 'active';
  IF v_actor_membership_id IS NULL OR v_actor_role NOT IN ('owner', 'manager', 'sales_agent', 'operations', 'accountant') THEN
    RAISE EXCEPTION 'audit activity read is not permitted' USING ERRCODE = '42501';
  END IF;

  IF p_demo_view = 'only' AND v_actor_role <> 'owner' THEN
    RAISE EXCEPTION 'demo activity view is not permitted' USING ERRCODE = '42501';
  END IF;
  IF p_actor_membership_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.organization_memberships AS membership
    WHERE membership.organization_id = p_organization_id
      AND membership.id = p_actor_membership_id
  ) THEN
    RAISE EXCEPTION 'audit actor filter is invalid' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT audit.id,
    audit.action,
    audit.resource_type,
    audit.resource_id,
    audit.actor_type,
    audit.actor_membership_id,
    CASE WHEN audit.actor_type = 'system' THEN 'النظام' ELSE COALESCE(profile.display_name, 'عضو') END,
    audit.outcome,
    audit.reason_code,
    audit.before_delta,
    audit.after_delta,
    audit.created_at,
    demo.audit_event_id IS NOT NULL,
    v_actor_role = 'owner' AND public.is_audit_demo_candidate_v1(audit.resource_type, audit.outcome)
  FROM public.audit_events AS audit
  LEFT JOIN public.audit_event_demo_marks AS demo
    ON demo.organization_id = audit.organization_id AND demo.audit_event_id = audit.id
  LEFT JOIN public.organization_memberships AS actor_membership
    ON actor_membership.organization_id = audit.organization_id
   AND actor_membership.id = audit.actor_membership_id
  LEFT JOIN public.profiles AS profile
    ON profile.id = actor_membership.user_id
  WHERE audit.organization_id = p_organization_id
    AND (v_actor_role IN ('owner', 'manager')
      OR (v_actor_role IN ('sales_agent', 'operations') AND audit.actor_membership_id = v_actor_membership_id)
      OR (v_actor_role = 'accountant' AND audit.action ~ '^(payment|expense|commission|settlement)[.]'))
    AND (demo.audit_event_id IS NOT NULL) = (p_demo_view = 'only')
    AND (p_from IS NULL OR audit.created_at >= p_from)
    AND (p_to IS NULL OR audit.created_at <= p_to)
    AND (p_actor_membership_id IS NULL OR audit.actor_membership_id = p_actor_membership_id)
    AND (v_action IS NULL OR audit.action = v_action)
    AND (v_resource_type IS NULL OR audit.resource_type = v_resource_type)
  ORDER BY audit.created_at DESC, audit.id DESC
  LIMIT p_limit;
END;
$$;


REVOKE ALL ON FUNCTION public.list_audit_activity_workspace_v1(uuid, integer, timestamptz, timestamptz, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_audit_activity_workspace_v1(uuid, integer, timestamptz, timestamptz, uuid, text, text, text) TO authenticated;

CREATE FUNCTION public.set_audit_events_demo_v1(
  p_organization_id uuid, p_event_ids uuid[], p_is_demo boolean
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_actor uuid;
  v_event_ids uuid[];
  v_changed_ids uuid[];
BEGIN
  PERFORM public.require_workspace_aal2_v1();

  SELECT membership.id INTO v_actor
  FROM public.organization_memberships AS membership
  JOIN public.organizations AS organization
    ON organization.id = membership.organization_id AND organization.status = 'active'
  WHERE membership.organization_id = p_organization_id AND membership.user_id = auth.uid()
    AND membership.status = 'active' AND membership.role = 'owner'
  FOR SHARE OF membership;

  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'demo classification is not permitted' USING ERRCODE = '42501';
  END IF;
  IF p_is_demo IS NULL OR p_event_ids IS NULL OR cardinality(p_event_ids) NOT BETWEEN 1 AND 100
    OR EXISTS (SELECT 1 FROM unnest(p_event_ids) AS input(id) WHERE input.id IS NULL) THEN
    RAISE EXCEPTION 'invalid audit event selection' USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(DISTINCT input.id ORDER BY input.id) INTO v_event_ids FROM unnest(p_event_ids) AS input(id);
  IF (SELECT count(*) FROM public.audit_events AS audit
      WHERE audit.organization_id = p_organization_id AND audit.id = ANY(v_event_ids)
        AND public.is_audit_demo_candidate_v1(audit.resource_type, audit.outcome)) <> cardinality(v_event_ids) THEN
    RAISE EXCEPTION 'selected audit events are unavailable for demo classification' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('audit-demo:' || p_organization_id::text, 0));
  IF p_is_demo THEN
    WITH changed AS (
      INSERT INTO public.audit_event_demo_marks (organization_id, audit_event_id)
      SELECT p_organization_id, input.id FROM unnest(v_event_ids) AS input(id)
      ON CONFLICT DO NOTHING
      RETURNING audit_event_id
    )
    SELECT array_agg(audit_event_id ORDER BY audit_event_id) INTO v_changed_ids FROM changed;
  ELSE
    WITH changed AS (
      DELETE FROM public.audit_event_demo_marks
      WHERE organization_id = p_organization_id AND audit_event_id = ANY(v_event_ids)
      RETURNING audit_event_id
    )
    SELECT array_agg(audit_event_id ORDER BY audit_event_id) INTO v_changed_ids FROM changed;
  END IF;

  IF v_changed_ids IS NULL THEN
    RETURN 0;
  END IF;

  INSERT INTO public.audit_events (
    organization_id, actor_type, actor_membership_id, action, resource_type, resource_id, outcome, after_delta
  ) VALUES (
    p_organization_id, 'user', v_actor,
    CASE WHEN p_is_demo THEN 'audit.demo_marked' ELSE 'audit.demo_restored' END,
    'audit_demo_classification', p_organization_id, 'success',
    jsonb_build_object('event_ids', v_changed_ids, 'is_demo', p_is_demo)
  );
  RETURN cardinality(v_changed_ids);
END;
$$;

REVOKE ALL ON FUNCTION public.set_audit_events_demo_v1(uuid, uuid[], boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_audit_events_demo_v1(uuid, uuid[], boolean) TO authenticated;
