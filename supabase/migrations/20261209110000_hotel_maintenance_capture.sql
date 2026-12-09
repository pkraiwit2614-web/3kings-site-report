-- Hotel Maintenance only: atomic message/queue persistence, server-only, fail closed.
BEGIN;
CREATE FUNCTION public.hotel_maintenance_capture(
  p_group_id text, p_message_id text, p_event_at timestamptz,
  p_message_type text, p_text text, p_quoted_message_id text,
  p_withdrawn boolean DEFAULT false
) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public
AS $$
DECLARE k text; inserted integer;
BEGIN
  IF p_group_id IS NULL OR p_group_id !~ '^C[0-9a-fA-F]{32}$'
    OR p_message_id IS NULL OR p_message_id !~ '^[0-9]{1,40}$'
    OR p_event_at IS NULL OR p_withdrawn IS NULL
    OR p_message_type IS NULL OR p_message_type NOT IN ('text','image','video','audio','file','sticker','location','other','unsend')
    OR length(coalesce(p_text,''))>10000
    OR (p_quoted_message_id IS NOT NULL AND p_quoted_message_id !~ '^[0-9]{1,40}$')
    OR (p_withdrawn AND p_message_type <> 'unsend')
    OR (NOT p_withdrawn AND p_message_type = 'unsend')
    OR (p_message_type <> 'text' AND p_text IS NOT NULL)
  THEN RETURN 'invalid'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.hotel_maintenance_sources
    WHERE source_id=p_group_id AND source_kind='line_group' AND enabled IS TRUE)
  THEN RETURN 'ignored'; END IF;
  k := 'line:'||p_group_id||':'||p_message_id;
  IF p_withdrawn THEN
    INSERT INTO public.hotel_maintenance_messages(message_key,source_id,source_kind,event_at,line_message_id,message_type,withdrawn_at)
      VALUES(k,p_group_id,'line_webhook',p_event_at,p_message_id,'unsend',p_event_at)
      ON CONFLICT(message_key) DO UPDATE SET message_text=NULL,quoted_message_id=NULL,withdrawn_at=coalesce(hotel_maintenance_messages.withdrawn_at,excluded.withdrawn_at);
    INSERT INTO public.hotel_maintenance_review_queue(message_key,review_state,reason)
      VALUES(k,'withdrawn','LINE unsend; review linked ticket evidence')
      ON CONFLICT(message_key) DO UPDATE SET review_state='withdrawn',proposed_fields=NULL,reason=excluded.reason;
    RETURN 'withdrawn';
  END IF;
  INSERT INTO public.hotel_maintenance_messages(message_key,source_id,source_kind,event_at,line_message_id,quoted_message_id,message_type,message_text)
    VALUES(k,p_group_id,'line_webhook',p_event_at,p_message_id,p_quoted_message_id,p_message_type,p_text)
    ON CONFLICT(message_key) DO NOTHING;
  GET DIAGNOSTICS inserted=ROW_COUNT;
  IF inserted=0 THEN RETURN 'duplicate'; END IF;
  INSERT INTO public.hotel_maintenance_review_queue(message_key,review_state,reason)
    VALUES(k,'pending',CASE WHEN p_message_type='text' THEN 'Await AI classification' ELSE 'Non-text evidence requires review' END)
    ON CONFLICT(message_key) DO NOTHING;
  RETURN 'captured';
END $$;
REVOKE ALL ON FUNCTION public.hotel_maintenance_capture(text,text,timestamptz,text,text,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.hotel_maintenance_capture(text,text,timestamptz,text,text,text,boolean) TO service_role;
COMMENT ON FUNCTION public.hotel_maintenance_capture(text,text,timestamptz,text,text,text,boolean) IS 'Server-only atomic ingestion; never updates a maintenance ticket, Defect Flow or Work Order.';
COMMIT;
