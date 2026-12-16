-- Keep private papers and attempts out of the public site and the FSRS workspace JSON.
-- All RPCs lock the parent workspace first, including deletion and backup restore.
create table if not exists public.lexicon_entry_quizzes (
  user_id uuid not null references public.lexicon_workspaces(user_id) on delete cascade,
  entry_id text not null,
  paper jsonb not null,
  progress jsonb not null default '{}'::jsonb,
  revision integer not null default 1 check (revision between 1 and 1000000000),
  primary key (user_id, entry_id)
);
alter table public.lexicon_entry_quizzes enable row level security;
revoke all on public.lexicon_entry_quizzes from public, anon, authenticated;

create or replace function public.lexicon_quiz_texts(obj jsonb, fields text[])
returns boolean language sql immutable as $$
  select not exists (
    select 1 from unnest(fields) as k
    where jsonb_typeof(obj->k) is distinct from 'string' or length(obj->>k) not between 1 and 2000
  )
$$;

create or replace function public.lexicon_validate_quiz_paper(p jsonb)
returns integer language plpgsql immutable as $$
declare s jsonb; item jsonb; f jsonb; total integer := 0;
begin
  if not public.lexicon_keys(p,array['minutes','sections']) or octet_length(p::text) > 250000
     or not public.lexicon_int(p->'minutes') or (p->>'minutes')::integer not between 1 and 300
     or jsonb_typeof(p->'sections') is distinct from 'array'
     or jsonb_array_length(p->'sections') not between 1 and 26 then
    raise exception '试卷时长、大小或分组无效。';
  end if;
  for s in select value from jsonb_array_elements(p->'sections') loop
    if not public.lexicon_keys(s,array['name','zh','instruction','items'],array['figure'])
       or not public.lexicon_quiz_texts(s,array['name','zh','instruction'])
       or jsonb_typeof(s->'items') is distinct from 'array' or jsonb_array_length(s->'items') = 0 then
      raise exception '试卷分组无效。';
    end if;
    total := total + jsonb_array_length(s->'items');
    if total > 100 then raise exception '试卷最多 100 题。'; end if;
    if s ? 'figure' then
      f := s->'figure';
      if not public.lexicon_keys(f,array['title','image','alt','caption','count'])
         or not public.lexicon_quiz_texts(f,array['title','alt','caption'])
         or not public.lexicon_int(f->'count') or (f->>'count')::integer not between 1 and jsonb_array_length(s->'items')
         or jsonb_typeof(f->'image') is distinct from 'string' or length(f->>'image') > 100000
         or f->>'image' !~ '^data:image/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$' then
        raise exception '试卷图示无效。';
      end if;
    end if;
    for item in select value from jsonb_array_elements(s->'items') loop
      if not public.lexicon_keys(item,array['stem','opts','correct','why'])
         or not public.lexicon_quiz_texts(item,array['stem','why'])
         or not public.lexicon_int(item->'correct') or (item->>'correct')::integer > 3
         or jsonb_typeof(item->'opts') is distinct from 'array' or jsonb_array_length(item->'opts') <> 4
         or exists (select 1 from jsonb_array_elements(item->'opts') as opt
                    where jsonb_typeof(opt) <> 'string' or length(opt #>> '{}') not between 1 and 2000) then
        raise exception '试题、四个选项或解析无效。';
      end if;
    end loop;
  end loop;
  return total;
end $$;

create or replace function public.lexicon_quiz_ids(ids jsonb, total integer)
returns boolean language plpgsql immutable as $$
begin
  if jsonb_typeof(ids) is distinct from 'array' or jsonb_array_length(ids) > total then return false; end if;
  return not exists (select 1 from jsonb_array_elements(ids) as n
                     where not public.lexicon_int(n) or (n #>> '{}')::integer not between 1 and total)
    and jsonb_array_length(ids) = (select count(distinct n) from jsonb_array_elements(ids) as n);
end $$;

create or replace function public.lexicon_validate_quiz_progress(p jsonb, total integer)
returns void language plpgsql immutable as $$
declare k text; r jsonb;
begin
  if not public.lexicon_keys(p,array[]::text[],array['run','result','mistakes','pending'])
     or (p ? 'pending' and not public.lexicon_quiz_ids(p->'pending',total))
     or (p ? 'mistakes' and (jsonb_typeof(p->'mistakes') is distinct from 'array'
         or jsonb_array_length(p->'mistakes') <> total or not (p->'mistakes' <@ '[0,1,2,3,null]'::jsonb))) then
    raise exception '试卷进度或错题记录无效。';
  end if;
  foreach k in array array['run','result'] loop
    if not (p ? k) then continue; end if;
    r := p->k;
    if not public.lexicon_keys(r,array['ids','answers','flags','at'])
       or not public.lexicon_quiz_ids(r->'ids',total) or not public.lexicon_quiz_ids(r->'flags',total)
       or not (r->'flags' <@ (r->'ids')) or not public.lexicon_int(r->'at') or not (r->'ids' @> (r->'at'))
       or jsonb_typeof(r->'answers') is distinct from 'array'
       or jsonb_array_length(r->'answers') <> jsonb_array_length(r->'ids')
       or not (r->'answers' <@ '[0,1,2,3,null]'::jsonb)
       or (k = 'result' and (jsonb_array_length(r->'ids') <> total or r->'answers' @> 'null'::jsonb)) then
      raise exception '试卷题号或作答记录无效。';
    end if;
  end loop;
end $$;

create or replace function public.lexicon_lock_quiz_entry(p_entry_id text)
returns uuid language plpgsql as $$
declare uid uuid := auth.uid(); entries jsonb;
begin
  if uid is null then raise exception '请先登录。' using errcode = '42501'; end if;
  select data->'entries' into entries from public.lexicon_workspaces where user_id = uid for update;
  if not exists (select 1 from jsonb_array_elements(entries) as e where e->>'id' = p_entry_id) then
    raise exception '词条已删除或不存在。' using errcode = 'PT409';
  end if;
  return uid;
end $$;

-- Keep the legacy load_snapshot shape unchanged for older clients.
create or replace function public.load_snapshot_with_quizzes(p_timezone text default 'UTC')
returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare snapshot jsonb; quizzes jsonb;
begin
  snapshot := public.load_snapshot(p_timezone);
  select coalesce(jsonb_agg(to_jsonb(q) - 'user_id' order by q.entry_id),'[]'::jsonb) into quizzes
    from public.lexicon_entry_quizzes as q where user_id = auth.uid();
  return snapshot || jsonb_build_object('quizzes',quizzes);
end $$;

create or replace function public.add_entry_quiz(p_entry_id text, p_paper jsonb)
returns void language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare uid uuid := public.lexicon_lock_quiz_entry(p_entry_id);
begin
  perform public.lexicon_validate_quiz_paper(p_paper);
  insert into public.lexicon_entry_quizzes(user_id, entry_id, paper) values(uid, p_entry_id, p_paper)
    on conflict (user_id, entry_id) do nothing;
  if not found then raise exception '该词条已有试卷。' using errcode = 'PT409'; end if;
end $$;

create or replace function public.save_quiz_progress(p_entry_id text, p_expected_revision numeric, p_progress jsonb)
returns integer language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare uid uuid := public.lexicon_lock_quiz_entry(p_entry_id); q public.lexicon_entry_quizzes; total integer;
begin
  select * into q from public.lexicon_entry_quizzes where user_id = uid and entry_id = p_entry_id;
  if not found then raise exception '试卷已删除或不存在。' using errcode = 'PT409'; end if;
  if p_expected_revision > 0 and q.revision = p_expected_revision + 1 and q.progress = p_progress then
    return q.revision;
  end if;
  if q.revision is distinct from p_expected_revision then
    raise exception '答题进度已在其他页面更新，请刷新后继续。' using errcode = 'PT409';
  end if;
  select sum(jsonb_array_length(s->'items')) into total from jsonb_array_elements(q.paper->'sections') as s;
  perform public.lexicon_validate_quiz_progress(p_progress, total);
  update public.lexicon_entry_quizzes set progress = p_progress, revision = revision + 1
    where user_id = uid and entry_id = p_entry_id;
  return q.revision + 1;
end $$;

create or replace function public.delete_entry(p_entry_id text, p_expected_revision numeric)
returns void language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform public.lexicon_action('delete_entry',jsonb_build_object('id',p_entry_id,'revision',p_expected_revision));
  delete from public.lexicon_entry_quizzes where user_id = auth.uid() and entry_id = p_entry_id;
end $$;

create or replace function public.restore_backup(p_backup jsonb)
returns void language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare uid uuid := auth.uid(); quizzes jsonb := p_backup#>'{data,quizzes}'; q jsonb; total integer; next_rev integer;
begin
  -- The dispatcher validates the original graph and holds its lock. Any failure
  -- while processing quizzes below rolls back both parts of the restore.
  perform public.lexicon_action('restore_backup',jsonb_build_object('backup',p_backup #- '{data,quizzes}'));
  select coalesce(max(revision),0) + 2 into next_rev from public.lexicon_entry_quizzes where user_id = uid;
  if quizzes is null then
    -- An old client cannot include quizzes. Preserve those whose entries still exist.
    delete from public.lexicon_entry_quizzes as old where old.user_id = uid
      and not exists (select 1 from jsonb_array_elements(p_backup#>'{data,entries}') as e where e->>'id' = old.entry_id);
    update public.lexicon_entry_quizzes set revision = next_rev where user_id = uid;
    return;
  end if;
  if jsonb_typeof(quizzes) <> 'array' or jsonb_array_length(quizzes) > jsonb_array_length(p_backup#>'{data,entries}')
     or exists (select 1 from jsonb_array_elements(quizzes) as v group by v->>'entry_id' having count(*) > 1) then
    raise exception '备份的试卷列表无效或重复。';
  end if;
  for q in select value from jsonb_array_elements(quizzes) loop
    if not public.lexicon_keys(q,array['entry_id','revision','paper','progress'])
       or not public.lexicon_uuid(q->'entry_id') or not public.lexicon_int(q->'revision') or (q->>'revision')::integer < 1
       or not exists (select 1 from jsonb_array_elements(p_backup#>'{data,entries}') as e where e->'id' = q->'entry_id') then
      raise exception '备份中的试卷版本或关联词条无效。';
    end if;
    total := public.lexicon_validate_quiz_paper(q->'paper');
    perform public.lexicon_validate_quiz_progress(q->'progress', total);
    -- Skip the next revision as well, to invalidate retries after a restore.
    next_rev := greatest(next_rev, (q->>'revision')::integer + 2);
  end loop;
  delete from public.lexicon_entry_quizzes where user_id = uid;
  insert into public.lexicon_entry_quizzes(user_id,entry_id,paper,progress,revision)
    select uid, v->>'entry_id', v->'paper', v->'progress', next_rev from jsonb_array_elements(quizzes) as v;
end $$;

revoke all on function public.lexicon_quiz_texts(jsonb,text[]), public.lexicon_validate_quiz_paper(jsonb),
  public.lexicon_quiz_ids(jsonb,integer), public.lexicon_validate_quiz_progress(jsonb,integer),
  public.lexicon_lock_quiz_entry(text) from public, anon, authenticated;
revoke all on function public.load_snapshot_with_quizzes(text), public.add_entry_quiz(text,jsonb),
  public.save_quiz_progress(text,numeric,jsonb), public.delete_entry(text,numeric), public.restore_backup(jsonb)
  from public, anon;
grant execute on function public.load_snapshot_with_quizzes(text), public.add_entry_quiz(text,jsonb),
  public.save_quiz_progress(text,numeric,jsonb), public.delete_entry(text,numeric), public.restore_backup(jsonb)
  to authenticated;
