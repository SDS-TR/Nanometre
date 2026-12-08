-- pg_safeupdate refuse un DELETE sans WHERE, y compris dans une fonction
-- et sur une table temporaire. Supabase le charge (supautils sur l’hébergement).
--
-- admin_set_salon_hours vidait pg_temp.next_hours sans WHERE : enregistrer les
-- horaires échouait, et l’écran affichait « Réglage refusé. ».
-- admin_dashboard vidait pg_temp.dash_rows sans WHERE : ouvrir le tableau
-- échouait (« DELETE requires a WHERE clause »).
--
-- WHERE true efface toute la table de travail. Un second appel dans la même
-- transaction repart donc de zéro, comme avant. Le reste du corps est inchangé.

create or replace function public.admin_set_salon_hours(p_week jsonb, p_force boolean default false)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_day jsonb;
  v_weekday int;
  v_open boolean;
  v_from int;
  v_to int;
  v_seen int[] := '{}';
  v_conflicts text;
  v_ids uuid[];
  v_count int;
  v_id uuid;
begin
  perform public.assert_owner('settings');
  if p_week is null or jsonb_typeof(p_week) <> 'array' or jsonb_array_length(p_week) <> 7 then
    raise exception 'Réglage invalide.';
  end if;
  -- Même ligne que admin_update_salon : un seul réglage d’heures à la fois.
  perform 1 from public.salon_settings where id = 1 for update;
  -- M-1 : les 7 jours, triés, verrouillés AVANT la vérification des conflits.
  -- create_booking et admin_move relisent leur jour en FOR SHARE : soit ils ont
  -- fini (leur rendez-vous est vu ci-dessous), soit ils attendent et lisent les nouvelles heures.
  perform 1 from public.salon_hours order by weekday for update;
  create temporary table if not exists pg_temp.next_hours (weekday int primary key, is_open boolean, open_minute int, close_minute int) on commit drop;
  delete from pg_temp.next_hours where true;
  for v_day in select value from jsonb_array_elements(p_week) loop
    begin
      v_weekday := (v_day->>'weekday')::int;
      v_open := (v_day->>'open')::boolean;
      v_from := (v_day->>'openMinute')::int;
      v_to := (v_day->>'closeMinute')::int;
    exception when others then
      raise exception 'Réglage invalide.';
    end;
    if v_weekday is null or v_weekday < 0 or v_weekday > 6 or v_weekday = any(v_seen) or v_open is null
      or v_from is null or v_to is null or v_from < 0 or v_to > 1440 or v_from % 15 <> 0 or v_to % 15 <> 0 then
      raise exception 'Réglage invalide.';
    end if;
    if v_open and v_to <= v_from then
      raise exception 'L’heure de fermeture doit suivre l’heure d’ouverture.';
    end if;
    v_seen := v_seen || v_weekday;
    insert into pg_temp.next_hours values (v_weekday, v_open, v_from, v_to);
  end loop;
  if not exists (select 1 from pg_temp.next_hours where is_open) then
    raise exception 'Le salon doit ouvrir au moins un jour.';
  end if;
  -- Rendez-vous à venir qui sortiraient des nouvelles heures : identifiants seulement.
  -- F-1 : total réel ; le message ne liste que les 8 premiers.
  select coalesce(array_agg(x.id order by x.starts_at), '{}') into v_ids from (
    select b.id, b.starts_at
    from public.bookings b
    join pg_temp.next_hours h on h.weekday = extract(dow from b.starts_at at time zone 'America/Toronto')::int
    where b.status in ('en_attente_paiement', 'confirme')
      and b.starts_at > now()
      and (
        not h.is_open
        or (extract(hour from b.starts_at at time zone 'America/Toronto') * 60 + extract(minute from b.starts_at at time zone 'America/Toronto'))::int < h.open_minute
        or (extract(hour from b.starts_at at time zone 'America/Toronto') * 60 + extract(minute from b.starts_at at time zone 'America/Toronto'))::int + b.duration_minutes > h.close_minute
      )
  ) x;
  v_count := coalesce(array_length(v_ids, 1), 0);
  select string_agg(i::text, ', ' order by o) into v_conflicts
  from unnest(v_ids[1:8]) with ordinality as u(i, o);
  if v_count > 0 and not coalesce(p_force, false) then
    raise exception 'Ces rendez-vous à venir sortent des nouvelles heures (%). Identifiants : %.', v_count, v_conflicts;
  end if;
  insert into public.salon_hours (weekday, is_open, open_minute, close_minute)
  select weekday, is_open, open_minute, close_minute from pg_temp.next_hours
  on conflict (weekday) do update set
    is_open = excluded.is_open,
    open_minute = excluded.open_minute,
    close_minute = excluded.close_minute;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'salon_horaires', 'salon', '1', jsonb_build_object(
    'semaine', (select jsonb_agg(jsonb_build_object('jour', weekday, 'ouvert', is_open, 'ouverture', open_minute, 'fermeture', close_minute) order by weekday) from pg_temp.next_hours),
    'force', coalesce(p_force, false) and v_count > 0,
    'conflits', v_count,
    'ids', to_jsonb(v_ids)
  ));
  -- F-2 : enregistrement forcé, les rendez-vous hors horaires sont maintenus et le client est avisé.
  foreach v_id in array v_ids loop
    perform public.enqueue_booking_notifications(v_id, 'changement', 'Horaires du salon',
      'Le salon a changé ses heures. Ton rendez-vous est maintenu ; on te contactera au besoin.');
  end loop;
