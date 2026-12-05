BEGIN;
-- Preserve the existing moderator DTO for every unrelated post format.
CREATE OR REPLACE FUNCTION community.moderation_review(p_session_id uuid,p_post_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;current_meta jsonb;snapshots jsonb;reports jsonb;
BEGIN
 result:=community.moderation_review_before_structured(p_session_id,p_post_id);
 SELECT jsonb_build_object('kind',s.kind,'fieldNote',s.metadata,'version',s.version) INTO current_meta FROM community.structured_posts s WHERE s.post_id=p_post_id;
 IF current_meta IS NULL AND NOT EXISTS(SELECT 1 FROM identity.post_reports WHERE post_id=p_post_id AND structured_revision IS NOT NULL) THEN RETURN result;END IF;
 SELECT coalesce(jsonb_agg(x.item ORDER BY x.revision DESC),'[]'::jsonb) INTO snapshots FROM(SELECT e.revision,jsonb_build_object('revision',e.revision,'title',e.title,'body',e.body,'kind',e.kind,'fieldNote',e.metadata,'capturedAt',e.created_at,'expiresAt',e.expires_at) item FROM identity.structured_report_evidence e WHERE e.post_id=p_post_id AND e.expires_at>clock_timestamp() ORDER BY e.revision DESC LIMIT 50)x;
 SELECT coalesce(jsonb_agg(a.value||jsonb_build_object('structuredRevision',r.structured_revision,'structuredEvidenceAvailable',EXISTS(SELECT 1 FROM identity.structured_report_evidence e WHERE e.post_id=p_post_id AND e.revision=r.structured_revision AND e.expires_at>clock_timestamp())) ORDER BY a.n),'[]'::jsonb) INTO reports FROM jsonb_array_elements(result->'reports') WITH ORDINALITY a(value,n) JOIN identity.post_reports r ON r.id=(a.value->>'id')::uuid;
 RETURN jsonb_set(result,'{post}',(result->'post')||jsonb_build_object('structured',current_meta))||jsonb_build_object('reports',reports,'structuredEvidence',snapshots);
END;$$;
COMMIT;
