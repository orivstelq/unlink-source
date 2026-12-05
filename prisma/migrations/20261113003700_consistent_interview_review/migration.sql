BEGIN;
CREATE OR REPLACE FUNCTION community.moderation_review(p_session_id uuid,p_post_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_result jsonb;v_revision integer;v_reports jsonb;v_evidence jsonb;
BEGIN
 -- Lock after authorization so the current post, reported revision labels and evidence agree.
 PERFORM 1 FROM identity.community_actor(p_session_id,true);
 PERFORM 1 FROM community.posts WHERE id=p_post_id FOR SHARE;
 v_result:=community.moderation_review_before_revisions(p_session_id,p_post_id);
 SELECT e.version INTO v_revision FROM community.interview_experiences e WHERE e.post_id=p_post_id;
 IF v_revision IS NULL AND NOT EXISTS(SELECT 1 FROM identity.post_reports r WHERE r.post_id=p_post_id AND r.interview_revision IS NOT NULL) THEN RETURN v_result;END IF;
 SELECT coalesce(jsonb_agg(x.item ORDER BY x.n),'[]'::jsonb) INTO v_reports FROM(
  SELECT a.n,a.value||jsonb_build_object('interviewRevision',r.interview_revision,'evidenceAvailable',EXISTS(SELECT 1 FROM identity.interview_report_evidence e WHERE e.post_id=p_post_id AND e.revision=r.interview_revision AND e.expires_at>clock_timestamp())) AS item FROM jsonb_array_elements(v_result->'reports') WITH ORDINALITY a(value,n) JOIN identity.post_reports r ON r.id=(a.value->>'id')::uuid)x;
 SELECT coalesce(jsonb_agg(x.item ORDER BY x.revision DESC),'[]'::jsonb) INTO v_evidence FROM(
  SELECT e.revision,jsonb_build_object('revision',e.revision,'source',e.source,'title',e.title,'narrative',e.narrative,'interview',e.metadata,'companyId',e.company_id,'capturedAt',e.created_at,'expiresAt',e.expires_at) AS item FROM identity.interview_report_evidence e WHERE e.post_id=p_post_id AND e.expires_at>clock_timestamp() ORDER BY e.revision DESC LIMIT 50)x;
 RETURN jsonb_set(v_result,'{post}',(v_result->'post')||jsonb_build_object('interviewRevision',v_revision))||jsonb_build_object('reports',v_reports,'evidence',v_evidence);
END;$$;
COMMIT;
