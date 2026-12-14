-- Hotel Maintenance only. No changes to LINE dispatcher, RLS, roles or other modules.
-- Automatic decisions are restricted to explicit source evidence; no automatic closure.
BEGIN;
CREATE OR REPLACE FUNCTION public.hotel_maintenance_auto_triage(p_message_key text)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  m public.hotel_maintenance_messages%ROWTYPE;
  q public.hotel_maintenance_review_queue%ROWTYPE;
  v_text text; v_room text; v_building text; v_category text; v_title text; v_symptom text;
  v_rooms text[]; v_count integer; v_match uuid; v_next integer; v_case text; v_link text;
BEGIN
  SELECT * INTO m FROM public.hotel_maintenance_messages WHERE message_key=p_message_key FOR UPDATE;
  IF NOT FOUND OR m.source_kind<>'line_webhook' OR m.withdrawn_at IS NOT NULL OR m.message_type<>'text'
    OR NOT EXISTS(SELECT 1 FROM public.hotel_maintenance_sources s WHERE s.source_id=m.source_id AND s.source_kind='line_group' AND s.enabled) THEN RETURN 'ignored'; END IF;
  SELECT * INTO q FROM public.hotel_maintenance_review_queue WHERE message_key=p_message_key FOR UPDATE;
  IF NOT FOUND OR q.review_state<>'proposed' OR EXISTS(SELECT 1 FROM public.hotel_maintenance_ticket_messages WHERE message_key=p_message_key) THEN RETURN 'ignored'; END IF;
  v_text:=trim(coalesce(m.message_text,''));
  -- Bare acknowledgements are retained as raw evidence; a quoted acknowledgement
  -- is recorded only against a uniquely linked, still-open ticket.
  IF v_text ~ '^(ครับ|ค่ะ|คะ|จ้า|รับทราบ(ครับ|ค่ะ|คะ)?|ขอบคุณ(ครับ|ค่ะ|คะ)?)[[:space:]]*[.!]*$' THEN
    SELECT count(DISTINCT t.ticket_id), min(t.ticket_id::text)::uuid INTO v_count,v_match
    FROM public.hotel_maintenance_messages qm JOIN public.hotel_maintenance_ticket_messages l ON l.message_key=qm.message_key
    JOIN public.hotel_maintenance_tickets t ON t.ticket_id=l.ticket_id
    WHERE qm.source_id=m.source_id AND qm.line_message_id=m.quoted_message_id AND qm.withdrawn_at IS NULL
      AND t.repair_status<>'closed' AND t.reported_at<=m.event_at;
    IF v_count=1 AND v_text !~ '^ขอบคุณ' THEN
      INSERT INTO public.hotel_maintenance_ticket_messages(ticket_id,message_key,link_type) VALUES(v_match,p_message_key,'response');
      UPDATE public.hotel_maintenance_tickets SET first_response_at=least(coalesce(first_response_at,m.event_at),m.event_at),
        response_status=CASE WHEN response_status IN ('unknown','no_response_observed') THEN 'response_observed' ELSE response_status END,updated_at=now() WHERE ticket_id=v_match;
      UPDATE public.hotel_maintenance_review_queue SET review_state='approved',matched_ticket_id=v_match,decided_by=NULL,decided_at=now(),decision_note='AUTO_V1: exact quoted acknowledgement; no status closure' WHERE message_key=p_message_key;
      RETURN 'approved';
    END IF;
    IF m.quoted_message_id IS NULL OR v_text ~ '^ขอบคุณ' THEN
      UPDATE public.hotel_maintenance_review_queue SET review_state='rejected',decided_by=NULL,decided_at=now(),decision_note='AUTO_V1: standalone acknowledgement; raw evidence retained' WHERE message_key=p_message_key;
      RETURN 'rejected';
    END IF;
    RETURN 'review';
  END IF;
  -- No automatic decision for completion, ambiguous assignments, plans, decoration, multi-room or mixed statements.
  IF v_text ~ '(เรียบร้อย|เสร็จ|หายเหม็น|ไม่เหม็น|ไม่มีกลิ่น|ไม่มี กลิ่น|ไม่ขาด|ไม่ได้เสีย|ไม่เสีย|ปกติแล้ว|ปิดงาน|ตกแต่ง|นัด|วันเสาร์|วันจันทร์|พรุ่งนี้|owner|Owner|ติดตั้ง|ขอไปตรวจ|หรือเปล่า|หรือไม่|ไหม|มั้ย)' THEN RETURN 'review'; END IF;
  SELECT array_agg(DISTINCT upper(x[1]) ORDER BY upper(x[1])) INTO v_rooms FROM regexp_matches(v_text,'(?<![A-Za-z0-9])([AB][0-9]{3})(?![A-Za-z0-9])','gi') AS x;
  IF coalesce(cardinality(v_rooms),0)=1 AND v_text !~ '[AB][0-9]{3}[[:space:]]*[-–/][[:space:]]*[0-9]{3}' THEN
    v_room:=v_rooms[1]; v_building:=left(v_room,1);
  ELSIF coalesce(cardinality(v_rooms),0)=0 AND v_text ~ 'ห้องอาหาร(อาคาร|ตึก)[[:space:]]*[Bb]' THEN
    v_room:='ห้องอาหาร อาคาร B'; v_building:='B';
  ELSE RETURN 'review'; END IF;
  -- Narrow, positive, verbatim symptom families. AI suggestions alone cannot write a ticket.
  IF v_text ~ '(ท่อ|ชักโครก|เดน|เดรน)' AND v_text ~ '(เหม็น|มีกลิ่น)' THEN
    v_category:='plumbing'; v_title:='ท่อหรือชักโครกมีกลิ่น'; v_symptom:='(เหม็น|มีกลิ่น|ยังมีกลิ่น)';
  ELSIF v_text ~ '(ไฟเส้น|[Ss]trip light)' AND v_text ~ '(ขาด|ไม่ติด|เสีย)' THEN
    v_category:='electrical'; v_title:='ไฟเส้นขาดหรือไม่ติด'; v_symptom:='(ไฟเส้น|[Ss]trip light)';
  ELSIF v_text ~ '(แอร์|เครื่องปรับอากาศ)' AND v_text ~ '(น้ำหยด|น้ำรั่ว)' THEN
    v_category:='hvac'; v_title:='แอร์น้ำหยดหรือน้ำรั่ว'; v_symptom:='(น้ำหยด|น้ำรั่ว)';
  ELSIF v_text ~ '(เบรกเกอร์|เบรคเกอร์)' AND v_text ~ '(ตัด|ทริป)' THEN
    v_category:='electrical'; v_title:='เบรกเกอร์ตัดหรือทริป'; v_symptom:='(เบรกเกอร์|เบรคเกอร์)';
  ELSIF v_text ~ 'ปลั๊ก' AND v_text ~ '(ไม่มีไฟ|ไฟไม่เข้า)' THEN
    v_category:='electrical'; v_title:='ปลั๊กไม่มีไฟ'; v_symptom:='(ปลั๊ก.*ไม่มีไฟ|ปลั๊ก.*ไฟไม่เข้า)';
  ELSIF v_text ~ 'RCU' AND v_text ~ '(ไม่ตัด|เสีย)' THEN
    v_category:='electrical'; v_title:='RCU ไม่ตัดหรือเสีย'; v_symptom:='RCU';
  ELSIF v_text ~ '(เตาไฟฟ้า|เตาแม่เหล็ก)' AND v_text ~ '(เสีย|ไม่ทำงาน)' THEN
    v_category:='appliance'; v_title:='เตาไฟฟ้าเสียหรือไม่ทำงาน'; v_symptom:='(เตาไฟฟ้า|เตาแม่เหล็ก)';
  ELSIF v_text ~ 'ไมโครเวฟ' AND v_text ~ '(เสีย|ไม่ทำงาน)' THEN
    v_category:='appliance'; v_title:='ไมโครเวฟเสียหรือไม่ทำงาน'; v_symptom:='ไมโครเวฟ';
  ELSE RETURN 'review'; END IF;
  -- Use the same allocator lock as manual review. Never merge by room/category alone.
  PERFORM pg_advisory_xact_lock(hashtextextended('hotel_maintenance_review_case_key',0));
  SELECT count(*),min(ticket_id::text)::uuid INTO v_count,v_match FROM public.hotel_maintenance_tickets
    WHERE upper(trim(location))=upper(v_room) AND category=v_category AND repair_status<>'closed'
      AND reported_at<=m.event_at AND (title||' '||coalesce(details,'')) ~ v_symptom;
  IF v_count>1 THEN RETURN 'review'; END IF;
  IF v_count=1 THEN
    IF m.quoted_message_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.hotel_maintenance_messages qm JOIN public.hotel_maintenance_ticket_messages l ON l.message_key=qm.message_key WHERE qm.source_id=m.source_id AND qm.line_message_id=m.quoted_message_id AND l.ticket_id<>v_match) THEN RETURN 'review'; END IF;
    INSERT INTO public.hotel_maintenance_ticket_messages(ticket_id,message_key,link_type) VALUES(v_match,p_message_key,'followup');
    UPDATE public.hotel_maintenance_tickets SET followup_count=followup_count+1,last_followup_at=greatest(coalesce(last_followup_at,m.event_at),m.event_at),updated_at=now() WHERE ticket_id=v_match;
    v_link:='exact location and symptom followup';
  ELSE
    -- Existing same-category issue (even closed), quoted ambiguity or explicit followup without a match: human review.
    IF m.quoted_message_id IS NOT NULL OR v_text ~ '(ยัง|ตามงาน|รอ|เข้าเช็ค|เข้าเช็ก)' OR q.proposed_fields->>'action' IS DISTINCT FROM 'new_candidate'
      OR EXISTS(SELECT 1 FROM public.hotel_maintenance_tickets WHERE upper(trim(location))=upper(v_room) AND category=v_category AND ((title||' '||coalesce(details,'')) ~ v_symptom OR v_room ~ '^[AB][0-9]{3}$')) THEN RETURN 'review'; END IF;
    SELECT coalesce(max(substring(case_key from 4)::integer),0)+1 INTO v_next FROM public.hotel_maintenance_tickets WHERE case_key ~ '^HM-[0-9]+$';
    v_case:='HM-'||lpad(v_next::text,greatest(3,length(v_next::text)),'0');
    INSERT INTO public.hotel_maintenance_tickets(case_key,source_id,location,building,category,title,details,reported_at,repair_status,response_status,urgency,responsibility)
      VALUES(v_case,m.source_id,v_room,v_building,v_category,v_title,v_text,m.event_at,'reported','no_response_observed','normal','pending_review') RETURNING ticket_id INTO v_match;
    INSERT INTO public.hotel_maintenance_ticket_messages(ticket_id,message_key,link_type) VALUES(v_match,p_message_key,'initial');
    v_link:='explicit new issue';
  END IF;
  UPDATE public.hotel_maintenance_review_queue SET review_state='approved',matched_ticket_id=v_match,decided_by=NULL,decided_at=now(),decision_note='AUTO_V1: '||v_link||'; no closure or assignment' WHERE message_key=p_message_key;
  RETURN 'approved';
