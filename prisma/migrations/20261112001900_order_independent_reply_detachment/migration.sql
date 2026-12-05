BEGIN;
CREATE OR REPLACE FUNCTION identity.guard_reply_shape() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE root community.posts%ROWTYPE; parent community.posts%ROWTYPE;
BEGIN
 -- Foreign-key actions run after the DELETE command and update only surviving replies.
 IF TG_OP='UPDATE' AND NEW.is_reply AND NEW.root_post_id IS NULL AND OLD.root_post_id IS NOT NULL THEN NEW.thread_removed_at:=clock_timestamp(); RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND NEW.parent_id IS NULL AND OLD.parent_id IS NOT NULL THEN RETURN NEW; END IF;
 IF NEW.is_reply AND NEW.root_post_id IS NOT NULL THEN
  SELECT * INTO root FROM community.posts WHERE id=NEW.root_post_id;
  IF NOT FOUND OR root.is_reply OR root.room_id<>NEW.room_id THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Invalid thread'; END IF;
  IF NEW.parent_id IS NULL THEN
   -- FK detachment preserves historical depth; initial replies must start at depth one.
   IF TG_OP='INSERT' AND NEW.depth<>1 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Invalid reply depth'; END IF;
  ELSE
   SELECT * INTO parent FROM community.posts WHERE id=NEW.parent_id;
   IF NOT FOUND OR NOT parent.is_reply OR parent.root_post_id<>NEW.root_post_id OR NEW.depth<>parent.depth+1 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Invalid reply parent'; END IF;
  END IF;
 END IF;
 RETURN NEW;
END;
$$;
COMMIT;
