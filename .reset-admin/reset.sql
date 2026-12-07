\set ON_ERROR_STOP on
begin;
do $$
declare n int;
begin
  select count(*) into n from public.users where username = 'admin';
  if n <> 1 then
    raise exception 'refusing: expected exactly one row with username=admin, found %', n;
  end if;
end
$$;
update public.users set password_hash = :'hash' where username = 'admin' returning id, username, role;
select count(*) as rows_with_new_hash from public.users where username = 'admin' and password_hash = :'hash';
commit;
