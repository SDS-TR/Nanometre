-- Le salon ajoute un client sans compte (nom, téléphone ou courriel).
-- Loi 25 : aucun autre renseignement. L'écriture passe par une fonction
-- réservée au personnel. La table reste fermée aux rôles anon et authenticated.
-- bookings.salon_client_id permet à un rendez-vous saisi à la main de viser cette fiche.
-- La clé de dossier est alors salon:<id>, la même que client_file_key.

create table public.salon_clients (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  phone text,
  email text,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint salon_clients_name_length check (char_length(btrim(full_name)) between 2 and 80),
  constraint salon_clients_contact check (phone is not null or email is not null),
  constraint salon_clients_email_lower check (email is null or email = lower(email)),
  constraint salon_clients_phone_shape check (phone is null or phone ~ '^[0-9]{3} [0-9]{3}-[0-9]{4}$')
);

comment on table public.salon_clients is
  'Clients ajoutés par le salon, sans compte. Nom et un téléphone ou un courriel. Loi 25 : rien d''autre.';

create unique index salon_clients_email_key on public.salon_clients (email) where email is not null;

create index salon_clients_created_by_idx on public.salon_clients (created_by);

alter table public.bookings
  add column salon_client_id uuid references public.salon_clients (id) on delete set null;

comment on column public.bookings.salon_client_id is
  'Fiche salon_clients, sans compte. Null si le rendez-vous vise un profil ou un nom saisi sans fiche.';

create index bookings_salon_client_idx on public.bookings (salon_client_id) where salon_client_id is not null;

alter table public.salon_clients enable row level security;

alter table public.salon_clients force row level security;

revoke all on table public.salon_clients from public, anon, authenticated;

-- La politique ne peut pas lire bookings : authenticated n'a pas ce droit.
-- La fonction le fait après avoir reconnu le rôle, et court-circuite la RLS
-- (définisseur) pour ne pas se rappeler elle-même.
create or replace function public.salon_client_readable(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case public.current_role()
    when 'proprietaire'::public.user_role then true
    when 'coiffeur'::public.user_role then exists (
      select 1
      from public.salon_clients c
      where c.id = p_id
        and (
          c.created_by = (select auth.uid())
          or exists (
            select 1
            from public.bookings b
            where b.salon_client_id = c.id
              and b.barber_id = public.current_barber_id()
          )
        )
    )
    else false
  end
$$;

create policy salon_clients_staff_select on public.salon_clients
  for select
  to authenticated
  using ((select public.salon_client_readable(id)));

create or replace function public.client_file_key(p_salon uuid, p_client uuid, p_booking uuid)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_salon is not null then 'salon:' || p_salon::text
    when p_client is not null then 'user:' || p_client::text
    else 'guest:' || p_booking::text
  end
$$;

create or replace function public.admin_add_salon_client(p_name text, p_phone text, p_email text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text := regexp_replace(btrim(coalesce(p_name, '')), '[[:space:]]+', ' ', 'g');
  v_phone_raw text := btrim(coalesce(p_phone, ''));
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_phone text := nullif(v_phone_raw, '');
  v_digits text;
  v_id uuid;
begin
  perform public.assert_staff('clients');
  if char_length(v_name) < 2 or char_length(v_name) > 80 then
    raise exception 'Indique le nom du client (2 à 80 caractères).';
  end if;
  if v_phone is null and v_email is null then
    raise exception 'Indique un téléphone ou un courriel.';
  end if;
  if v_email is not null and (
    char_length(v_email) > 254
    or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
  ) then
    raise exception 'Courriel invalide.';
  end if;
  if v_phone is not null then
    if char_length(v_phone_raw) > 40 then
      raise exception 'Téléphone invalide';
    end if;
    v_digits := regexp_replace(v_phone_raw, '[^0-9]', '', 'g');
    if v_digits ~ '^1[0-9]{10}$' then
      v_digits := substring(v_digits from 2);
    end if;
    if char_length(v_digits) <> 10 then
      raise exception 'Téléphone invalide';
    end if;
    v_phone := substring(v_digits from 1 for 3) || ' ' || substring(v_digits from 4 for 3) || '-' || substring(v_digits from 7 for 4);
  end if;
  if v_email is not null and (
    exists (select 1 from public.salon_clients where email = v_email)
    or exists (select 1 from auth.users where lower(email) = v_email)
  ) then
    raise exception 'Un client a déjà ce courriel.';
  end if;
  insert into public.salon_clients (full_name, phone, email, created_by)
  values (v_name, v_phone, v_email, auth.uid())
  returning id into v_id;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'ajout_client', 'salon_client', v_id::text, jsonb_build_object('name', v_name));
  return jsonb_build_object('id', v_id, 'name', v_name, 'phone', v_phone, 'email', v_email);
exception
  when unique_violation then
    raise exception 'Un client a déjà ce courriel.';
end;
$$;

create or replace function public.admin_salon_clients()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role public.user_role := public.current_role();
  v_barber uuid;
begin
  perform public.assert_staff('clients');
  v_barber := case when v_role = 'coiffeur'::public.user_role then public.assert_barber_scope(null) else null end;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id,
      'name', c.full_name,
      'phone', c.phone,
      'email', c.email
    ) order by c.full_name, c.created_at), '[]'::jsonb)
    from public.salon_clients c
    where v_barber is null
      or c.created_by = (select auth.uid())
      or exists (
        select 1 from public.bookings b
        where b.salon_client_id = c.id and b.barber_id = v_barber
      )
  );
