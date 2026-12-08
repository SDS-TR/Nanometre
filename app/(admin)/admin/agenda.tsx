import { useState } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { BlocRendezVous } from '../../../src/components/BlocRendezVous';
import { useToast } from '../../../src/components/Toast';
import { BottomSheet } from '../../../src/components/BottomSheet';
import { Button } from '../../../src/components/Button';
import { Chip } from '../../../src/components/Chip';
import { FeuilleBlocage } from '../../../src/components/FeuilleBlocage';
import { FeuilleNouveauRendezVous, manualBookingError } from '../../../src/components/FeuilleNouveauRendezVous';
import { Header } from '../../../src/components/Header';
import { Screen } from '../../../src/components/Screen';
import { SelecteurDate } from '../../../src/components/SelecteurDate';
import { LoadingBlock, StateMessage } from '../../../src/components/StateView';
import { Text } from '../../../src/components/Text';
import { closedDayMessage, formatTime, friendlyError, nextOpenDate, salonDayHours, teamDate, weekdayOfIso, zonedParts } from '../../../src/domain';
import { hapticSelect } from '../../../src/lib/haptics';
import { useAsync } from '../../../src/hooks/useAsync';
import { useAppState } from '../../../src/providers/AppState';
import { useTheme } from '../../../src/theme';
import type { AgendaEntry } from '../../../src/data/types';

