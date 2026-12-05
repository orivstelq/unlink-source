BEGIN;
CREATE TABLE identity.field_preferences (
 account_id uuid PRIMARY KEY REFERENCES identity.accounts(id) ON DELETE CASCADE,
 version integer NOT NULL DEFAULT 0 CHECK(version BETWEEN 0 AND 2147483646),
 updated_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE identity.field_follows (
 account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,
 field_id uuid NOT NULL REFERENCES community.fields(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(account_id,field_id)
);
CREATE INDEX field_follows_field_idx ON identity.field_follows(field_id,account_id);
ALTER TABLE identity.field_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.field_follows ENABLE ROW LEVEL SECURITY;

-- Internal capability only. Runtime callers cannot choose an account or read this result.
CREATE FUNCTION identity.field_actor(p_session uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; expiry timestamptz;
BEGIN
 SELECT a.id,s.expires_at INTO actor,expiry FROM identity.accounts a
 JOIN identity.auth_sessions s ON s.user_id=a.id
 WHERE s.id=p_session AND a.email_verified FOR UPDATE OF a FOR SHARE OF s;
 IF actor IS NULL OR expiry<=clock_timestamp() THEN
  RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Active confirmed session required';
 END IF;
 RETURN actor;
END;
$$;
CREATE FUNCTION community.own_fields(p_session uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; revision integer; selections jsonb;
BEGIN
 actor:=identity.field_actor(p_session);
 SELECT p.version INTO revision FROM identity.field_preferences p WHERE p.account_id=actor;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',f.id,'slug',f.slug,'name',f.name,'active',f.status='active') ORDER BY f.display_order,f.id),'[]'::jsonb)
 INTO selections FROM identity.field_follows ff JOIN community.fields f ON f.id=ff.field_id WHERE ff.account_id=actor;
 RETURN jsonb_build_object('version',COALESCE(revision,0),'fields',selections);
END;
$$;
CREATE FUNCTION community.set_fields(p_session uuid,p_fields uuid[],p_version integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; revision integer; current_ids uuid[]; desired uuid[]; valid_count integer;
BEGIN
 IF p_fields IS NULL OR cardinality(p_fields)>30 OR array_ndims(p_fields)>1 OR array_position(p_fields,NULL) IS NOT NULL
 OR p_version IS NULL OR p_version NOT BETWEEN 0 AND 2147483645 THEN
  RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid interest selections';
 END IF;
 SELECT COALESCE(array_agg(v ORDER BY v),'{}'::uuid[]) INTO desired FROM (SELECT DISTINCT unnest(p_fields) v) d;
 IF cardinality(desired)<>cardinality(p_fields) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Duplicate interests'; END IF;
 actor:=identity.field_actor(p_session);
 -- Lock catalog rows in ID order so deactivation cannot race selection validation.
 PERFORM f.id FROM community.fields f WHERE f.id=ANY(desired) ORDER BY f.id FOR SHARE;
 SELECT count(*) INTO valid_count FROM community.fields f WHERE f.id=ANY(desired) AND f.status='active';
 IF valid_count<>cardinality(desired) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Choose existing active fields'; END IF;
 SELECT p.version INTO revision FROM identity.field_preferences p WHERE p.account_id=actor;
 revision:=COALESCE(revision,0);
 SELECT COALESCE(array_agg(ff.field_id ORDER BY ff.field_id),'{}'::uuid[]) INTO current_ids FROM identity.field_follows ff WHERE ff.account_id=actor;
 IF current_ids=desired THEN RETURN community.own_fields(p_session); END IF;
 IF revision<>p_version THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Interests changed'; END IF;
 PERFORM identity.interaction_quota(actor);
 DELETE FROM identity.field_follows ff WHERE ff.account_id=actor AND NOT(ff.field_id=ANY(desired));
 INSERT INTO identity.field_follows(account_id,field_id) SELECT actor,unnest(desired) ON CONFLICT DO NOTHING;
 INSERT INTO identity.field_preferences(account_id,version) VALUES(actor,1)
 ON CONFLICT(account_id) DO UPDATE SET version=identity.field_preferences.version+1,updated_at=clock_timestamp();
 IF NOT EXISTS(SELECT 1 FROM identity.auth_sessions WHERE id=p_session AND expires_at>clock_timestamp()) THEN
  RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Session expired';
 END IF;
 RETURN community.own_fields(p_session);
END;
$$;
CREATE FUNCTION community.following_rooms(p_session uuid,p_query text,p_after text,p_after_id uuid,p_limit integer,p_revision integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; revision integer; terms tsquery; has_fields boolean; rooms jsonb;
BEGIN
 IF p_query IS NULL OR length(p_query)>512 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 51
 OR (p_after IS NULL)<>(p_after_id IS NULL) OR (p_after IS NOT NULL AND (length(p_after) NOT BETWEEN 1 AND 40 OR p_after !~ '^[a-z0-9]+(-[a-z0-9]+)*$'))
 OR (p_revision IS NOT NULL AND p_revision<0) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid Following page'; END IF;
 actor:=identity.field_actor(p_session);
 SELECT p.version INTO revision FROM identity.field_preferences p WHERE p.account_id=actor;
 revision:=COALESCE(revision,0);
 IF p_revision IS NOT NULL AND p_revision<>revision THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Interests changed'; END IF;
 IF p_query<>'' THEN terms:=to_tsquery('simple'::regconfig,p_query); END IF;
 IF numnode(terms)>32 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Search too broad'; END IF;
 SELECT EXISTS(SELECT 1 FROM identity.field_follows ff JOIN community.fields f ON f.id=ff.field_id WHERE ff.account_id=actor AND f.status='active') INTO has_fields;
 SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.slug,r.id),'[]'::jsonb) INTO rooms FROM (
  SELECT r.id,r.slug,r.name,r.description,r.is_shared AS shared FROM community.rooms r
  WHERE has_fields AND r.is_open
  AND (r.is_shared OR EXISTS(SELECT 1 FROM community.room_fields rf
   JOIN identity.field_follows ff ON ff.field_id=rf.field_id AND ff.account_id=actor
   JOIN community.fields f ON f.id=ff.field_id AND f.status='active' WHERE rf.room_id=r.id))
  AND (terms IS NULL OR to_tsvector('simple'::regconfig,r.name||' '||r.description) @@ terms)
  AND (p_after IS NULL OR (r.slug,r.id)>(p_after,p_after_id))
  ORDER BY r.slug,r.id LIMIT p_limit
 ) r;
 RETURN jsonb_build_object('version',revision,'hasFields',has_fields,'items',rooms);
END;
$$;
REVOKE ALL ON identity.field_preferences,identity.field_follows FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.field_actor(uuid),community.own_fields(uuid),community.set_fields(uuid,uuid[],integer),community.following_rooms(uuid,text,text,uuid,integer,integer) FROM PUBLIC;
COMMIT;
