BEGIN;

CREATE TABLE community.weekly_reveals (
  week date PRIMARY KEY CHECK (extract(isodow FROM week)=1),
  release_day date NOT NULL CHECK (release_day BETWEEN week+7 AND week+13),
  status varchar(9) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','published','withdrawn')),
  version integer NOT NULL DEFAULT 0 CHECK (version>=0),
  source_count integer NOT NULL CHECK (source_count BETWEEN 1 AND 12)
);
CREATE TABLE community.weekly_reveal_items (
  week date NOT NULL REFERENCES community.weekly_reveals(week) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position BETWEEN 1 AND 12),
  kind varchar(7) NOT NULL CHECK (kind IN ('insight','poll','story','outcome')),
  post_id uuid REFERENCES community.posts(id) ON DELETE CASCADE,
  poll_id uuid REFERENCES community.pulse_polls(id) ON DELETE CASCADE,
  source_version integer NOT NULL,
  source_size integer,
  outcome_version integer,
  PRIMARY KEY (week,position),
  CHECK ((kind='poll' AND post_id IS NULL AND poll_id IS NOT NULL AND source_size IS NOT NULL AND source_size>=10)
      OR (kind<>'poll' AND post_id IS NOT NULL AND poll_id IS NULL AND source_size IS NULL)),
  CHECK ((kind='outcome')=(outcome_version IS NOT NULL))
);
CREATE INDEX weekly_reveal_items_post_idx ON community.weekly_reveal_items(post_id);
CREATE INDEX weekly_reveal_items_poll_idx ON community.weekly_reveal_items(poll_id);
CREATE TABLE identity.weekly_reveal_visits (
  account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,
  week date NOT NULL REFERENCES community.weekly_reveals(week) ON DELETE CASCADE,
  first_day date NOT NULL,
  last_day date NOT NULL CHECK (last_day>=first_day),
  PRIMARY KEY (account_id,week)
);
CREATE INDEX weekly_reveal_visits_week_idx ON identity.weekly_reveal_visits(week);
ALTER TABLE community.weekly_reveals ENABLE ROW LEVEL SECURITY;
ALTER TABLE community.weekly_reveal_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.weekly_reveal_visits ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION identity.remove_weekly_reveal_item() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  DELETE FROM community.weekly_reveal_items WHERE post_id=NEW.id;
  RETURN NEW;
END; $$;
CREATE TRIGGER remove_weekly_reveal_item AFTER UPDATE OF deleted_at,purged_at ON community.posts
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL OR NEW.purged_at IS NOT NULL)
  EXECUTE FUNCTION identity.remove_weekly_reveal_item();

