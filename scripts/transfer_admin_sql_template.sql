-- =============================================================================
-- transfer_admin_sql_template.sql
-- Law Delegation Platform — Transactional Admin & Workspace Ownership Transfer
-- =============================================================================
--
-- HOW TO USE:
--   1. Take a full PostgreSQL backup first (scripts/backup_postgres.sh).
--   2. Replace ALL placeholders below before executing:
--        <PROFESSOR_EMAIL>       e.g., so33@columbia.edu  (lowercase!)
--        <DEPARTING_ADMIN_EMAIL> e.g., departing-student@columbia.edu (lowercase!)
--        <NEW_TEST_PASSWORD_HASH> (only if rotating test@test.com)
--   3. Run this script in Supabase SQL Editor OR via psql (direct port 5432).
--   4. Inspect the SELECT verification outputs BEFORE running COMMIT.
--      If anything looks unexpected, run ROLLBACK; instead of COMMIT;.
--
-- NOTE: <PROFESSOR_EMAIL> must have already logged in once (email/password or
--       Google OAuth) so their row exists in public.users.
-- =============================================================================

BEGIN;

-- =============================================================================
-- STEP 1: Inspect current state (admins, workspaces, workspace owners/members)
-- =============================================================================

SELECT id, email, is_admin, can_add, can_delete, created_at
FROM public.users
ORDER BY is_admin DESC, created_at ASC;

SELECT id, name, created_by, created_at
FROM public.workspaces
ORDER BY created_at ASC;

SELECT wm.workspace_id, w.name AS workspace_name, wm.user_email, wm.role, wm.status, wm.created_at
FROM public.workspace_memberships wm
JOIN public.workspaces w ON w.id = wm.workspace_id
ORDER BY wm.workspace_id, wm.role, wm.user_email;

-- Verify target professor account exists in public.users
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM public.users
        WHERE LOWER(email) = LOWER('<PROFESSOR_EMAIL>')
    ) THEN
        RAISE EXCEPTION 'Target user <PROFESSOR_EMAIL> not found in public.users. Have Prof. O''Halloran sign in once before running this transfer.';
    END IF;
END $$;

-- =============================================================================
-- STEP 2: Promote Prof. O'Halloran to full platform admin
-- =============================================================================

UPDATE public.users
SET is_admin   = 1,
    can_add    = 1,
    can_delete = 1
WHERE LOWER(email) = LOWER('<PROFESSOR_EMAIL>');

-- =============================================================================
-- STEP 3: Transfer workspace creator & owner role on all non-system workspaces
--         (Includes canonical PRODUCTION workspace 'ws_prod_00000001')
-- =============================================================================

-- 3a. Update workspaces.created_by from departing admin or legacy non-system owner
--     to Prof. O'Halloran (skipping 'ws_system_templates' so system templates stay system-owned).
UPDATE public.workspaces
SET created_by = LOWER('<PROFESSOR_EMAIL>')
WHERE id != 'ws_system_templates'
  AND (
      LOWER(COALESCE(created_by, '')) = LOWER('<DEPARTING_ADMIN_EMAIL>')
      OR id = 'ws_prod_00000001'
  );

-- 3b. Ensure Prof. O'Halloran has an active 'owner' membership in every
--     non-system workspace (inserts if missing, promotes if already a member).
INSERT INTO public.workspace_memberships (id, workspace_id, user_email, role, status)
SELECT
    'wm_owner_' || md5(w.id || ':' || LOWER('<PROFESSOR_EMAIL>')),
    w.id,
    LOWER('<PROFESSOR_EMAIL>'),
    'owner',
    'active'
FROM public.workspaces w
WHERE w.id != 'ws_system_templates'
ON CONFLICT (workspace_id, user_email)
DO UPDATE SET
    role   = 'owner',
    status = 'active';

-- =============================================================================
-- STEP 4: Verify transfer results BEFORE committing
-- =============================================================================