END; $$;
REVOKE ALL ON FUNCTION public.hotel_maintenance_auto_triage(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hotel_maintenance_auto_triage(text) TO service_role;

-- Keep the existing bridge/RPC signature and return contract. Acquire locks in
-- the same order as manual review before the proposal update.
CREATE OR REPLACE FUNCTION public.hotel_maintenance_record_proposal(
  p_message_key text,p_proposed_fields jsonb,p_matched_ticket_id uuid DEFAULT NULL,
  p_match_confidence numeric DEFAULT NULL,p_reason text DEFAULT NULL,
  p_ai_provider text DEFAULT 'cloudflare_workers_ai',p_ai_model text DEFAULT NULL
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
BEGIN
  IF p_message_key IS NULL OR length(trim(p_message_key))=0 OR p_proposed_fields IS NULL OR jsonb_typeof(p_proposed_fields)<>'object' THEN RETURN 'invalid'; END IF;
  IF p_proposed_fields->>'status'='closed' THEN p_proposed_fields:=jsonb_set(p_proposed_fields,'{status}','"repair_reported"'::jsonb,true); END IF;
  PERFORM 1 FROM public.hotel_maintenance_messages WHERE message_key=p_message_key FOR UPDATE;
  IF NOT FOUND THEN RETURN 'ignored'; END IF;
  UPDATE public.hotel_maintenance_review_queue SET review_state='proposed',proposed_fields=p_proposed_fields,
    matched_ticket_id=p_matched_ticket_id,match_confidence=p_match_confidence,
    reason=coalesce(nullif(trim(p_reason),''),'AI proposal ready for supervisor review'),
    ai_provider=left(coalesce(p_ai_provider,'cloudflare_workers_ai'),80),ai_model=left(coalesce(p_ai_model,''),120),last_error=NULL,processed_at=now()
    WHERE message_key=p_message_key AND review_state IN ('pending','error');
  IF NOT FOUND THEN RETURN 'ignored'; END IF;
  PERFORM public.hotel_maintenance_auto_triage(p_message_key);
  RETURN 'proposed';
END; $$;
REVOKE ALL ON FUNCTION public.hotel_maintenance_record_proposal(text,jsonb,uuid,numeric,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hotel_maintenance_record_proposal(text,jsonb,uuid,numeric,text,text,text) TO service_role;
COMMIT;
