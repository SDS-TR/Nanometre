-- Le client déplace lui-même un rendez-vous confirmé.
-- Délai : au moins 24 h avant l’heure actuelle ET avant la nouvelle heure,
-- la même fenêtre que l’annulation gratuite (24 h pile est encore permis).
-- À confirmer avec le salon s’il veut un autre délai.
-- Rien n’est encaissé : le paiement reste celui déjà noté (au salon).
-- L’ancien créneau redevient libre parce que starts_at / ends_at sont réécrits.
-- Les tables restent fermées. Seule cette fonction, qui vérifie auth.uid(),
-- peut déplacer. anon ne l’exécute pas.
-- list_slots gagne p_except : le rendez-vous du client ne bloque pas son propre
-- nouveau créneau. Un identifiant qui n’est pas le sien est ignoré.

drop function if exists public.list_slots(uuid, date, uuid);

create function public.list_slots(
  p_service_id uuid,
  p_date date,
  p_barber_id uuid default null,
  p_except uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_duration int;
  v_occupancy int;
  v_dow int;
  v_open int;
  v_close int;
  v_last int;
  v_start int;
  v_barber uuid;
  v_rows jsonb := '[]'::jsonb;
  v_available boolean;
  v_assigned uuid;
  v_slot_start timestamptz;
  v_window tstzrange;
  v_except uuid := null;
begin
  if p_except is not null then
    select b.id into v_except
    from public.bookings b
    where b.id = p_except and b.client_id = auth.uid();
  end if;
  select duration_minutes into v_duration from public.services where id = p_service_id and active;
  if v_duration is null then
    raise exception 'Prestation introuvable';
  end if;
  v_occupancy := public.occupancy_minutes(v_duration);
  v_dow := extract(dow from p_date)::int;
  select h.open_minute, h.close_minute into v_open, v_close from public.salon_hours h where h.weekday = extract(dow from p_date)::int and h.is_open;
  if v_open is null or v_close is null then
    return '[]'::jsonb;
  end if;
  -- create_booking exige un départ sur la grille de 15 min à partir de minuit.
  v_start := ((v_open + 14) / 15) * 15;
  v_last := v_close - v_occupancy;
  while v_start <= v_last loop
    v_available := false;
    v_assigned := null;
    v_slot_start := (p_date::timestamp + make_interval(mins => v_start)) at time zone 'America/Toronto';
    if v_slot_start > now() then
      for v_barber in
        select b.id
        from public.barbers b
        join public.barber_services bs on bs.barber_id = b.id and bs.service_id = p_service_id
        where b.active
          and (p_barber_id is null or b.id = p_barber_id)
          and exists (
            select 1 from public.schedules sc
            where sc.barber_id = b.id and sc.weekday = v_dow
              and sc.start_minute <= v_start and v_start + v_occupancy <= sc.end_minute
          )
        order by (
          select count(*) from public.bookings bk
          where bk.barber_id = b.id
            and bk.id is distinct from v_except
            and (bk.starts_at at time zone 'America/Toronto')::date = p_date
            and bk.status in ('en_attente_paiement', 'confirme', 'honore')
        ), b.sort_order
      loop
        v_window := tstzrange(v_slot_start, v_slot_start + make_interval(mins => v_occupancy), '[)');
        if not exists (
          select 1 from public.bookings bk
          where bk.barber_id = v_barber
            and bk.id is distinct from v_except
            and bk.status in ('en_attente_paiement', 'confirme', 'honore')
            and tstzrange(bk.starts_at, bk.starts_at + make_interval(mins => public.occupancy_minutes(bk.duration_minutes)), '[)') && v_window
        ) and not exists (
          select 1 from public.blocked_slots s
          where s.barber_id = v_barber
            and tstzrange(s.starts_at, s.ends_at, '[)') && v_window
        ) then
          v_available := true;
          v_assigned := v_barber;
          exit;
        end if;
      end loop;
    end if;
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'startMinute', v_start,
      'endMinute', v_start + v_duration,
      'available', v_available,
      'barberId', v_assigned
    ));
    v_start := v_start + 15;
  end loop;
  return v_rows;
end;
$$;

revoke all on function public.list_slots(uuid, date, uuid, uuid) from public;
grant execute on function public.list_slots(uuid, date, uuid, uuid) to anon, authenticated;

