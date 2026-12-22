-- Run with psql as a database operator in each OTHER app database.
-- Supply the proposed backup login as the psql variable export_login.
-- Any result other than t requires investigation before enrollment.
SELECT NOT has_database_privilege(:'export_login',current_database(),'CONNECT')
  OR NOT EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND has_schema_privilege(:'export_login',n.oid,'USAGE')
      AND ((c.relkind IN ('r','p','m','f','v') AND
          (has_any_column_privilege(:'export_login',c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
           OR has_table_privilege(:'export_login',c.oid,'DELETE,TRUNCATE,TRIGGER')))
        OR (c.relkind='S' AND has_sequence_privilege(:'export_login',c.oid,'USAGE,SELECT,UPDATE')))
  ) AND NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND p.prosecdef AND has_schema_privilege(:'export_login',n.oid,'USAGE')
      AND has_function_privilege(:'export_login',p.oid,'EXECUTE')
  ) AND NOT EXISTS (
    SELECT FROM pg_largeobject_metadata m
    WHERE m.lomowner=:'export_login'::regrole OR EXISTS (
      SELECT FROM aclexplode(m.lomacl) WHERE grantee IN (0,:'export_login'::regrole)
    )
  ) AS other_app_isolated;
