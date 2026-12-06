ALTER TABLE public.whatsapp_reply_drafts
  DROP CONSTRAINT whatsapp_reply_draft_review_reasons_check,
  ADD CONSTRAINT whatsapp_reply_draft_review_reasons_check CHECK (
    cardinality(review_reasons) BETWEEN 1 AND 3
    AND review_reasons <@ ARRAY[
      'booking_commitment', 'monetary_amount', 'availability_commitment', 'manual_review'
    ]::text[]
  );

CREATE OR REPLACE FUNCTION public.record_whatsapp_reply_draft_v1(
  p_conversation_id uuid,
  p_body_text text,
  p_review_reasons text[],
  p_dedupe_key text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_conversation public.whatsapp_conversations%ROWTYPE;
  v_organization_id uuid;
  v_reason text;
  v_draft_id uuid;
BEGIN
  IF p_conversation_id IS NULL
    OR p_body_text IS NULL OR char_length(btrim(p_body_text)) NOT BETWEEN 1 AND 4096
    OR p_dedupe_key IS NULL OR char_length(btrim(p_dedupe_key)) NOT BETWEEN 1 AND 320 THEN
    RAISE EXCEPTION 'WhatsApp reply draft input is invalid' USING ERRCODE = '22023';
  END IF;
  IF p_review_reasons IS NULL OR cardinality(p_review_reasons) NOT BETWEEN 1 AND 3 THEN
    RAISE EXCEPTION 'WhatsApp reply draft requires at least one review reason' USING ERRCODE = '22023';
  END IF;
  FOREACH v_reason IN ARRAY p_review_reasons LOOP
    IF v_reason NOT IN ('booking_commitment', 'monetary_amount', 'availability_commitment', 'manual_review') THEN
      RAISE EXCEPTION 'WhatsApp reply draft review reason is not permitted: %', v_reason USING ERRCODE = '22023';
    END IF;
  END LOOP;

  -- The tenant is read from the conversation, never from an argument.
  SELECT conversation.* INTO v_conversation
  FROM public.whatsapp_conversations AS conversation
  WHERE conversation.id = p_conversation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WhatsApp conversation is invalid' USING ERRCODE = '23503';
  END IF;
  v_organization_id := v_conversation.organization_id;

  SELECT draft.id INTO v_draft_id
  FROM public.whatsapp_reply_drafts AS draft
  WHERE draft.organization_id = v_organization_id
    AND draft.dedupe_key = btrim(p_dedupe_key);
  IF v_draft_id IS NOT NULL THEN
    -- A retry re-generates the reply, so a still-pending draft must show the latest
    -- text a human will actually send. A draft a human already closed is never
    -- reopened.
    UPDATE public.whatsapp_reply_drafts
    SET body_text = btrim(p_body_text),
        review_reasons = p_review_reasons,
        updated_at = timezone('utc', now())
    WHERE id = v_draft_id AND status = 'pending';
    RETURN v_draft_id;
  END IF;

  BEGIN
    INSERT INTO public.whatsapp_reply_drafts (
      organization_id, conversation_id, body_text, review_reasons, dedupe_key
    ) VALUES (
      v_organization_id, p_conversation_id, btrim(p_body_text), p_review_reasons, btrim(p_dedupe_key)
    ) RETURNING id INTO v_draft_id;
  EXCEPTION WHEN unique_violation THEN
    -- A concurrent worker claimed the same dedupe key first.
    SELECT draft.id INTO v_draft_id
    FROM public.whatsapp_reply_drafts AS draft
    WHERE draft.organization_id = v_organization_id
      AND draft.dedupe_key = btrim(p_dedupe_key);
    IF v_draft_id IS NULL THEN
      RAISE EXCEPTION 'WhatsApp reply draft idempotency key is not reusable' USING ERRCODE = '40001';
    END IF;
    UPDATE public.whatsapp_reply_drafts
    SET body_text = btrim(p_body_text),
        review_reasons = p_review_reasons,
        updated_at = timezone('utc', now())
    WHERE id = v_draft_id AND status = 'pending';
    RETURN v_draft_id;
  END;

  INSERT INTO public.audit_events (
    organization_id, actor_type, actor_membership_id, action, resource_type,
    resource_id, outcome, after_delta
  ) VALUES (
    v_organization_id, 'system', NULL, 'whatsapp.reply_draft.recorded', 'whatsapp_reply_draft',
    v_draft_id, 'success',
    jsonb_build_object(
      'conversation_id', p_conversation_id,
      'review_reasons', p_review_reasons,
      'source', 'whatsapp_ai'
    )
  );
  RETURN v_draft_id;
END;
$$;
