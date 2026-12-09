-- Isolated additive operational fields and audited RPCs for Hotel Maintenance.
-- Zero changes to existing Defect Flow, Work Order, Materials, Payroll, Calendar or other RBAC/RLS.
BEGIN;

ALTER TABLE public.hotel_maintenance_tickets
  ADD COLUMN IF NOT EXISTS building text,
  ADD COLUMN IF NOT EXISTS urgency text NOT NULL DEFAULT 'normal' CHECK (urgency IN ('urgent','high','normal','low')),
  ADD COLUMN IF NOT EXISTS responsibility text NOT NULL DEFAULT 'pending_review' CHECK (responsibility IN ('three_kings','original_contractor','hotel','vendor_warranty','pending_review')),
  ADD COLUMN IF NOT EXISTS assigned_team text,
  ADD COLUMN IF NOT EXISTS assigned_headcount integer CHECK (assigned_headcount IS NULL OR (assigned_headcount >= 0 AND assigned_headcount <= 100)),
  ADD COLUMN IF NOT EXISTS handoff_reason text,
  ADD COLUMN IF NOT EXISTS site_inspection_notes text,
  ADD COLUMN IF NOT EXISTS before_evidence_url text,
  ADD COLUMN IF NOT EXISTS after_evidence_url text,
  ADD COLUMN IF NOT EXISTS followup_count integer NOT NULL DEFAULT 0 CHECK (followup_count >= 0),
  ADD COLUMN IF NOT EXISTS last_followup_at timestamptz,
  ADD COLUMN IF NOT EXISTS responsibility_confirmed_by uuid,
  ADD COLUMN IF NOT EXISTS responsibility_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_by uuid;

UPDATE public.hotel_maintenance_tickets
SET building = CASE
  WHEN location ~ '^A[0-9]{3}' THEN 'A'
  WHEN location ~ '^B[0-9]{3}' THEN 'B'
  WHEN location ILIKE '%อาคาร B%' THEN 'B'
  WHEN location ILIKE '%อาคาร A%' THEN 'A'
  WHEN location IS NOT NULL AND trim(location) <> '' THEN 'ส่วนกลาง'
  ELSE NULL
END
WHERE building IS NULL;

ALTER TABLE public.hotel_maintenance_review_queue
  ADD COLUMN IF NOT EXISTS matched_ticket_id uuid REFERENCES public.hotel_maintenance_tickets(ticket_id),
  ADD COLUMN IF NOT EXISTS match_confidence numeric(4,3) CHECK (match_confidence IS NULL OR (match_confidence >= 0 AND match_confidence <= 1)),
  ADD COLUMN IF NOT EXISTS ai_provider text,
  ADD COLUMN IF NOT EXISTS ai_model text,
  ADD COLUMN IF NOT EXISTS retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS decided_by uuid,
  ADD COLUMN IF NOT EXISTS decided_at timestamptz,
  ADD COLUMN IF NOT EXISTS decision_note text;

CREATE OR REPLACE FUNCTION public.hotel_maintenance_source_status()
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE(
    (
      SELECT jsonb_build_object(
        'source_id', s.source_id,
        'enabled', s.enabled,
        'outbound_approved', false
      )
      FROM public.hotel_maintenance_sources s
      WHERE s.source_kind = 'line_group'
      ORDER BY s.created_at DESC
      LIMIT 1
    ),
    jsonb_build_object('source_id', NULL, 'enabled', false, 'outbound_approved', false)
  );
$$;

CREATE OR REPLACE FUNCTION public.hotel_maintenance_list_pending_queue(p_limit integer DEFAULT 10)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  WITH items AS (
    SELECT
      q.message_key,
      q.review_state,
      q.retry_count,
      m.source_id,
      m.event_at,
      m.line_message_id,
      m.quoted_message_id,
      m.message_type,
      m.message_text,
      (
        SELECT tm.ticket_id
        FROM public.hotel_maintenance_messages qm
        JOIN public.hotel_maintenance_ticket_messages tm ON tm.message_key = qm.message_key
        WHERE qm.source_id = m.source_id
          AND qm.line_message_id = m.quoted_message_id
        LIMIT 1
      ) AS quoted_ticket_id
    FROM public.hotel_maintenance_review_queue q
    JOIN public.hotel_maintenance_messages m ON m.message_key = q.message_key
    WHERE m.withdrawn_at IS NULL
      AND (
        q.review_state = 'pending'
        OR (q.review_state = 'error' AND q.retry_count < 5)
      )
    ORDER BY q.created_at ASC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 10), 1), 25)
  ),
  open_tickets AS (
    SELECT
      t.ticket_id,
      t.case_key,
      t.location,
      t.building,
      t.category,
      t.title,
      t.details,
      t.repair_status,
      t.response_status,
      t.reported_at
    FROM public.hotel_maintenance_tickets t
    WHERE t.repair_status <> 'closed'
    ORDER BY t.reported_at DESC
    LIMIT 60
  )
  SELECT jsonb_build_object(
    'items', COALESCE((SELECT jsonb_agg(row_to_json(items)) FROM items), '[]'::jsonb),
    'open_tickets', COALESCE((SELECT jsonb_agg(row_to_json(open_tickets)) FROM open_tickets), '[]'::jsonb)
  );
