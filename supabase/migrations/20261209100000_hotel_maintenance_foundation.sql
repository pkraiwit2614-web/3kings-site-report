-- Isolated, server-only foundation; no existing table, policy, trigger or route is changed.
BEGIN;
CREATE TABLE public.hotel_maintenance_sources (
  source_id text PRIMARY KEY CHECK (length(source_id) BETWEEN 1 AND 128),
  source_kind text NOT NULL CHECK (source_kind IN ('line_group','manual_import')),
  enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (source_kind <> 'line_group' OR source_id ~ '^C[0-9a-fA-F]{32}$')
);
CREATE TABLE public.hotel_maintenance_messages (
  message_key text PRIMARY KEY,
  source_id text NOT NULL REFERENCES public.hotel_maintenance_sources(source_id),
  source_kind text NOT NULL CHECK (source_kind IN ('line_webhook','manual_import')),
  event_at timestamptz NOT NULL,
  line_message_id text,
  quoted_message_id text,
  message_type text NOT NULL,
  message_text text,
  withdrawn_at timestamptz,
  received_at timestamptz NOT NULL DEFAULT now(),
  CHECK (length(message_key) BETWEEN 1 AND 256),
  CHECK (withdrawn_at IS NULL OR message_text IS NULL),
  UNIQUE(source_id,line_message_id)
);
CREATE TABLE public.hotel_maintenance_tickets (
  ticket_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_key text NOT NULL UNIQUE,
  source_id text NOT NULL REFERENCES public.hotel_maintenance_sources(source_id),
  location text,
  category text NOT NULL DEFAULT 'unknown',
  title text NOT NULL CHECK (length(trim(title))>0),
  details text,
  reported_at timestamptz NOT NULL,
  repair_status text NOT NULL DEFAULT 'reported' CHECK (repair_status IN ('reported','accepted','scheduled','in_progress','waiting_parts','waiting_access','waiting_claim','temporary_fix','repair_reported','closed','reopened','review')),
  response_status text NOT NULL DEFAULT 'unknown' CHECK (response_status IN ('unknown','no_response_observed','response_observed','accepted','schedule_confirmed','review')),
  first_response_at timestamptz,
  scheduled_at timestamptz,
  repair_reported_at timestamptz,
  closed_at timestamptz,
  closure_evidence text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (first_response_at IS NULL OR first_response_at >= reported_at),
  CHECK (repair_status <> 'closed' OR (closed_at IS NOT NULL AND length(trim(coalesce(closure_evidence,'')))>0))
);
CREATE TABLE public.hotel_maintenance_ticket_messages (
  ticket_id uuid NOT NULL REFERENCES public.hotel_maintenance_tickets(ticket_id),
  message_key text NOT NULL REFERENCES public.hotel_maintenance_messages(message_key),
  link_type text NOT NULL CHECK (link_type IN ('initial','followup','response','appointment','repair_report','review')),
  PRIMARY KEY(ticket_id,message_key)
);
CREATE TABLE public.hotel_maintenance_review_queue (
  message_key text PRIMARY KEY REFERENCES public.hotel_maintenance_messages(message_key),
  review_state text NOT NULL DEFAULT 'pending' CHECK (review_state IN ('pending','proposed','approved','rejected','withdrawn','error')),
  proposed_fields jsonb,
  reason text,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (proposed_fields IS NULL OR jsonb_typeof(proposed_fields)='object')
);
CREATE INDEX hotel_maintenance_messages_source_time_idx ON public.hotel_maintenance_messages(source_id,event_at);
CREATE INDEX hotel_maintenance_tickets_status_idx ON public.hotel_maintenance_tickets(repair_status,response_status,reported_at);
CREATE INDEX hotel_maintenance_ticket_messages_message_idx ON public.hotel_maintenance_ticket_messages(message_key);
CREATE INDEX hotel_maintenance_queue_state_idx ON public.hotel_maintenance_review_queue(review_state,created_at);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hotel_maintenance_sources','hotel_maintenance_messages','hotel_maintenance_tickets','hotel_maintenance_ticket_messages','hotel_maintenance_review_queue'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated',t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE public.%I TO service_role',t);
  END LOOP;
END $$;
COMMENT ON TABLE public.hotel_maintenance_messages IS 'Private maintenance evidence. Server-only; do not persist reply tokens, sender identifiers or full unrelated webhook payloads.';
COMMENT ON TABLE public.hotel_maintenance_review_queue IS 'AI proposals only; never close a repair based on an unreviewed proposal.';
COMMIT;
