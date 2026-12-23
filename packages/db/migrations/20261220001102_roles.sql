-- Roles, memberships and rights are set by scripts/access.mjs after the migrations, at every
-- db-sync start, so no migration edits two places. Only the PUBLIC revoke below lives here.
-- Public share links: the visitor has no org yet. This returns the ids of the package behind a
-- token hash and nothing else; the caller then reads and claims the package inside that org.
CREATE FUNCTION "resolve_share_package"(p_token_hash text)
RETURNS TABLE (package_id uuid, package_org_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
	SELECT p.id, p.org_id FROM "accountant_package" p WHERE p.share_token_hash = p_token_hash
$$;--> statement-breakpoint
-- The function runs with its owner's rights, so PUBLIC never gets EXECUTE (no role needed for this).
REVOKE ALL ON FUNCTION "resolve_share_package"(text) FROM PUBLIC;
