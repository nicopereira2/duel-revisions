-- Duel de révisions : tables, règles d'accès et temps réel.
-- Le code d'invitation n'est jamais stocké en clair : seule son empreinte SHA-256 est gardée.

create table if not exists public.duel_config (
  id int primary key default 1 check (id = 1),
  invite_hash text not null
);
alter table public.duel_config enable row level security;
-- Aucune règle : personne ne peut lire ni écrire cette table depuis le site.

create table if not exists public.duel_players (
  user_id uuid primary key references auth.users on delete cascade,
  pseudo text not null check (char_length(pseudo) between 1 and 20),
  color int not null default 0 check (color between 0 and 9),
  run_t timestamptz,
  run_s text check (run_s is null or char_length(run_s) <= 30),
  pronote_at timestamptz,
  joined_at timestamptz not null default now()
);
alter table public.duel_players enable row level security;

create table if not exists public.duel_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  kind text not null check (kind in ('rev', 'note')),
  subject text not null check (char_length(subject) between 1 and 30),
  minutes int check (minutes between 1 and 600),
  grade numeric check (grade >= 0),
  max numeric check (max > 0),
  coef numeric not null default 1 check (coef > 0 and coef <= 20),
  date date not null,
  ts timestamptz not null default now(),
  src text check (src is null or src = 'pronote'),
  title text check (title is null or char_length(title) <= 80),
  ext_id text,
  constraint duel_entries_shape check (
    (kind = 'rev' and minutes is not null and grade is null)
    or (kind = 'note' and grade is not null and max is not null and grade <= max and minutes is null)
  ),
  constraint duel_entries_ext unique (user_id, ext_id)
);
create index if not exists duel_entries_user_idx on public.duel_entries (user_id, date);
alter table public.duel_entries enable row level security;

-- Membre du duel = a rejoint avec le code d'invitation.
create or replace function public.duel_is_member()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.duel_players where user_id = (select auth.uid()));
$$;
revoke all on function public.duel_is_member() from public, anon;
grant execute on function public.duel_is_member() to authenticated;

-- Rejoindre le duel avec le code d'invitation.
create or replace function public.duel_join(p_code text, p_pseudo text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_color int;
begin
  if v_uid is null then raise exception 'non connecté'; end if;
  if not exists (
    select 1 from public.duel_config
    where invite_hash = encode(sha256(convert_to(upper(trim(p_code)), 'UTF8')), 'hex')
  ) then
    raise exception 'code invalide' using errcode = '28000';
  end if;
  select coalesce(min(c), 0) into v_color
  from generate_series(0, 9) c
  where c not in (select color from public.duel_players);
  insert into public.duel_players (user_id, pseudo, color)
  values (v_uid, left(trim(p_pseudo), 20), v_color)
  on conflict (user_id) do update set pseudo = excluded.pseudo;
end;
$$;
revoke all on function public.duel_join(text, text) from public, anon;
grant execute on function public.duel_join(text, text) to authenticated;

-- Joueurs : les membres se voient entre eux, chacun ne modifie que sa ligne.
create policy duel_players_select on public.duel_players
  for select to authenticated using ((select public.duel_is_member()));
create policy duel_players_update_own on public.duel_players
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy duel_players_delete_own on public.duel_players
  for delete to authenticated using (user_id = (select auth.uid()));

-- Sessions et notes : les membres voient tout, chacun n'ajoute et ne retire que les siennes.
-- Les notes marquées « pronote » ne viennent que de la fonction serveur.
create policy duel_entries_select on public.duel_entries
  for select to authenticated using ((select public.duel_is_member()));
create policy duel_entries_insert_own on public.duel_entries
  for insert to authenticated
  with check (user_id = (select auth.uid()) and src is null and ext_id is null and (select public.duel_is_member()));
create policy duel_entries_delete_own on public.duel_entries
  for delete to authenticated using (user_id = (select auth.uid()));

-- Le site ne peut modifier que le pseudo et le chrono de sa propre ligne.
revoke update on public.duel_players from anon, authenticated;
revoke update on public.duel_entries from anon, authenticated;
revoke all on public.duel_players, public.duel_entries, public.duel_config from anon;
grant usage on schema public to authenticated;
grant select, delete on public.duel_players to authenticated;
grant update (pseudo, run_t, run_s) on public.duel_players to authenticated;
grant select, insert, delete on public.duel_entries to authenticated;

-- Temps réel pour que le classement se mette à jour tout seul.
alter publication supabase_realtime add table public.duel_players, public.duel_entries;

-- Code d'invitation (à faire une fois, avec TON code, jamais committé en clair) :
-- insert into public.duel_config (id, invite_hash)
-- values (1, encode(sha256(convert_to(upper('TON-CODE'), 'UTF8')), 'hex'))
-- on conflict (id) do update set invite_hash = excluded.invite_hash;
