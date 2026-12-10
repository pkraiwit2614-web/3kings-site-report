-- Scoped Hotel Maintenance change. Owner and every other module stay unchanged.
-- Initial view for previously locked roles; Owner may subsequently choose none/view/manage.
-- Idempotent: only migrate previously protected cells, never overwrite later Owner edits.
WITH unlocked AS (
  UPDATE private.role_permission_matrix
  SET locked=false, level='view', default_level='view'
  WHERE module='hotel_maintenance'
    AND role IN ('viewer','purchase','defect_contributor','defect_editor')
    AND locked=true AND level='none' AND default_level='none'
  RETURNING 1
)
UPDATE private.role_permission_revision
SET revision=revision+1
WHERE id=true AND EXISTS (SELECT 1 FROM unlocked);

-- Preserve the existing function signature, authentication checks, privilege grants
-- and SECURITY DEFINER boundary. Only the Hotel Maintenance role allowlist changes.
CREATE OR REPLACE FUNCTION public.hotel_maintenance_assert_role(p_mode text DEFAULT 'view')
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'HOTEL_MAINTENANCE_UNAUTHORIZED';
  END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('view','manage') OR NOT EXISTS (
    SELECT 1 FROM private.role_permission_matrix m
    WHERE m.role=private.matrix_role()
      AND m.role IN ('owner','admin','viewer_editor','viewer','purchase','defect_contributor','defect_editor')
      AND m.module='hotel_maintenance'
      AND ((p_mode='view' AND m.level IN ('view','manage')) OR (p_mode='manage' AND m.level='manage'))
  ) THEN
    RAISE EXCEPTION 'HOTEL_MAINTENANCE_FORBIDDEN';
  END IF;
  RETURN v_uid;
END;
$$;
