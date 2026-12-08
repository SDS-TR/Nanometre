-- Fermetures ponctuelles du salon (vacances, congé).
-- Ce n'est pas un blocked_slots : un blocage retire quelques heures d'une chaise.
-- Une fermeture retire toute la journée, pour toutes les chaises.
-- create_booking, list_slots (avec p_except), admin_move et client_reschedule
-- refusent ces dates. Un déclencheur empêche aussi une écriture directe sur bookings.
-- Le propriétaire pose et retire la fermeture (admin_add_salon_closure,
-- admin_remove_salon_closure). Sans force, un rendez-vous à venir bloque.
-- Verrou consultatif nanometre.salon_closures : exclusif à l'écriture,
-- partagé à la réservation et au déplacement, pris après le verrou de salon_hours.

create table public.salon_closures (
  id uuid primary key default gen_random_uuid(),
  starts_on date not null,
  ends_on date not null,
  reason text not null default '',
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint salon_closures_ordered check (ends_on >= starts_on),
  constraint salon_closures_span check ((ends_on - starts_on) <= 365),
  constraint salon_closures_reason_length check (char_length(reason) <= 120),
  constraint salon_closures_no_overlap exclude using gist (daterange(starts_on, ends_on, '[]') with &&)
);

alter table public.salon_closures enable row level security;
revoke all on table public.salon_closures from public, anon, authenticated;

create index salon_closures_created_by_idx on public.salon_closures (created_by);

create or replace function public.salon_date_closed(p_date date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.salon_closures c
    where daterange(c.starts_on, c.ends_on, '[]') @> p_date
  );
$$;

create or replace function public.lock_salon_closures(p_exclusive boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_exclusive then
    perform pg_advisory_xact_lock(hashtext('nanometre.salon_closures')::bigint);
  else
    perform pg_advisory_xact_lock_shared(hashtext('nanometre.salon_closures')::bigint);
  end if;
end;
$$;

create or replace function public.salon_public()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_array(jsonb_build_object(
    'name', name,
    'tagline', tagline,
    'address', address,
    'city', city,
    'timezone', timezone,
    'openMinute', open_minute,
    'closeMinute', close_minute,
    'gstNumber', gst_number,
    'qstNumber', qst_number,
    'taxNumbersPlaceholder', tax_numbers_placeholder,
    'phone', phone,
    'onsiteLatePolicy', onsite_late_policy,
    'minAppVersion', min_app_version,
    'week', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'weekday', h.weekday, 'open', h.is_open, 'openMinute', h.open_minute, 'closeMinute', h.close_minute
      ) order by h.weekday), '[]'::jsonb)
      from public.salon_hours h
    ),
    'closures', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', c.id, 'startsOn', c.starts_on, 'endsOn', c.ends_on, 'reason', c.reason
      ) order by c.starts_on, c.id), '[]'::jsonb)
      from public.salon_closures c
      where c.ends_on >= (now() at time zone 'America/Toronto')::date
    )
  ))
  from public.salon_settings
  where id = 1
$$;

