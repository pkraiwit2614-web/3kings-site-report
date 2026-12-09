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