create function public.client_reschedule(p_booking uuid, p_date date, p_start integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  b public.bookings%rowtype;
  v_barber uuid;
  v_open int;
  v_close int;
  v_sched_from int;
  v_sched_to int;
  v_dow int;
  v_occupancy int;
  v_starts timestamptz;
begin
  if auth.uid() is null then
    raise exception 'Connecte-toi pour continuer.';
  end if;
  select barber_id into v_barber
  from public.bookings
  where id = p_booking and client_id = auth.uid();
  if not found then
    raise exception 'Rendez-vous introuvable.';
  end if;
  -- Même ordre que create_booking et admin_move : chaise, puis rendez-vous.
  perform 1 from public.barbers where id = v_barber for update;
  select * into b
  from public.bookings
  where id = p_booking and client_id = auth.uid()
  for update;
  if not found or b.barber_id is distinct from v_barber then
    raise exception 'Rendez-vous introuvable.';
  end if;
  if b.status <> 'confirme' then
    raise exception 'Ce rendez-vous ne peut pas être déplacé.';
  end if;
  if b.starts_at - now() < interval '24 hours' then
    raise exception 'Ce rendez-vous ne peut plus être modifié.';
  end if;
  if p_date is null or p_start is null or p_start < 0 or p_start % 15 <> 0 then
    raise exception 'Heure invalide.';
  end if;
  v_starts := (p_date::timestamp + make_interval(mins => p_start)) at time zone 'America/Toronto';
  if v_starts = b.starts_at then
    return;
  end if;
  if not exists (select 1 from public.barbers where id = b.barber_id and active) then
    raise exception 'Ce coiffeur est retiré.';
  end if;
  if not exists (select 1 from public.services where id = b.service_id and active) then
    raise exception 'Cette prestation est retirée.';
  end if;
  v_dow := extract(dow from p_date)::int;
  select case when h.is_open then h.open_minute end, case when h.is_open then h.close_minute end
    into v_open, v_close
  from public.salon_hours h where h.weekday = v_dow for share;
  v_occupancy := public.occupancy_minutes(b.duration_minutes);
  if v_open is null then
    raise exception 'Le salon est fermé ce jour-là.';
  end if;
  select s.start_minute, s.end_minute into v_sched_from, v_sched_to
  from public.schedules s where s.barber_id = b.barber_id and s.weekday = v_dow;
  if not found then
    raise exception 'Ce coiffeur ne travaille pas ce jour-là.';
  end if;
  v_open := greatest(v_open, v_sched_from);
  v_close := least(v_close, v_sched_to);
  if p_start < v_open or p_start + v_occupancy > v_close then
    raise exception 'Ce créneau est hors des heures d’ouverture.';
  end if;
  if not exists (
    select 1 from public.barber_services bs
    where bs.barber_id = b.barber_id and bs.service_id = b.service_id
  ) then
    raise exception 'Ce coiffeur ne fait pas cette prestation.';
  end if;
  if v_starts <= now() then
    raise exception 'Ce créneau est déjà passé.';
  end if;
  if v_starts - now() < interval '24 hours' then
    raise exception 'Choisis un créneau à 24 h ou plus.';
  end if;
  if exists (
    select 1 from public.bookings bk
    where bk.id <> b.id
      and bk.barber_id = b.barber_id
      and bk.status in ('en_attente_paiement', 'confirme', 'honore')
      and tstzrange(bk.starts_at, bk.starts_at + make_interval(mins => public.occupancy_minutes(bk.duration_minutes)), '[)')
        && tstzrange(v_starts, v_starts + make_interval(mins => v_occupancy), '[)')
  ) or exists (
    select 1 from public.blocked_slots s
    where s.barber_id = b.barber_id
      and tstzrange(s.starts_at, s.ends_at, '[)') && tstzrange(v_starts, v_starts + make_interval(mins => v_occupancy), '[)')
  ) then
    raise exception 'Ce créneau n’est pas libre.';
  end if;
  update public.bookings
  set starts_at = v_starts, ends_at = v_starts + make_interval(mins => b.duration_minutes)
  where id = b.id;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (
    auth.uid(),
    'deplacement',
    'booking',
    b.id::text,
    jsonb_build_object('date', p_date, 'start', p_start, 'par', 'client')
  );
end;
$$;

revoke all on function public.client_reschedule(uuid, date, integer) from public, anon;
grant execute on function public.client_reschedule(uuid, date, integer) to authenticated;
