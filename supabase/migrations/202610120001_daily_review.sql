-- Daily formal reviews: at least 24 elapsed hours and a later account learning day.
-- Keep historical review payloads byte-for-byte semantically unchanged for exact retries.
create or replace function public.lexicon_next_review(at_time text, timezone text) returns text language sql stable as $$
  select to_char(greatest(at_time::timestamptz + interval '24 hours',public.lexicon_next_day(at_time,timezone)::timestamptz)
    at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;

create or replace function public.lexicon_normalize_daily_cards(d jsonb) returns jsonb language plpgsql as $$
declare c jsonb; cards jsonb := '[]'::jsonb; earliest text;
begin
  for c in select value from jsonb_array_elements(d->'cards') loop
    if c#>>'{state,last_review}' is not null and (c#>>'{state,reps}')::numeric > 0 then
      earliest := public.lexicon_next_review(c#>>'{state,last_review}',d#>>'{settings,timezone}');
      if (c#>>'{state,due}')::timestamptz < earliest::timestamptz then
        if (c->>'revision')::numeric >= 1000000000 then raise exception '卡片版本超出支持范围。'; end if;
        c := jsonb_set(c,'{state,due}',to_jsonb(earliest)) || jsonb_build_object('revision',(c->>'revision')::numeric + 1);
      end if;
    end if;
    cards := cards || jsonb_build_array(c);
  end loop;
  return jsonb_set(d,'{cards}',cards);
end $$;

create or replace function public.lexicon_validate_daily_entry(d jsonb, c jsonb, reviewed_at text) returns void language plpgsql as $$
declare last_review timestamptz;
begin
  -- Use both live cards and effective history, including sibling question types and restored data.
  select max(at_time) into last_review from (
    select (v#>>'{state,last_review}')::timestamptz as at_time from jsonb_array_elements(d->'cards') as v
      where v->>'entry_id' = c->>'entry_id' and (v#>>'{state,reps}')::numeric > 0
    union all
    select (v->>'reviewed_at')::timestamptz from jsonb_array_elements(d->'reviews') as v
      where v->>'entry_id' = c->>'entry_id' and not (v->>'undone')::boolean
  ) prior_reviews;
  if last_review is not null and reviewed_at::timestamptz < public.lexicon_next_review(last_review::text,d#>>'{settings,timezone}')::timestamptz then
    raise exception '复习调度间隔无效，请刷新页面后重试。';
  end if;
end $$;
revoke all on function public.lexicon_next_review(text,text),public.lexicon_normalize_daily_cards(jsonb),public.lexicon_validate_daily_entry(jsonb,jsonb,text) from public, anon, authenticated;

-- Patch guarded anchors so previous conflict, word-form, locking and auth behavior is retained.
do $migration$
declare
  definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.lexicon_action(text,jsonb)'::regprocedure) into definition;
  if position('-- Daily formal review policy.' in definition) = 0 then
    needle := $needle$    select value into c from jsonb_array_elements(d->'cards') where value->>'id' = incoming->>'card_id';$needle$;
    replacement := $replacement$    -- Daily formal review policy. Exact existing submissions have already returned above.
    if (incoming#>>'{next_state,due}')::timestamptz < public.lexicon_next_review(incoming->>'reviewed_at',d#>>'{settings,timezone}')::timestamptz then
      raise exception '复习调度间隔无效，请刷新页面后重试。';
    end if;
    select value into c from jsonb_array_elements(d->'cards') where value->>'id' = incoming->>'card_id';$replacement$;
    if (length(definition)-length(replace(definition,needle,'')))/length(needle) <> 1 then raise exception '无法定位评分校验逻辑；每日复习迁移未应用。'; end if;
    definition := replace(definition,needle,replacement);

    needle := '    before_card := c;';
    replacement := E'    perform public.lexicon_validate_daily_entry(d,c,incoming->>''reviewed_at'');\n    before_card := c;';
    if (length(definition)-length(replace(definition,needle,'')))/length(needle) <> 1 then raise exception '无法定位评分快照逻辑；每日复习迁移未应用。'; end if;
    definition := replace(definition,needle,replacement);

    needle := $needle$c->'revision' <> event#>'{after,revision}'$needle$;
    replacement := $replacement$(c->'revision' <> event#>'{after,revision}' and c is distinct from
      (public.lexicon_normalize_daily_cards(jsonb_build_object('cards',jsonb_build_array(event->'after'),'settings',d->'settings'))#>'{cards,0}'))$replacement$;
    if (length(definition)-length(replace(definition,needle,'')))/length(needle) <> 1 then raise exception '无法定位撤销版本检查；每日复习迁移未应用。'; end if;
    definition := replace(definition,needle,replacement);

    needle := $needle$    select coalesce(max((v->>'revision')::numeric),0) + 1 into revised from jsonb_array_elements((d->'entries') || (d->'cards') || (incoming->'entries') || (incoming->'cards')) as v;$needle$;
    replacement := $replacement$    -- Restores must exceed both historical versions and the single migration-only revision.
    select coalesce(max(version),0) + 2 into revised from (
      select (v->>'revision')::numeric as version from jsonb_array_elements((d->'entries') || (d->'cards') || (incoming->'entries') || (incoming->'cards')) as v
      union all
      select greatest((v#>>'{before,revision}')::numeric,(v#>>'{after,revision}')::numeric) from jsonb_array_elements(incoming->'reviews') as v
    ) versions;$replacement$;
    if (length(definition)-length(replace(definition,needle,'')))/length(needle) <> 1 then raise exception '无法定位备份版本逻辑；每日复习迁移未应用。'; end if;
    definition := replace(definition,needle,replacement);

    needle := '  update public.lexicon_workspaces set data = d, updated_at = now() where user_id = uid;';
    replacement := E'  d := public.lexicon_normalize_daily_cards(d);\n  update public.lexicon_workspaces set data = d, updated_at = now() where user_id = uid;';
    if (length(definition)-length(replace(definition,needle,'')))/length(needle) <> 1 then raise exception '无法定位保存逻辑；每日复习迁移未应用。'; end if;
    definition := replace(definition,needle,replacement);
    definition := replace(definition,'public.lexicon_next_day(','public.lexicon_next_review(');
    execute definition;
  end if;

  select pg_get_functiondef('public.lexicon_maintain_cards(jsonb)'::regprocedure) into definition;
  if position('public.lexicon_next_day(' in definition) > 0 then
    execute replace(definition,'public.lexicon_next_day(','public.lexicon_next_review(');
  end if;
end
$migration$;

-- One-time migration touches only cards whose live due timestamp is too short. Already overdue
-- cards remain overdue if their original last_review was more than a day ago. Do not rewrite logs.
update public.lexicon_workspaces
set data = public.lexicon_normalize_daily_cards(data), updated_at = now()
where exists (
  select 1 from jsonb_array_elements(data->'cards') as c
  where c#>>'{state,last_review}' is not null and (c#>>'{state,reps}')::numeric > 0
    and (c#>>'{state,due}')::timestamptz < public.lexicon_next_review(c#>>'{state,last_review}',data#>>'{settings,timezone}')::timestamptz
);
