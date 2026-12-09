begin;

create function public.agni_custom_access_token_hook(event jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $hook$
declare
    claims jsonb := event -> 'claims';
    assigned_permissions jsonb := claims #> '{app_metadata,agni_permissions}';
    permissions jsonb := '[]'::jsonb;
begin
    if jsonb_typeof(claims) is distinct from 'object' then
        raise exception 'Expected an object in the access token hook claims' using errcode = '22023';
    end if;

    if jsonb_typeof(assigned_permissions) = 'array' then
        -- Each allowed permission can match once. Reject arrays with non-string elements.
        select coalesce(jsonb_agg(allowed.permission order by allowed.position), '[]'::jsonb)
        into permissions
        from (values
            (1, 'verification:read'),
            (2, 'verification:write'),
            (3, 'firms:sync'),
            (4, 'maintenance:read'),
            (5, 'maintenance:backfill')
        ) as allowed(position, permission)
        where assigned_permissions @> jsonb_build_array(allowed.permission)
          and not exists (
              select 1
              from jsonb_array_elements(assigned_permissions) as assigned(value)
              where jsonb_typeof(assigned.value) <> 'string'
          );
    end if;

    return jsonb_build_object('claims', jsonb_set(claims, '{agni_permissions}', permissions));
end;
$hook$;

revoke execute on function public.agni_custom_access_token_hook(jsonb)
    from public, anon, authenticated, service_role;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.agni_custom_access_token_hook(jsonb) to supabase_auth_admin;

commit;