end;
$$;

create or replace function public.admin_dashboard(p_anchor date, p_period text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_from date;
  v_to date;
  v_capacity int;
  v_chairs int;
  v_busy int;
begin
  perform public.assert_staff('dashboard');
  if p_anchor is null then
    raise exception 'Date invalide.';
  end if;
  if p_period = 'mois' then
    v_from := date_trunc('month', p_anchor)::date;
    v_to := (v_from + interval '1 month' - interval '1 day')::date;
  elsif p_period = 'semaine' then
    v_from := p_anchor - ((extract(dow from p_anchor)::int + 5) % 7);
    v_to := v_from + 4;
  elsif p_period = '30j' then
    v_from := p_anchor - 29;
    v_to := p_anchor;
  else
    v_from := p_anchor;
    v_to := p_anchor;
  end if;
  -- Minutes ouvertes d’une chaise sur la période, selon les horaires du salon.
  select coalesce(sum(h.close_minute - h.open_minute), 0) into v_capacity
  from generate_series(v_from, v_to, interval '1 day') d
  join public.salon_hours h on h.weekday = extract(dow from d)::int and h.is_open;
  v_capacity := greatest(v_capacity, 1);
  create temporary table if not exists pg_temp.dash_rows (barber_id uuid, service_id uuid, status text, duration int, price int, total int) on commit drop;
  delete from pg_temp.dash_rows where true;
  insert into pg_temp.dash_rows
  select b.barber_id, b.service_id, b.status::text, b.duration_minutes, b.price_cents, b.total_cents
  from public.bookings b
  where (b.starts_at at time zone 'America/Toronto')::date between v_from and v_to;
  select count(*) into v_chairs from public.barbers br
  where br.active or exists (select 1 from pg_temp.dash_rows r where r.barber_id = br.id);
  select coalesce(sum(duration), 0) into v_busy from pg_temp.dash_rows where status in ('honore', 'confirme');
  return jsonb_build_object(
    'from', v_from,
    'to', v_to,
    'cuts', (select count(*) from pg_temp.dash_rows where status in ('honore', 'confirme')),
    'booked', (select count(*) from pg_temp.dash_rows),
    'cancelled', (select count(*) from pg_temp.dash_rows where status in ('annule', 'annule_tardif')),
    'occupancy', v_busy::numeric / (greatest(v_chairs, 1) * v_capacity),
    'revenueHtCents', (select coalesce(sum(price), 0) from pg_temp.dash_rows where status in ('honore', 'confirme')),
    'revenueTtcCents', (select coalesce(sum(total), 0) from pg_temp.dash_rows where status in ('honore', 'confirme')),
    'perBarber', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'name', br.full_name,
        'cuts', (select count(*) from pg_temp.dash_rows r where r.barber_id = br.id and r.status in ('honore', 'confirme')),
        'cancelled', (select count(*) from pg_temp.dash_rows r where r.barber_id = br.id and r.status in ('annule', 'annule_tardif')),
        'occupancy', (select coalesce(sum(r.duration), 0) from pg_temp.dash_rows r where r.barber_id = br.id and r.status in ('honore', 'confirme'))::numeric / v_capacity,
        'revenueHtCents', (select coalesce(sum(r.price), 0) from pg_temp.dash_rows r where r.barber_id = br.id and r.status in ('honore', 'confirme'))
      ) order by br.sort_order), '[]'::jsonb)
      from public.barbers br
      where br.active or exists (select 1 from pg_temp.dash_rows r where r.barber_id = br.id)
    ),
    'topServices', (
      select coalesce(jsonb_agg(jsonb_build_object('name', x.name, 'count', x.n, 'revenueHtCents', x.revenue) order by x.n desc, x.name), '[]'::jsonb)
      from (
        select s.name, count(*) as n, sum(r.price) as revenue
        from pg_temp.dash_rows r
        join public.services s on s.id = r.service_id
        where r.status in ('honore', 'confirme')
        group by s.name
      ) x
    )
  );
end;
$$;

revoke execute on function public.admin_set_salon_hours(jsonb, boolean) from public, anon;
revoke execute on function public.admin_dashboard(date, text) from public, anon;

grant execute on function public.admin_set_salon_hours(jsonb, boolean) to authenticated;
grant execute on function public.admin_dashboard(date, text) to authenticated;
