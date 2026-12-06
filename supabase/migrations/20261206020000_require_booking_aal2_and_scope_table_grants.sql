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
