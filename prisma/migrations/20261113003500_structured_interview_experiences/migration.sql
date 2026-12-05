BEGIN;
CREATE FUNCTION community.interview_text_valid(p_text text,p_min integer,p_max integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT p_text IS NOT NULL AND length(p_text) BETWEEN p_min AND p_max AND p_text=btrim(p_text,E' \t\n\r\f\013'||U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
$$;
CREATE FUNCTION community.interview_tags_valid(p_tags text[],p_max integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT p_tags IS NOT NULL AND cardinality(p_tags)<=p_max AND NOT EXISTS(SELECT 1 FROM unnest(p_tags)t WHERE NOT community.interview_text_valid(t,1,40)) AND (SELECT count(DISTINCT lower(t)) FROM unnest(p_tags)t)=cardinality(p_tags);
$$;
CREATE TABLE community.interview_experiences (
 post_id uuid PRIMARY KEY REFERENCES community.posts(id) ON DELETE CASCADE,
 role_title varchar(100) NOT NULL CHECK(community.interview_text_valid(role_title,2,100)),
 unlisted_company varchar(120) CHECK(unlisted_company IS NULL OR community.interview_text_valid(unlisted_company,2,120)),
 experience_type varchar(16) NOT NULL CHECK(experience_type IN('internship','full_time','other')),
 stages text[] NOT NULL CHECK(cardinality(stages) BETWEEN 1 AND 9 AND community.interview_tags_valid(stages,9) AND stages<@ARRAY['application','recruiter','assessment','technical','portfolio','hiring_manager','panel','final','other']),
 format varchar(16) NOT NULL CHECK(format IN('remote','onsite','hybrid','phone','other')),
 topics text[] NOT NULL CHECK(community.interview_tags_valid(topics,10)),
 preparation varchar(2000) CHECK(preparation IS NULL OR community.interview_text_valid(preparation,1,2000)),
 experience_month varchar(7) CHECK(experience_month ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'),
 outcome varchar(24) NOT NULL CHECK(outcome IN('offer','rejected','pending','withdrew','prefer_not_to_say')),
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 search_document tsvector NOT NULL DEFAULT ''::tsvector);
CREATE INDEX interviews_created_id_idx ON community.interview_experiences(created_at DESC,post_id DESC);
CREATE INDEX interviews_outcome_created_idx ON community.interview_experiences(outcome,created_at DESC,post_id DESC);
CREATE INDEX interviews_stages_idx ON community.interview_experiences USING gin(stages);
CREATE INDEX interviews_search_idx ON community.interview_experiences USING gin(search_document);
CREATE INDEX interviews_role_idx ON community.interview_experiences USING gin(to_tsvector('simple'::regconfig,role_title));
ALTER TABLE identity.post_submissions ADD COLUMN interview_hash char(64);
CREATE FUNCTION community.interview_document(p_role text,p_company text,p_stages text[],p_format text,p_topics text[],p_preparation text,p_narrative text) RETURNS tsvector
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT to_tsvector('simple'::regconfig,p_role||' '||coalesce(p_company,'')||' '||array_to_string(p_stages,' ')||' '||p_format||' '||array_to_string(p_topics,' ')||' '||coalesce(p_preparation,'')||' '||p_narrative);
$$;
CREATE FUNCTION community.prepare_interview() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE v_post community.posts%ROWTYPE;
BEGIN
 SELECT p.* INTO v_post FROM community.posts p WHERE p.id=NEW.post_id FOR SHARE;
 IF v_post.id IS NULL OR v_post.is_reply OR v_post.deleted_at IS NOT NULL OR v_post.purged_at IS NOT NULL OR (v_post.company_id IS NOT NULL AND NEW.unlisted_company IS NOT NULL) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Valid root interview required';END IF;
 NEW.created_at:=v_post.created_at;NEW.updated_at:=v_post.updated_at;
 NEW.search_document:=community.interview_document(NEW.role_title,NEW.unlisted_company,NEW.stages,NEW.format,NEW.topics,NEW.preparation,v_post.body);
 RETURN NEW;
END;$$;
CREATE TRIGGER prepare_interview BEFORE INSERT OR UPDATE ON community.interview_experiences FOR EACH ROW EXECUTE FUNCTION community.prepare_interview();
CREATE FUNCTION community.sync_interview_lifecycle() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.deleted_at IS NOT NULL OR NEW.purged_at IS NOT NULL THEN DELETE FROM community.interview_experiences WHERE post_id=NEW.id;
 ELSIF NEW.body IS DISTINCT FROM OLD.body THEN UPDATE community.interview_experiences SET updated_at=NEW.updated_at WHERE post_id=NEW.id;END IF;
 RETURN NEW;
END;$$;
CREATE TRIGGER sync_interview_lifecycle AFTER UPDATE OF body,deleted_at,purged_at ON community.posts FOR EACH ROW EXECUTE FUNCTION community.sync_interview_lifecycle();
ALTER TABLE community.interview_experiences ENABLE ROW LEVEL SECURITY;
CREATE POLICY public_interviews ON community.interview_experiences FOR SELECT USING(community.public_item_visible(post_id));
CREATE FUNCTION community.publish_interview(p_session uuid,p_input jsonb,p_request uuid) RETURNS TABLE(id uuid,created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_id uuid;v_created boolean;v_hash text;v_previous text;v_month text;
BEGIN
 IF p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR octet_length(p_input::text)>65536 OR NOT identity.review_keys(p_input,ARRAY['roomSlug','roleTitle','companySlug','unlistedCompany','experienceType','stages','format','topics','preparation','narrative','experienceMonth','outcome']) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact interview fields required';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_each(p_input)e WHERE (e.key IN('roomSlug','roleTitle','experienceType','format','narrative','outcome') AND jsonb_typeof(e.value)<>'string') OR (e.key IN('companySlug','unlistedCompany','preparation','experienceMonth') AND jsonb_typeof(e.value) NOT IN('string','null'))) OR jsonb_typeof(p_input->'stages')<>'array' OR jsonb_typeof(p_input->'topics')<>'array' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Typed interview fields required';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements((p_input->'stages')||(p_input->'topics'))v WHERE jsonb_typeof(v)<>'string') OR NOT community.interview_text_valid(p_input->>'roleTitle',2,100) OR NOT community.interview_text_valid(p_input->>'narrative',1,5000) OR (p_input->>'companySlug' IS NOT NULL AND p_input->>'unlistedCompany' IS NOT NULL) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid interview fields';END IF;
 v_month:=p_input->>'experienceMonth';IF v_month IS NOT NULL AND (v_month !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' OR v_month>to_char(clock_timestamp(),'YYYY-MM')) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Month precision required';END IF;
 v_hash:=encode(sha256(convert_to(p_input::text,'UTF8')),'hex');
 SELECT p.id,p.created INTO v_id,v_created FROM community.publish_post(p_session,p_input->>'roomSlug',(p_input->>'roleTitle')||' · Interview experience',p_input->>'narrative',p_request,p_input->>'companySlug')p;
 IF NOT v_created THEN
  SELECT s.interview_hash INTO v_previous FROM identity.post_submissions s JOIN identity.auth_sessions a ON a.user_id=s.account_id WHERE a.id=p_session AND s.request_id=p_request;
  IF v_previous IS DISTINCT FROM v_hash THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Retry interview changed';END IF;
  IF NOT EXISTS(SELECT 1 FROM community.interview_experiences e WHERE e.post_id=v_id) THEN RAISE EXCEPTION USING ERRCODE='UL410',MESSAGE='Interview removed';END IF;
  RETURN QUERY SELECT v_id,false;RETURN;
 END IF;
 INSERT INTO community.interview_experiences(post_id,role_title,unlisted_company,experience_type,stages,format,topics,preparation,experience_month,outcome)
 VALUES(v_id,p_input->>'roleTitle',p_input->>'unlistedCompany',p_input->>'experienceType',ARRAY(SELECT jsonb_array_elements_text(p_input->'stages')),p_input->>'format',ARRAY(SELECT jsonb_array_elements_text(p_input->'topics')),p_input->>'preparation',v_month,p_input->>'outcome');
 UPDATE identity.post_submissions s SET interview_hash=v_hash FROM identity.auth_sessions a WHERE a.id=p_session AND a.user_id=s.account_id AND s.request_id=p_request;
 RETURN QUERY SELECT v_id,true;
END;$$;
CREATE FUNCTION community.interview_page(p_query text,p_role text,p_stage text,p_outcome text,p_company text,p_before timestamptz,p_before_id uuid,p_limit integer)
RETURNS TABLE(id uuid,created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog SET plan_cache_mode=force_custom_plan AS $$
DECLARE v_query tsquery;v_role tsquery;v_company uuid;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 51 OR (p_before IS NULL)<>(p_before_id IS NULL) OR length(p_query)>512 OR length(p_role)>512 OR (p_stage IS NOT NULL AND p_stage NOT IN('application','recruiter','assessment','technical','portfolio','hiring_manager','panel','final','other')) OR (p_outcome IS NOT NULL AND p_outcome NOT IN('offer','rejected','pending','withdrew','prefer_not_to_say')) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid interview filters';END IF;
 IF p_query IS NOT NULL THEN v_query:=to_tsquery('simple'::regconfig,p_query);IF numnode(v_query) NOT BETWEEN 1 AND 32 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded search required';END IF;END IF;
 IF p_role IS NOT NULL THEN v_role:=to_tsquery('simple'::regconfig,p_role);IF numnode(v_role) NOT BETWEEN 1 AND 32 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded role required';END IF;END IF;
 IF p_company IS NOT NULL THEN
  IF length(p_company)>80 OR p_company !~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid company';END IF;
  SELECT c.id INTO v_company FROM community.companies c WHERE c.slug=p_company AND c.status<>'withdrawn' AND c.review_state='approved' AND c.review_expires_at>clock_timestamp();
  IF v_company IS NULL THEN RETURN;END IF;
 END IF;
 RETURN QUERY SELECT e.post_id,e.created_at FROM community.interview_experiences e JOIN community.posts p ON p.id=e.post_id
 WHERE (v_query IS NULL OR e.search_document@@v_query) AND (v_role IS NULL OR to_tsvector('simple'::regconfig,e.role_title)@@v_role)
 AND (p_stage IS NULL OR e.stages@>ARRAY[p_stage]) AND (p_outcome IS NULL OR e.outcome=p_outcome) AND (p_company IS NULL OR p.company_id=v_company)
 AND (p_before IS NULL OR (e.created_at,e.post_id)<(p_before,p_before_id)) AND community.public_item_visible(e.post_id)
 ORDER BY e.created_at DESC,e.post_id DESC LIMIT p_limit;
END;$$;
CREATE OR REPLACE FUNCTION community.moderation_review(p_session_id uuid,p_post_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  PERFORM 1 FROM identity.community_actor(p_session_id,true);
  SELECT jsonb_build_object('post',jsonb_build_object('interview',(SELECT jsonb_build_object('roleTitle',e.role_title,'unlistedCompany',e.unlisted_company,'experienceType',e.experience_type,'stages',e.stages,'format',e.format,'topics',e.topics,'preparation',e.preparation,'experienceMonth',e.experience_month,'outcome',e.outcome) FROM community.interview_experiences e WHERE e.post_id=p.id),'isReply',p.is_reply,'rootPostId',p.root_post_id,'id',p.id,'title',p.title,'body',p.body,'username',pr.username,'roomName',r.name,
    'hiddenAt',p.hidden_at,'deletedAt',p.deleted_at,'purgedAt',p.purged_at,'version',p.moderation_version),
    'reports',COALESCE((SELECT jsonb_agg(x.item ORDER BY x.created_at DESC,x.id DESC) FROM (SELECT q.id,q.created_at,jsonb_build_object('id',q.id,'reason',q.reason,'explanation',q.explanation,'status',q.status,'createdAt',q.created_at) item FROM identity.post_reports q WHERE q.post_id=p.id ORDER BY q.created_at DESC,q.id DESC LIMIT 50) x),'[]'::jsonb),
    'history',COALESCE((SELECT jsonb_agg(x.item ORDER BY x.created_at DESC,x.id DESC) FROM (SELECT e.id,e.created_at,jsonb_build_object('id',e.id,'action',e.action,'version',e.version,'createdAt',e.created_at,'actorUsername',actor.username) item FROM identity.moderation_events e LEFT JOIN community.profiles actor ON actor.id=e.actor_profile_id WHERE e.post_id=p.id ORDER BY e.created_at DESC,e.id DESC LIMIT 50) x),'[]'::jsonb))
    INTO result FROM community.posts p JOIN community.profiles pr ON pr.id=p.profile_id JOIN community.rooms r ON r.id=p.room_id WHERE p.id=p_post_id;
  IF result IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Post unavailable'; END IF;
  RETURN result;
END;
$$;

REVOKE ALL ON community.interview_experiences FROM PUBLIC;
REVOKE ALL ON FUNCTION community.interview_text_valid(text,integer,integer),community.interview_tags_valid(text[],integer),community.interview_document(text,text,text[],text,text[],text,text),community.prepare_interview(),community.sync_interview_lifecycle(),community.publish_interview(uuid,jsonb,uuid),community.interview_page(text,text,text,text,text,timestamptz,uuid,integer) FROM PUBLIC;
COMMIT;