export default function AgendaScreen() {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const wide = width >= 834;
  const { user, repo } = useAppState();
  const toast = useToast();
  const owner = user?.role === 'proprietaire';
  const [date, setDate] = useState(() => teamDate(new Date()));
  const [barberId, setBarberId] = useState<string | null>(owner ? null : user?.barberId ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [blockOpen, setBlockOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [blockBarber, setBlockBarber] = useState<string | null>(null);
  const [blockError, setBlockError] = useState<string | null>(null);
  const [moving, setMoving] = useState<AgendaEntry | null>(null);
  const [moveDate, setMoveDate] = useState(() => teamDate(new Date()));
  const [moveStart, setMoveStart] = useState<number | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<AgendaEntry | null>(null);
  const barbers = useAsync((repository) => repository.getBarbers(), []);
  const salon = useAsync((repository) => repository.getSalon(), []);
  // Jour de semaine fermé, ou vacances posées dans Horaires du salon.
  const closures = salon.data?.closures;
  const closed = closedDayMessage(date, salon.data?.week, closures);
  const dayHours = salonDayHours(weekdayOfIso(date), salon.data?.week) ?? (salon.data?.week ? null : { openMinute: 0, closeMinute: 24 * 60 });
  const agenda = useAsync((repository) => repository.getAgenda({ date, barberId }), [date, barberId, user?.id]);
  const moveSlots = useAsync(
    (repository) =>
      moving?.serviceId
        ? repository.getSlots({ barberId: moving.barberId, serviceId: moving.serviceId, date: moveDate })
        : Promise.resolve([]),
    [moving?.id, moving?.barberId, moving?.serviceId, moveDate],
  );

  async function run(task: () => Promise<void>, id: string | null = null) {
    setBusyId(id);
    setError(null);
    try {
      await task();
    } catch (reason) {
      const message = friendlyError(reason, 'Action impossible.');
      setError(message);
      toast({ message, tone: 'error' });
    } finally {
      setBusyId(null);
    }
  }

  const targetBarber = blockBarber ?? (owner ? null : user?.barberId ?? null);
  const columns = wide ? splitColumns(agenda.data ?? []) : [agenda.data ?? []];

  return (
    <Screen>
      <Header title="Agenda" />
      <View style={{ padding: theme.space[4], gap: theme.space[4] }}>
        {!owner ? (
          <Text variant="body-sm" color={theme.color.text.secondary}>
            Ton agenda. Tu peux bloquer tes heures. Ajouter, déplacer ou annuler un rendez-vous, c’est le propriétaire.
          </Text>
        ) : null}
        <SelecteurDate date={date} onChange={setDate} onToday={() => setDate(zonedParts(new Date()).isoDate)} />
        {owner ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
            <Chip label="Tous" selected={barberId == null} onPress={() => setBarberId(null)} />
            {barbers.data?.map((barber) => (
              <Chip key={barber.id} label={barber.shortName} selected={barberId === barber.id} onPress={() => setBarberId(barber.id)} />
            ))}
          </View>
        ) : null}
        {owner ? (
          <Button
            label="Nouveau rendez-vous"
            disabled={Boolean(closed)}
            onPress={() => {
              setCreateError(null);
              setCreateOpen(true);
            }}
          />
        ) : null}
        <Button
          label="Bloquer un créneau"
          variant="secondary"
          disabled={Boolean(closed)}
          onPress={() => { setBlockError(null); setBlockBarber(barberId); setBlockOpen(true); }}
        />
        {error ? <Text variant="body-sm" color={theme.color.error.default}>{error}</Text> : null}
        {agenda.status === 'loading' && !agenda.data ? <LoadingBlock /> : null}
        {agenda.status === 'error' ? (
          <StateMessage title={agenda.error === 'Accès refusé' ? 'Accès refusé' : 'Agenda indisponible'} body={agenda.error ?? ''} />
        ) : null}
        <View style={{ flexDirection: wide ? 'row' : 'column', gap: theme.space[3], alignItems: 'flex-start' }}>
          {columns.map((column, index) => (
            <View key={index} style={{ flex: 1, gap: theme.space[3], width: '100%' }}>
              {column.map((entry) => (
                <BlocRendezVous key={entry.id} entry={entry}>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
                    {entry.canHonor ? (
                      <Button label="Honorer" size="sm" loading={busyId === entry.id} onPress={() => void run(() => repo.honorBooking(entry.id), entry.id)} />
                    ) : null}
                    {entry.status === 'confirme' && !entry.canHonor ? (
                      <Text variant="caption" color={theme.color.text.muted}>
                        La visite n’a pas encore commencé.
                      </Text>
                    ) : null}
                    {entry.canMove ? (
                      <Button
                        label="Déplacer"
                        size="sm"
                        variant="secondary"
                        onPress={() => {
                          setMoveError(null);
                          setMoving(entry);
                          setMoveDate(date);
                          setMoveStart(null);
                        }}
                      />
                    ) : null}
                    {entry.canCancel ? (
                      <Button label="Annuler" size="sm" variant="destructive" onPress={() => setCancelling(entry)} />
                    ) : null}
                    {entry.kind === 'block' ? (
                      <Button label="Débloquer" size="sm" variant="secondary" loading={busyId === entry.id} onPress={() => void run(() => repo.unblockSlot(entry.id), entry.id)} />
                    ) : null}
                  </View>
                </BlocRendezVous>
              ))}
            </View>
          ))}
        </View>
        {closed ? (
          <View style={{ gap: theme.space[2] }} accessibilityLiveRegion="polite">
            <Text variant="body-sm" color={theme.color.text.secondary}>
              {`${closed} Change-le dans Gestion > Horaires du salon. Le blocage d’un créneau ne sert pas à fermer la journée.`}
            </Text>
            <Button
              label="Prochain jour ouvert"
              size="sm"
              variant="secondary"
              onPress={() => setDate(nextOpenDate(date, salon.data?.week, closures))}
            />
          </View>
        ) : agenda.data?.length === 0 ? (
          <Text variant="body-sm" color={theme.color.text.muted}>
            Journée libre.
          </Text>
        ) : null}
      </View>
      <FeuilleNouveauRendezVous
        visible={createOpen}
        initialDate={date}
        initialBarberId={barberId}
        error={createError}
        loading={busyId != null}
        onClose={() => setCreateOpen(false)}
        onConfirm={(input) => {
          void run(async () => {
            try {
              await repo.createManualBooking(input);
              setCreateOpen(false);
              setDate(input.date);
              toast({ message: 'Rendez-vous ajouté. À payer au salon.', tone: 'success' });
            } catch (reason) {
              setCreateError(manualBookingError(reason));
            }
          });
        }}
      />
      <FeuilleBlocage
        visible={blockOpen}
        openMinute={dayHours?.openMinute ?? 0}
        closeMinute={dayHours?.closeMinute ?? 24 * 60}
        error={blockError}
        loading={busyId != null}
        barbers={owner && barberId == null ? (barbers.data ?? undefined) : undefined}
        barberId={blockBarber}
        onBarber={owner && barberId == null ? setBlockBarber : undefined}
        onClose={() => setBlockOpen(false)}
        onConfirm={(input) => {
          void run(async () => {
            if (!targetBarber) {
              setBlockError('Choisis un coiffeur.');
              return;
            }
            try {
              await repo.blockSlot({ barberId: targetBarber, date, ...input });
              setBlockOpen(false);
            } catch (reason) {
              setBlockError(friendlyError(reason, 'Blocage impossible.'));
              throw reason;
            }
          });
        }}
      />
      <BottomSheet visible={cancelling != null} onClose={() => setCancelling(null)} title="Annuler le rendez-vous">
        <Text variant="body-md">
          {cancelling ? `${cancelling.title} · ${formatTime(cancelling.startMinute)}` : ''}
        </Text>
        <Text variant="body-sm" color={theme.color.text.secondary}>
          Un avis part au client. Moins de 24 h, aucun montant n’est prélevé. Selon le réglage du salon, le même montant peut être dû à la prochaine visite. Si la visite a déjà été payée en ligne, le remboursement se règle au salon.
        </Text>
        <Button
          label="Confirmer l’annulation"
          variant="destructive"
          loading={busyId != null}
          onPress={() => {
            if (!cancelling) {
              return;
            }
            const entry = cancelling;
            void run(async () => {
              await repo.cancelClientBooking(entry.id);
              setCancelling(null);
              toast({ message: 'Rendez-vous annulé.', tone: 'success' });
            });
          }}
        />
      </BottomSheet>
      <BottomSheet visible={moving != null} onClose={() => setMoving(null)} title="Déplacer le rendez-vous">
        <SelecteurDate
          date={moveDate}
          onChange={(next) => {
            setMoveDate(next);
            setMoveStart(null);
            setMoveError(null);
          }}
          onToday={() => {
            setMoveDate(zonedParts(new Date()).isoDate);
            setMoveStart(null);
          }}
        />
        <Text variant="caption" color={theme.color.text.muted}>
          {moving ? `Actuellement ${formatTime(moving.startMinute)}. ` : ''}
          Choisis un créneau libre. Le client reçoit un avis s’il l’a demandé.
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          {(moveSlots.data ?? [])
            .filter((slot) => slot.available)
            .map((slot) => (
              <Chip
                key={slot.startMinute}
                label={formatTime(slot.startMinute)}
                selected={moveStart === slot.startMinute}
                onPress={() => {
                  hapticSelect();
                  setMoveStart(slot.startMinute);
                }}
              />
            ))}
        </View>
        {closedDayMessage(moveDate, salon.data?.week, closures) ? (
          <Text variant="body-sm" color={theme.color.text.secondary} accessibilityLiveRegion="polite">
            {closedDayMessage(moveDate, salon.data?.week, closures)}
          </Text>
        ) : moveSlots.data && moveSlots.data.every((slot) => !slot.available) ? (
          <Text variant="body-sm" color={theme.color.text.secondary}>
            Aucun créneau libre ce jour-là.
          </Text>
        ) : null}
        {moveError ? (
          <Text variant="body-sm" color={theme.color.error.default} accessibilityLiveRegion="polite">
            {moveError}
          </Text>
        ) : null}
        <Button
          label="Enregistrer"
          loading={busyId != null}
          fullWidth
          disabled={moveStart == null}
          onPress={() => {
            if (!moving || moveStart == null) {
              return;
            }
            void run(async () => {
              try {
                await repo.moveBooking({ bookingId: moving.id, date: moveDate, startMinute: moveStart });
                setMoving(null);
              } catch (reason) {
                setMoveError(friendlyError(reason, 'Déplacement impossible.'));
              }
            });
          }}
        />
      </BottomSheet>
    </Screen>
  );
}

function splitColumns(entries: AgendaEntry[]): AgendaEntry[][] {
  const left: AgendaEntry[] = [];
  const right: AgendaEntry[] = [];
  entries.forEach((entry, index) => {
    (index % 2 === 0 ? left : right).push(entry);
  });
  return [left, right];
}
