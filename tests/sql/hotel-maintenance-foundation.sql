\set ON_ERROR_STOP on
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
\ir ../../supabase/migrations/20261209100000_hotel_maintenance_foundation.sql
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hotel_maintenance_sources','hotel_maintenance_messages','hotel_maintenance_tickets','hotel_maintenance_ticket_messages','hotel_maintenance_review_queue'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=('public.'||t)::regclass) THEN RAISE EXCEPTION 'RLS off: %',t; END IF;
    IF has_table_privilege('anon','public.'||t,'SELECT') OR has_table_privilege('authenticated','public.'||t,'SELECT') OR has_table_privilege('authenticated','public.'||t,'INSERT') THEN RAISE EXCEPTION 'Client access: %',t; END IF;
    IF NOT has_table_privilege('service_role','public.'||t,'INSERT') THEN RAISE EXCEPTION 'Missing server grant: %',t; END IF;
  END LOOP;
END $$;
SET ROLE service_role;
INSERT INTO public.hotel_maintenance_sources(source_id,source_kind) VALUES ('synthetic-import','manual_import');
INSERT INTO public.hotel_maintenance_messages(message_key,source_id,source_kind,event_at,message_type,message_text) VALUES ('synthetic-1','synthetic-import','manual_import','2026-01-01T09:00:00+07','text','Synthetic maintenance request');
INSERT INTO public.hotel_maintenance_messages(message_key,source_id,source_kind,event_at,message_type) VALUES ('synthetic-1','synthetic-import','manual_import','2026-01-01T09:00:00+07','text') ON CONFLICT(message_key) DO NOTHING;
INSERT INTO public.hotel_maintenance_tickets(case_key,source_id,location,title,reported_at) VALUES ('synthetic-a','synthetic-import','T001','Synthetic repair','2026-01-01T09:00:00+07');
INSERT INTO public.hotel_maintenance_ticket_messages SELECT ticket_id,'synthetic-1','initial' FROM public.hotel_maintenance_tickets WHERE case_key='synthetic-a';
INSERT INTO public.hotel_maintenance_review_queue(message_key,proposed_fields) VALUES ('synthetic-1','{"category":"unknown"}');
DO $$
BEGIN
 IF (SELECT count(*) FROM public.hotel_maintenance_messages)<>1 THEN RAISE EXCEPTION 'Duplicate message'; END IF;
 IF (SELECT response_status FROM public.hotel_maintenance_tickets WHERE case_key='synthetic-a')<>'unknown' THEN RAISE EXCEPTION 'Response invented'; END IF;
 BEGIN
  UPDATE public.hotel_maintenance_tickets SET repair_status='closed' WHERE case_key='synthetic-a';
  RAISE EXCEPTION 'Closure without evidence was allowed';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
 IF (SELECT repair_status FROM public.hotel_maintenance_tickets WHERE case_key='synthetic-a')<>'reported' THEN RAISE EXCEPTION 'Unexpected status update'; END IF;
END $$;
RESET ROLE;
SET ROLE anon;
DO $$ BEGIN
 BEGIN
   PERFORM * FROM public.hotel_maintenance_messages;
   RAISE EXCEPTION 'Anonymous access permitted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET ROLE authenticated;
DO $$ BEGIN
 BEGIN
   PERFORM * FROM public.hotel_maintenance_messages;
   RAISE EXCEPTION 'Authenticated access permitted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SELECT 'hotel maintenance synthetic SQL checks passed' AS result;
