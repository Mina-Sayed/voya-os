BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (VALUES ('bookings'), ('clients'), ('organization_memberships'), ('organizations'),
      ('profiles'), ('properties'), ('property_images'), ('property_v1_command_idempotency')) AS workspace_table(name)
    WHERE has_table_privilege('authenticated', format('public.%I', workspace_table.name), 'TRUNCATE')
  ) THEN
    RAISE EXCEPTION 'authenticated can truncate a workspace table';
  END IF;
END;
$$;

-- authenticated holds no direct SELECT grant on clients today, so the AAL2
-- clause is defense in depth if that grant is ever restored; assert the
-- policy text itself carries it, like bookings and properties.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'clients'
      AND policyname = 'clients_read_member'
      AND qual LIKE '%aal2%'
      AND qual LIKE '%current_user_has_active_membership%'
  ) THEN
    RAISE EXCEPTION 'clients_read_member must require membership and an AAL2 session';
  END IF;
END;
$$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
SELECT set_config('request.jwt.claim.aal', 'aal1', true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.bookings) THEN
    RAISE EXCEPTION 'AAL1 can read a booking row';
  END IF;

  PERFORM set_config('request.jwt.claim.aal', 'aal2', true);
  IF NOT EXISTS (
    SELECT 1 FROM public.bookings WHERE organization_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  ) THEN
    RAISE EXCEPTION 'AAL2 booking reads broke for an active member';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.bookings WHERE organization_id <> 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  ) THEN
    RAISE EXCEPTION 'AAL2 booking reads are missing the organization restriction';
  END IF;
END;
$$;

ROLLBACK;
