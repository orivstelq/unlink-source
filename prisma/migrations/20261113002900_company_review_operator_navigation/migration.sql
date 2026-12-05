BEGIN;
CREATE OR REPLACE FUNCTION community.company_review_read(p_kind text,p_id uuid,p_limit integer,p_before timestamptz,p_before_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 IF p_kind IS NULL OR p_kind NOT IN('review','correction','reviews','corrections','drafts','due','approved','history') OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 OR (p_before IS NULL)<>(p_before_id IS NULL) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid private review query';END IF;
 IF p_kind IN('review','correction') THEN
  IF p_kind='review' THEN SELECT to_jsonb(r)||jsonb_build_object('current',CASE WHEN c.id IS NULL THEN NULL ELSE community.company_for_review(c.slug) END,'effectiveState',CASE WHEN r.state='approved' AND r.expires_at<=clock_timestamp() THEN 'needs_re_review' ELSE r.state END) INTO result FROM identity.company_reviews r LEFT JOIN community.companies c ON c.id=r.company_id WHERE r.id=p_id;
  ELSE SELECT to_jsonb(c)||jsonb_build_object('current',community.company_for_review(co.slug)) INTO result FROM identity.company_corrections c JOIN community.companies co ON co.id=c.company_id WHERE c.id=p_id;END IF;
  RETURN jsonb_build_object('record',result,'history',COALESCE((SELECT jsonb_agg(e) FROM(SELECT action,version,operator_ref,principal,reason,created_at FROM identity.company_review_events WHERE entity_id=p_id AND entity_kind=p_kind ORDER BY created_at DESC,id DESC LIMIT p_limit)e),'[]'::jsonb));
 ELSIF p_kind='history' THEN SELECT COALESCE(jsonb_agg(x),'[]') INTO result FROM(SELECT id,entity_kind,action,version,operator_ref,principal,reason,created_at FROM identity.company_review_events WHERE entity_id=p_id AND(p_before IS NULL OR(created_at,id)<(p_before,p_before_id)) ORDER BY created_at DESC,id DESC LIMIT p_limit)x;
 ELSIF p_kind='due' THEN SELECT COALESCE(jsonb_agg(x),'[]') INTO result FROM(SELECT id,slug,version,review_state,review_expires_at,created_at FROM community.companies WHERE status<>'withdrawn' AND(review_state<>'approved' OR review_expires_at<=clock_timestamp()+interval '30 days') AND(p_before IS NULL OR(created_at,id)<(p_before,p_before_id)) ORDER BY created_at DESC,id DESC LIMIT p_limit)x;
 ELSIF p_kind='corrections' THEN SELECT COALESCE(jsonb_agg(x),'[]') INTO result FROM(SELECT id,company_id,category,state,version,created_at FROM identity.company_corrections WHERE state='pending' AND(p_before IS NULL OR(created_at,id)<(p_before,p_before_id)) ORDER BY created_at DESC,id DESC LIMIT p_limit)x;
 ELSE SELECT COALESCE(jsonb_agg(x),'[]') INTO result FROM(SELECT id,company_id,version,created_at,CASE WHEN state='approved' AND expires_at<=clock_timestamp() THEN 'needs_re_review' ELSE state END AS state FROM identity.company_reviews WHERE (p_kind='drafts' AND state='draft' OR p_kind='approved' AND state='approved' AND published_at IS NULL AND expires_at>clock_timestamp() OR p_kind='reviews' AND(state IN('awaiting_review','needs_re_review') OR state='approved' AND expires_at<=clock_timestamp())) AND(p_before IS NULL OR(created_at,id)<(p_before,p_before_id)) ORDER BY created_at DESC,id DESC LIMIT p_limit)x;END IF;
 RETURN result;
END;$$;
COMMIT;
