-- Extend only the notes field, keeping the installed validation and permissions.
do $migration$
declare
  definition text := pg_get_functiondef('public.lexicon_validate_entry(jsonb)'::regprocedure);
  previous text := 'length(e->>k) > 20000';
  updated text := 'length(e->>k) > (case when k = ''notes'' then 100000 else 20000 end)';
begin
  if strpos(definition, updated) > 0 then return; end if;
  if strpos(definition, previous) = 0 then
    raise exception 'Unexpected entry validation function. Check the notes limit before upgrading.';
  end if;
  execute replace(definition, previous, updated);
end $migration$;
