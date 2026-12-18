-- Keep invitation acceptance separate from the latest attempt to send its email.
CREATE OR REPLACE FUNCTION public.list_organization_invitations(p_organization_id uuid)
RETURNS TABLE (
  id uuid, normalized_email text, role text, status text, expires_at timestamptz,
  created_at timestamptz, accepted_at timestamptz, delivery_status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
BEGIN
  PERFORM public.require_workspace_aal2_v1();

  RETURN QUERY
  SELECT invitation.id, invitation.normalized_email, invitation.role,
    CASE
      WHEN invitation.status = 'pending' AND invitation.expires_at <= now() THEN 'expired'
      ELSE invitation.status
    END,
    invitation.expires_at, invitation.created_at, invitation.accepted_at,
    CASE
      WHEN invitation.delivery_status = 'pending' AND delivery.state = 'needs_review'
        THEN 'needs_review'
      ELSE invitation.delivery_status
    END
  FROM public.list_organization_invitations_without_workspace_aal2(p_organization_id) AS invitation
  LEFT JOIN LATERAL (
    SELECT event.state
    FROM public.outbox_events AS event
    WHERE event.organization_id = p_organization_id
      AND event.event_type IN ('organization.invitation.send_requested', 'member.invitation.resent')
      AND event.payload ->> 'invitation_id' = invitation.id::text
    ORDER BY event.created_at DESC, event.id DESC
    LIMIT 1
  ) AS delivery ON true
  ORDER BY invitation.created_at DESC, invitation.id DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_organization_invitations(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_organization_invitations(uuid) TO authenticated;