$$;

CREATE OR REPLACE FUNCTION public.hotel_maintenance_record_proposal(
  p_message_key text,
  p_proposed_fields jsonb,
  p_matched_ticket_id uuid DEFAULT NULL,
  p_match_confidence numeric DEFAULT NULL,
  p_reason text DEFAULT NULL,
  p_ai_provider text DEFAULT 'cloudflare_workers_ai',
  p_ai_model text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_message_key IS NULL OR length(trim(p_message_key)) = 0 THEN
    RETURN 'invalid';
  END IF;
  IF p_proposed_fields IS NULL OR jsonb_typeof(p_proposed_fields) <> 'object' THEN
    RETURN 'invalid';
  END IF;
  IF (p_proposed_fields->>'status') = 'closed' THEN
    p_proposed_fields := jsonb_set(p_proposed_fields, '{status}', '"repair_reported"'::jsonb, true);
  END IF;
  UPDATE public.hotel_maintenance_review_queue
  SET
    review_state = 'proposed',
    proposed_fields = p_proposed_fields,
    matched_ticket_id = p_matched_ticket_id,
    match_confidence = p_match_confidence,
    reason = COALESCE(NULLIF(trim(p_reason), ''), 'AI proposal ready for supervisor review'),
    ai_provider = left(COALESCE(p_ai_provider, 'cloudflare_workers_ai'), 80),
    ai_model = left(COALESCE(p_ai_model, ''), 120),
    last_error = NULL,
    processed_at = now()
  WHERE message_key = p_message_key
    AND review_state IN ('pending', 'error');
  IF NOT FOUND THEN
    RETURN 'ignored';
  END IF;
  RETURN 'proposed';
END;
$$;

CREATE OR REPLACE FUNCTION public.hotel_maintenance_record_queue_error(
  p_message_key text,
  p_error text
)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.hotel_maintenance_review_queue
  SET
    review_state = 'error',
    retry_count = retry_count + 1,
    last_error = left(COALESCE(p_error, 'ai_processing_failed'), 500),
    processed_at = now()
  WHERE message_key = p_message_key
    AND review_state IN ('pending', 'error');
  IF NOT FOUND THEN
    RETURN 'ignored';
  END IF;
  RETURN 'error_recorded';
END;
$$;

CREATE OR REPLACE FUNCTION public.hotel_maintenance_assert_role(p_mode text DEFAULT 'view')
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_active boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'HOTEL_MAINTENANCE_UNAUTHORIZED';
  END IF;
  SELECT lower(role), active INTO v_role, v_active
  FROM public.profiles
  WHERE user_id = v_uid;
  IF COALESCE(v_active, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'HOTEL_MAINTENANCE_FORBIDDEN';
  END IF;
  IF v_role NOT IN ('manager', 'admin', 'engineer', 'payroll', 'viewer_editor') THEN
    RAISE EXCEPTION 'HOTEL_MAINTENANCE_FORBIDDEN';
  END IF;
  RETURN v_uid;
END;
$$;

CREATE OR REPLACE FUNCTION public.hotel_maintenance_dashboard_read()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid;
BEGIN
  v_uid := public.hotel_maintenance_assert_role('view');

  RETURN jsonb_build_object(
    'generated_at', now(),
    'source_status', (
      SELECT jsonb_build_object(
        'line_enabled', COALESCE(bool_or(enabled) FILTER (WHERE source_kind = 'line_group'), false),
        'outbound_approved', false,
        'sources_count', count(*)
      )
      FROM public.hotel_maintenance_sources
    ),
    'counts', jsonb_build_object(
      'tickets', (SELECT count(*) FROM public.hotel_maintenance_tickets),
      'messages', (SELECT count(*) FROM public.hotel_maintenance_messages),
      'links', (SELECT count(*) FROM public.hotel_maintenance_ticket_messages),
      'review_queue_open', (SELECT count(*) FROM public.hotel_maintenance_review_queue WHERE review_state IN ('pending','proposed','error')),
      'review_queue_total', (SELECT count(*) FROM public.hotel_maintenance_review_queue),
      'closed_tickets', (SELECT count(*) FROM public.hotel_maintenance_tickets WHERE repair_status = 'closed'),
      'no_response', (SELECT count(*) FROM public.hotel_maintenance_tickets WHERE repair_status <> 'closed' AND response_status = 'no_response_observed'),
      'urgent_or_high', (SELECT count(*) FROM public.hotel_maintenance_tickets WHERE repair_status <> 'closed' AND urgency IN ('urgent','high')),
      'scheduled', (SELECT count(*) FROM public.hotel_maintenance_tickets WHERE repair_status = 'scheduled' OR scheduled_at IS NOT NULL),
      'repair_reported', (SELECT count(*) FROM public.hotel_maintenance_tickets WHERE repair_status = 'repair_reported')
    ),
    'tickets', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'ticket_id', t.ticket_id,
          'case_key', t.case_key,
          'location', t.location,
          'building', t.building,
          'category', t.category,
          'title', t.title,
          'details', t.details,
          'urgency', t.urgency,
          'responsibility', t.responsibility,
          'assigned_team', t.assigned_team,
          'assigned_headcount', t.assigned_headcount,
          'handoff_reason', t.handoff_reason,
          'site_inspection_notes', t.site_inspection_notes,
          'before_evidence_url', t.before_evidence_url,
          'after_evidence_url', t.after_evidence_url,
          'reported_at', t.reported_at,
          'repair_status', t.repair_status,
          'response_status', t.response_status,
          'first_response_at', t.first_response_at,
          'scheduled_at', t.scheduled_at,
          'repair_reported_at', t.repair_reported_at,
          'closed_at', t.closed_at,
          'closure_evidence', t.closure_evidence,
          'followup_count', t.followup_count,
          'last_followup_at', t.last_followup_at,
          'updated_at', t.updated_at,
          'messages', COALESCE((
            SELECT jsonb_agg(
              jsonb_build_object(
                'message_key', m.message_key,
                'source_kind', m.source_kind,
                'event_at', m.event_at,
                'message_type', m.message_type,
                'message_text', m.message_text,
                'quoted_message_id', m.quoted_message_id,
                'withdrawn_at', m.withdrawn_at,
                'link_type', tm.link_type
              ) ORDER BY m.event_at ASC
            )
            FROM public.hotel_maintenance_ticket_messages tm
            JOIN public.hotel_maintenance_messages m ON m.message_key = tm.message_key
            WHERE tm.ticket_id = t.ticket_id
          ), '[]'::jsonb)
        ) ORDER BY t.case_key ASC
      )
      FROM public.hotel_maintenance_tickets t
    ), '[]'::jsonb),
    'review_queue', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'message_key', q.message_key,
          'review_state', q.review_state,
          'proposed_fields', q.proposed_fields,
          'matched_ticket_id', q.matched_ticket_id,
          'match_confidence', q.match_confidence,
          'reason', q.reason,
          'ai_provider', q.ai_provider,
          'ai_model', q.ai_model,
          'retry_count', q.retry_count,
          'last_error', q.last_error,
          'processed_at', q.processed_at,
          'created_at', q.created_at,
          'decided_at', q.decided_at,
          'decision_note', q.decision_note,
          'event_at', m.event_at,
          'message_type', m.message_type,
          'message_text', m.message_text,
          'quoted_message_id', m.quoted_message_id,
          'withdrawn_at', m.withdrawn_at
        ) ORDER BY q.created_at DESC
      )
      FROM public.hotel_maintenance_review_queue q
      JOIN public.hotel_maintenance_messages m ON m.message_key = q.message_key
    ), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.hotel_maintenance_ticket_update(
  p_ticket_id uuid,
  p_patch jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid;
  v_row public.hotel_maintenance_tickets%ROWTYPE;
  v_next_status text;
  v_next_evidence text;
BEGIN
  v_uid := public.hotel_maintenance_assert_role('manage');
  IF p_ticket_id IS NULL OR p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN
    RAISE EXCEPTION 'invalid_payload';
  END IF;

  SELECT * INTO v_row FROM public.hotel_maintenance_tickets WHERE ticket_id = p_ticket_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ticket_not_found';
  END IF;

  v_next_status := COALESCE(NULLIF(trim(p_patch->>'repair_status'), ''), v_row.repair_status);
  v_next_evidence := CASE
    WHEN p_patch ? 'closure_evidence' THEN NULLIF(trim(COALESCE(p_patch->>'closure_evidence', '')), '')
    ELSE v_row.closure_evidence
  END;

  IF v_next_status = 'closed' AND length(trim(COALESCE(v_next_evidence, ''))) = 0 THEN
    RAISE EXCEPTION 'closure_evidence_required';
  END IF;

  UPDATE public.hotel_maintenance_tickets
  SET
    building = CASE WHEN p_patch ? 'building' THEN NULLIF(trim(COALESCE(p_patch->>'building', '')), '') ELSE building END,
    location = CASE WHEN p_patch ? 'location' THEN NULLIF(trim(COALESCE(p_patch->>'location', '')), '') ELSE location END,
    category = CASE WHEN p_patch ? 'category' THEN COALESCE(NULLIF(trim(p_patch->>'category'), ''), category) ELSE category END,
    urgency = CASE WHEN p_patch ? 'urgency' THEN COALESCE(NULLIF(trim(p_patch->>'urgency'), ''), urgency) ELSE urgency END,
    responsibility = CASE WHEN p_patch ? 'responsibility' THEN COALESCE(NULLIF(trim(p_patch->>'responsibility'), ''), responsibility) ELSE responsibility END,
    responsibility_confirmed_by = CASE WHEN p_patch ? 'responsibility' THEN v_uid ELSE responsibility_confirmed_by END,
    responsibility_confirmed_at = CASE WHEN p_patch ? 'responsibility' THEN now() ELSE responsibility_confirmed_at END,
    assigned_team = CASE WHEN p_patch ? 'assigned_team' THEN NULLIF(trim(COALESCE(p_patch->>'assigned_team', '')), '') ELSE assigned_team END,
    assigned_headcount = CASE
      WHEN p_patch ? 'assigned_headcount' AND NULLIF(trim(COALESCE(p_patch->>'assigned_headcount', '')), '') IS NOT NULL
        THEN (p_patch->>'assigned_headcount')::integer
      WHEN p_patch ? 'assigned_headcount' THEN NULL
      ELSE assigned_headcount
    END,
    handoff_reason = CASE WHEN p_patch ? 'handoff_reason' THEN NULLIF(trim(COALESCE(p_patch->>'handoff_reason', '')), '') ELSE handoff_reason END,
    site_inspection_notes = CASE WHEN p_patch ? 'site_inspection_notes' THEN NULLIF(trim(COALESCE(p_patch->>'site_inspection_notes', '')), '') ELSE site_inspection_notes END,
    before_evidence_url = CASE WHEN p_patch ? 'before_evidence_url' THEN NULLIF(trim(COALESCE(p_patch->>'before_evidence_url', '')), '') ELSE before_evidence_url END,
    after_evidence_url = CASE WHEN p_patch ? 'after_evidence_url' THEN NULLIF(trim(COALESCE(p_patch->>'after_evidence_url', '')), '') ELSE after_evidence_url END,
    repair_status = v_next_status,
    response_status = CASE WHEN p_patch ? 'response_status' THEN COALESCE(NULLIF(trim(p_patch->>'response_status'), ''), response_status) ELSE response_status END,
    scheduled_at = CASE
      WHEN p_patch ? 'scheduled_at' AND NULLIF(trim(COALESCE(p_patch->>'scheduled_at', '')), '') IS NOT NULL
        THEN (p_patch->>'scheduled_at')::timestamptz
      WHEN p_patch ? 'scheduled_at' THEN NULL
      ELSE scheduled_at
    END,
    first_response_at = CASE
      WHEN first_response_at IS NULL AND p_patch ? 'response_status' AND (p_patch->>'response_status') IN ('response_observed','accepted','schedule_confirmed')
        THEN GREATEST(now(), reported_at)
      ELSE first_response_at
    END,
    repair_reported_at = CASE
      WHEN v_next_status = 'repair_reported' AND repair_reported_at IS NULL THEN now()
      ELSE repair_reported_at
    END,
    closure_evidence = v_next_evidence,
    closed_at = CASE WHEN v_next_status = 'closed' THEN COALESCE(closed_at, now()) ELSE NULL END,
    closed_by = CASE WHEN v_next_status = 'closed' THEN COALESCE(closed_by, v_uid) ELSE NULL END,
    updated_at = now()
  WHERE ticket_id = p_ticket_id
  RETURNING * INTO v_row;

  RETURN row_to_json(v_row)::jsonb;
END;
$$;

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
BEGIN
  v_uid := public.hotel_maintenance_assert_role('manage');
  IF p_decision NOT IN ('approve_new', 'approve_link', 'reject') THEN
    RAISE EXCEPTION 'invalid_decision';
  END IF;

  SELECT * INTO v_msg FROM public.hotel_maintenance_messages WHERE message_key = p_message_key;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'message_not_found';
  END IF;

  IF p_decision = 'approve_new' THEN
    SELECT COALESCE(MAX(NULLIF(regexp_replace(case_key, '^HM-', ''), '')::integer), 0) + 1
    INTO v_next_num
    FROM public.hotel_maintenance_tickets
    WHERE case_key ~ '^HM-[0-9]+$';
    v_case_key := 'HM-' || lpad(v_next_num::text, 3, '0');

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

CREATE OR REPLACE FUNCTION public.hotel_maintenance_reconcile_import(
  p_batch_id text,
  p_messages jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid;
  v_item jsonb;
  v_key text;
  v_source_id text;
  v_inserted integer := 0;
  v_duplicates integer := 0;
  v_invalid integer := 0;
  v_rc integer;
BEGIN
  v_uid := public.hotel_maintenance_assert_role('manage');
  IF p_messages IS NULL OR jsonb_typeof(p_messages) <> 'array' THEN
    RAISE EXCEPTION 'invalid_messages_array';
  END IF;

  v_source_id := 'manual-export-' || left(regexp_replace(COALESCE(NULLIF(trim(p_batch_id), ''), to_char(now(), 'YYYYMMDDHH24MISS')), '[^A-Za-z0-9_-]', '', 'g'), 64);
  INSERT INTO public.hotel_maintenance_sources (source_id, source_kind, enabled)
  VALUES (v_source_id, 'manual_import', false)
  ON CONFLICT (source_id) DO NOTHING;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_messages) LOOP
    IF NULLIF(trim(COALESCE(v_item->>'text', '')), '') IS NULL OR NULLIF(trim(COALESCE(v_item->>'event_at', '')), '') IS NULL THEN
      v_invalid := v_invalid + 1;
      CONTINUE;
    END IF;
    v_key := 'export:' || md5(COALESCE(v_item->>'event_at', '') || '|' || left(COALESCE(v_item->>'text', ''), 500));
    INSERT INTO public.hotel_maintenance_messages (
      message_key, source_id, source_kind, event_at, line_message_id, quoted_message_id, message_type, message_text
    ) VALUES (
      v_key,
      v_source_id,
      'manual_import',
      (v_item->>'event_at')::timestamptz,
      NULLIF(trim(COALESCE(v_item->>'line_message_id', '')), ''),
      NULLIF(trim(COALESCE(v_item->>'quoted_message_id', '')), ''),
      COALESCE(NULLIF(trim(v_item->>'message_type'), ''), 'text'),
      left(v_item->>'text', 10000)
    )
    ON CONFLICT (message_key) DO NOTHING;
    GET DIAGNOSTICS v_rc = ROW_COUNT;
    IF v_rc = 0 THEN
      v_duplicates := v_duplicates + 1;
    ELSE
      v_inserted := v_inserted + 1;
      INSERT INTO public.hotel_maintenance_review_queue (message_key, review_state, reason)
      VALUES (v_key, 'pending', 'Raw LINE export queued for reconciliation (existing Ticket IDs preserved)')
      ON CONFLICT (message_key) DO NOTHING;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'source_id', v_source_id,
    'inserted', v_inserted,
    'duplicates', v_duplicates,
    'invalid', v_invalid
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hotel_maintenance_source_status() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hotel_maintenance_source_status() TO service_role;

REVOKE ALL ON FUNCTION public.hotel_maintenance_list_pending_queue(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hotel_maintenance_list_pending_queue(integer) TO service_role;

REVOKE ALL ON FUNCTION public.hotel_maintenance_record_proposal(text,jsonb,uuid,numeric,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hotel_maintenance_record_proposal(text,jsonb,uuid,numeric,text,text,text) TO service_role;

REVOKE ALL ON FUNCTION public.hotel_maintenance_record_queue_error(text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hotel_maintenance_record_queue_error(text,text) TO service_role;

REVOKE ALL ON FUNCTION public.hotel_maintenance_assert_role(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hotel_maintenance_assert_role(text) TO service_role;

REVOKE ALL ON FUNCTION public.hotel_maintenance_dashboard_read() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hotel_maintenance_dashboard_read() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.hotel_maintenance_ticket_update(uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hotel_maintenance_ticket_update(uuid,jsonb) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.hotel_maintenance_review_decide(text,text,uuid,jsonb,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hotel_maintenance_review_decide(text,text,uuid,jsonb,text,text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.hotel_maintenance_reconcile_import(text,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hotel_maintenance_reconcile_import(text,jsonb) TO authenticated, service_role;

COMMIT;
