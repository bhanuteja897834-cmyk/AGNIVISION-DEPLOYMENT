-- Run against a disposable local PostgreSQL or Supabase database after the migration.
begin;

do $privileges$
declare
    hook_oid oid := 'public.agni_custom_access_token_hook(jsonb)'::regprocedure;
    application_role text;
begin
    if not has_schema_privilege('supabase_auth_admin', 'public', 'USAGE')
        or not has_function_privilege('supabase_auth_admin', hook_oid, 'EXECUTE') then
        raise exception 'supabase_auth_admin lacks hook access';
    end if;
    raise notice 'ok - Supabase Auth has schema usage and hook execution';

    foreach application_role in array array['anon', 'authenticated', 'service_role'] loop
        if has_function_privilege(application_role, hook_oid, 'EXECUTE') then
            raise exception '% has hook execution', application_role;
        end if;
        raise notice 'ok - % cannot execute the hook', application_role;
    end loop;

    if exists (
        select 1
        from pg_proc as proc
        cross join lateral aclexplode(coalesce(proc.proacl, acldefault('f', proc.proowner))) as acl
        where proc.oid = hook_oid and acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
    ) then
        raise exception 'PUBLIC has hook execution';
    end if;
    raise notice 'ok - PUBLIC cannot execute the hook';

    if exists (select 1 from pg_proc where oid = hook_oid and prosecdef) then
        raise exception 'Hook is running as SECURITY DEFINER';
    end if;
    raise notice 'ok - hook runs with invoker privileges';
end;
$privileges$;

set local role supabase_auth_admin;

do $claims$
declare
    base_claims constant jsonb := '{
        "iss":"https://agnivision-test.invalid/auth/v1", "aud":"authenticated",
        "exp":2000000600, "iat":2000000000, "nbf":2000000000,
        "sub":"00000000-0000-4000-8000-000000000001", "role":"authenticated",
        "aal":"aal1", "session_id":"00000000-0000-4000-8000-000000000002",
        "email":"analyst@example.invalid", "phone":"", "is_anonymous":false,
        "amr":[{"method":"otp","timestamp":2000000000}],
        "custom_claim":{"keep":true}
    }';
    test_case record;
    claims jsonb;
    event jsonb;
    actual jsonb;
    expected jsonb;
begin
    for test_case in
        select * from (values
            ('unassigned user gets an empty array', 'password', '{}', '[]'),
            ('analyst receives exactly two permissions', 'password',
                '{"app_metadata":{"agni_permissions":["verification:read","verification:write"]}}',
                '["verification:read","verification:write"]'),
            ('operator receives exactly three permissions', 'password',
                '{"app_metadata":{"agni_permissions":["firms:sync","maintenance:read","maintenance:backfill"]}}',
                '["firms:sync","maintenance:read","maintenance:backfill"]'),
            ('combined assignments grant only selected permissions', 'password',
                '{"app_metadata":{"agni_permissions":["maintenance:read","verification:write"]}}',
                '["verification:write","maintenance:read"]'),
            ('unknown strings are discarded', 'password',
                '{"app_metadata":{"agni_permissions":["verification:read","ADMIN","FIRMS:SYNC","firms:sync "]}}',
                '["verification:read"]'),
            ('duplicate permissions are removed', 'password',
                '{"app_metadata":{"agni_permissions":["firms:sync","firms:sync","verification:read","verification:read"]}}',
                '["verification:read","firms:sync"]'),
            ('malformed app metadata fails closed', 'password',
                '{"app_metadata":[{"agni_permissions":["firms:sync"]}]}', '[]'),
            ('non-array permissions fail closed', 'password',
                '{"app_metadata":{"agni_permissions":{"firms:sync":true}}}', '[]'),
            ('null permissions fail closed', 'password',
                '{"app_metadata":{"agni_permissions":null}}', '[]'),
            ('mixed-type permission arrays fail closed', 'password',
                '{"app_metadata":{"agni_permissions":["firms:sync",null,1,true,["maintenance:read"]]}}', '[]'),
            ('user metadata is ignored', 'password',
                '{"app_metadata":{"agni_permissions":["verification:read"]},"user_metadata":{"agni_permissions":["firms:sync"]}}',
                '["verification:read"]'),
            ('registration grants no permissions', 'email/signup',
                '{"app_metadata":{"provider":"email"},"user_metadata":{"role":"operator","agni_permissions":["firms:sync"]}}', '[]'),
            ('pre-existing permission claims are replaced', 'token_refresh',
                '{"agni_permissions":["maintenance:backfill"]}', '[]'),
            ('reserved and other claims are preserved', 'totp',
                '{"aal":"aal2","app_metadata":{"provider":"email","agni_permissions":["firms:sync"]}}',
                '["firms:sync"]')
        ) as cases(label, method, extra_claims, permissions)
    loop
        claims := base_claims || test_case.extra_claims::jsonb;
        event := jsonb_build_object('user_id', claims -> 'sub', 'claims', claims,
                                   'authentication_method', test_case.method);
        actual := public.agni_custom_access_token_hook(event);
        expected := jsonb_build_object('claims', claims || jsonb_build_object('agni_permissions', test_case.permissions::jsonb));
        if actual is distinct from expected then
            raise exception 'Failed hook case: % (received %)', test_case.label, actual;
        end if;
        raise notice 'ok - %', test_case.label;
    end loop;

    claims := base_claims || '{"app_metadata":{"agni_permissions":["verification:read","verification:write"]}}'::jsonb;
    event := jsonb_build_object('user_id', claims -> 'sub', 'claims', claims,
                               'authentication_method', 'password');
    actual := public.agni_custom_access_token_hook(event) #> '{claims,agni_permissions}';
    claims := jsonb_set(claims, '{app_metadata,agni_permissions}', '["verification:read"]'::jsonb);
    event := jsonb_build_object('user_id', claims -> 'sub', 'claims', claims,
                               'authentication_method', 'token_refresh');
    if actual is distinct from '["verification:read","verification:write"]'::jsonb
        or (public.agni_custom_access_token_hook(event) #> '{claims,agni_permissions}')
            is distinct from '["verification:read"]'::jsonb then
        raise exception 'New token claims did not reflect the revocation';
    end if;
    raise notice 'ok - the same synthetic user loses a revoked permission on token refresh';
end;
$claims$;

rollback;
