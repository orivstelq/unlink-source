BEGIN;
-- Owner revocation must remain available when the target cannot confirm email.
CREATE OR REPLACE FUNCTION identity.set_community_operator(p_profile uuid,p_enabled boolean,p_reference text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;operator uuid;
BEGIN
 IF session_user<>(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) OR p_enabled IS NULL OR p_reference IS NULL OR p_reference !~ '^[A-Z0-9][A-Z0-9-]{2,63}$' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Authorized owner assignment required';END IF;
 SELECT a.id INTO actor FROM identity.accounts a JOIN identity.account_profiles ap ON ap.account_id=a.id WHERE ap.profile_id=p_profile AND (NOT p_enabled OR a.email_verified) FOR UPDATE OF a;
 IF actor IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Existing onboarded account required; grants require confirmation';END IF;
 PERFORM pg_advisory_xact_lock(1936617316,1701208401);
 INSERT INTO identity.community_operators(account_id,enabled,revoked_at) VALUES(actor,p_enabled,CASE WHEN NOT p_enabled THEN clock_timestamp() END)
 ON CONFLICT(account_id) DO UPDATE SET enabled=EXCLUDED.enabled,revoked_at=EXCLUDED.revoked_at RETURNING id INTO operator;
 -- The ticket is validated but not copied into free-text audit data. It is retained by the human authorization process.
 INSERT INTO identity.room_activation_events(operator_id,action,version,reason) VALUES(operator,CASE WHEN p_enabled THEN 'access_granted' ELSE 'access_revoked' END,0,'access_change');
END;$$;
REVOKE ALL ON FUNCTION identity.set_community_operator(uuid,boolean,text) FROM PUBLIC;
COMMIT;
