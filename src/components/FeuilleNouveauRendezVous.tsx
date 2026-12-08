import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import type { ManualBookingInput } from '../data/types';
import { closedDayMessage, formatTime, friendlyError, zonedParts } from '../domain';
import { useAsync } from '../hooks/useAsync';
import { hapticSelect } from '../lib/haptics';
import { useTheme } from '../theme';
import { BottomSheet } from './BottomSheet';
import { Button } from './Button';
import { Chip } from './Chip';
import { Input } from './Input';
import { SegmentedControl } from './SegmentedControl';
import { SelecteurDate } from './SelecteurDate';
import { Text } from './Text';

type Props = {
  visible: boolean;
  initialDate: string;
  initialBarberId: string | null;
  error: string | null;
  loading?: boolean;
  onClose: () => void;
  onConfirm: (input: ManualBookingInput) => void;
};

function accountId(id: string): string | null {
  return id.startsWith('user:') ? id.slice('user:'.length) : null;
}

export function FeuilleNouveauRendezVous({ visible, initialDate, initialBarberId, error, loading, onClose, onConfirm }: Props) {
  const theme = useTheme();
  const wasOpen = useRef(false);
  const [mode, setMode] = useState<'appel' | 'fiche' | 'compte'>('appel');
  const [clientKey, setClientKey] = useState<string | null>(null);
  const [salonKey, setSalonKey] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [serviceId, setServiceId] = useState<string | null>(null);
  const [barberId, setBarberId] = useState<string | null>(initialBarberId);
  const [date, setDate] = useState(initialDate);
  const [start, setStart] = useState<number | null>(null);
  const services = useAsync((repository) => repository.getServices(), [visible]);
  const barbers = useAsync((repository) => repository.getBarbers(), [visible]);
  const salon = useAsync((repository) => repository.getSalon(), [visible]);
  const clients = useAsync((repository) => (visible ? repository.listClients() : Promise.resolve([])), [visible]);
  const salonClients = useAsync((repository) => (visible ? repository.listSalonClients() : Promise.resolve([])), [visible]);
  const slots = useAsync(
    (repository) =>
      visible && serviceId && barberId
        ? repository.getSlots({ barberId, serviceId, date })
        : Promise.resolve([]),
    [visible, serviceId, barberId, date],
  );

  useEffect(() => {
    if (visible && !wasOpen.current) {
      setMode('appel');
      setClientKey(null);
      setSalonKey(null);
      setName('');
      setQuery('');
      setServiceId(null);
      setBarberId(initialBarberId);
      setDate(initialDate);
      setStart(null);
    }
    wasOpen.current = visible;
  }, [visible, initialBarberId, initialDate]);

  const barberList = (barbers.data ?? []).filter((barber) => !serviceId || barber.serviceIds.includes(serviceId));
  const serviceList = (services.data ?? []).filter((service) => {
    if (!barberId) {
      return true;
    }
    const barber = barbers.data?.find((item) => item.id === barberId);
    return !barber || barber.serviceIds.includes(service.id);
  });
  const needle = query.trim().toLocaleLowerCase('fr');
  const accounts = (clients.data ?? []).filter((client) => client.id.startsWith('user:'));
  const known = accounts.filter((client) => !needle || client.name.toLocaleLowerCase('fr').includes(needle));
  const files = (salonClients.data ?? []).filter((client) => !needle || client.name.toLocaleLowerCase('fr').includes(needle));
  const shown = (mode === 'fiche' ? files : known).slice(0, 24);
  const closed = closedDayMessage(date, salon.data?.week);
  const free = (slots.data ?? []).filter((slot) => slot.available);
  const selectedClient = accounts.find((client) => client.id === clientKey) ?? null;
  const selectedFile = salonClients.data?.find((client) => client.id === salonKey) ?? null;
  const clientReady = mode === 'appel' ? name.trim().length >= 2 : mode === 'fiche' ? selectedFile != null : selectedClient != null;
  const ready = Boolean(serviceId && barberId && start != null) && clientReady;

  function pickService(id: string) {
    hapticSelect();
    setServiceId(id);
    setStart(null);
    const still = barbers.data?.find((barber) => barber.id === barberId && barber.serviceIds.includes(id));
    if (barberId && !still) {
      setBarberId(null);
    }
  }

  function pickBarber(id: string) {
    hapticSelect();
    setBarberId(id);
    setStart(null);
    const barber = barbers.data?.find((item) => item.id === id);
    if (serviceId && barber && !barber.serviceIds.includes(serviceId)) {
      setServiceId(null);
    }
  }

  return (
    <BottomSheet visible={visible} onClose={onClose} title="Nouveau rendez-vous">
      <Text variant="body-sm" color={theme.color.text.secondary}>
        Pour un client qui appelle ou qui passe. Il paie au salon : rien n’est prélevé maintenant.
      </Text>
      <SegmentedControl
        options={[
          { value: 'appel', label: 'Appel' },
          { value: 'fiche', label: 'Fiche' },
          { value: 'compte', label: 'Compte' },
        ]}
        value={mode}
        onChange={(next) => {
          setMode(next);
          setQuery('');
          setStart(null);
        }}
      />
      {mode === 'appel' ? (
        <Input
          label="Nom du client"
          value={name}
          onChangeText={setName}
          placeholder="Ex. Marc Tremblay"
          autoCapitalize="words"
          autoComplete="name"
          textContentType="name"
        />
      ) : (
        <View style={{ gap: theme.space[2] }}>
          <Input
            label={mode === 'fiche' ? 'Rechercher une fiche' : 'Rechercher un compte'}
            value={query}
            onChangeText={setQuery}
            placeholder="Nom"
            autoComplete="off"
          />
          <Text variant="body-sm" color={theme.color.text.secondary}>
            {mode === 'fiche'
              ? 'Fiches ajoutées par le salon, sans compte.'
              : 'Clients qui ont déjà un compte.'}
          </Text>
          <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
            {shown.map((client) => {
              const selected = mode === 'fiche' ? salonKey === client.id : clientKey === client.id;
              const phone = 'phone' in client && client.phone ? ` · ${client.phone}` : '';
              return (
                <Chip
                  key={client.id}
                  label={`${client.name}${phone}`}
                  selected={selected}
                  onPress={() => {
                    hapticSelect();
                    if (mode === 'fiche') {
                      setSalonKey(client.id);
                      setClientKey(null);
                    } else {
                      setClientKey(client.id);
                      setSalonKey(null);
                    }
                    setName(client.name);
                  }}
                />
              );
            })}
          </View>
          {(mode === 'fiche' ? salonClients.status : clients.status) === 'ready' && shown.length === 0 ? (
            <Text variant="body-sm" color={theme.color.text.secondary}>
              {mode === 'fiche'
                ? 'Aucune fiche. Ajoute-la dans Clients, ou passe par Appel.'
                : 'Aucun compte ne correspond. Passe par Appel pour noter son nom.'}
            </Text>
          ) : null}
          {(mode === 'fiche' ? files.length : known.length) > shown.length ? (
            <Text variant="caption" color={theme.color.text.muted}>
              Précise le nom pour voir les autres.
            </Text>
          ) : null}
        </View>
      )}
      <Text variant="label-sm">Prestation</Text>
      <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
        {serviceList.map((service) => (
          <Chip key={service.id} label={service.name} selected={serviceId === service.id} onPress={() => pickService(service.id)} />
        ))}
      </View>
      <Text variant="label-sm">Coiffeur</Text>
      <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
        {barberList.map((barber) => (
          <Chip key={barber.id} label={barber.shortName} selected={barberId === barber.id} onPress={() => pickBarber(barber.id)} />
        ))}
      </View>
      {barberList.length === 0 ? (
        <Text variant="body-sm" color={theme.color.text.secondary}>
          Aucun coiffeur ne fait cette prestation.
        </Text>
      ) : null}
      <SelecteurDate
        date={date}
        onChange={(next) => {
          setDate(next);
          setStart(null);
        }}
        onToday={() => {
          setDate(zonedParts(new Date()).isoDate);
          setStart(null);
        }}
      />
      <Text variant="label-sm">Heure</Text>
      {closed ? (
        <Text variant="body-sm" color={theme.color.text.secondary} accessibilityLiveRegion="polite">
          {closed}
        </Text>
      ) : !serviceId || !barberId ? (
        <Text variant="body-sm" color={theme.color.text.secondary}>
          Choisis d’abord la prestation et le coiffeur.
        </Text>
      ) : slots.status === 'loading' && !slots.data ? (
        <Text variant="body-sm" color={theme.color.text.muted}>
          Chargement des heures…
        </Text>
      ) : slots.status === 'error' ? (
        <Text variant="body-sm" color={theme.color.error.default} accessibilityLiveRegion="polite">
          {slots.error ?? 'Heures indisponibles.'}
        </Text>
      ) : free.length === 0 ? (
        <Text variant="body-sm" color={theme.color.text.secondary} accessibilityLiveRegion="polite">
          Aucun créneau libre ce jour-là.
        </Text>
      ) : (
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          {free.map((slot) => (
            <Chip
              key={slot.startMinute}
              label={formatTime(slot.startMinute)}
              selected={start === slot.startMinute}
              onPress={() => {
                hapticSelect();
                setStart(slot.startMinute);
              }}
            />
          ))}
        </View>
      )}
      {error ? (
        <Text
          variant="body-sm"
          color={theme.color.error.onSubtle}
          accessibilityLiveRegion="polite"
          style={{ backgroundColor: theme.color.error.subtle, padding: theme.space[3], borderRadius: theme.radius.md, overflow: 'hidden' }}
        >
          {error}
        </Text>
      ) : null}
      <Button
        label="Ajouter le rendez-vous"
        accessibilityLabel="Ajouter le rendez-vous, à payer au salon"
        fullWidth
        loading={loading}
        disabled={!ready || Boolean(closed)}
        onPress={() => {
          if (!serviceId || !barberId || start == null) {
            return;
          }
          const linked = mode === 'compte' && selectedClient ? accountId(selectedClient.id) : null;
          const fileId = mode === 'fiche' && selectedFile ? selectedFile.id : null;
          const label = mode === 'fiche' && selectedFile ? selectedFile.name : mode === 'compte' && selectedClient ? selectedClient.name : name;
          onConfirm({
            clientId: linked,
            salonClientId: fileId,
            clientName: label,
            serviceId,
            barberId,
            date,
            startMinute: start,
          });
        }}
      />
    </BottomSheet>
  );
}

export function manualBookingError(reason: unknown): string {
  return friendlyError(reason, 'Ajout impossible.');
}
