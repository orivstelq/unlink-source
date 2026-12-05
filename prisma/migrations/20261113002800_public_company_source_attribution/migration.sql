BEGIN;
-- Public attribution projects only approved factual-source links, never review IDs,
-- usage notes, operator references, correction text or decision history.
CREATE FUNCTION community.company_public_sources(p_company uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('field',e.key,'url',e.value->>'url','checkedAt',e.value->>'checkedAt') ORDER BY e.key)
 FROM community.companies c JOIN LATERAL(SELECT r.provenance FROM identity.company_reviews r WHERE r.company_id=c.id AND r.state='approved' AND r.published_at IS NOT NULL AND r.expires_at=c.review_expires_at ORDER BY r.published_at DESC,r.id DESC LIMIT 1)r ON true
 CROSS JOIN LATERAL jsonb_each(r.provenance)e
 WHERE c.id=p_company AND c.status<>'withdrawn' AND c.review_state='approved' AND c.review_expires_at>clock_timestamp()),'[]'::jsonb);
$$;
REVOKE ALL ON FUNCTION community.company_public_sources(uuid) FROM PUBLIC;
COMMIT;
