-- Every scan is a permanent record (security doc: no UPDATE or DELETE on checkin_event).
REVOKE UPDATE ON checkin_event FROM attloc_app, attloc_platform;
