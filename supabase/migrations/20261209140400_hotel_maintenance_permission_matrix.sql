-- Add only Hotel Maintenance permissions; preserve all existing module rows.
-- Owner and external/non-internal roles remain protected by the existing role boundary.
WITH inserted AS (
  INSERT INTO private.role_permission_matrix (role,module,level,default_level,locked)
  VALUES
    ('owner','hotel_maintenance','manage','manage',true),
    ('admin','hotel_maintenance','manage','manage',false),
    ('viewer_editor','hotel_maintenance','manage','manage',false),
    ('viewer','hotel_maintenance','none','none',true),
    ('purchase','hotel_maintenance','none','none',true),
    ('defect_contributor','hotel_maintenance','none','none',true),
    ('defect_editor','hotel_maintenance','none','none',true)
  ON CONFLICT (role,module) DO NOTHING
  RETURNING 1
)
UPDATE private.role_permission_revision SET revision=revision+1 WHERE id=true AND EXISTS (SELECT 1 FROM inserted);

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
      AND m.role IN ('owner','admin','viewer_editor')
      AND m.module='hotel_maintenance'
      AND ((p_mode='view' AND m.level IN ('view','manage')) OR (p_mode='manage' AND m.level='manage'))
  ) THEN
    RAISE EXCEPTION 'HOTEL_MAINTENANCE_FORBIDDEN';
  END IF;
  RETURN v_uid;
END;
$$;