end;
$$;

create or replace function public.admin_clients()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_barber uuid;
  v_money boolean;
begin
  perform public.assert_staff('clients');
  v_money := public.current_role() = 'proprietaire'::public.user_role;
  v_barber := case when public.current_role() = 'coiffeur'::public.user_role then public.assert_barber_scope(null) else null end;
  return (
    with keyed as (
      select
        b.*,
        public.client_file_key(b.salon_client_id, b.client_id, b.id) as file_id
      from public.bookings b
      where v_barber is null or b.barber_id = v_barber
    ),
    files as (
      select
        k.file_id,
        max(k.client_name) as client_name,
        count(*) filter (where k.status = 'honore')::bigint as visits,
        max(l.points) as points,
        max(l.stamps) as stamps,
        sum(k.price_cents) filter (where k.status = 'honore')::bigint as spent
      from keyed k
      left join public.loyalty_accounts l on l.client_id = k.client_id
      group by k.file_id
    ),
    added as (
      select
        'salon:' || c.id::text as file_id,
        c.full_name as client_name,
        0::bigint as visits,
        null::int as points,
        null::int as stamps,
        null::bigint as spent
      from public.salon_clients c
      where not exists (select 1 from files f where f.file_id = 'salon:' || c.id::text)
        and (
          v_barber is null
          or c.created_by = (select auth.uid())
          or exists (
            select 1 from public.bookings b
            where b.salon_client_id = c.id and b.barber_id = v_barber
          )
        )
    ),
    all_files as (
      select * from files
      union all
      select * from added
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', f.file_id,
      'name', f.client_name,
      'visits', f.visits,
      'note', coalesce((select note from public.client_notes n where n.client_key = f.file_id), ''),
      'points', case when v_money then f.points else null end,
      'stamps', case when v_money then f.stamps else null end,
      'spentHtCents', case when v_money then f.spent else null end,
      'phone', sc.phone,
      'email', sc.email,
      'history', '[]'::jsonb
    ) order by f.client_name), '[]'::jsonb)
    from all_files f
    left join public.salon_clients sc on f.file_id = 'salon:' || sc.id::text
  );
end;
$$;

create or replace function public.admin_save_note(p_client text, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.assert_staff('clients');
  if public.current_role() = 'coiffeur'::public.user_role
     and not exists (
       select 1 from public.bookings
       where barber_id = public.current_barber_id()
         and public.client_file_key(salon_client_id, client_id, id) = p_client
     )
     and not exists (
       select 1 from public.salon_clients
       where 'salon:' || id::text = p_client
         and created_by = (select auth.uid())
     )
  then
    raise exception 'Accès refusé' using errcode = '42501';
  end if;
  insert into public.client_notes (client_key, note, updated_by, updated_at)
  values (p_client, trim(p_note), auth.uid(), now())
  on conflict (client_key) do update
    set note = excluded.note, updated_by = excluded.updated_by, updated_at = now();
end;
$$;

revoke all on function public.client_file_key(uuid, uuid, uuid) from public, anon, authenticated;

revoke all on function public.salon_client_readable(uuid) from public, anon, authenticated;

grant execute on function public.salon_client_readable(uuid) to authenticated;

revoke all on function public.admin_add_salon_client(text, text, text) from public, anon, authenticated;

revoke all on function public.admin_salon_clients() from public, anon, authenticated;

grant execute on function public.admin_add_salon_client(text, text, text) to authenticated;

grant execute on function public.admin_salon_clients() to authenticated;
