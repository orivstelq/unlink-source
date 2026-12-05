BEGIN;
CREATE TABLE community.companies (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug varchar(80) NOT NULL UNIQUE,
 name varchar(120) NOT NULL, website varchar(500), industry varchar(80), description varchar(1200),
 aliases text[] NOT NULL DEFAULT '{}', source_type varchar(24) NOT NULL, source_url varchar(500) NOT NULL,
 reviewed_at timestamptz(3) NOT NULL, status varchar(16) NOT NULL DEFAULT 'active',
 merged_into_id uuid REFERENCES community.companies(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 version integer NOT NULL DEFAULT 0, created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT companies_shape CHECK(slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(btrim(name))>0 AND version>=0 AND
 (industry IS NULL OR length(btrim(industry))>0) AND (description IS NULL OR length(btrim(description))>0) AND
 source_type IN('official_site','public_registry') AND status IN('active','inactive','merged','withdrawn') AND
 ((status='merged' AND merged_into_id IS NOT NULL AND merged_into_id<>id) OR (status<>'merged' AND merged_into_id IS NULL)))
);
CREATE UNIQUE INDEX companies_identity_key ON community.companies(lower(name),COALESCE(website,''));
CREATE INDEX companies_created_id_idx ON community.companies(created_at DESC,id DESC);
CREATE INDEX companies_merged_into_id_idx ON community.companies(merged_into_id);
CREATE TRIGGER companies_updated_at BEFORE UPDATE ON community.companies FOR EACH ROW EXECUTE FUNCTION community.set_updated_at();
CREATE FUNCTION community.company_document(p_name text,p_industry text,p_description text,p_aliases text[]) RETURNS tsvector
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT to_tsvector('simple'::regconfig,p_name||' '||COALESCE(p_industry,'')||' '||COALESCE(p_description,'')||' '||array_to_string(p_aliases,' ')); $$;
CREATE INDEX companies_discovery_idx ON community.companies USING gin(community.company_document(name,industry,description,aliases)) WHERE status<>'withdrawn';
ALTER TABLE community.companies ENABLE ROW LEVEL SECURITY;
CREATE POLICY public_companies ON community.companies FOR SELECT USING(status<>'withdrawn');
REVOKE ALL ON community.companies FROM PUBLIC;

-- Only an offline, explicitly provisioned curator may execute this capability.
CREATE FUNCTION community.curate_company(p_id uuid,p_fields jsonb,p_version integer) RETURNS TABLE(id uuid,version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE old community.companies%ROWTYPE; next community.companies%ROWTYPE; item text; normalized text[]:='{}';
BEGIN
 IF p_version IS NULL OR p_version NOT BETWEEN 0 AND 2147483646 OR p_fields IS NULL OR jsonb_typeof(p_fields)<>'object' OR
 (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_fields) k)<>ARRAY['aliases','description','industry','mergedIntoId','name','reviewedAt','slug','sourceType','sourceUrl','status','website'] THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid company fields'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_each(p_fields) e WHERE (e.key='aliases' AND jsonb_typeof(e.value)<>'array') OR (e.key<>'aliases' AND jsonb_typeof(e.value) NOT IN('string','null'))) OR jsonb_typeof(p_fields->'aliases')<>'array' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid company text'; END IF;
 next.slug:=p_fields->>'slug';next.name:=btrim(p_fields->>'name');next.website:=p_fields->>'website';next.industry:=p_fields->>'industry';next.description:=p_fields->>'description';
 next.source_type:=p_fields->>'sourceType';next.source_url:=p_fields->>'sourceUrl';next.reviewed_at:=(p_fields->>'reviewedAt')::timestamptz;next.status:=p_fields->>'status';next.merged_into_id:=(p_fields->>'mergedIntoId')::uuid;
 IF jsonb_array_length(p_fields->'aliases')>10 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_fields->'aliases') a WHERE jsonb_typeof(a)<>'string') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid aliases'; END IF;
 FOR item IN SELECT jsonb_array_elements_text(p_fields->'aliases') LOOP
  item:=btrim(item);IF length(item) NOT BETWEEN 1 AND 120 OR item ~ '[[:cntrl:]]' OR lower(item)=ANY(normalized) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid alias'; END IF; normalized:=array_append(normalized,lower(item));
 END LOOP;
 next.aliases:=ARRAY(SELECT btrim(a) FROM jsonb_array_elements_text(p_fields->'aliases') a);
 IF next.name IS NULL OR next.slug IS NULL OR next.source_type IS NULL OR next.source_url IS NULL OR next.status IS NULL OR next.reviewed_at IS NULL OR next.name ~ '[[:cntrl:]]' OR
 next.reviewed_at>clock_timestamp() OR (next.status='active' AND next.reviewed_at<clock_timestamp()-interval '180 days') OR
 next.source_url !~ '^https://([a-z0-9][a-z0-9-]*\.)+[a-z]{2,63}(/[A-Za-z0-9._~!$&()*+,;=:@%/-]*)?$' OR
 (next.website IS NOT NULL AND next.website !~ '^https://([a-z0-9][a-z0-9-]*\.)+[a-z]{2,63}(/[A-Za-z0-9._~!$&()*+,;=:@%/-]*)?$') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reviewed HTTPS factual sources required'; END IF;
 -- Rare operator edits serialize, including merges, to prevent cycles/races.
 PERFORM pg_advisory_xact_lock(1936617316,1668246896);
 IF p_id IS NOT NULL THEN
  SELECT * INTO old FROM community.companies c WHERE c.id=p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Company unavailable'; END IF;
  IF old.version<>p_version THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Company changed'; END IF;
  IF old.slug<>next.slug OR (old.name<>next.name AND NOT lower(old.name)=ANY(normalized)) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Keep slug and preserve former name as alias'; END IF;
 ELSE
  IF p_version<>0 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid initial version'; END IF;
 END IF;
 IF next.merged_into_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM community.companies c WHERE c.id=next.merged_into_id AND c.id IS DISTINCT FROM p_id AND c.status='active') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Merge target must be active'; END IF;
 IF p_id IS NOT NULL AND next.status<>'active' AND EXISTS(SELECT 1 FROM community.companies c WHERE c.merged_into_id=p_id) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Resolve incoming merges first'; END IF;
 IF p_id IS NULL THEN
  INSERT INTO community.companies(slug,name,website,industry,description,aliases,source_type,source_url,reviewed_at,status,merged_into_id)
  VALUES(next.slug,next.name,next.website,next.industry,next.description,next.aliases,next.source_type,next.source_url,next.reviewed_at,next.status,next.merged_into_id) RETURNING companies.id,companies.version INTO p_id,p_version;
 ELSE
  UPDATE community.companies c SET name=next.name,website=next.website,industry=next.industry,description=next.description,aliases=next.aliases,source_type=next.source_type,source_url=next.source_url,reviewed_at=next.reviewed_at,status=next.status,merged_into_id=next.merged_into_id,version=c.version+1 WHERE c.id=p_id RETURNING c.version INTO p_version;
 END IF;
 RETURN QUERY SELECT p_id,p_version;
END;
$$;
CREATE FUNCTION community.company_page(p_query text,p_before timestamptz,p_before_id uuid,p_limit integer) RETURNS SETOF community.companies
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE terms tsquery;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 51 OR (p_before IS NULL)<>(p_before_id IS NULL) OR length(p_query)>512 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid company page'; END IF;
 IF p_query IS NOT NULL THEN terms:=to_tsquery('simple'::regconfig,p_query);IF numnode(terms)>32 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Search too broad'; END IF;END IF;
 RETURN QUERY SELECT c.* FROM community.companies c WHERE c.status<>'withdrawn' AND (terms IS NULL OR community.company_document(c.name,c.industry,c.description,c.aliases)@@terms) AND(p_before IS NULL OR(c.created_at,c.id)<(p_before,p_before_id)) ORDER BY c.created_at DESC,c.id DESC LIMIT p_limit;
END;
$$;
REVOKE ALL ON FUNCTION community.curate_company(uuid,jsonb,integer),community.company_document(text,text,text,text[]),community.company_page(text,timestamptz,uuid,integer) FROM PUBLIC;
COMMIT;
