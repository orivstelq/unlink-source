BEGIN;
CREATE FUNCTION identity.company_review_cleanup(p_limit integer,p_dry boolean,p_now timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE item record; ids uuid[]; counts jsonb:='{}'; n integer;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 OR p_dry IS NULL OR p_now IS NULL OR p_now>clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid company retention';END IF;
 -- Identifiers and predicates are constants, never operator-supplied SQL.
 FOR item IN SELECT * FROM(VALUES
 ('company_corrections','coalesce(closed_at,created_at) <= $1 - interval ''90 days''','expiredCompanyCorrections'),
 ('company_reviews','coalesce(expires_at,updated_at) <= $1 - interval ''365 days''','expiredCompanyReviews'),
 ('company_review_events','created_at <= $1 - interval ''365 days''','expiredCompanyReviewEvents'),
 ('company_review_requests','created_at <= $1 - interval ''24 hours''','expiredCompanyReviewReceipts'))x(table_name,predicate,label) LOOP
  IF p_dry THEN EXECUTE format('SELECT array_agg(id) FROM(SELECT %s AS id FROM identity.%I WHERE %s ORDER BY created_at,%s LIMIT $2)x',CASE WHEN item.table_name='company_review_requests' THEN 'request_id' ELSE 'id' END,item.table_name,item.predicate,CASE WHEN item.table_name='company_review_requests' THEN 'request_id' ELSE 'id' END) INTO ids USING p_now,p_limit;
  ELSE EXECUTE format('SELECT array_agg(id) FROM(SELECT %s AS id FROM identity.%I WHERE %s ORDER BY created_at,%s LIMIT $2 FOR UPDATE SKIP LOCKED)x',CASE WHEN item.table_name='company_review_requests' THEN 'request_id' ELSE 'id' END,item.table_name,item.predicate,CASE WHEN item.table_name='company_review_requests' THEN 'request_id' ELSE 'id' END) INTO ids USING p_now,p_limit;END IF;
  n:=coalesce(cardinality(ids),0);
  IF NOT p_dry AND n>0 THEN
   PERFORM set_config('unlinked.review_retention','on',true);
   EXECUTE format('DELETE FROM identity.%I WHERE %I=ANY($1)',item.table_name,CASE WHEN item.table_name='company_review_requests' THEN 'request_id' ELSE 'id' END) USING ids;
   PERFORM set_config('unlinked.review_retention','off',true);
  END IF;
  counts:=counts||jsonb_build_object(item.label,n);
 END LOOP;
 IF p_dry THEN SELECT count(*) INTO n FROM(SELECT principal FROM identity.company_review_limits WHERE window_started_at<=p_now-interval '24 hours' LIMIT p_limit)x;
 ELSE DELETE FROM identity.company_review_limits WHERE principal IN(SELECT principal FROM identity.company_review_limits WHERE window_started_at<=p_now-interval '24 hours' ORDER BY window_started_at,principal LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT;END IF;
 RETURN counts||jsonb_build_object('expiredCompanyReviewCounters',n);
END;$$;
ALTER FUNCTION identity.retention_batch(integer,boolean,timestamptz,text) RENAME TO retention_before_company;
CREATE FUNCTION identity.retention_batch(p_limit integer,p_dry_run boolean,p_now timestamptz,p_scope text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 result:=identity.retention_before_company(p_limit,p_dry_run,p_now,p_scope);
 IF result->>'status'='completed' AND p_scope='all' THEN result:=jsonb_set(result,'{counts}',(result->'counts')||identity.company_review_cleanup(p_limit,p_dry_run,p_now));END IF;
 RETURN result;
END;$$;
REVOKE ALL ON FUNCTION identity.company_review_cleanup(integer,boolean,timestamptz),identity.retention_before_company(integer,boolean,timestamptz,text),identity.retention_batch(integer,boolean,timestamptz,text) FROM PUBLIC;
COMMIT;
