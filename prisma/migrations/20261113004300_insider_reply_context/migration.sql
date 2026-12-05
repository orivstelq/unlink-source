BEGIN;
-- Same session/visibility boundary, one indexed parent lookup, no recursive traversal.
CREATE OR REPLACE FUNCTION insider.read(p_session uuid,p_view text,p_conversation uuid,p_category text,p_cursor uuid,p_limit integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;anchor insider.messages%ROWTYPE;root insider.messages%ROWTYPE;topic insider.conversations%ROWTYPE;items jsonb;next_id uuid;
BEGIN
 actor:=identity.insider_actor(p_session,false);
 IF p_view='context' AND (p_cursor IS NULL OR p_limit<>1 OR p_category IS NOT NULL) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='One scoped reply required';END IF;
 IF p_view IS NULL OR p_view NOT IN('feed','mine','thread','context') OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 30 OR (p_category IS NOT NULL AND p_category NOT IN('culture','management','work_life','career_growth','employee_treatment','other')) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid page';END IF;
 IF p_view IN('thread','context') THEN
  SELECT * INTO topic FROM insider.conversations WHERE id=p_conversation;
  SELECT * INTO root FROM insider.messages WHERE id=p_conversation;
  IF topic.id IS NULL OR root.hidden_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Discussion unavailable';END IF;
 END IF;
 IF p_cursor IS NOT NULL THEN
  SELECT m.* INTO anchor FROM insider.messages m JOIN insider.conversations t ON t.id=m.conversation_id LEFT JOIN identity.insider_participants a ON a.id=m.participant_id
  WHERE m.id=p_cursor AND (p_view IN('thread','context') AND m.conversation_id=p_conversation AND m.depth>0 OR p_view='feed' AND m.depth=0 AND (p_category IS NULL OR t.category=p_category) OR p_view='mine' AND a.account_id=actor);
  IF anchor.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Cursor expired';END IF;
 END IF;
 WITH candidates AS (
 SELECT m.*,r.hidden_at IS NOT NULL AS thread_hidden,a.alias_number,a.account_id=actor AS own,CASE WHEN r.hidden_at IS NOT NULL THEN 'Unavailable discussion' ELSE t.title END AS title,t.category,t.closed_at FROM insider.messages m
 JOIN insider.conversations t ON t.id=m.conversation_id JOIN insider.messages r ON r.id=t.id LEFT JOIN identity.insider_participants a ON a.id=m.participant_id
 WHERE (p_view='mine' OR r.hidden_at IS NULL) AND
 ((p_view='feed' AND m.depth=0 AND t.closed_at IS NULL AND m.hidden_at IS NULL AND m.deleted_at IS NULL AND m.purged_at IS NULL AND (p_category IS NULL OR t.category=p_category)) OR
 (p_view='mine' AND a.account_id=actor AND m.deleted_at IS NULL AND m.purged_at IS NULL) OR (p_view='thread' AND m.conversation_id=p_conversation AND m.depth>0) OR (p_view='context' AND m.conversation_id=p_conversation AND m.id=p_cursor))
 AND (p_view='context' OR p_cursor IS NULL OR (p_view='thread' AND (m.created_at,m.id)>(anchor.created_at,anchor.id)) OR (p_view<>'thread' AND (m.created_at,m.id)<(anchor.created_at,anchor.id)))
 ORDER BY CASE WHEN p_view='thread' THEN m.created_at END ASC,CASE WHEN p_view='thread' THEN m.id END ASC,m.created_at DESC,m.id DESC LIMIT p_limit+1
 ), numbered AS (SELECT *,row_number() OVER() AS ordinal FROM candidates)
 SELECT COALESCE(jsonb_agg(insider.message_dto(ROW(id,conversation_id,participant_id,parent_id,depth,body,created_at,CASE WHEN thread_hidden THEN COALESCE(hidden_at,clock_timestamp()) ELSE hidden_at END,deleted_at,purged_at,version)::insider.messages,alias_number,COALESCE(own,false))||jsonb_build_object('title',title,'category',category,'closed',closed_at IS NOT NULL) ORDER BY ordinal) FILTER(WHERE ordinal<=p_limit),'[]'::jsonb),
 CASE WHEN count(*)>p_limit THEN (array_agg(id ORDER BY ordinal))[p_limit] ELSE NULL END INTO items,next_id FROM numbered;
 RETURN jsonb_build_object('items',items,'nextCursor',next_id,'canContribute',EXISTS(SELECT 1 FROM identity.account_profiles ap WHERE ap.account_id=actor),
 'canModerate',EXISTS(SELECT 1 FROM identity.moderator_memberships m WHERE m.account_id=actor AND m.enabled))||
 CASE WHEN p_view IN('thread','context') THEN jsonb_build_object('root',(SELECT insider.message_dto(root,a.alias_number,COALESCE(a.account_id=actor,false)) FROM (SELECT 1)x LEFT JOIN identity.insider_participants a ON a.id=root.participant_id),'title',topic.title,'category',topic.category,'closed',topic.closed_at IS NOT NULL) ELSE '{}'::jsonb END;
END;$$;
COMMIT;