SELECT id, email, is_admin, can_add, can_delete
FROM public.users
WHERE LOWER(email) IN (LOWER('<PROFESSOR_EMAIL>'), LOWER('<DEPARTING_ADMIN_EMAIL>'), 'test@test.com')
ORDER BY email;

SELECT id, name, created_by
FROM public.workspaces
ORDER BY id;

SELECT workspace_id, user_email, role, status
FROM public.workspace_memberships
WHERE role = 'owner'
   OR LOWER(user_email) IN (LOWER('<PROFESSOR_EMAIL>'), LOWER('<DEPARTING_ADMIN_EMAIL>'), 'test@test.com')
ORDER BY workspace_id, role, user_email;

-- =============================================================================
-- STEP 5 (OPTIONAL — COMMENTED OUT BY DEFAULT):
-- Demote departing student admin AFTER Prof. O'Halloran confirms login + admin UI
-- =============================================================================
-- Recommended: run this in a SEPARATE transaction after Prof. O'Halloran has
-- verified she can access Admin Users, PRODUCTION workspace, and Billing/Settings.
--
-- UPDATE public.users
-- SET is_admin   = 0,
--     can_add    = 0,
--     can_delete = 0
-- WHERE LOWER(email) = LOWER('<DEPARTING_ADMIN_EMAIL>');
--
-- UPDATE public.workspace_memberships
-- SET role   = 'member',
--     status = 'revoked'
-- WHERE LOWER(user_email) = LOWER('<DEPARTING_ADMIN_EMAIL>')
--   AND workspace_id != 'ws_system_templates';
--
-- -- Or remove departing student membership entirely:
-- -- DELETE FROM public.workspace_memberships
-- -- WHERE LOWER(user_email) = LOWER('<DEPARTING_ADMIN_EMAIL>');

-- =============================================================================
-- STEP 6 (OPTIONAL — COMMENTED OUT BY DEFAULT):
-- Rotate password or remove default seeded account `test@test.com`
-- =============================================================================
-- CRITICAL CODE WARNING (see backend/app/core/schema.py lines 167-185):
--   On EVERY backend startup in PostgreSQL mode, init_postgres_db():
--     1. Checks if 'test@test.com' exists in public.users; if missing, RE-INSERTS
--        it with password 'test@test.com' (PBKDF2-SHA256 hash).
--     2. Preserves an EXISTING password hash when ENV != 'development' and TEST_MODE != 1.
--     3. ALWAYS upserts workspace_memberships for 'test@test.com' on 'ws_prod_00000001'
--        with role = 'owner', status = 'active'!
--
-- Therefore:
--   - DO NOT simply DELETE 'test@test.com' while schema.py still contains this seed,
--     because the next backend restart will recreate it with the known password!
--   - Instead, EITHER:
--       (a) Rotate test@test.com's password hash in production using Python's
--           app.core.schema.hash_password('<strong-random-password>') (schema.py
--           preserves the existing hash when ENV=production), AND/OR
--       (b) Gate lines 167-185 of backend/app/core/schema.py behind `_is_dev_or_test()`
--           before deleting the row below.
--
-- -- Option A (recommended immediately): rotate password hash (keep ENV=production!)
-- -- UPDATE public.users
-- -- SET password_hash = '<PBKDF2_HASH_FROM_app.core.schema.hash_password>',
-- --     is_admin      = 0,
-- --     can_add       = 0,
-- --     can_delete    = 0
-- -- WHERE LOWER(email) = 'test@test.com';
--
-- -- Option B (ONLY after removing/gating the startup seed in backend/app/core/schema.py):
-- -- DELETE FROM public.workspace_memberships WHERE LOWER(user_email) = 'test@test.com';
-- -- DELETE FROM public.users WHERE LOWER(email) = 'test@test.com';

-- =============================================================================
-- FINALIZE
-- =============================================================================
-- Review all SELECT output above, then choose ONE:
--   COMMIT;
--   ROLLBACK;
ROLLBACK;
