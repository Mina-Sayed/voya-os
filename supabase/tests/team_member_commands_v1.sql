-- Voya OS V1 team authorization and last-owner checks.
\set ON_ERROR_STOP on

DO $$
BEGIN
  IF to_regprocedure('public.change_organization_member_role(uuid,uuid,text,uuid)') IS NULL
    OR to_regprocedure('public.suspend_organization_member(uuid,uuid,text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'team lifecycle RPCs are missing';
  END IF;
  IF has_table_privilege('authenticated', 'public.organization_memberships', 'UPDATE') THEN
    RAISE EXCEPTION 'browser role must not update memberships directly';
  END IF;
END;
$$;

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
SELECT set_config('request.jwt.claim.email', 'owner@example.test', false);
SELECT set_config('request.jwt.claim.aal', 'aal2', false);

DO $$
DECLARE owner_membership uuid;
BEGIN
  SELECT id INTO owner_membership FROM public.organization_memberships
  WHERE organization_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' AND user_id = '11111111-1111-1111-1111-111111111111';
  BEGIN
    PERFORM public.change_organization_member_role('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', owner_membership, 'viewer', NULL);
    RAISE EXCEPTION 'last owner was downgraded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.suspend_organization_member('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', owner_membership, 'اختبار', NULL);
    RAISE EXCEPTION 'last owner was suspended';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.remove_organization_member('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', owner_membership, 'اختبار', NULL);
    RAISE EXCEPTION 'last owner was removed';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;

SELECT public.invite_organization_member(
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'operator@example.test', 'operator', repeat('a', 64), NULL
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.list_organization_invitations('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') AS invitation
    WHERE invitation.normalized_email = 'operator@example.test'
      AND invitation.role = 'operator'
  ) THEN
    RAISE EXCEPTION 'canonical operator invitation was not stored';
  END IF;
END;
$$;

RESET ROLE;

INSERT INTO auth.users (id, email, email_confirmed_at)
VALUES ('66666666-6666-4666-8666-666666666666', 'accepted@example.test', timezone('utc', now()))
ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, email_confirmed_at = EXCLUDED.email_confirmed_at;

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
SELECT set_config('request.jwt.claim.email', 'owner@example.test', false);

DO $$
DECLARE
  invitation_id uuid;
  invitation_token text := repeat('c', 64);
  invited_user uuid := '66666666-6666-4666-8666-666666666666';
  accepted_membership uuid;
BEGIN
  invitation_id := public.invite_organization_member(
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'accepted@example.test', 'operator', invitation_token, NULL
  );
  PERFORM set_config('request.jwt.claim.sub', invited_user::text, false);
  PERFORM set_config('request.jwt.claim.email', 'accepted@example.test', false);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', false);
  SELECT membership_id INTO accepted_membership
  FROM public.accept_organization_invitation(invitation_token, NULL);

  IF accepted_membership IS NULL
    OR (SELECT role FROM public.list_organization_members('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') WHERE id = accepted_membership) <> 'operations' THEN
    RAISE EXCEPTION 'operator invitation acceptance did not create the operations runtime membership';
  END IF;
END;
$$;
RESET ROLE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.organization_invitations
    WHERE normalized_email = 'accepted@example.test' AND status = 'accepted'
  ) THEN
    RAISE EXCEPTION 'accepted invitation was not marked accepted';
  END IF;
END;
$$;

-- An ambiguous or disabled send remains reviewable without changing invitation acceptance.
BEGIN;
INSERT INTO public.outbox_events (
  organization_id, event_type, schema_version, dedupe_key, payload, state, last_error_code
)
SELECT invitation.organization_id, 'member.invitation.resent', 1,
  'team-invitation-review-test:' || invitation.id::text,
  jsonb_build_object('invitation_id', invitation.id), 'needs_review', 'email_delivery_disabled'
FROM public.organization_invitations AS invitation
WHERE invitation.organization_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  AND invitation.normalized_email = 'operator@example.test';

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
SELECT set_config('request.jwt.claim.aal', 'aal2', true);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.list_organization_invitations('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') AS invitation
    WHERE invitation.normalized_email = 'operator@example.test'
      AND invitation.status = 'pending' AND invitation.delivery_status = 'needs_review'
  ) THEN
    RAISE EXCEPTION 'an invite needing email review must remain pending for acceptance';
  END IF;

  BEGIN
    PERFORM public.list_organization_invitations('99999999-9999-4999-8999-999999999999');
    RAISE EXCEPTION 'a caller without an organization membership could list invitations';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  PERFORM set_config('request.jwt.claim.aal', 'aal1', true);
  BEGIN
    PERFORM public.list_organization_invitations('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
    RAISE EXCEPTION 'a caller without AAL2 could list invitations';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;
ROLLBACK;

BEGIN;
UPDATE public.organization_invitations
SET created_at = now() - interval '2 days', expires_at = now() - interval '1 day'
WHERE organization_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  AND normalized_email = 'operator@example.test';

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
SELECT set_config('request.jwt.claim.aal', 'aal2', true);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.list_organization_invitations('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') AS invitation
    WHERE invitation.normalized_email = 'operator@example.test'
      AND invitation.status = 'expired'
  ) THEN
    RAISE EXCEPTION 'expired invitation still appears pending';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.list_organization_invitations('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') AS invitation
    WHERE invitation.normalized_email = 'accepted@example.test'
      AND invitation.status = 'accepted'
  ) THEN
    RAISE EXCEPTION 'invitation projection lost accepted status';
  END IF;
END;
$$;
RESET ROLE;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.organization_invitations
    WHERE organization_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
      AND normalized_email = 'operator@example.test'
      AND status = 'pending'
  ) THEN
    RAISE EXCEPTION 'listing changed the stored invitation state';
  END IF;
END;
$$;
ROLLBACK;

SELECT 'team member V1 tests passed' AS result;