create or replace function public.create_booking(
  p_service_id uuid,
  p_barber_id uuid,
  p_date date,
  p_start_minute int,
  p_method public.payment_method,
  p_redeem boolean,
  p_promo text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_name text;
  v_duration int;
  v_price int;
  v_open int;
  v_close int;
  v_sched_from int;
  v_sched_to int;
  v_occupancy int;
  v_dow int;
  v_starts timestamptz;
  v_gst int;
  v_qst int;
  v_total int;
  v_id uuid := gen_random_uuid();
  v_rewards int;
  v_quote jsonb;
  v_discount int := 0;
  v_code text;
  v_booking_status public.booking_status;
  v_payment_status public.payment_status;
begin
  if v_user is null then
    raise exception 'Connecte-toi pour continuer.';
  end if;
  insert into public.booking_attempts (user_id) values (v_user);
  if not exists (select 1 from public.profiles where id = v_user and active) then
    return jsonb_build_object('ok', false, 'error', 'Profil inactif');
  end if;
  if (select email_confirmed_at from auth.users where id = v_user) is null then
    return jsonb_build_object('ok', false, 'error', 'Confirme ton courriel avant de réserver.');
  end if;
  if (select count(*) from public.booking_attempts where user_id = v_user and created_at > now() - interval '1 hour') > 8 then
    return jsonb_build_object('ok', false, 'error', 'Trop de réservations. Réessaie dans une heure.');
  end if;
  if (
    select count(*) from public.bookings
    where client_id = v_user and starts_at > now() and status in ('en_attente_paiement', 'confirme')
  ) >= 3 then
    return jsonb_build_object('ok', false, 'error', 'Tu as déjà trois rendez-vous à venir.');
  end if;
  perform 1 from public.barbers where id = p_barber_id for update;
  select full_name into v_name from public.profiles where id = v_user;
  -- F-3 : lue après le verrou de la chaise et verrouillée (FOR SHARE) : une modification
  -- concurrente de la fiche attend la fin de la réservation, ou la réservation lit la nouvelle valeur.
  select duration_minutes, price_cents into v_duration, v_price
  from public.services where id = p_service_id and active for share;
  if v_duration is null then
    return jsonb_build_object('ok', false, 'error', 'Prestation introuvable.');
  end if;
  if not exists (select 1 from public.barbers where id = p_barber_id and active) then
    return jsonb_build_object('ok', false, 'error', 'Ce coiffeur est inactif.');
  end if;
  if not exists (
    select 1 from public.barber_services where barber_id = p_barber_id and service_id = p_service_id
  ) then
    return jsonb_build_object('ok', false, 'error', 'Ce coiffeur ne fait pas cette prestation.');
  end if;
  v_dow := extract(dow from p_date)::int;
  -- M-1 : ligne du jour relue après le verrou de la chaise, en FOR SHARE :
  -- admin_set_salon_hours (FOR UPDATE) ne peut pas la changer avant notre commit.
  select case when h.is_open then h.open_minute end, case when h.is_open then h.close_minute end
    into v_open, v_close
  from public.salon_hours h where h.weekday = v_dow for share;
  v_occupancy := public.occupancy_minutes(v_duration);
  select s.start_minute, s.end_minute into v_sched_from, v_sched_to
  from public.schedules s where s.barber_id = p_barber_id and s.weekday = v_dow;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Ce coiffeur ne travaille pas ce jour-là.');
  end if;
  -- Jour fermé : greatest/least ignorent les null, on refuse avant l’intersection.
  if v_open is null then
    return jsonb_build_object('ok', false, 'error', 'Créneau invalide.');
  end if;
  -- Vacances : verrou partagé après les heures, avant l'écriture. admin_add_salon_closure
  -- prend le verrou exclusif et voit donc cette réservation, ou nous voyons la fermeture.
  perform public.lock_salon_closures(false);
  if public.salon_date_closed(p_date) then
    return jsonb_build_object('ok', false, 'error', 'Le salon est fermé ce jour-là.');
  end if;
  -- Heures du salon ∩ heures du coiffeur.
  v_open := greatest(v_open, v_sched_from);
  v_close := least(v_close, v_sched_to);
  if v_open is null or p_start_minute < v_open or p_start_minute % 15 <> 0 or p_start_minute + v_occupancy > v_close then
    return jsonb_build_object('ok', false, 'error', 'Créneau invalide.');
  end if;
  v_starts := (p_date::timestamp + make_interval(mins => p_start_minute)) at time zone 'America/Toronto';
  if v_starts <= now() then
    return jsonb_build_object('ok', false, 'error', 'Ce créneau est déjà passé.');
  end if;
  if exists (
    select 1 from public.bookings bk
    where bk.barber_id = p_barber_id
      and bk.status in ('en_attente_paiement', 'confirme', 'honore')
      and tstzrange(bk.starts_at, bk.starts_at + make_interval(mins => public.occupancy_minutes(bk.duration_minutes)), '[)')
        && tstzrange(v_starts, v_starts + make_interval(mins => v_occupancy), '[)')
  ) or exists (
    select 1 from public.blocked_slots s
    where s.barber_id = p_barber_id
      and tstzrange(s.starts_at, s.ends_at, '[)') && tstzrange(v_starts, v_starts + make_interval(mins => v_occupancy), '[)')
  ) then
    return jsonb_build_object('ok', false, 'error', 'Ce créneau n’est plus libre.');
  end if;
  if not p_redeem and p_promo is not null and length(trim(p_promo)) > 0 then
    if exists (select 1 from public.promo_redemptions where client_id = v_user and code = upper(trim(p_promo))) then
      return jsonb_build_object('ok', false, 'error', 'Tu as déjà utilisé ce code.');
    end if;
    perform 1 from public.promo_codes where upper(code) = upper(trim(p_promo)) for update;
    v_quote := public.validate_promo(p_promo, p_date, v_price);
    if coalesce((v_quote->>'ok')::boolean, false) is not true then
      return jsonb_build_object('ok', false, 'error', coalesce(v_quote->>'error', 'Ce code n’est pas reconnu.'));
    end if;
    v_discount := (v_quote->>'discountCents')::int;
    v_code := v_quote->>'code';
    v_price := greatest(0, v_price - v_discount);
  end if;
  if p_redeem then
    select rewards_available into v_rewards from public.loyalty_accounts where client_id = v_user for update;
    if coalesce(v_rewards, 0) < 1 then
      return jsonb_build_object('ok', false, 'error', 'Aucune coupe offerte à utiliser.');
    end if;
    update public.loyalty_accounts set rewards_available = rewards_available - 1 where client_id = v_user;
    v_price := 0;
    v_discount := 0;
    v_code := null;
  end if;
  select gst_cents, qst_cents, total_cents into v_gst, v_qst, v_total from public.line_taxes(v_price);
  -- p_method reste dans la signature pour les clients déjà déployés.
  -- en_ligne est accepté puis ignoré : la réservation est toujours payable au salon.
  if p_method::text not in ('en_ligne', 'sur_place') then
    return jsonb_build_object('ok', false, 'error', 'Mode de paiement inconnu.');
  end if;
  v_booking_status := 'confirme'::public.booking_status;
  v_payment_status := 'a_encaisser'::public.payment_status;
  insert into public.bookings (
    id, client_id, client_name, barber_id, service_id, starts_at, ends_at, duration_minutes,
    price_cents, gst_cents, qst_cents, total_cents, payment_method, status, loyalty_redeemed,
    promo_code, discount_cents
  ) values (
    v_id, v_user, v_name, p_barber_id, p_service_id, v_starts, v_starts + make_interval(mins => v_duration), v_duration,
    v_price, v_gst, v_qst, v_total, 'sur_place'::public.payment_method,
    v_booking_status,
    p_redeem, v_code, v_discount
  );
  insert into public.payments (booking_id, method, status, amount_cents)
  values (v_id, 'sur_place'::public.payment_method, v_payment_status, v_total);
  if v_code is not null then
    insert into public.promo_redemptions (booking_id, client_id, code) values (v_id, v_user, v_code);
    update public.promo_codes set usage_count = usage_count + 1 where code = v_code;
  end if;
  return jsonb_build_object('ok', true, 'id', v_id, 'totalCents', v_total);
end;
$$;

drop function if exists public.list_slots(uuid, date, uuid);

create or replace function public.list_slots(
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
  if public.salon_date_closed(p_date) then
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

create or replace function public.admin_move(p_booking uuid, p_date date, p_start integer)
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
  perform public.assert_staff('move');
  select barber_id into v_barber from public.bookings where id = p_booking;
  if not found then
    raise exception 'Ce rendez-vous ne peut pas être déplacé.';
  end if;
  -- Même ordre que create_booking et admin_archive_barber : chaise, puis rendez-vous.
  perform 1 from public.barbers where id = v_barber for update;
  select * into b from public.bookings where id = p_booking and status = 'confirme' for update;
  if not found or b.barber_id is distinct from v_barber then
    raise exception 'Ce rendez-vous ne peut pas être déplacé.';
  end if;
  if p_date is null or p_start is null or p_start < 0 or p_start % 15 <> 0 then
    raise exception 'Heure invalide.';
  end if;
  if not exists (select 1 from public.barbers where id = b.barber_id and active) then
    raise exception 'Ce coiffeur est retiré.';
  end if;
  if not exists (select 1 from public.services where id = b.service_id and active) then
    raise exception 'Cette prestation est retirée.';
  end if;
  v_dow := extract(dow from p_date)::int;
  -- M-1 : relue après les verrous (chaise, rendez-vous), en FOR SHARE.
  select case when h.is_open then h.open_minute end, case when h.is_open then h.close_minute end
    into v_open, v_close
  from public.salon_hours h where h.weekday = v_dow for share;
  v_occupancy := public.occupancy_minutes(b.duration_minutes);
  if v_open is null then
    raise exception 'Le salon est fermé ce jour-là.';
  end if;
  perform public.lock_salon_closures(false);
  if public.salon_date_closed(p_date) then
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
  v_starts := (p_date::timestamp + make_interval(mins => p_start)) at time zone 'America/Toronto';
  if v_starts <= now() then
    raise exception 'Ce créneau est déjà passé.';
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
  values (auth.uid(), 'deplacement', 'booking', b.id::text, jsonb_build_object('date', p_date, 'start', p_start));
end;
$$;

create or replace function public.client_reschedule(p_booking uuid, p_date date, p_start integer)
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
  perform public.lock_salon_closures(false);
  if public.salon_date_closed(p_date) then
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



create or replace function public.admin_add_salon_closure(
  p_start date,
  p_end date,
  p_reason text,
  p_force boolean default false
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text;
  v_id uuid := gen_random_uuid();
  v_ids uuid[];
  v_count int;
  v_conflicts text;
  v_booking uuid;
begin
  perform public.assert_owner('settings');
  if p_start is null or p_end is null then
    raise exception 'Date invalide.';
  end if;
  if p_end < p_start then
    raise exception 'La date de fin doit suivre la date de début.';
  end if;
  if (p_end - p_start) > 365 then
    raise exception 'Cette période est trop longue (366 jours au plus).';
  end if;
  if p_end < (now() at time zone 'America/Toronto')::date then
    raise exception 'Cette période est déjà passée.';
  end if;
  v_reason := trim(coalesce(p_reason, ''));
  if length(v_reason) > 120 then
    raise exception 'La raison est trop longue (120 caractères au plus).';
  end if;
  -- Exclusif avant la lecture des fermetures et des rendez-vous.
  perform public.lock_salon_closures(true);
  if exists (
    select 1 from public.salon_closures c
    where daterange(c.starts_on, c.ends_on, '[]') && daterange(p_start, p_end, '[]')
  ) then
    raise exception 'Cette période chevauche une fermeture déjà notée.';
  end if;
  select coalesce(array_agg(x.id order by x.starts_at), '{}') into v_ids from (
    select b.id, b.starts_at
    from public.bookings b
    where b.status in ('en_attente_paiement', 'confirme')
      and b.starts_at > now()
      and (b.starts_at at time zone 'America/Toronto')::date between p_start and p_end
  ) x;
  v_count := coalesce(array_length(v_ids, 1), 0);
  select string_agg(i::text, ', ' order by o) into v_conflicts
  from unnest(v_ids[1:8]) with ordinality as u(i, o);
  if v_count > 0 and not coalesce(p_force, false) then
    raise exception 'Ces rendez-vous à venir tombent pendant la fermeture (%). Identifiants : %.', v_count, v_conflicts;
  end if;
  insert into public.salon_closures (id, starts_on, ends_on, reason, created_by)
  values (v_id, p_start, p_end, v_reason, auth.uid());
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'salon_fermeture', 'salon', v_id::text, jsonb_build_object(
    'debut', p_start,
    'fin', p_end,
    'raison', v_reason,
    'force', coalesce(p_force, false) and v_count > 0,
    'conflits', v_count,
    'ids', to_jsonb(v_ids)
  ));
  if v_count > 0 then
    foreach v_booking in array v_ids loop
      perform public.enqueue_booking_notifications(
        v_booking,
        'changement',
        'Salon fermé',
        'Le salon sera fermé à la date de ton rendez-vous. Il est maintenu ; on te contactera au besoin.'
      );
    end loop;
  end if;
  return v_id;
end;
$$;

create or replace function public.admin_remove_salon_closure(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_start date;
  v_end date;
begin
  perform public.assert_owner('settings');
  if p_id is null then
    raise exception 'Fermeture introuvable.';
  end if;
  perform public.lock_salon_closures(true);
  select starts_on, ends_on into v_start, v_end from public.salon_closures where id = p_id;
  if not found then
    raise exception 'Fermeture introuvable.';
  end if;
  delete from public.salon_closures where id = p_id;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'salon_fermeture_retrait', 'salon', p_id::text, jsonb_build_object('debut', v_start, 'fin', v_end));
end;
$$;

create or replace function public.reject_booking_on_salon_closure()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status not in ('en_attente_paiement', 'confirme', 'honore') then
    return new;
  end if;
  if public.salon_date_closed((new.starts_at at time zone 'America/Toronto')::date) then
    raise exception 'Le salon est fermé ce jour-là.';
  end if;
  return new;
end;
$$;

drop trigger if exists bookings_reject_salon_closure on public.bookings;
create trigger bookings_reject_salon_closure
  before insert or update of starts_at on public.bookings
  for each row execute function public.reject_booking_on_salon_closure();

revoke all on function public.salon_date_closed(date) from public, anon, authenticated;
revoke all on function public.lock_salon_closures(boolean) from public, anon, authenticated;
revoke all on function public.reject_booking_on_salon_closure() from public, anon, authenticated;
revoke all on function public.admin_add_salon_closure(date, date, text, boolean) from public, anon;
revoke all on function public.admin_remove_salon_closure(uuid) from public, anon;

grant execute on function public.admin_add_salon_closure(date, date, text, boolean) to authenticated;
grant execute on function public.admin_remove_salon_closure(uuid) to authenticated;

revoke all on function public.list_slots(uuid, date, uuid, uuid) from public;
grant execute on function public.list_slots(uuid, date, uuid, uuid) to anon, authenticated;
revoke all on function public.client_reschedule(uuid, date, integer) from public, anon;
grant execute on function public.client_reschedule(uuid, date, integer) to authenticated;
