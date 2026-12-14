\set ON_ERROR_STOP on
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
\ir ../../supabase/migrations/20261209100000_hotel_maintenance_foundation.sql
\ir ../../supabase/migrations/20261209110000_hotel_maintenance_capture.sql
DO $$ BEGIN
 IF has_function_privilege('anon','public.hotel_maintenance_capture(text,text,timestamptz,text,text,text,boolean)','EXECUTE') OR has_function_privilege('authenticated','public.hotel_maintenance_capture(text,text,timestamptz,text,text,text,boolean)','EXECUTE') THEN RAISE EXCEPTION 'client RPC privilege'; END IF;
END $$;
SET ROLE service_role;
INSERT INTO public.hotel_maintenance_sources(source_id,source_kind,enabled) VALUES ('Caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','line_group',true),('Cbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb','line_group',false);
DO $$ DECLARE g text:='Caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'; ts timestamptz:='2026-01-01T09:00:00+07'; BEGIN
 IF public.hotel_maintenance_capture('Cbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb','1',ts,'text','ignore',NULL,false)<>'ignored' THEN RAISE EXCEPTION 'allowlist failure'; END IF;
 IF public.hotel_maintenance_capture(g,'1',ts,'text','synthetic',NULL,false)<>'captured' THEN RAISE EXCEPTION 'capture failure'; END IF;
 IF public.hotel_maintenance_capture(g,'1',ts,'text','duplicate',NULL,false)<>'duplicate' THEN RAISE EXCEPTION 'dedup failure'; END IF;
 IF (SELECT count(*) FROM public.hotel_maintenance_review_queue)<>1 THEN RAISE EXCEPTION 'queue mismatch'; END IF;
 IF public.hotel_maintenance_capture(g,'1',ts,'unsend',NULL,NULL,true)<>'withdrawn' THEN RAISE EXCEPTION 'unsend failure'; END IF;
 IF public.hotel_maintenance_capture(g,'1',ts,'text','must not restore',NULL,false)<>'duplicate' THEN RAISE EXCEPTION 'unsend redelivery failure'; END IF;
 IF EXISTS(SELECT 1 FROM public.hotel_maintenance_messages WHERE line_message_id='1' AND message_text IS NOT NULL) THEN RAISE EXCEPTION 'withdrawn text retained'; END IF;
 IF EXISTS(SELECT 1 FROM public.hotel_maintenance_tickets) THEN RAISE EXCEPTION 'unexpected ticket mutation'; END IF;
END $$;
RESET ROLE;


-- Exercise the production migration on the isolated PostgreSQL service using real tables.
CREATE SCHEMA IF NOT EXISTS auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
CREATE TABLE public.profiles(user_id uuid, role text, active boolean);
\ir ../../supabase/migrations/20261209115340_hotel_maintenance_ops.sql
\ir ../../supabase/migrations/20261211095000_hotel_maintenance_review_idempotency.sql
\ir ../../supabase/migrations/20261214110000_hotel_maintenance_safe_auto_triage.sql
DO $$ BEGIN
 IF has_function_privilege('anon','public.hotel_maintenance_auto_triage(text)','EXECUTE') OR has_function_privilege('authenticated','public.hotel_maintenance_auto_triage(text)','EXECUTE') THEN RAISE EXCEPTION 'auto triage client access'; END IF;
 IF has_function_privilege('authenticated','public.hotel_maintenance_record_proposal(text,jsonb,uuid,numeric,text,text,text)','EXECUTE') THEN RAISE EXCEPTION 'proposal client access'; END IF;
END $$;
SET ROLE service_role;
DO $$
DECLARE
 g text:='Caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
 ts timestamptz:='2026-01-02T09:00:00+07';
 k text;
 item record;
