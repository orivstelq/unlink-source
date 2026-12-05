BEGIN;
CREATE TABLE community.fields (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 slug varchar(64) NOT NULL UNIQUE,
 name varchar(80) NOT NULL,
 description varchar(320) NOT NULL,
 display_order integer NOT NULL DEFAULT 0 CHECK(display_order BETWEEN 0 AND 10000),
 status varchar(16) NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','inactive')),
 version integer NOT NULL DEFAULT 0 CHECK(version>=0),
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT fields_slug_check CHECK(length(slug) BETWEEN 3 AND 64 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
 CONSTRAINT fields_name_check CHECK(name=btrim(name) AND length(name) BETWEEN 2 AND 80 AND name !~ '[[:cntrl:]]'),
 CONSTRAINT fields_description_check CHECK(description=btrim(description) AND length(description) BETWEEN 1 AND 320 AND description !~ '[[:cntrl:]]')
);
CREATE UNIQUE INDEX fields_normalized_name_key ON community.fields(lower(name));
CREATE INDEX fields_display_idx ON community.fields(status,display_order,id);
CREATE INDEX fields_search_idx ON community.fields USING gin(to_tsvector('simple'::regconfig,name||' '||description)) WHERE status='active';
ALTER TABLE community.rooms ADD COLUMN is_shared boolean NOT NULL DEFAULT false;
CREATE TABLE community.room_fields (
 room_id uuid NOT NULL REFERENCES community.rooms(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 field_id uuid NOT NULL REFERENCES community.fields(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(room_id,field_id)
);
CREATE INDEX room_fields_field_room_idx ON community.room_fields(field_id,room_id);
CREATE FUNCTION community.guard_field_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Deactivate fields instead of deleting stable identifiers'; END IF;
 IF NEW.id<>OLD.id OR NEW.slug<>OLD.slug OR NEW.created_at<>OLD.created_at THEN
  RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Field identity is immutable';
 END IF;
 NEW.version:=OLD.version+1; NEW.updated_at:=clock_timestamp(); RETURN NEW;
END;
$$;
CREATE TRIGGER fields_identity_guard BEFORE UPDATE OR DELETE ON community.fields
FOR EACH ROW EXECUTE FUNCTION community.guard_field_identity();
ALTER TABLE community.fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE community.room_fields ENABLE ROW LEVEL SECURITY;
CREATE POLICY active_fields ON community.fields FOR SELECT USING(status='active');
CREATE POLICY public_room_fields ON community.room_fields FOR SELECT USING(
 EXISTS(SELECT 1 FROM community.fields f WHERE f.id=field_id AND f.status='active')
 AND EXISTS(SELECT 1 FROM community.rooms r WHERE r.id=room_id AND r.is_open)
);

-- Reference taxonomy only: no accounts, communities or discussions are seeded.
INSERT INTO community.fields(id,slug,name,description,display_order,status) VALUES
 ('00000000-0000-4000-8100-000000000001','technology-computing','Technology and computing','Software, computing, digital systems and related interests.',10,'active'),
 ('00000000-0000-4000-8100-000000000002','engineering-manufacturing','Engineering and manufacturing','Design, production, engineering practice and making things.',20,'active'),
 ('00000000-0000-4000-8100-000000000003','architecture-construction','Architecture and construction','Built environments, design practice and construction.',30,'active'),
 ('00000000-0000-4000-8100-000000000004','healthcare-medicine','Healthcare and medicine','Care, health services and medical working life without patient information.',40,'active'),
 ('00000000-0000-4000-8100-000000000005','arts-performance','Arts and performance','Theatre, music, performance and creative practice.',50,'active'),
 ('00000000-0000-4000-8100-000000000006','photography-creative-media','Photography and creative media','Photography, film, publishing and visual storytelling.',60,'active'),
 ('00000000-0000-4000-8100-000000000007','business-finance','Business and finance','Organizations, finance, operations and independent work.',70,'active'),
 ('00000000-0000-4000-8100-000000000008','science-research','Science and research','Research, laboratories, fieldwork and scientific practice.',80,'active'),
 ('00000000-0000-4000-8100-000000000009','education','Education','Teaching, learning and education workplaces.',90,'active'),
 ('00000000-0000-4000-8100-000000000010','law-public-service','Law and public service','Legal practice, public services and civic work.',100,'active'),
 ('00000000-0000-4000-8100-000000000011','skilled-trades-services','Skilled trades and services','Trades, hospitality, service work and practical skills.',110,'active'),
 ('00000000-0000-4000-8100-000000000012','other-emerging','Other or emerging fields','Interests and working lives that cross or extend these groupings.',120,'active');
UPDATE community.rooms SET is_shared=true WHERE slug IN ('waiting-room','breakroom','next-move');
UPDATE community.rooms SET description='Software, computing and digital systems'
 WHERE slug='dev-room' AND description='Building, learning, and engineering';
INSERT INTO community.room_fields(room_id,field_id)
 SELECT id,'00000000-0000-4000-8100-000000000001'::uuid FROM community.rooms WHERE slug='dev-room';

-- Same indexed public search and visibility policy; a field is discovery, not authority.
CREATE FUNCTION community.search_posts_in_field(p_query text,p_field text,p_before timestamptz,p_before_id uuid,p_limit integer)
RETURNS TABLE(id uuid,created_at timestamptz,title text,summary text,slug text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE terms tsquery; selected uuid;
BEGIN
 IF p_query IS NULL OR length(p_query) NOT BETWEEN 1 AND 512 OR p_field IS NULL OR length(p_field) NOT BETWEEN 3 AND 64 OR p_field !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 51 OR (p_before IS NULL)<>(p_before_id IS NULL) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid field search'; END IF;
 SELECT f.id INTO selected FROM community.fields f WHERE f.slug=p_field AND f.status='active';
 IF selected IS NULL THEN RETURN; END IF;
 terms:=to_tsquery('simple'::regconfig,p_query);
 IF numnode(terms)>32 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Search too broad'; END IF;
 RETURN QUERY SELECT p.id,p.created_at,p.title::text,left(p.body,240),p.id::text FROM community.posts p JOIN community.rooms r ON r.id=p.room_id
 WHERE NOT p.is_reply AND p.hidden_at IS NULL AND p.deleted_at IS NULL AND p.purged_at IS NULL AND r.is_open
 AND (r.is_shared OR EXISTS(SELECT 1 FROM community.room_fields rf WHERE rf.room_id=r.id AND rf.field_id=selected))
 AND to_tsvector('simple'::regconfig,p.title||' '||p.body) @@ terms AND community.public_item_visible(p.id)
 AND(p_before IS NULL OR(p.created_at,p.id)<(p_before,p_before_id)) ORDER BY p.created_at DESC,p.id DESC LIMIT p_limit;
END;
$$;
REVOKE ALL ON community.fields,community.room_fields FROM PUBLIC;
REVOKE ALL ON FUNCTION community.guard_field_identity(),community.search_posts_in_field(text,text,timestamptz,uuid,integer) FROM PUBLIC;
COMMIT;
