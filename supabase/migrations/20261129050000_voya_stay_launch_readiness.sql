-- Page the public catalog and apply the exact-slug filter before the row limit.
CREATE FUNCTION public.query_voya_stay_public_catalog_v2(
  p_destination text,
  p_check_in date,
  p_check_out date,
  p_guests integer,
  p_bedrooms integer,
  p_after_slug text,
  p_exact_slug text
)
RETURNS TABLE (
  slug text,
  title text,
  description text,
  area_label text,
  bedrooms integer,
  max_guests integer,
  amenities text[],
  image_paths text[],
  advisory_available boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF (p_check_in IS NULL) <> (p_check_out IS NULL)
    OR (p_check_in IS NOT NULL AND p_check_in >= p_check_out)
    OR (p_check_in IS NOT NULL AND p_check_in < current_date)
    OR (p_guests IS NOT NULL AND p_guests NOT BETWEEN 1 AND 50)
    OR (p_bedrooms IS NOT NULL AND p_bedrooms NOT BETWEEN 0 AND 100)
    OR (p_destination IS NOT NULL AND char_length(btrim(p_destination)) > 100)
    OR (p_after_slug IS NOT NULL AND p_after_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$')
    OR char_length(p_after_slug) > 80 OR char_length(p_exact_slug) > 80 THEN
    RAISE EXCEPTION 'public search criteria are invalid' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT listing.slug, listing.title, listing.description, listing.area_label,
    listing.bedrooms, listing.max_guests, listing.amenities,
    coalesce(array_agg(image.storage_path ORDER BY image.position)
      FILTER (WHERE image.storage_path IS NOT NULL), ARRAY[]::text[]),
    CASE WHEN p_check_in IS NULL THEN NULL::boolean ELSE NOT EXISTS (
      SELECT 1 FROM public.property_occupancies AS occupancy
      WHERE occupancy.organization_id = listing.organization_id
        AND occupancy.property_id = listing.property_id
        AND daterange(occupancy.start_date, occupancy.end_date, '[)')
          && daterange(p_check_in, p_check_out, '[)')
    ) END
  FROM public.voya_stay_storefront_config AS config
  -- A suspended tenant must fail closed on the public read path exactly as it
  -- already does on publication. An inner join (not a WHERE predicate) keeps
  -- the behavior identical when the configured organization is missing.
  JOIN public.organizations AS organization_record
    ON organization_record.id = config.organization_id
    AND organization_record.status = 'active'
  JOIN public.voya_stay_public_listings AS listing
    ON listing.organization_id = config.organization_id AND listing.status = 'published'
  JOIN public.properties AS property_record
    ON property_record.organization_id = listing.organization_id
    AND property_record.id = listing.property_id
    AND property_record.status = 'active'
  LEFT JOIN public.voya_stay_public_listing_images AS image
    ON image.organization_id = listing.organization_id AND image.listing_id = listing.id
  WHERE config.singleton = true AND config.storefront_enabled = true
    AND config.organization_id IS NOT NULL
    AND (p_destination IS NULL OR strpos(lower(listing.area_label), lower(btrim(p_destination))) > 0)
    AND (p_after_slug IS NULL OR listing.slug COLLATE "C" > p_after_slug COLLATE "C")
    AND (p_exact_slug IS NULL OR listing.slug = p_exact_slug)
    AND (p_guests IS NULL OR listing.max_guests >= p_guests)
    AND (p_bedrooms IS NULL OR listing.bedrooms >= p_bedrooms)
  GROUP BY listing.organization_id, listing.id, listing.slug, listing.title,
    listing.description, listing.area_label, listing.bedrooms, listing.max_guests,
    listing.amenities, listing.published_at
  ORDER BY listing.slug COLLATE "C"
  LIMIT 25;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_voya_stay_public_listing_v1(
  p_slug text,
  p_check_in date DEFAULT NULL,
  p_check_out date DEFAULT NULL
)
RETURNS TABLE (
  slug text,
  title text,
  description text,
  area_label text,
  bedrooms integer,
  max_guests integer,
  amenities text[],
  image_paths text[],
  advisory_available boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF p_slug IS NULL OR char_length(p_slug) > 80 OR p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'public listing slug is invalid' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT listing.slug, listing.title, listing.description, listing.area_label,
    listing.bedrooms, listing.max_guests, listing.amenities, listing.image_paths,
    listing.advisory_available
  FROM public.query_voya_stay_public_catalog_v2(NULL, p_check_in, p_check_out, NULL, NULL, NULL, p_slug) AS listing;
END;
$$;

REVOKE ALL ON FUNCTION public.query_voya_stay_public_catalog_v2(text, date, date, integer, integer, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.query_voya_stay_public_catalog_v2(text, date, date, integer, integer, text, text) TO service_role;

-- Rate limits are shared by every application instance and store only keyed fingerprints.
CREATE TABLE public.voya_stay_request_budget (
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
  bucket_start timestamptz NOT NULL,
  scope text NOT NULL CHECK (scope IN ('source', 'storefront')),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  attempts integer NOT NULL CHECK (attempts > 0),
  PRIMARY KEY (organization_id, bucket_start, scope, fingerprint)
);
ALTER TABLE public.voya_stay_request_budget ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voya_stay_request_budget FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.voya_stay_request_budget FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.consume_voya_stay_request_budget_v1(p_source_fingerprint text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_organization_id uuid;
  v_bucket timestamptz := date_bin(interval '5 minutes', now(), timestamptz '2000-01-01 00:00:00+00');
  v_global_fingerprint text := repeat('0', 64);
  v_attempts integer;
BEGIN
  IF p_source_fingerprint IS NULL OR p_source_fingerprint !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid guest request source fingerprint' USING ERRCODE = '22023';
  END IF;

  SELECT config.organization_id INTO v_organization_id
  FROM public.voya_stay_storefront_config AS config
  JOIN public.organizations AS organization ON organization.id = config.organization_id
    AND organization.status = 'active'
  WHERE config.singleton AND config.storefront_enabled AND config.requests_enabled;
  IF NOT FOUND THEN RETURN 'disabled'; END IF;

  -- Update the source first so exhausted sources cannot spend the storefront budget.
  INSERT INTO public.voya_stay_request_budget AS budget
    (organization_id, bucket_start, scope, fingerprint, attempts)
  VALUES (v_organization_id, v_bucket, 'source', p_source_fingerprint, 1)
  ON CONFLICT (organization_id, bucket_start, scope, fingerprint) DO UPDATE
    SET attempts = budget.attempts + 1
    WHERE budget.attempts < 20
  RETURNING attempts INTO v_attempts;
  IF NOT FOUND THEN RETURN 'limited'; END IF;

  INSERT INTO public.voya_stay_request_budget AS budget
    (organization_id, bucket_start, scope, fingerprint, attempts)
  VALUES (v_organization_id, v_bucket, 'storefront', v_global_fingerprint, 1)
  ON CONFLICT (organization_id, bucket_start, scope, fingerprint) DO UPDATE
    SET attempts = budget.attempts + 1
    WHERE budget.attempts < 120
  RETURNING attempts INTO v_attempts;
  IF NOT FOUND THEN
    -- Roll back the source increment too. No new source rows accumulate after
    -- the storefront ceiling has been reached.
    RAISE EXCEPTION 'guest request storefront budget reached' USING ERRCODE = 'P0002';
  END IF;

  -- Only the first admitted request per bucket removes old aggregate counters.
  IF v_attempts = 1 THEN
    DELETE FROM public.voya_stay_request_budget
    WHERE organization_id = v_organization_id AND bucket_start < v_bucket - interval '1 hour';
  END IF;
  RETURN 'allowed';
END;
$$;

REVOKE ALL ON FUNCTION public.consume_voya_stay_request_budget_v1(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.consume_voya_stay_request_budget_v1(text) TO service_role;

CREATE FUNCTION public.get_voya_stay_storefront_readiness_v1(p_organization_id uuid)
RETURNS TABLE (assigned boolean, storefront_enabled boolean, requests_enabled boolean, privacy_configured boolean, published_count integer)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.require_workspace_aal2_v1();
  IF NOT EXISTS (
    SELECT 1 FROM public.organization_memberships AS membership
    JOIN public.organizations AS organization ON organization.id = membership.organization_id
      AND organization.status = 'active'
    WHERE membership.organization_id = p_organization_id
      AND membership.user_id = auth.uid()
      AND membership.status = 'active'
      AND membership.role IN ('owner', 'manager')
  ) THEN
    RAISE EXCEPTION 'VOYA Stay readiness is not permitted' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY SELECT config.organization_id IS NOT NULL,
    coalesce(config.storefront_enabled, false),
    coalesce(config.requests_enabled, false),
    config.privacy_notice_version IS NOT NULL AND config.privacy_notice_url IS NOT NULL,
    (SELECT count(*)::integer FROM public.voya_stay_public_listings AS listing
      JOIN public.properties AS property ON property.organization_id = listing.organization_id
        AND property.id = listing.property_id AND property.status = 'active'
      WHERE listing.organization_id = config.organization_id AND listing.status = 'published')
  FROM (VALUES (true)) AS singleton(value)
  LEFT JOIN public.voya_stay_storefront_config AS config ON config.singleton = singleton.value
    AND config.organization_id = p_organization_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_voya_stay_storefront_readiness_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_voya_stay_storefront_readiness_v1(uuid) TO authenticated;
