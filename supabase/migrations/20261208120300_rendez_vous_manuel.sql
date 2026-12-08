-- Le propriétaire ajoute un rendez-vous (compte, fiche salon_clients, ou nom seul).
-- Toujours confirmé et payable au salon : pas de promo, pas de coupe offerte.
-- Même verrou de chaise que create_booking, mêmes heures, mêmes chevauchements.
-- Un créneau pris, bloqué ou fermé est refusé avant toute écriture.
-- Le coiffeur ne peut pas : assert_owner, comme pour déplacer ou annuler un client.
-- La vérification renforcée (aal2) est exigée, comme les autres écritures du propriétaire.

create or replace function public.assert_staff(p_action text)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role public.user_role := public.current_role();
begin
  if v_role is null or v_role = 'client' then
    raise exception 'Accès refusé' using errcode = '42501';
  end if;
  if v_role = 'coiffeur' and p_action not in ('day', 'agenda', 'block', 'clients', 'reviewsRead', 'honor') then
    raise exception 'Accès refusé' using errcode = '42501';
  end if;
  if v_role = 'proprietaire'
     and p_action in (
       'refund', 'team', 'payments', 'settings', 'promos', 'services', 'cancelClient', 'honor',
       'dashboard', 'clients', 'move', 'barbers', 'block', 'reviewsModerate', 'bookManual'
     )
     and coalesce(auth.jwt() ->> 'aal', 'aal1') <> 'aal2' then
    raise exception 'Vérification renforcée requise' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.admin_create_booking(
  p_client uuid,
  p_salon_client uuid,
  p_name text,
  p_service uuid,
  p_barber uuid,
  p_date date,
  p_start int
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := gen_random_uuid();
  v_client uuid;
  v_salon uuid;
  v_name text;
  v_role public.user_role;
  v_active boolean;
  v_duration int;
  v_price int;
  v_service_active boolean;
  v_barber_active boolean;
  v_open int;
  v_close int;
  v_sched_from int;
  v_sched_to int;
  v_dow int;
  v_occupancy int;
  v_starts timestamptz;
  v_gst int;
  v_qst int;
  v_total int;
begin
  perform public.assert_owner('bookManual');
  if p_barber is null then
    raise exception 'Choisis un coiffeur.';
  end if;
  if p_service is null then
    raise exception 'Prestation introuvable.';
  end if;
  if p_date is null then
    raise exception 'Date invalide.';
  end if;
  if p_start is null or p_start < 0 or p_start % 15 <> 0 then
    raise exception 'Heure invalide.';
  end if;
  if p_client is not null and p_salon_client is not null then
    raise exception 'Choisis un client.';
  end if;
  if p_salon_client is not null then
    select full_name into v_name from public.salon_clients where id = p_salon_client;
    if not found then
      raise exception 'Profil introuvable.';
    end if;
    v_client := null;
    v_salon := p_salon_client;
  elsif p_client is not null then
    select full_name, role, active into v_name, v_role, v_active
    from public.profiles where id = p_client;
    if not found then
      raise exception 'Profil introuvable.';
    end if;
    if not v_active then
      raise exception 'Profil inactif';
    end if;
    if v_role is distinct from 'client'::public.user_role then
      raise exception 'Choisis un client.';
    end if;
    v_client := p_client;
    v_salon := null;
  else
    v_name := regexp_replace(btrim(coalesce(p_name, '')), '[[:space:]]+', ' ', 'g');
    if char_length(v_name) < 2 or char_length(v_name) > 80 then
      raise exception 'Indique le nom du client (2 à 80 caractères).';
    end if;
    v_client := null;
    v_salon := null;
  end if;
  -- Même ordre que create_booking : chaise, puis prestation, puis le jour du salon.
  select active into v_barber_active from public.barbers where id = p_barber for update;
  if not found then
    raise exception 'Coiffeur introuvable.';
  end if;
  if not v_barber_active then
    raise exception 'Ce coiffeur est inactif.';
  end if;
  select duration_minutes, price_cents, active into v_duration, v_price, v_service_active
  from public.services where id = p_service for share;
  if not found then
    raise exception 'Prestation introuvable.';
  end if;
  if not v_service_active then
    raise exception 'Cette prestation est retirée.';
  end if;
  if not exists (
    select 1 from public.barber_services
    where barber_id = p_barber and service_id = p_service
  ) then
    raise exception 'Ce coiffeur ne fait pas cette prestation.';
  end if;
  v_dow := extract(dow from p_date)::int;
  select case when h.is_open then h.open_minute end, case when h.is_open then h.close_minute end
    into v_open, v_close
  from public.salon_hours h where h.weekday = v_dow for share;
  if v_open is null then
    raise exception 'Le salon est fermé ce jour-là.';
  end if;
  v_occupancy := public.occupancy_minutes(v_duration);
  select s.start_minute, s.end_minute into v_sched_from, v_sched_to
  from public.schedules s where s.barber_id = p_barber and s.weekday = v_dow;
  if not found then
    raise exception 'Ce coiffeur ne travaille pas ce jour-là.';
  end if;
  v_open := greatest(v_open, v_sched_from);
  v_close := least(v_close, v_sched_to);
  if p_start < v_open or p_start + v_occupancy > v_close then
    raise exception 'Ce créneau est hors des heures d’ouverture.';
  end if;
  v_starts := (p_date::timestamp + make_interval(mins => p_start)) at time zone 'America/Toronto';
  if v_starts <= now() then
    raise exception 'Ce créneau est déjà passé.';
  end if;
  if exists (
    select 1 from public.bookings bk
    where bk.barber_id = p_barber
      and bk.status in ('en_attente_paiement', 'confirme', 'honore')
      and tstzrange(bk.starts_at, bk.starts_at + make_interval(mins => public.occupancy_minutes(bk.duration_minutes)), '[)')
        && tstzrange(v_starts, v_starts + make_interval(mins => v_occupancy), '[)')
  ) then
    raise exception 'Ce créneau a déjà un rendez-vous.';
  end if;
  if exists (
    select 1 from public.blocked_slots s
    where s.barber_id = p_barber
      and tstzrange(s.starts_at, s.ends_at, '[)') && tstzrange(v_starts, v_starts + make_interval(mins => v_occupancy), '[)')
  ) then
    raise exception 'Ce créneau est bloqué.';
  end if;
  select gst_cents, qst_cents, total_cents into v_gst, v_qst, v_total from public.line_taxes(v_price);
  insert into public.bookings (
    id, client_id, salon_client_id, client_name, barber_id, service_id, starts_at, ends_at, duration_minutes,
    price_cents, gst_cents, qst_cents, total_cents, payment_method, status, loyalty_redeemed,
    promo_code, discount_cents
  ) values (
    v_id, v_client, v_salon, v_name, p_barber, p_service, v_starts, v_starts + make_interval(mins => v_duration), v_duration,
    v_price, v_gst, v_qst, v_total, 'sur_place'::public.payment_method, 'confirme'::public.booking_status,
    false, null, 0
  );
  insert into public.payments (booking_id, method, status, amount_cents)
  values (v_id, 'sur_place'::public.payment_method, 'a_encaisser'::public.payment_status, v_total);
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (
    auth.uid(),
    'rendez_vous_manuel',
    'booking',
    v_id::text,
    jsonb_build_object('client', v_name, 'date', p_date, 'start', p_start, 'paiement', 'sur_place', 'salonClientId', v_salon)
  );
  return v_id;
exception
  when exclusion_violation then
    raise exception 'Ce créneau a déjà un rendez-vous.';
end;
$$;

revoke all on function public.admin_create_booking(uuid, uuid, text, uuid, uuid, date, int) from public, anon, authenticated;
grant execute on function public.admin_create_booking(uuid, uuid, text, uuid, uuid, date, int) to authenticated;

-- L’agenda indique les visites encore à encaisser au comptoir.
create or replace function public.admin_agenda(p_date date, p_barber uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_barber uuid;
  v_money boolean;
begin
  perform public.assert_staff('agenda');
  v_barber := public.assert_barber_scope(p_barber);
  v_money := public.current_role() = 'proprietaire'::public.user_role;
  return (
    select coalesce(jsonb_agg(row_to_json(x)), '[]'::jsonb) from (
      select 'booking' as kind, b.id, b.barber_id as "barberId", br.full_name as "barberName",
        b.service_id as "serviceId", b.duration_minutes as "durationMinutes",
        (extract(hour from b.starts_at at time zone 'America/Toronto') * 60 + extract(minute from b.starts_at at time zone 'America/Toronto'))::int as "startMinute",
        (extract(hour from b.ends_at at time zone 'America/Toronto') * 60 + extract(minute from b.ends_at at time zone 'America/Toronto'))::int as "endMinute",
        b.client_name as title, s.name as subtitle, b.status,
        case when v_money then (b.total_cents / 100.0) else null end as "priceLabel",
        (b.status = 'confirme' and b.starts_at <= now()) as "canHonor",
        (public.current_role() = 'proprietaire'::public.user_role and b.status = 'confirme') as "canMove",
        (public.current_role() = 'proprietaire'::public.user_role) as "canCancel",
        (b.payment_method = 'sur_place' and b.status = 'confirme' and exists (
          select 1 from public.payments pay
          where pay.booking_id = b.id and pay.status = 'a_encaisser'
        )) as "payAtSalon"
      from public.bookings b
      join public.barbers br on br.id = b.barber_id
      join public.services s on s.id = b.service_id
      where (b.starts_at at time zone 'America/Toronto')::date = p_date
        and b.status not in ('annule', 'annule_tardif')
        and (v_barber is null or b.barber_id = v_barber)
      union all
      select 'block', bs.id, bs.barber_id, br.full_name,
        null::uuid, null::int,
        (extract(hour from bs.starts_at at time zone 'America/Toronto') * 60 + extract(minute from bs.starts_at at time zone 'America/Toronto'))::int,
        (extract(hour from bs.ends_at at time zone 'America/Toronto') * 60 + extract(minute from bs.ends_at at time zone 'America/Toronto'))::int,
        'Bloqué', bs.reason, null, null, false, false, false, false
      from public.blocked_slots bs
      join public.barbers br on br.id = bs.barber_id
      where (bs.starts_at at time zone 'America/Toronto')::date = p_date
        and (v_barber is null or bs.barber_id = v_barber)
    ) x
  );
end;
$$;
