BEGIN;
ALTER TABLE community.profiles ADD COLUMN display_name varchar(80),ADD COLUMN bio varchar(500),ADD COLUMN version integer NOT NULL DEFAULT 0;
ALTER TABLE community.profiles ADD CONSTRAINT profiles_public_fields CHECK(version>=0 AND (display_name IS NULL OR length(btrim(display_name)) BETWEEN 1 AND 80) AND (bio IS NULL OR length(btrim(bio)) BETWEEN 1 AND 500));
CREATE INDEX posts_discovery_idx ON community.posts USING gin(to_tsvector('simple'::regconfig,title||' '||body)) WHERE NOT is_reply AND hidden_at IS NULL AND deleted_at IS NULL AND purged_at IS NULL;
CREATE INDEX profiles_discovery_idx ON community.profiles USING gin(to_tsvector('simple'::regconfig,username||' '||COALESCE(display_name,'')||' '||COALESCE(bio,'')));
CREATE INDEX rooms_discovery_idx ON community.rooms USING gin(to_tsvector('simple'::regconfig,name||' '||description)) WHERE is_open;
CREATE INDEX profiles_created_id_idx ON community.profiles(created_at DESC,id DESC);
CREATE FUNCTION community.own_profile(p_session uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE author uuid; result jsonb;
BEGIN
 SELECT a.profile_id INTO author FROM identity.community_actor(p_session,false) a;
 SELECT jsonb_build_object('id',p.id,'username',p.username,'displayName',p.display_name,'bio',p.bio,'version',p.version) INTO result FROM community.profiles p WHERE p.id=author;
 RETURN result;
END;
$$;
CREATE FUNCTION community.update_public_profile(p_session uuid,p_display text,p_bio text,p_version integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor record; target community.profiles%ROWTYPE;
 whitespace text:=E' \t\n\r\f\013'||U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
 p_display:=NULLIF(btrim(p_display,whitespace),'');p_bio:=NULLIF(btrim(p_bio,whitespace),'');
 IF p_version IS NULL OR p_version NOT BETWEEN 0 AND 2147483646 OR length(p_display)>80 OR length(p_bio)>500 OR p_display ~ E'[\n\r\t]' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid public profile'; END IF;
 SELECT * INTO actor FROM identity.community_actor(p_session,false);
 SELECT * INTO target FROM community.profiles WHERE id=actor.profile_id FOR UPDATE;
 IF target.display_name IS NOT DISTINCT FROM p_display AND target.bio IS NOT DISTINCT FROM p_bio THEN RETURN community.own_profile(p_session); END IF;
 IF target.version<>p_version THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Profile changed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM identity.auth_sessions WHERE id=p_session AND expires_at>clock_timestamp()) THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Session expired'; END IF;
 PERFORM identity.interaction_quota(actor.account_id);
 UPDATE community.profiles SET display_name=p_display,bio=p_bio,version=version+1 WHERE id=actor.profile_id;
 RETURN community.own_profile(p_session);
END;
$$;
REVOKE ALL ON FUNCTION community.own_profile(uuid),community.update_public_profile(uuid,text,text,integer) FROM PUBLIC;
COMMIT;
