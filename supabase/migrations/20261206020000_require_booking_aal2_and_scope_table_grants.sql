REVOKE TRUNCATE ON TABLE
  public.bookings,
  public.clients,
  public.organization_memberships,
  public.organizations,
  public.profiles,
  public.properties,
  public.property_images,
  public.property_v1_command_idempotency
FROM authenticated;

ALTER POLICY bookings_read_member ON public.bookings
  USING (
    public.current_user_has_active_membership(organization_id)
    AND (SELECT auth.jwt() ->> 'aal') = 'aal2'
  );

-- Client records carry the same sensitivity as bookings and properties, and
-- MFA is mandatory for every workspace role, so direct client reads require
-- an AAL2 session too. Membership alone is not enough.
ALTER POLICY clients_read_member ON public.clients
  USING (
    public.current_user_has_active_membership(organization_id)
    AND (SELECT auth.jwt() ->> 'aal') = 'aal2'
  );
