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

-- Draft-only is a database invariant, not just a worker convention: model
-- text is never delivered unattended, so this boundary ignores p_send_reply
-- and always applies the result without queueing an outbound reply. Staff
-- send reviewed drafts through the separate draft workflow. The stale-result
-- ordering guard from 20261001140507 is preserved unchanged.
CREATE OR REPLACE FUNCTION public.apply_whatsapp_ai_result_v1(
  p_event_id uuid,
  p_worker_id text,
  p_conversation_type text,
  p_structured_state jsonb,
  p_reply text,
  p_recommended_action text,
  p_confidence text,
  p_send_reply boolean
)
RETURNS TABLE (outcome text, lead_id uuid, outbound_message_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_event public.outbox_events%ROWTYPE;
  v_message public.whatsapp_message_events%ROWTYPE;
  v_conversation public.whatsapp_conversations%ROWTYPE;
  v_processed_created_at timestamptz;
  v_safe_state jsonb := p_structured_state;
  v_lead_state jsonb;
BEGIN
  IF p_event_id IS NULL OR p_worker_id IS NULL OR char_length(btrim(p_worker_id)) NOT BETWEEN 1 AND 120
    OR p_confidence IS NULL OR p_confidence NOT IN ('high', 'medium', 'low') THEN
    RAISE EXCEPTION 'WhatsApp AI result safety input is invalid' USING ERRCODE = '22023';
  END IF;

  -- Keep the OpenWA proposal sanitizer restored by
  -- 20261007010000_reconcile_release_command_guards: raw LID/JID values are
  -- never retained as proposed phone facts.
  IF jsonb_typeof(v_safe_state) = 'object' AND jsonb_typeof(v_safe_state -> 'lead') = 'object' THEN
    v_lead_state := v_safe_state -> 'lead';
    IF position('@' IN coalesce(v_lead_state ->> 'phone', '')) > 0
      OR lower(left(btrim(v_lead_state ->> 'phone'), 320)) LIKE 'openwa-jid:%' THEN
      v_lead_state := jsonb_set(v_lead_state, '{phone}', 'null'::jsonb, true);
    END IF;
    IF position('@' IN coalesce(v_lead_state ->> 'whatsapp', '')) > 0
      OR lower(left(btrim(v_lead_state ->> 'whatsapp'), 320)) LIKE 'openwa-jid:%' THEN
      v_lead_state := jsonb_set(v_lead_state, '{whatsapp}', 'null'::jsonb, true);
    END IF;
    v_safe_state := jsonb_set(v_safe_state, '{lead}', v_lead_state, true);
  END IF;

  -- Lock the same conversation row that the implementation locks below.
  -- The order tuple matches resolve_whatsapp_ai_execution_v1's message-history
  -- ordering (created_at, id), including deterministic ties.
  SELECT event.* INTO v_event
  FROM public.outbox_events AS event
  WHERE event.id = p_event_id
    AND event.event_type = 'whatsapp.ai.respond_requested'
    AND event.state = 'processing'
    AND event.locked_by = p_worker_id
    AND event.locked_until > timezone('utc', now());

  IF FOUND THEN
    SELECT message.* INTO v_message
    FROM public.whatsapp_message_events AS message
    WHERE message.organization_id = v_event.organization_id
      AND message.id::text = v_event.payload ->> 'message_id';

    IF FOUND THEN
      SELECT conversation.* INTO v_conversation
      FROM public.whatsapp_conversations AS conversation
      WHERE conversation.organization_id = v_event.organization_id
        AND conversation.id::text = v_event.payload ->> 'conversation_id'
        AND conversation.id = v_message.conversation_id
      FOR UPDATE;

      IF FOUND AND v_conversation.last_ai_processed_message_id IS NOT NULL THEN
        SELECT processed.created_at INTO v_processed_created_at
        FROM public.whatsapp_message_events AS processed
        WHERE processed.organization_id = v_event.organization_id
          AND processed.id = v_conversation.last_ai_processed_message_id;

        IF v_processed_created_at IS NOT NULL
          AND (v_message.created_at, v_message.id)
            < (v_processed_created_at, v_conversation.last_ai_processed_message_id) THEN
          RETURN QUERY SELECT 'stale', v_conversation.lead_id, NULL::uuid;
          RETURN;
        END IF;
      END IF;
    END IF;
  END IF;

  -- p_send_reply is deliberately not forwarded: no caller can queue an
  -- unattended AI reply through this boundary, whatever it passes.
  RETURN QUERY
  SELECT applied.outcome, applied.lead_id, applied.outbound_message_id
  FROM public.apply_whatsapp_ai_result_v1_legacy(
    p_event_id,
    p_worker_id,
    p_conversation_type,
    v_safe_state,
    p_reply,
    p_recommended_action,
    p_confidence,
    false
  ) AS applied;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_whatsapp_ai_result_v1(uuid, text, text, jsonb, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_whatsapp_ai_result_v1(uuid, text, text, jsonb, text, text, text, boolean) TO voya_outbox_worker, service_role;
