BEGIN;

ALTER TABLE identity.accounts
  ADD CONSTRAINT accounts_legacy_identifier_pair CHECK ((auth_provider IS NULL) = (auth_subject IS NULL)),
  ADD CONSTRAINT accounts_email_normalized CHECK (email IS NULL OR (email = lower(btrim(email)) AND length(email) > 3)),
  ADD CONSTRAINT accounts_verified_email CHECK (email IS NOT NULL OR NOT email_verified);

ALTER TABLE community.profiles
  ADD CONSTRAINT profiles_reserved_username CHECK (username_normalized NOT IN
    ('admin', 'administrator', 'moderator', 'support', 'security', 'system', 'unlinked', 'unlinked_team'));

ALTER TABLE identity.auth_credentials
  ADD CONSTRAINT auth_credentials_password CHECK (provider_id <> 'credential' OR (password IS NOT NULL AND length(password) > 0));
ALTER TABLE identity.auth_rate_limits
  ADD CONSTRAINT auth_rate_limits_count CHECK (count >= 0);

CREATE TRIGGER auth_credentials_updated_at BEFORE UPDATE ON identity.auth_credentials
  FOR EACH ROW EXECUTE FUNCTION community.set_updated_at();
CREATE TRIGGER auth_sessions_updated_at BEFORE UPDATE ON identity.auth_sessions
  FOR EACH ROW EXECUTE FUNCTION community.set_updated_at();
CREATE TRIGGER auth_verification_tokens_updated_at BEFORE UPDATE ON identity.auth_verification_tokens
  FOR EACH ROW EXECUTE FUNCTION community.set_updated_at();

-- These functions accept only a server-validated private session ID, never an account ID.
-- Their caller has no direct table access. All names are qualified and search_path is fixed.
CREATE FUNCTION identity.current_public_profile(p_session_id uuid)
RETURNS TABLE(id uuid, username varchar)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT p.id, p.username
  FROM identity.auth_sessions s
  JOIN identity.accounts a ON a.id = s.user_id
  JOIN identity.account_profiles ap ON ap.account_id = a.id
  JOIN community.profiles p ON p.id = ap.profile_id
  WHERE s.id = p_session_id AND s.expires_at > clock_timestamp() AND a.email_verified;
$$;

CREATE FUNCTION identity.complete_onboarding(p_session_id uuid, p_username text)
RETURNS TABLE(id uuid, username varchar)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  actor uuid;
  profile uuid;
BEGIN
  IF p_username IS NULL OR p_username !~ '^[A-Za-z0-9][A-Za-z0-9_]{2,29}$'
    OR lower(p_username) IN ('admin', 'administrator', 'moderator', 'support', 'security', 'system', 'unlinked', 'unlinked_team') THEN
    RAISE EXCEPTION 'Invalid public username' USING ERRCODE = '23514';
  END IF;

  -- Serialize onboarding for this account and prevent concurrent session deletion.
  SELECT a.id INTO actor
  FROM identity.accounts a JOIN identity.auth_sessions s ON s.user_id = a.id
  WHERE s.id = p_session_id AND s.expires_at > clock_timestamp() AND a.email_verified
  FOR UPDATE OF a FOR SHARE OF s;
  IF actor IS NULL THEN
    RAISE EXCEPTION 'Verified session required' USING ERRCODE = '28000';
  END IF;

  SELECT ap.profile_id INTO profile FROM identity.account_profiles ap WHERE ap.account_id = actor;
  IF profile IS NULL THEN
    INSERT INTO community.profiles (username, username_normalized)
      VALUES (p_username, lower(p_username)) RETURNING community.profiles.id INTO profile;
    INSERT INTO identity.account_profiles (account_id, profile_id) VALUES (actor, profile);
  END IF;

  -- Repeated or interrupted requests return the already committed profile.
  RETURN QUERY SELECT p.id, p.username FROM community.profiles p WHERE p.id = profile;
END;
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA identity FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.current_public_profile(uuid), identity.complete_onboarding(uuid, text) FROM PUBLIC;

COMMIT;
