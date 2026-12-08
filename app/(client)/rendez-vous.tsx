import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { Button } from '../../src/components/Button';
import { CarteRendezVous } from '../../src/components/CarteRendezVous';
import { FeuilleAnnulation } from '../../src/components/FeuilleAnnulation';
import { FeuilleAvis } from '../../src/components/FeuilleAvis';
import { FeuilleModification } from '../../src/components/FeuilleModification';
import { Header } from '../../src/components/Header';
import { Screen } from '../../src/components/Screen';
import { SegmentedControl } from '../../src/components/SegmentedControl';
import { LoadingBlock, StateMessage } from '../../src/components/StateView';
import { useToast } from '../../src/components/Toast';
import type { BookingView } from '../../src/data/types';
import { clientMayReschedule, closedDayMessage, formatLongDate, formatTime, friendlyError, quoteCancellation, rescheduleEarliest, zonedDateTime, zonedParts } from '../../src/domain';
import { useAsync } from '../../src/hooks/useAsync';
import { useAppState } from '../../src/providers/AppState';
import { useTheme } from '../../src/theme';

export default function RendezVousScreen() {
  const theme = useTheme();
  const router = useRouter();
  const toast = useToast();
  const { user, repo } = useAppState();
  const [tab, setTab] = useState<'avenir' | 'passes'>('avenir');
  const [target, setTarget] = useState<BookingView | null>(null);
  const [reviewTarget, setReviewTarget] = useState<BookingView | null>(null);
  const [noted, setNoted] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [editing, setEditing] = useState<BookingView | null>(null);
  const [editDate, setEditDate] = useState(() => zonedParts(new Date()).isoDate);
  const [editStart, setEditStart] = useState<number | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);
  const query = useAsync(async (repository) => {
    const [bookings, salon] = await Promise.all([repository.getMyBookings(), repository.getSalon()]);
    return { bookings, salon };
  }, [user?.id]);
  const editSlots = useAsync(
    (repository) =>
      editing
        ? repository.getSlots({
            barberId: editing.barberId,
            serviceId: editing.serviceId,
            date: editDate,
            exceptBookingId: editing.id,
          })
        : Promise.resolve([]),
    [editing?.id, editing?.barberId, editing?.serviceId, editDate],
  );
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  const visible = useMemo(() => {
    const bookings = query.data?.bookings ?? [];
    return bookings
      .filter((booking) => {
        const upcoming = zonedDateTime(booking.date, booking.startMinute).getTime() > now && booking.status !== 'annule' && booking.status !== 'annule_tardif' && booking.status !== 'honore';
        return tab === 'avenir' ? upcoming || booking.status === 'en_attente_paiement' : !upcoming;
      })
      .sort((a, b) => {
        const left = zonedDateTime(a.date, a.startMinute).getTime();
        const right = zonedDateTime(b.date, b.startMinute).getTime();
        return tab === 'passes' ? right - left : left - right;
      });
  }, [query.data, tab, now]);
  const quote = target
    ? quoteCancellation({
        startsAt: zonedDateTime(target.date, target.startMinute),
        now: new Date(),
        preTaxCents: target.priceCents,
        totalCents: target.totalCents,
        paymentMethod: target.paymentMethod,
        paymentStatus: target.paymentStatus,
        status: target.status,
        gstNumber: query.data?.salon.gstNumber,
        qstNumber: query.data?.salon.qstNumber,
        taxNumbersPlaceholder: query.data?.salon.taxNumbersPlaceholder ?? true,
        onsiteLatePolicy: query.data?.salon.onsiteLatePolicy,
      })
    : null;

  function openReschedule(booking: BookingView) {
    setEditing(booking);
    setEditDate(booking.date);
    setEditStart(booking.startMinute);
    setEditError(null);
  }

  async function confirmReschedule() {
    if (!editing || editStart == null) {
      return;
    }
    if (editing.date === editDate && editing.startMinute === editStart) {
      toast({ message: 'Le rendez-vous est déjà à cette heure.', tone: 'success' });
      setEditing(null);
      return;
    }
    setEditBusy(true);
    setEditError(null);
    try {
      await repo.rescheduleMyBooking({ bookingId: editing.id, date: editDate, startMinute: editStart });
      toast({ message: 'Rendez-vous modifié. L’ancien créneau est libre.', tone: 'success' });
      setEditing(null);
      query.reload();
    } catch (reason) {
      setEditError(friendlyError(reason, 'Modification impossible'));
    } finally {
      setEditBusy(false);
    }
  }

  async function sendReview(input: { stars: number; body: string }) {
    if (!reviewTarget) {
      return;
    }
    setReviewBusy(true);
    try {
      await repo.submitReview({ bookingId: reviewTarget.id, stars: input.stars, body: input.body });
      setNoted((current) => ({ ...current, [reviewTarget.id]: input.stars }));
      toast({ message: 'Merci. Ton avis sera lu avant d’être publié.', tone: 'success' });
      setReviewTarget(null);
      query.reload();
    } finally {
      setReviewBusy(false);
    }
  }

  async function confirmCancel() {
    if (!target) {
      return;
    }
    setBusy(true);
    try {
      await repo.cancelBooking(target.id);
      toast({
        message: quote && quote.refundCents > 0 ? 'Rendez-vous annulé. Le remboursement se règle au salon.' : 'Rendez-vous annulé',
        tone: 'success',
      });
      setTarget(null);
    } catch (reason) {
      toast({ message: friendlyError(reason, 'Annulation impossible'), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Header title="Rendez-vous" />
      <View style={{ padding: theme.space[4], gap: theme.space[4] }}>
        {!user ? (
          <StateMessage
            title="Connecte-toi pour voir tes rendez-vous"
            body="La réservation reste possible après la connexion."
            actionLabel="Connexion"
            onAction={() => router.push('/connexion?next=/rendez-vous')}
          />
        ) : (
          <>
            <SegmentedControl
              value={tab}
              onChange={setTab}
              options={[
                { value: 'avenir', label: 'À venir' },
                { value: 'passes', label: 'Passés' },
              ]}
            />
            {query.status === 'loading' ? <LoadingBlock /> : null}
            {query.status === 'error' ? (
              <StateMessage title="Chargement impossible" body={query.error ?? ''} actionLabel="Réessayer" onAction={query.reload} />
            ) : null}
            {query.status === 'ready' && visible.length === 0 ? (
              <StateMessage
                title={tab === 'avenir' ? 'Rien à l’horaire' : 'Pas encore de visite passée'}
                body={tab === 'avenir' ? 'Réserve une chaise quand ça te convient.' : 'Tes coupes honorées s’afficheront ici.'}
                actionLabel={tab === 'avenir' ? 'Réserver' : undefined}
                onAction={tab === 'avenir' ? () => router.push('/reserver/prestation') : undefined}
              />
            ) : null}
            {visible.map((booking) => {
              const startsAt = zonedDateTime(booking.date, booking.startMinute);
              const mayReschedule = clientMayReschedule({ status: booking.status, startsAt, now: new Date() });
              const reviewStars = booking.reviewStars ?? noted[booking.id] ?? null;
              const reviewed = Boolean(booking.reviewed) || reviewStars != null;
              return (
                <CarteRendezVous
                  key={booking.id}
                  booking={{ ...booking, reviewed, reviewStars }}
                  onReview={booking.status === 'honore' && !reviewed ? () => setReviewTarget(booking) : undefined}
                  onCancel={tab === 'avenir' ? () => setTarget(booking) : undefined}
                  onReschedule={tab === 'avenir' && mayReschedule ? () => openReschedule(booking) : undefined}
                  rescheduleHint={
                    tab === 'avenir' && booking.status === 'confirme' && !mayReschedule
                      ? 'Moins de 24 h : pour changer l’heure, appelle le salon.'
                      : undefined
                  }
                  onPay={
                    booking.status === 'en_attente_paiement'
                      ? () => {
                          void repo
                            .confirmOnSite(booking.id)
                            .then(() => {
                              toast({ message: 'C’est confirmé. Tu paies au salon.', tone: 'success' });
                              query.reload();
                            })
                            .catch((reason: unknown) => {
                              toast({ message: friendlyError(reason, 'Confirmation impossible'), tone: 'error' });
                            });
                        }
                      : undefined
                  }
                />
              );
            })}
          </>
        )}
        {user ? <Button label="Nouveau rendez-vous" variant="secondary" onPress={() => router.push('/reserver/prestation')} /> : null}
      </View>
      <FeuilleAvis
        key={reviewTarget?.id ?? 'aucun-avis'}
        visible={reviewTarget != null}
        loading={reviewBusy}
        onClose={() => setReviewTarget(null)}
        onSubmit={sendReview}
      />
      <FeuilleAnnulation
        visible={target != null}
        quote={quote}
        loading={busy}
        gstNumber={query.data?.salon.gstNumber ?? ''}
        qstNumber={query.data?.salon.qstNumber ?? ''}
        taxNumbersPlaceholder={query.data?.salon.taxNumbersPlaceholder ?? true}
        onClose={() => setTarget(null)}
        onConfirm={confirmCancel}
      />
      <FeuilleModification
        visible={editing != null}
        summary={
          editing
            ? `${editing.serviceName} avec ${editing.barberName}, actuellement le ${formatLongDate(editing.date)} à ${formatTime(editing.startMinute)}.`
            : ''
        }
        date={editDate}
        onDate={(next) => {
          setEditDate(next);
          setEditStart(null);
          setEditError(null);
        }}
        onToday={() => {
          setEditDate(zonedParts(new Date()).isoDate);
          setEditStart(null);
          setEditError(null);
        }}
        slots={editSlots.data ?? []}
        slotsReady={editSlots.status === 'ready'}
        earliest={rescheduleEarliest(new Date())}
        selectedStart={editStart}
        onSelect={(start) => {
          setEditStart(start);
          setEditError(null);
        }}
        closedMessage={closedDayMessage(editDate, query.data?.salon.week)}
        error={editError ?? (editing ? editSlots.error : null)}
        loading={editBusy}
        onClose={() => setEditing(null)}
        onConfirm={() => {
          void confirmReschedule();
        }}
      />
    </Screen>
  );
}