-- No snapshot of a title, excerpt, vote or outcome is retained.
CREATE FUNCTION community.weekly_reveal_source(p_week date,p_kind text,p_id uuid)
RETURNS TABLE(title text,excerpt text,options text[],shares integer[],version integer,size integer,outcome_version integer)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
BEGIN
  IF p_kind='poll' THEN
    RETURN QUERY
    SELECT p.question::text,NULL::text,p.options,tally.shares,p.version,tally.total::integer,NULL::integer
    FROM community.pulse_polls p
    CROSS JOIN LATERAL (
      SELECT sum(counted.n) AS total,min(counted.n) FILTER (WHERE counted.n>0) AS smallest,
        array_agg((5*round(20*counted.n::numeric/nullif(counted.total,0)))::integer ORDER BY counted.choice) AS shares
      FROM (
        SELECT c.choice,count(v.choice) AS n,sum(count(v.choice)) OVER () AS total
        FROM generate_series(1,cardinality(p.options)) c(choice)
        LEFT JOIN identity.pulse_votes v ON v.poll_id=p.id AND v.choice=c.choice GROUP BY c.choice
      ) counted
    ) tally
    WHERE p.id=p_id AND NOT p.withdrawn AND p.day>=p_week AND p.day<p_week+7
      AND p.day<(statement_timestamp() AT TIME ZONE 'UTC')::date AND tally.total>=10 AND tally.smallest>=3;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT p.title::text,
    CASE WHEN p_kind='outcome' THEN left(coalesce(l.note,s.metadata->'followUp'->>'narrative'),240)
      ELSE left(p.body,240) END,
    NULL::text[],NULL::integer[],p.moderation_version,NULL::integer,
    CASE WHEN p_kind='outcome' THEN l.version END
  FROM community.posts p
  LEFT JOIN community.open_loops l ON l.post_id=p.id AND p_kind='outcome'
  LEFT JOIN community.structured_posts s ON s.post_id=p.id AND p_kind='outcome' AND s.kind='crossroads'
  WHERE p.id=p_id AND NOT p.is_reply AND community.public_item_visible(p.id)
    AND NOT EXISTS (SELECT 1 FROM identity.post_reports pr WHERE pr.post_id=p.id AND pr.status='pending')
    AND CASE p_kind
      WHEN 'outcome' THEN l.state='resolved' AND (l.updated_at AT TIME ZONE 'UTC')::date>=p_week
        AND (l.updated_at AT TIME ZONE 'UTC')::date<p_week+7
      WHEN 'story' THEN EXISTS (SELECT 1 FROM community.stories st WHERE st.post_id=p.id
        AND st.created_at>=(p_week::timestamp AT TIME ZONE 'UTC')
        AND st.created_at<((p_week+7)::timestamp AT TIME ZONE 'UTC'))
      WHEN 'insight' THEN (
        SELECT count(*) FROM (
          SELECT DISTINCT r.profile_id FROM community.posts r
          WHERE r.root_post_id=p.id AND r.is_reply AND r.profile_id<>p.profile_id
            AND r.created_at>=(p_week::timestamp AT TIME ZONE 'UTC')
            AND r.created_at<((p_week+7)::timestamp AT TIME ZONE 'UTC')
            AND community.public_item_visible(r.id)
            AND NOT EXISTS (SELECT 1 FROM identity.post_reports pr WHERE pr.post_id=r.id AND pr.status='pending')
          LIMIT 3
        ) participants
      )=3
      ELSE false
    END;
END; $$;

CREATE FUNCTION community.weekly_reveal_projection(p_week date)
RETURNS TABLE(kind varchar,source uuid,title text,excerpt text,options text[],shares integer[])
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT i.kind,coalesce(i.post_id,i.poll_id),s.title,s.excerpt,s.options,s.shares
  FROM community.weekly_reveal_items i
  CROSS JOIN LATERAL community.weekly_reveal_source(i.week,i.kind,coalesce(i.post_id,i.poll_id)) s
  WHERE i.week=p_week AND i.source_version=s.version
    AND i.source_size IS NOT DISTINCT FROM s.size AND i.outcome_version IS NOT DISTINCT FROM s.outcome_version
  ORDER BY i.position
$$;

