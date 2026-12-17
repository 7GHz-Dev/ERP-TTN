-- Share only the company driver schedule's write actions with Senior Fleet.
do $$
declare
  fn regprocedure;
  definition text;
  old_check text := $old$public.is_role('readiness', 'admin')$old$;
begin
  foreach fn in array array[
    'public.driver_day_set(uuid,date,text,text)'::regprocedure,
    'public.driver_roster_send(date)'::regprocedure,
    'public.driver_day_request(uuid,date,text,text)'::regprocedure,
    'public.driver_day_request_cancel(uuid)'::regprocedure
  ] loop
    definition := pg_get_functiondef(fn);
    if position(old_check in definition) = 0 then raise exception 'Unexpected role check in %', fn; end if;
    execute replace(definition, old_check, $new$public.is_role('planner', 'readiness', 'admin')$new$);
  end loop;
end $$;
