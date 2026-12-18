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

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
SELECT set_config('request.jwt.claim.aal', 'aal1', true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.bookings) THEN
    RAISE EXCEPTION 'AAL1 can read a booking row';
  END IF;
  IF EXISTS (SELECT 1 FROM public.clients) THEN
    RAISE EXCEPTION 'AAL1 can read a client row';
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
  IF NOT EXISTS (
    SELECT 1 FROM public.clients WHERE organization_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  ) THEN
    RAISE EXCEPTION 'AAL2 client reads broke for an active member';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.clients WHERE organization_id <> 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  ) THEN
    RAISE EXCEPTION 'AAL2 client reads are missing the organization restriction';
  END IF;
END;
$$;

ROLLBACK;
