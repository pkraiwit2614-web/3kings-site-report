-- Scope: Hotel Maintenance review only. Preserve existing authorization and grants.
BEGIN;
CREATE OR REPLACE FUNCTION public.hotel_maintenance_review_decide(
  p_message_key text,
  p_decision text,
  p_ticket_id uuid DEFAULT NULL,
  p_new_ticket jsonb DEFAULT NULL,
  p_link_type text DEFAULT 'followup',
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid;
  v_msg public.hotel_maintenance_messages%ROWTYPE;
  v_ticket_id uuid := p_ticket_id;
  v_next_num integer;
  v_case_key text;
  v_link text;
  v_queue_state text;
BEGIN
  v_uid := public.hotel_maintenance_assert_role('manage');
  IF p_decision NOT IN ('approve_new', 'approve_link', 'reject') THEN
    RAISE EXCEPTION 'invalid_decision';
  END IF;

  SELECT * INTO v_msg FROM public.hotel_maintenance_messages WHERE message_key = p_message_key FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'message_not_found';
  END IF;

  -- Same message must never create multiple tickets or increment a follow-up twice.
  SELECT review_state INTO v_queue_state
  FROM public.hotel_maintenance_review_queue WHERE message_key = p_message_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_review_missing'; END IF;
  IF v_msg.withdrawn_at IS NOT NULL OR v_queue_state NOT IN ('pending','proposed','error') THEN
    RAISE EXCEPTION 'invalid_review_already_decided_or_withdrawn';
  END IF;
  IF p_decision IN ('approve_new','approve_link') AND EXISTS (
    SELECT 1 FROM public.hotel_maintenance_ticket_messages WHERE message_key = p_message_key
  ) THEN RAISE EXCEPTION 'invalid_review_already_linked'; END IF;

  IF p_decision = 'approve_new' THEN
    -- Serialize the existing HM numeric case-key allocator across review calls.
    PERFORM pg_advisory_xact_lock(hashtextextended('hotel_maintenance_review_case_key', 0));
    SELECT COALESCE(MAX(NULLIF(regexp_replace(case_key, '^HM-', ''), '')::integer), 0) + 1
    INTO v_next_num
    FROM public.hotel_maintenance_tickets
    WHERE case_key ~ '^HM-[0-9]+$';
    v_case_key := 'HM-' || lpad(v_next_num::text, GREATEST(3, length(v_next_num::text)), '0');

    INSERT INTO public.hotel_maintenance_tickets (
      case_key, source_id, location, building, category, title, details,
      reported_at, repair_status, response_status, urgency, responsibility
    ) VALUES (
      v_case_key,
      v_msg.source_id,
      NULLIF(trim(COALESCE(p_new_ticket->>'location', '')), ''),
      NULLIF(trim(COALESCE(p_new_ticket->>'building', '')), ''),
      COALESCE(NULLIF(trim(p_new_ticket->>'category'), ''), 'unknown'),
      COALESCE(NULLIF(trim(p_new_ticket->>'title'), ''), left(COALESCE(v_msg.message_text, 'แจ้งซ่อมจาก LINE'), 120)),
      COALESCE(NULLIF(trim(p_new_ticket->>'details'), ''), v_msg.message_text),
      v_msg.event_at,
      'reported',
      'no_response_observed',
      COALESCE(NULLIF(trim(p_new_ticket->>'urgency'), ''), 'normal'),
      'pending_review'
    )
    RETURNING ticket_id INTO v_ticket_id;

    INSERT INTO public.hotel_maintenance_ticket_messages (ticket_id, message_key, link_type)
    VALUES (v_ticket_id, p_message_key, 'initial')
    ON CONFLICT (ticket_id, message_key) DO NOTHING;

  ELSIF p_decision = 'approve_link' THEN
    IF v_ticket_id IS NULL THEN
      RAISE EXCEPTION 'ticket_id_required';
    END IF;
    v_link := CASE WHEN p_link_type IN ('initial','followup','response','appointment','repair_report','review') THEN p_link_type ELSE 'followup' END;
    INSERT INTO public.hotel_maintenance_ticket_messages (ticket_id, message_key, link_type)
    VALUES (v_ticket_id, p_message_key, v_link)
    ON CONFLICT (ticket_id, message_key) DO NOTHING;

    UPDATE public.hotel_maintenance_tickets
    SET
      followup_count = CASE WHEN v_link = 'followup' THEN followup_count + 1 ELSE followup_count END,
      last_followup_at = CASE WHEN v_link = 'followup' THEN GREATEST(COALESCE(last_followup_at, v_msg.event_at), v_msg.event_at) ELSE last_followup_at END,
      first_response_at = CASE WHEN v_link IN ('response','appointment') AND first_response_at IS NULL THEN GREATEST(v_msg.event_at, reported_at) ELSE first_response_at END,
      response_status = CASE WHEN v_link = 'response' AND response_status IN ('unknown','no_response_observed') THEN 'response_observed' WHEN v_link = 'appointment' THEN 'schedule_confirmed' ELSE response_status END,
      repair_reported_at = CASE WHEN v_link = 'repair_report' AND repair_reported_at IS NULL THEN v_msg.event_at ELSE repair_reported_at END,
      repair_status = CASE WHEN v_link = 'repair_report' AND repair_status <> 'closed' THEN 'repair_reported' ELSE repair_status END,
      updated_at = now()
    WHERE ticket_id = v_ticket_id;
  END IF;

  UPDATE public.hotel_maintenance_review_queue
  SET
    review_state = CASE WHEN p_decision = 'reject' THEN 'rejected' ELSE 'approved' END,
    matched_ticket_id = COALESCE(v_ticket_id, matched_ticket_id),
    decided_by = v_uid,
    decided_at = now(),
    decision_note = NULLIF(trim(COALESCE(p_note, '')), ''),
    processed_at = COALESCE(processed_at, now())
  WHERE message_key = p_message_key;

  RETURN jsonb_build_object(
    'ok', true,
    'message_key', p_message_key,
    'decision', p_decision,
    'ticket_id', v_ticket_id
  );
END;
$$;


REVOKE ALL ON FUNCTION public.hotel_maintenance_review_decide(text,text,uuid,jsonb,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hotel_maintenance_review_decide(text,text,uuid,jsonb,text,text) TO authenticated, service_role;
COMMIT;