BEGIN
 FOR item IN SELECT * FROM (VALUES
 ('20','A323 ท่อในห้องน้ำมีกลิ่นครับ',NULL::text,'new_candidate','approved'),
 ('21','A323 ท่อยังมีกลิ่นอยู่ครับ',NULL,'followup_candidate','approved'),
 ('22','A323 ท่อหายเหม็นแล้วครับ',NULL,'new_candidate','proposed'),
 ('23','ขอบคุณครับ',NULL,'unrelated','rejected'),
 ('24','รับทราบครับ','20','response_candidate','approved'),
 ('25','A323 B711 ท่อมีกลิ่นครับ',NULL,'new_candidate','proposed'),
 ('26','B408 ชุดตกแต่ง ห้องแขกค่ะ',NULL,'new_candidate','proposed'),
 ('27','เตาไฟฟ้าเสียครับ',NULL,'new_candidate','proposed'),
 ('28','ห้องอาหารตึกB ไฟเส้นตู้โชว์ขาดครับ',NULL,'new_candidate','approved'),
 ('29','A323 ไฟเส้นห้องครัวขาดครับ',NULL,'new_candidate','approved'),
 ('30','A323 ท่อเดนมีกลิ่นครับ','29','new_candidate','proposed'),
 ('31','A323 ท่อยังมีกลิ่นครับ',NULL,'followup_candidate','approved'),
 ('32','B711 ท่อยังมีกลิ่นครับ',NULL,'followup_candidate','proposed'),
 ('33','B711 ท่อมีกลิ่นครับ',NULL,'new_candidate','approved'),
 ('34','B711 ท่อมีกลิ่นครับ',NULL,'new_candidate','approved'),
 ('35','A602 แอร์น้ำหยดครับ',NULL,'new_candidate','approved'),
 ('36','A602 แอร์น้ำหยดอีกครับ',NULL,'followup_candidate','approved'),
 ('37','A602 แอร์ไม่เสียครับ',NULL,'new_candidate','proposed'),
 ('38','B711 ท่อไม่เหม็นครับ',NULL,'new_candidate','proposed'),
 ('39','A717 ไฟเส้นไม่ขาดครับ',NULL,'new_candidate','proposed'),
 ('40','A206 เบรกเกอร์ตัดครับ',NULL,'new_candidate','approved'),
 ('41','A611 RCU ไม่ตัดครับ',NULL,'new_candidate','approved'),
 ('42','A216 เตาไฟฟ้าเสียครับ',NULL,'new_candidate','approved'),
 ('43','A206 เบรกเกอร์ตัดไหมครับ',NULL,'new_candidate','proposed'),
 ('44','A323 ท่อไม่มีกลิ่นครับ',NULL,'new_candidate','proposed')
 ) AS v(id,txt,quote,action,expected) LOOP
   IF public.hotel_maintenance_capture(g,item.id,ts+make_interval(secs=>item.id::int),'text',item.txt,item.quote,false)<>'captured' THEN RAISE EXCEPTION 'capture failed %',item.id; END IF;
   SELECT message_key INTO k FROM public.hotel_maintenance_messages WHERE source_id=g AND line_message_id=item.id;
   IF public.hotel_maintenance_record_proposal(k,jsonb_build_object('action',item.action,'status','reported'))<>'proposed' THEN RAISE EXCEPTION 'proposal failed %',item.id; END IF;
   IF (SELECT review_state FROM public.hotel_maintenance_review_queue WHERE message_key=k)<>item.expected THEN RAISE EXCEPTION 'unexpected decision %',item.id; END IF;
   IF public.hotel_maintenance_record_proposal(k,'{"action":"new_candidate"}'::jsonb)<>'ignored' THEN RAISE EXCEPTION 'replay failed %',item.id; END IF;
 END LOOP;
 IF (SELECT count(*) FROM public.hotel_maintenance_tickets)<>8 THEN RAISE EXCEPTION 'ticket count or duplicate'; END IF;
 IF (SELECT followup_count FROM public.hotel_maintenance_tickets WHERE location='A323' AND category='plumbing')<>2 THEN RAISE EXCEPTION 'followup count'; END IF;
 IF (SELECT count(*) FROM public.hotel_maintenance_tickets WHERE repair_status<>'reported' OR responsibility<>'pending_review' OR closed_at IS NOT NULL)<>0 THEN RAISE EXCEPTION 'unauthorized closure or assignment'; END IF;
 IF (SELECT count(*) FROM public.hotel_maintenance_ticket_messages)<>13 THEN RAISE EXCEPTION 'link count'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.hotel_maintenance_messages WHERE line_message_id='23' AND message_text='ขอบคุณครับ') THEN RAISE EXCEPTION 'raw evidence loss'; END IF;
END $$;
RESET ROLE;
