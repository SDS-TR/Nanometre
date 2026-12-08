-- Avis du client sur une visite honorée.
-- Un rendez-vous se note une seule fois, seulement par son client, et seulement s'il est honoré.
-- La fonction submit_review porte les messages. La politique RLS bloque une insertion directe
-- qui ne respecte pas les mêmes règles.
-- Ce fichier n'est pas appliqué sur un projet distant par le dépôt.
-- Avant de l'appliquer : cette requête doit être vide, sinon l'index unique échoue.
--   select booking_id from public.reviews
--   where booking_id is not null group by 1 having count(*) > 1;

create unique index if not exists reviews_one_per_booking
  on public.reviews (booking_id)
  where booking_id is not null;

create or replace function public.review_row_allowed(
  p_booking uuid,
  p_client uuid,
  p_barber uuid,
  p_service uuid,
  p_stars int,
  p_body text,
  p_status public.review_status,
  p_name text
) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    (select auth.uid()) is not null
    and p_client = (select auth.uid())
    and p_status = 'en_attente'
    and p_stars between 1 and 5
    and p_body is not null
    and char_length(p_body) <= 600
    and char_length(btrim(p_body)) <= 600
    and p_name = (select full_name from public.profiles where id = (select auth.uid()))
    and exists (
      select 1
      from public.bookings b
      where b.id = p_booking
        and b.client_id = (select auth.uid())
        and b.status = 'honore'
        and b.barber_id = p_barber
        and b.service_id = p_service
    )
    and not exists (
      select 1 from public.reviews r where r.booking_id = p_booking
    );
$$;

revoke all on function public.review_row_allowed(uuid, uuid, uuid, uuid, int, text, public.review_status, text)
  from public, anon, authenticated;
grant execute on function public.review_row_allowed(uuid, uuid, uuid, uuid, int, text, public.review_status, text)
  to authenticated;

drop policy if exists reviews_insert_own_honored on public.reviews;
create policy reviews_insert_own_honored
on public.reviews
for insert
to authenticated
with check (
  (select public.review_row_allowed(
    booking_id, client_id, barber_id, service_id, stars, body, status, client_name
  ))
);

revoke insert, select, update, delete on public.reviews from anon;
revoke select, update, delete on public.reviews from authenticated;
grant insert on public.reviews to authenticated;

-- Le texte enregistré est le commentaire, sans espaces de bord, et jamais plus de 600 caractères.
-- NOT VALID : les avis déjà en base ne sont pas relus ; les nouvelles lignes le sont.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'reviews_body_length'
      and conrelid = 'public.reviews'::regclass
  ) then
    alter table public.reviews
      add constraint reviews_body_length check (char_length(body) <= 600) not valid;
  end if;
end $$;

create or replace function public.reviews_trim_body()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.body := btrim(coalesce(new.body, ''));
  if char_length(new.body) > 600 then
    raise exception 'Le commentaire dépasse 600 caractères.';
  end if;
  return new;
end;
$$;

revoke all on function public.reviews_trim_body() from public, anon, authenticated;
grant execute on function public.reviews_trim_body() to authenticated;

drop trigger if exists reviews_trim_body on public.reviews;
create trigger reviews_trim_body
before insert on public.reviews
for each row execute function public.reviews_trim_body();

create or replace function public.submit_review(p_booking uuid, p_stars int, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  b public.bookings%rowtype;
  v_id uuid := gen_random_uuid();
  v_name text;
  v_body text := btrim(coalesce(p_body, ''));
begin
  if (select auth.uid()) is null then
    raise exception 'Connecte-toi pour continuer.';
  end if;
  if p_stars is null or p_stars < 1 or p_stars > 5 then
    raise exception 'Choisis une note entre 1 et 5.';
  end if;
  if char_length(v_body) > 600 then
    raise exception 'Le commentaire dépasse 600 caractères.';
  end if;
  select * into b
  from public.bookings
  where id = p_booking and client_id = (select auth.uid())
  for update;
  if not found or b.status <> 'honore' then
    raise exception 'Tu pourras laisser un avis une fois la coupe honorée.';
  end if;
  if exists (select 1 from public.reviews r where r.booking_id = b.id) then
    raise exception 'Tu as déjà noté cette visite.';
  end if;
  select full_name into v_name from public.profiles where id = (select auth.uid());
  if v_name is null then
    raise exception 'Profil introuvable.';
  end if;
  insert into public.reviews (id, booking_id, client_id, barber_id, service_id, client_name, stars, body, status)
  values (v_id, b.id, (select auth.uid()), b.barber_id, b.service_id, v_name, p_stars, v_body, 'en_attente');
  return v_id;
exception
  when unique_violation then
    raise exception 'Tu as déjà noté cette visite.';
end;
$$;

create or replace function public.booking_json(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', b.id,
    'clientId', b.client_id,
    'clientName', b.client_name,
    'barberId', b.barber_id,
    'serviceId', b.service_id,
    'date', to_char(b.starts_at at time zone 'America/Toronto', 'YYYY-MM-DD'),
    'startMinute', (extract(hour from b.starts_at at time zone 'America/Toronto')::int * 60
      + extract(minute from b.starts_at at time zone 'America/Toronto')::int),
    'durationMinutes', b.duration_minutes,
    'priceCents', case when public.current_role() = 'coiffeur' then null else b.price_cents end,
    'gstCents', case when public.current_role() = 'coiffeur' then null else b.gst_cents end,
    'qstCents', case when public.current_role() = 'coiffeur' then null else b.qst_cents end,
    'totalCents', case when public.current_role() = 'coiffeur' then null else b.total_cents end,
    'paymentMethod', b.payment_method,
    'status', b.status,
    'paymentStatus', case when public.current_role() = 'coiffeur' then null else p.status end,
    'refundedCents', case when public.current_role() = 'coiffeur' then null else p.refunded_cents end,
    'feeCents', case when public.current_role() = 'coiffeur' then null else p.fee_cents end,
    'feeGstCents', case when public.current_role() = 'coiffeur' then null else p.fee_gst_cents end,
    'feeQstCents', case when public.current_role() = 'coiffeur' then null else p.fee_qst_cents end,
    'feeHtCents', case when public.current_role() = 'coiffeur' then null else p.fee_ht_cents end,
    'loyaltyRedeemed', b.loyalty_redeemed,
    'barberName', br.full_name,
    'serviceName', sv.name,
    'barberPhoto', br.photo_path,
    'servicePhoto', sv.photo_path,
    'reviewed', case
      when b.client_id = (select auth.uid()) then exists (
        select 1 from public.reviews rv where rv.booking_id = b.id
      )
      else false
    end,
    'reviewStars', case
      when b.client_id = (select auth.uid()) then (
        select rv.stars from public.reviews rv where rv.booking_id = b.id
      )
      else null
    end
  )
  from public.bookings b
  join public.payments p on p.booking_id = b.id
  join public.barbers br on br.id = b.barber_id
  join public.services sv on sv.id = b.service_id
  where b.id = p_id
    and (
      b.client_id = (select auth.uid())
      or public.is_proprietaire()
      or (public.current_role() = 'coiffeur' and b.barber_id = public.current_barber_id())
    )
$$;
