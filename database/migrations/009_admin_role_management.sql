-- Migration 009: Admin-controlled user role management, session invalidation, and audit triggers.
-- Apply after 008_distributed_rate_limit.sql:
--   psql -v ON_ERROR_STOP=1 -d <db> -f database/migrations/009_admin_role_management.sql
--
-- Changes:
--   1. Protects the last active ADMIN from accidental demotion via BEFORE UPDATE OF role_id
--      trigger (fn_user_admin_demotion_guard / trg_user_admin_demotion_guard), complementing
--      trg_user_status_guard (migration 004).
--   2. Automatically revokes all active user_session rows when a user's role_id changes
--      (fn_revoke_sessions_on_role_change / trg_user_role_change_revoke_sessions).
--   3. Records USER_CREATED and USER_ROLE_CHANGED events in audit_log with acting actor_id
--      (from claimguard.actor_id) and before/after role metadata.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Last active ADMIN demotion guard
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_user_admin_demotion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    -- Serialize concurrent administrator role changes.
    PERFORM pg_advisory_xact_lock(900001, 1);
    IF OLD.role_id IS DISTINCT FROM NEW.role_id
       AND OLD.is_active
       AND EXISTS (SELECT 1 FROM app_role WHERE role_id = OLD.role_id AND role_name = 'ADMIN')
       AND NOT EXISTS (SELECT 1 FROM app_role WHERE role_id = NEW.role_id AND role_name = 'ADMIN')
       AND NOT EXISTS (
           SELECT 1
           FROM app_user u
           JOIN app_role r USING (role_id)
           WHERE r.role_name = 'ADMIN'
             AND u.is_active
             AND u.user_id <> OLD.user_id
       ) THEN
        RAISE EXCEPTION 'the last active administrator cannot be demoted'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_user_admin_demotion_guard ON app_user;
CREATE TRIGGER trg_user_admin_demotion_guard
    BEFORE UPDATE OF role_id ON app_user
    FOR EACH ROW EXECUTE FUNCTION fn_user_admin_demotion_guard();

-- ---------------------------------------------------------------------------
-- 2. Revoke active sessions immediately when a user's role changes
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_revoke_sessions_on_role_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE user_session
    SET    revoked_at = now()
    WHERE  user_id = NEW.user_id
      AND  revoked_at IS NULL;
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_user_role_change_revoke_sessions ON app_user;
CREATE TRIGGER trg_user_role_change_revoke_sessions
    AFTER UPDATE OF role_id ON app_user
    FOR EACH ROW WHEN (OLD.role_id IS DISTINCT FROM NEW.role_id)
    EXECUTE FUNCTION fn_revoke_sessions_on_role_change();

-- ---------------------------------------------------------------------------
-- 3. Audit triggers for USER_CREATED and USER_ROLE_CHANGED
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_user_created_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    v_actor uuid;
    v_role  varchar(30);
BEGIN
    v_actor := NULLIF(current_setting('claimguard.actor_id', true), '')::uuid;
    SELECT role_name INTO v_role FROM app_role WHERE role_id = NEW.role_id;
    INSERT INTO audit_log (actor_type, actor_id, action, target_user_id, details)
    VALUES (
        CASE WHEN v_actor IS NULL THEN 'SYSTEM' ELSE 'USER' END,
        v_actor,
        'USER_CREATED',
        NEW.user_id,
        jsonb_build_object(
            'source', 'database_trigger',
            'role', v_role,
            'email', NEW.email,
            'must_change_password', NEW.must_change_password,
            'email_verified', NEW.email_verified
        )
    );
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_user_created_audit ON app_user;
CREATE TRIGGER trg_user_created_audit
    AFTER INSERT ON app_user
    FOR EACH ROW EXECUTE FUNCTION fn_user_created_audit();

CREATE OR REPLACE FUNCTION fn_user_role_change_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    v_actor    uuid;
    v_old_role varchar(30);
    v_new_role varchar(30);
BEGIN
    v_actor := NULLIF(current_setting('claimguard.actor_id', true), '')::uuid;
    SELECT role_name INTO v_old_role FROM app_role WHERE role_id = OLD.role_id;
    SELECT role_name INTO v_new_role FROM app_role WHERE role_id = NEW.role_id;
    INSERT INTO audit_log (actor_type, actor_id, action, target_user_id, details)
    VALUES (
        CASE WHEN v_actor IS NULL THEN 'SYSTEM' ELSE 'USER' END,
        v_actor,
        'USER_ROLE_CHANGED',
        NEW.user_id,
        jsonb_build_object(
            'source', 'database_trigger',
            'previous_role', v_old_role,
            'new_role', v_new_role
        )
    );
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_user_role_change_audit ON app_user;
CREATE TRIGGER trg_user_role_change_audit
    AFTER UPDATE OF role_id ON app_user
    FOR EACH ROW WHEN (OLD.role_id IS DISTINCT FROM NEW.role_id)
    EXECUTE FUNCTION fn_user_role_change_audit();

COMMIT;
