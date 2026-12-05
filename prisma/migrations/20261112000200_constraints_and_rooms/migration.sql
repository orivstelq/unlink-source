BEGIN;

-- Canonical ASCII usernames avoid ambiguous Unicode normalization and collisions.
ALTER TABLE community.profiles
  ADD CONSTRAINT profiles_username_format CHECK (username ~ '^[A-Za-z0-9][A-Za-z0-9_]{2,29}$'),
  ADD CONSTRAINT profiles_username_normalized CHECK (username_normalized = lower(username));

ALTER TABLE identity.accounts
  ADD CONSTRAINT accounts_auth_provider_nonempty CHECK (length(btrim(auth_provider)) > 0),
  ADD CONSTRAINT accounts_auth_subject_nonempty CHECK (length(btrim(auth_subject)) > 0);

ALTER TABLE community.rooms
  ADD CONSTRAINT rooms_slug_format CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  ADD CONSTRAINT rooms_name_nonempty CHECK (length(btrim(name)) > 0),
  ADD CONSTRAINT rooms_description_nonempty CHECK (length(btrim(description)) > 0);

ALTER TABLE community.posts
  ADD CONSTRAINT posts_title_nonempty CHECK (length(btrim(title)) > 0),
  ADD CONSTRAINT posts_body_nonempty CHECK (length(btrim(body)) > 0);

ALTER TABLE verification.metadata
  ADD CONSTRAINT verification_status CHECK (status IN ('pending', 'verified', 'rejected', 'expired')),
  ADD CONSTRAINT verification_timestamp CHECK ((status = 'verified') = (verified_at IS NOT NULL));

-- Keep updated_at reliable for SQL and future ORM writes alike.
CREATE FUNCTION community.set_updated_at() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.updated_at = clock_timestamp();
  RETURN NEW;
END;
$$;

CREATE TRIGGER accounts_updated_at BEFORE UPDATE ON identity.accounts
  FOR EACH ROW EXECUTE FUNCTION community.set_updated_at();
CREATE TRIGGER profiles_updated_at BEFORE UPDATE ON community.profiles
  FOR EACH ROW EXECUTE FUNCTION community.set_updated_at();
CREATE TRIGGER rooms_updated_at BEFORE UPDATE ON community.rooms
  FOR EACH ROW EXECUTE FUNCTION community.set_updated_at();
CREATE TRIGGER posts_updated_at BEFORE UPDATE ON community.posts
  FOR EACH ROW EXECUTE FUNCTION community.set_updated_at();
CREATE TRIGGER verification_updated_at BEFORE UPDATE ON verification.metadata
  FOR EACH ROW EXECUTE FUNCTION community.set_updated_at();

REVOKE ALL ON SCHEMA community, identity, verification FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA community, identity, verification FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA community, identity, verification FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA community, identity, verification FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA community, identity, verification REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA community, identity, verification REVOKE ALL ON SEQUENCES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA community, identity, verification REVOKE ALL ON FUNCTIONS FROM PUBLIC;

-- Product definitions only. Never seed accounts, profiles, posts, or testimonials.
INSERT INTO community.rooms (id, slug, name, description) VALUES
  ('00000000-0000-4000-8000-000000000001', 'waiting-room', 'The Waiting Room', 'Interviews, applications, and everything in between'),
  ('00000000-0000-4000-8000-000000000002', 'breakroom', 'The Breakroom', 'The everyday reality of working life'),
  ('00000000-0000-4000-8000-000000000003', 'dev-room', 'The Dev Room', 'Building, learning, and engineering'),
  ('00000000-0000-4000-8000-000000000004', 'next-move', 'Next Move', 'Career changes and the next chapter');

COMMIT;
