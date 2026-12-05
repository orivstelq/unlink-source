BEGIN;
-- Previously shared approvals are historical assertions, never attributable signoff.
UPDATE community.companies c SET review_state='needs_re_review',review_expires_at=NULL,version=version+1
WHERE c.review_state='approved' AND NOT EXISTS(SELECT 1 FROM identity.company_reviews r WHERE r.company_id=c.id AND r.published_version=c.version AND r.approved_by IS NOT NULL AND r.published_by IS NOT NULL);
CREATE FUNCTION identity.lock_company_approval() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.published_at IS DISTINCT FROM OLD.published_at AND NEW.published_at IS NOT NULL THEN
  PERFORM 1 FROM identity.company_curators c JOIN identity.accounts a ON a.id=c.account_id WHERE c.id=NEW.approved_by AND c.enabled AND a.email_verified AND NEW.published_by IS NOT NULL AND NEW.redacted_at IS NULL FOR SHARE OF c,a;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Active attributable approval required at publication';END IF;
 END IF;
 RETURN NEW;
END;$$;
CREATE TRIGGER lock_company_approval BEFORE UPDATE OF published_at ON identity.company_reviews FOR EACH ROW EXECUTE FUNCTION identity.lock_company_approval();
REVOKE ALL ON FUNCTION identity.lock_company_approval() FROM PUBLIC;
COMMIT;
