-- KAN-46, KAN-47, KAN-48. Le salon note qu’un rendez-vous a été payé sur place.
-- Le propriétaire choisit espèces ou carte et confirme le montant déjà calculé.
-- Aucun encaissement en ligne. Cette migration n’est pas appliquée sur un projet hébergé.
--
-- Droits : la table payments reste fermée (RLS, aucun droit pour anon ni authenticated).
-- Seul le propriétaire en vérification renforcée passe par admin_record_onsite_payment
-- et admin_payments (assert_staff 'payments'). Un coiffeur ou un client est refusé.

create type public.onsite_tender as enum ('especes', 'carte');

alter table public.payments
  add column if not exists tender public.onsite_tender,
  add column if not exists paid_at timestamptz,
  add column if not exists recorded_by uuid references public.profiles (id) on delete set null;

comment on column public.payments.tender is
  'Mode noté au comptoir : espèces ou carte. Vide tant que le salon n’a pas noté le paiement.';
comment on column public.payments.paid_at is
  'Moment où le propriétaire a noté le paiement reçu au salon.';
comment on column public.payments.recorded_by is
  'Propriétaire qui a noté le paiement.';

alter table public.payments enable row level security;
revoke all on table public.payments from public, anon, authenticated;

-- Honorer une visite crédite la fidélité. Le paiement reste impayé tant qu’il n’est pas noté.
create or replace function public.admin_honor(p_booking uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  b public.bookings%rowtype;
begin
  perform public.assert_staff('honor');
  select * into b from public.bookings where id = p_booking and status = 'confirme';
  if not found or b.starts_at > now() then
    raise exception 'Cette visite ne peut pas être honorée.';
  end if;
  perform public.assert_barber_scope(b.barber_id);
  update public.bookings set status = 'honore' where id = b.id;
  if b.client_id is not null and not b.loyalty_redeemed then
    update public.loyalty_accounts
    set points = points + floor(b.price_cents / 100.0),
        stamps = case when stamps + 1 >= 10 then 0 else stamps + 1 end,
        rewards_available = rewards_available + case when stamps + 1 >= 10 then 1 else 0 end
    where client_id = b.client_id;
  end if;
end;
$$;

create or replace function public.admin_payments(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.assert_staff('payments');
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'bookingId', b.id,
      'date', (b.starts_at at time zone 'America/Toronto')::date,
      'clientName', b.client_name,
      'label', s.name,
      'method', b.payment_method,
      'status', p.status,
      'bookingStatus', b.status,
      'tender', p.tender,
      'amountCents', b.total_cents,
      'feeCents', p.fee_cents,
      'refundedCents', p.refunded_cents,
      'feeRefunded', p.fee_cents = 0 and p.status = 'rembourse'
    ) order by b.starts_at desc), '[]'::jsonb)
    from public.bookings b
    join public.payments p on p.booking_id = b.id
    join public.services s on s.id = b.service_id
    where (b.starts_at at time zone 'America/Toronto')::date between p_from and p_to
  );
end;
$$;

create or replace function public.admin_record_onsite_payment(p_booking uuid, p_tender text, p_amount int)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  b public.bookings%rowtype;
  p public.payments%rowtype;
begin
  perform public.assert_staff('payments');
  select * into b from public.bookings where id = p_booking for update;
  if not found then
    raise exception 'Rendez-vous introuvable.';
  end if;
  select * into p from public.payments where booking_id = b.id for update;
  if not found then
    raise exception 'Rendez-vous introuvable.';
  end if;
  if b.payment_method = 'en_ligne' then
    raise exception 'Un ancien paiement en ligne ne se note pas ici.';
  end if;
  if p.status in ('paye', 'rembourse', 'rembourse_partiel', 'remboursement_en_cours') then
    raise exception 'Ce paiement est déjà noté.';
  end if;
  if b.payment_method is distinct from 'sur_place'
     or p.status not in ('a_encaisser', 'en_attente')
     or b.status not in ('confirme', 'honore') then
    raise exception 'Ce rendez-vous ne peut pas être encaissé.';
  end if;
  if p_tender is null or p_tender not in ('especes', 'carte') then
    raise exception 'Choisis espèces ou carte.';
  end if;
  if p_amount is distinct from p.amount_cents or p_amount is distinct from b.total_cents then
    raise exception 'Le montant doit être celui du rendez-vous.';
  end if;
  update public.payments
  set status = 'paye',
      method = 'sur_place',
      tender = p_tender::public.onsite_tender,
      paid_at = now(),
      recorded_by = auth.uid()
  where booking_id = b.id;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (
    auth.uid(),
    'paiement_salon',
    'booking',
    b.id::text,
    jsonb_build_object('tender', p_tender, 'amountCents', p.amount_cents, 'client', b.client_name)
  );
end;
$$;

revoke all on function public.admin_record_onsite_payment(uuid, text, int) from public, anon, authenticated;
grant execute on function public.admin_record_onsite_payment(uuid, text, int) to authenticated;
