-- Runtime roles. Neither can log in here: provisioning sets the login and password from env.
-- Creating a BYPASSRLS role needs a superuser, so a non-superuser owner fails this migration.
-- opentab_app: what the web app and the worker run as. Row-level security applies.
-- opentab_system: cross-org sweeps only, with the narrow grants listed below.
DO $$
BEGIN
	IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'opentab_app') THEN
		CREATE ROLE opentab_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
	END IF;
	IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'opentab_system') THEN
		CREATE ROLE opentab_system NOLOGIN NOSUPERUSER BYPASSRLS;
	END IF;
END
$$;--> statement-breakpoint
-- Roles are cluster-wide and outlive a database reset, so a role that already exists may carry
-- other flags. Set them every time; a non-superuser owner fails here, loudly.
ALTER ROLE opentab_app NOLOGIN NOSUPERUSER NOBYPASSRLS;--> statement-breakpoint
ALTER ROLE opentab_system NOLOGIN NOSUPERUSER BYPASSRLS;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO opentab_app, opentab_system;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO opentab_app;--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO opentab_app;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO opentab_app;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO opentab_app;--> statement-breakpoint
-- Reference tables are written by migrations only.
REVOKE INSERT, UPDATE, DELETE ON "expense_group" FROM opentab_app;--> statement-breakpoint
-- opentab_system: one block per sweep. Columns are the routing keys the sweep reads;
-- the per-org work then runs as opentab_app inside that org. No INSERT anywhere.
-- Sweep: myDATA schedulers (which orgs have an active credential).
GRANT SELECT ("org_id", "kind", "is_active") ON "country_integration_credential" TO opentab_system;--> statement-breakpoint
-- Sweep: mailbox tick (which mailboxes are due).
GRANT SELECT ("id", "org_id", "enabled", "updated_at") ON "mailbox_account" TO opentab_system;--> statement-breakpoint
GRANT SELECT ("org_id", "connector", "last_started_at", "last_error") ON "connector_sync_state" TO opentab_system;--> statement-breakpoint
-- Sweep: outbox drain (claims due rows of every org, then deletes or retries them).
GRANT SELECT, UPDATE, DELETE ON "job_outbox" TO opentab_system;--> statement-breakpoint
-- Sweep: expire packages (which ready packages are past their end date).
GRANT SELECT ("id", "org_id", "status", "expires_at", "file_path") ON "accountant_package" TO opentab_system;--> statement-breakpoint
-- Sweeps: document PDF fetch, and removal of old files of mail that was not an invoice.
GRANT SELECT ("org_id", "source", "status", "file_path", "pdf_state", "pdf_next_attempt_at", "ignore_reason", "amount", "created_at", "updated_at") ON "inbound_document" TO opentab_system;--> statement-breakpoint
-- Public share links: the visitor has no org yet. This returns the ids of the package behind a
-- token hash and nothing else; the caller then reads and claims the package inside that org.
CREATE FUNCTION "resolve_share_package"(p_token_hash text)
RETURNS TABLE (package_id uuid, package_org_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
	SELECT p.id, p.org_id FROM "accountant_package" p WHERE p.share_token_hash = p_token_hash
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "resolve_share_package"(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "resolve_share_package"(text) TO opentab_app;
