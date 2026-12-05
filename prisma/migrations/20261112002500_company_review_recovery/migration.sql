BEGIN;
-- Offline curation needs current versions, including withdrawn entries, after an
-- interrupted CLI response. No public caller or identity table is involved.
CREATE FUNCTION community.company_for_review(p_slug text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 IF p_slug IS NULL OR length(p_slug)>80 OR p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid company'; END IF;
 SELECT jsonb_build_object('id',c.id,'version',c.version,'slug',c.slug,'name',c.name,'website',c.website,'industry',c.industry,'description',c.description,'aliases',c.aliases,'sourceType',c.source_type,'sourceUrl',c.source_url,'reviewedAt',c.reviewed_at,'status',c.status,'mergedIntoId',c.merged_into_id) INTO result FROM community.companies c WHERE c.slug=p_slug;
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION community.company_for_review(text) FROM PUBLIC;
COMMIT;