CREATE FUNCTION community.weekly_reveal_members(p_session uuid,p_week date,p_before date)
RETURNS TABLE(week date,release_day date,items jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM 1 FROM identity.community_actor(p_session,false);
  RETURN QUERY
  SELECT w.week,w.release_day,projection.items FROM community.weekly_reveals w
    CROSS JOIN LATERAL (SELECT jsonb_agg(to_jsonb(entry)) AS items FROM community.weekly_reveal_projection(w.week) entry) projection
    WHERE w.status='published' AND w.release_day<=(statement_timestamp() AT TIME ZONE 'UTC')::date
      AND (p_week IS NULL OR w.week=p_week) AND (p_before IS NULL OR w.week<p_before)
      AND projection.items IS NOT NULL
    ORDER BY w.week DESC LIMIT 9;
END; $$;

CREATE FUNCTION community.weekly_reveal_manage(
  p_session uuid,p_action text,p_week date,p_version integer,p_release date,p_kinds text[],p_ids uuid[]
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE issue community.weekly_reveals%ROWTYPE; today date:=(statement_timestamp() AT TIME ZONE 'UTC')::date;
  supplied integer; inserted integer;
BEGIN
  PERFORM 1 FROM identity.community_actor(p_session,true);
  IF p_week IS NULL OR extract(isodow FROM p_week)<>1 OR p_version IS NULL OR p_version< -1
    OR p_action IS NULL OR p_action NOT IN ('save','approve','publish','withdraw') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid weekly reveal request';
  END IF;
  SELECT * INTO issue FROM community.weekly_reveals w WHERE w.week=p_week FOR UPDATE;
  IF (issue.week IS NULL AND (p_version<>-1 OR p_action<>'save'))
      OR (issue.week IS NOT NULL AND issue.version<>p_version) THEN
    RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Weekly reveal has changed';
  END IF;

  IF p_action='save' THEN
    supplied:=cardinality(p_ids);
    IF coalesce(supplied,0) NOT BETWEEN 1 AND 12 OR cardinality(p_kinds) IS DISTINCT FROM supplied
      OR p_release IS NULL OR p_release NOT BETWEEN p_week+7 AND p_week+13
      OR p_week NOT BETWEEN today-84 AND today+84
      OR (SELECT count(DISTINCT id) FROM unnest(p_ids) id)<>supplied
      OR EXISTS (SELECT 1 FROM unnest(p_kinds) k WHERE k IS NULL OR k NOT IN ('insight','poll','story','outcome'))
      OR EXISTS (SELECT 1 FROM unnest(p_kinds) k GROUP BY k HAVING count(*)>3) THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid week, release date or selections';
    END IF;
    IF issue.week IS NULL THEN
      INSERT INTO community.weekly_reveals(week,release_day,source_count) VALUES (p_week,p_release,supplied) ON CONFLICT DO NOTHING;
      IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Weekly reveal has changed'; END IF;
    ELSIF issue.status IN ('draft','approved') THEN
      UPDATE community.weekly_reveals SET release_day=p_release,status='draft',version=version+1,source_count=supplied WHERE week=p_week;
      DELETE FROM community.weekly_reveal_items i WHERE i.week=p_week;
    ELSE
      RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Published and withdrawn issues cannot be edited';
    END IF;
    INSERT INTO community.weekly_reveal_items(week,position,kind,post_id,poll_id,source_version,source_size,outcome_version)
      SELECT p_week,i,k,CASE WHEN k<>'poll' THEN id END,CASE WHEN k='poll' THEN id END,s.version,s.size,s.outcome_version
      FROM unnest(p_kinds,p_ids) WITH ORDINALITY AS input(k,id,i)
      CROSS JOIN LATERAL community.weekly_reveal_source(p_week,k,id) s;
    GET DIAGNOSTICS inserted=ROW_COUNT;
    IF inserted<>supplied THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='One or more sources are unavailable'; END IF;
    RETURN;
  END IF;

  IF (p_action='approve' AND issue.status='draft') OR (p_action='publish' AND issue.status='approved') THEN
    IF issue.source_count<>(SELECT count(*) FROM community.weekly_reveal_projection(p_week)) THEN
      RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Review source changes before approving or publishing';
    END IF;
    UPDATE community.weekly_reveals SET status=CASE WHEN p_action='approve' THEN 'approved' ELSE 'published' END,
      version=version+1 WHERE week=p_week;
    IF p_action='publish' THEN
      DELETE FROM identity.weekly_reveal_visits v USING community.weekly_reveals w
        WHERE v.week=w.week AND w.release_day<=today-35;
    END IF;
  ELSIF p_action='withdraw' AND issue.status<>'withdrawn' THEN
    UPDATE community.weekly_reveals SET status='withdrawn',version=version+1 WHERE week=p_week;
    DELETE FROM community.weekly_reveal_items i WHERE i.week=p_week;
    DELETE FROM identity.weekly_reveal_visits v WHERE v.week=p_week;
  ELSE
    RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Invalid weekly reveal transition';
  END IF;
END; $$;

CREATE FUNCTION community.weekly_reveal_preview(p_session uuid,p_week date,p_before date)
RETURNS TABLE(week date,release_day date,status varchar,version integer,source_count integer,selections jsonb,items jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM 1 FROM identity.community_actor(p_session,true);
  RETURN QUERY
  SELECT w.week,w.release_day,w.status,w.version,w.source_count,
    coalesce((SELECT jsonb_agg(jsonb_build_object('kind',i.kind,'source',coalesce(i.post_id,i.poll_id)) ORDER BY i.position)
      FROM community.weekly_reveal_items i WHERE i.week=w.week),'[]'::jsonb),
    coalesce((SELECT jsonb_agg(to_jsonb(entry)) FROM community.weekly_reveal_projection(w.week) entry),'[]'::jsonb)
  FROM community.weekly_reveals w
  WHERE (p_week IS NULL OR w.week=p_week) AND (p_before IS NULL OR w.week<p_before)
  ORDER BY w.week DESC LIMIT 9;
END; $$;

CREATE FUNCTION community.weekly_reveal_candidates(p_session uuid,p_week date)
RETURNS TABLE(kind text,source uuid,title text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM 1 FROM identity.community_actor(p_session,true);
  IF p_week IS NULL OR p_week NOT BETWEEN (statement_timestamp() AT TIME ZONE 'UTC')::date-84
    AND (statement_timestamp() AT TIME ZONE 'UTC')::date+84 OR extract(isodow FROM p_week)<>1 THEN
    RETURN;
  END IF;
  RETURN QUERY
  WITH pool AS (
    (SELECT 'insight'::text AS kind,r.root_post_id AS id,max(r.created_at) AS created
      FROM community.posts r WHERE r.is_reply AND r.root_post_id IS NOT NULL
      AND r.created_at>=(p_week::timestamp AT TIME ZONE 'UTC') AND r.created_at<((p_week+7)::timestamp AT TIME ZONE 'UTC')
      AND community.public_item_visible(r.id)
      GROUP BY r.root_post_id HAVING count(DISTINCT r.profile_id)>=3 ORDER BY max(r.created_at) DESC,r.root_post_id LIMIT 50)
    UNION ALL
    (SELECT 'story',s.post_id,s.created_at FROM community.stories s
      WHERE s.created_at>=(p_week::timestamp AT TIME ZONE 'UTC') AND s.created_at<((p_week+7)::timestamp AT TIME ZONE 'UTC')
      ORDER BY s.created_at DESC,s.post_id LIMIT 50)
    UNION ALL
    (SELECT 'outcome',l.post_id,l.updated_at FROM community.open_loops l
      WHERE l.state='resolved' AND l.updated_at>=(p_week::timestamp AT TIME ZONE 'UTC')
        AND l.updated_at<((p_week+7)::timestamp AT TIME ZONE 'UTC') ORDER BY l.updated_at DESC,l.post_id LIMIT 50)
    UNION ALL
    (SELECT 'poll',p.id,p.day::timestamp AT TIME ZONE 'UTC' FROM community.pulse_polls p WHERE p.day>=p_week AND p.day<p_week+7)
  ), visible AS (
    SELECT p.kind,p.id,s.title,row_number() OVER(PARTITION BY p.kind ORDER BY p.created DESC,p.id) AS position
      FROM pool p CROSS JOIN LATERAL community.weekly_reveal_source(p_week,p.kind,p.id) s
  )
  SELECT v.kind,v.id,v.title FROM visible v WHERE v.position<=15 ORDER BY v.kind,v.position;
END; $$;

-- Members explicitly contribute a coarse visit. A subsequent UTC day counts as a return.
CREATE FUNCTION community.weekly_reveal_visit(p_session uuid,p_week date,p_remove boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; today date:=(statement_timestamp() AT TIME ZONE 'UTC')::date;
BEGIN
  SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
  IF p_remove IS NULL OR p_week IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid visit'; END IF;
  IF p_remove THEN
    DELETE FROM identity.weekly_reveal_visits WHERE account_id=actor AND week=p_week;
    RETURN;
  END IF;
  PERFORM 1 FROM community.weekly_reveals w WHERE w.week=p_week AND w.status='published'
    AND today>=w.release_day AND today<w.release_day+7
    AND EXISTS (SELECT 1 FROM community.weekly_reveal_projection(w.week))
    FOR SHARE OF w;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Visit window unavailable'; END IF;
  INSERT INTO identity.weekly_reveal_visits AS v(account_id,week,first_day,last_day) VALUES(actor,p_week,today,today)
    ON CONFLICT(account_id,week) DO UPDATE SET last_day=today WHERE v.last_day<today;
END; $$;

CREATE FUNCTION community.weekly_reveal_metrics(p_session uuid,p_week date)
RETURNS TABLE(volunteers integer,return_share integer,participants integer,meaningful_discussions integer,resolved_outcomes integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM 1 FROM identity.community_actor(p_session,true);
  RETURN QUERY
  WITH eligible AS MATERIALIZED (
    SELECT w.week,w.release_day FROM community.weekly_reveals w WHERE w.week=p_week AND w.status='published'
      AND (statement_timestamp() AT TIME ZONE 'UTC')::date>=w.release_day+7
  ), selected AS MATERIALIZED (
    SELECT src.* FROM eligible e CROSS JOIN LATERAL community.weekly_reveal_projection(e.week) src
  ), visits AS (
    SELECT count(*) AS total,count(*) FILTER(WHERE v.last_day>v.first_day) AS returning
    FROM eligible e JOIN identity.weekly_reveal_visits v ON v.week=e.week
    WHERE (statement_timestamp() AT TIME ZONE 'UTC')::date<e.release_day+35
  ), visible_posts AS MATERIALIZED (
    SELECT p.id,p.profile_id,p.root_post_id,p.is_reply
    FROM eligible e JOIN community.posts p ON p.created_at>=(e.week::timestamp AT TIME ZONE 'UTC')
      AND p.created_at<((e.week+7)::timestamp AT TIME ZONE 'UTC')
    WHERE community.public_item_visible(p.id)
      AND NOT EXISTS (SELECT 1 FROM identity.post_reports pr WHERE pr.post_id=p.id AND pr.status='pending')
  ), participant_accounts AS (
    SELECT ap.account_id FROM visible_posts p JOIN identity.account_profiles ap ON ap.profile_id=p.profile_id
    UNION
    SELECT pv.account_id FROM selected s JOIN identity.pulse_votes pv ON pv.poll_id=s.source WHERE s.kind='poll'
  ), meaningful AS (
    SELECT count(*) AS total FROM (
      SELECT r.root_post_id FROM visible_posts r JOIN community.posts root ON root.id=r.root_post_id
      WHERE r.is_reply AND r.profile_id<>root.profile_id AND community.public_item_visible(root.id)
        AND NOT EXISTS (SELECT 1 FROM identity.post_reports pr WHERE pr.post_id=root.id AND pr.status='pending')
      GROUP BY r.root_post_id HAVING count(DISTINCT r.profile_id)>=3
    ) roots
  ), outcomes AS (
    SELECT count(*) AS total FROM eligible e JOIN community.open_loops l ON l.state='resolved'
      AND l.updated_at>=(e.week::timestamp AT TIME ZONE 'UTC') AND l.updated_at<((e.week+7)::timestamp AT TIME ZONE 'UTC')
    WHERE community.public_item_visible(l.post_id)
      AND NOT EXISTS (SELECT 1 FROM identity.post_reports pr WHERE pr.post_id=l.post_id AND pr.status='pending')
  ), participation AS (SELECT count(*) AS total FROM participant_accounts)
  SELECT CASE WHEN v.total>=10 THEN (v.total/5*5)::integer END,
    CASE WHEN v.total>=10 AND v.returning>=3 AND v.total-v.returning>=3 THEN (5*round(20*v.returning::numeric/v.total))::integer END,
    CASE WHEN p.total>=10 THEN (p.total/5*5)::integer END,
    CASE WHEN p.total>=10 AND m.total>=5 THEN (m.total/5*5)::integer END,
    CASE WHEN p.total>=10 AND o.total>=5 THEN (o.total/5*5)::integer END
  FROM visits v CROSS JOIN participation p CROSS JOIN meaningful m CROSS JOIN outcomes o
  WHERE EXISTS (SELECT 1 FROM selected);
END; $$;

REVOKE ALL ON community.weekly_reveals,community.weekly_reveal_items,identity.weekly_reveal_visits FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.remove_weekly_reveal_item(),community.weekly_reveal_source(date,text,uuid),
  community.weekly_reveal_projection(date),community.weekly_reveal_members(uuid,date,date),
  community.weekly_reveal_manage(uuid,text,date,integer,date,text[],uuid[]),community.weekly_reveal_preview(uuid,date,date),
  community.weekly_reveal_candidates(uuid,date),community.weekly_reveal_visit(uuid,date,boolean),community.weekly_reveal_metrics(uuid,date) FROM PUBLIC;
COMMIT;
