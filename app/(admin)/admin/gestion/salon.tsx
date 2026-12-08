import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Linking, Pressable, View } from 'react-native';
import { Button } from '../../../../src/components/Button';
import { Header } from '../../../../src/components/Header';
import { Screen } from '../../../../src/components/Screen';
import { SegmentedControl } from '../../../../src/components/SegmentedControl';
import { LoadingBlock, StateMessage } from '../../../../src/components/StateView';
import { Text } from '../../../../src/components/Text';
import type { Salon } from '../../../../src/data/types';
import { friendlyError, mapsSearchUri, phoneTelUri, salonContactFrom, salonWeekSummary } from '../../../../src/domain';
import { useAsync } from '../../../../src/hooks/useAsync';
import { useAppState } from '../../../../src/providers/AppState';
import { useTheme } from '../../../../src/theme';

export default function SalonScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { user, repo } = useAppState();
  const salon = useAsync((repository) => repository.getSalon(), [user?.id]);
  const [policy, setPolicy] = useState<Salon['onsiteLatePolicy'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (user?.role !== 'proprietaire') {
    return (
      <Screen>
        <Header back title="Salon" />
        <StateMessage title="Accès refusé" body="Les réglages du salon sont réservés au propriétaire." />
      </Screen>
    );
  }
  // Les heures se règlent jour par jour dans « Horaires du salon » ; on renvoie celles en place.
  const openMinute = salon.data?.openMinute ?? 540;
  const closeMinute = salon.data?.closeMinute ?? 1140;
  const currentPolicy = policy ?? salon.data?.onsiteLatePolicy ?? 'aucun';
  return (
    <Screen>
      <Header back title="Salon" />
      <View style={{ padding: theme.space[4], gap: theme.space[4] }}>
        {salon.status === 'loading' && !salon.data ? <LoadingBlock /> : null}
        {salon.data ? <CoordonneesSalon salon={salon.data} /> : null}
        <Text variant="label-sm">Horaires</Text>
        {salonWeekSummary(salon.data?.week).map((line) => (
          <Text key={line} variant="body-md">
            {line}
          </Text>
        ))}
        <Button label="Modifier les horaires" variant="secondary" onPress={() => router.push('/admin/gestion/horaires')} />
        <Text variant="label-sm">Annulation tardive</Text>
        <SegmentedControl<Salon['onsiteLatePolicy']>
          value={currentPolicy}
          onChange={setPolicy}
          options={[
            { value: 'aucun', label: 'Aucun frais' },
            { value: 'a_la_prochaine', label: 'Dû à la prochaine' },
          ]}
        />
        <Text variant="body-sm" color={theme.color.text.secondary}>
          Par défaut, une annulation à moins de 24 h ne retient rien et ne prélève pas de carte. L’autre réglage note le montant dû à la visite suivante, sans encaissement immédiat.
        </Text>
        {error ? (
          <Text variant="body-sm" color={theme.color.error.default} accessibilityRole="alert" accessibilityLiveRegion="polite">
            {error}
          </Text>
        ) : null}
        {saved ? (
          <Text variant="body-sm" color={theme.color.success.default} accessibilityRole="alert" accessibilityLiveRegion="polite">
            Réglages enregistrés.
          </Text>
        ) : null}
        <Button
          label="Enregistrer"
          onPress={() => {
            const force = true;
            setSaved(false);
            setError(null);
            void repo
              .updateSalonSettings({ openMinute, closeMinute, onsiteLatePolicy: currentPolicy, force })
              .then(() => setSaved(true))
              .catch((reason: unknown) => setError(friendlyError(reason, 'Réglage refusé.')));
          }}
        />
      </View>
    </Screen>
  );
}

function CoordonneesSalon({ salon }: { salon: Salon }) {
  const theme = useTheme();
  const contact = salonContactFrom(salon);
  const [error, setError] = useState<string | null>(null);

  async function openExternal(buildUrl: () => string) {
    try {
      await Linking.openURL(buildUrl());
      setError(null);
    } catch (reason) {
      setError(friendlyError(reason, 'Le lien ne s’ouvre pas sur cet appareil.'));
    }
  }

  return (
    <View accessibilityLabel="Coordonnées du salon" style={{ gap: theme.space[2] }}>
      <Text variant="label-sm" accessibilityRole="header">
        Coordonnées
      </Text>
      <Text variant="body-md">{contact.name}</Text>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`Itinéraire vers ${contact.address}, ${contact.city}`}
        onPress={() => void openExternal(() => mapsSearchUri(contact.address, contact.city))}
        style={{ minHeight: theme.touchTarget.min, justifyContent: 'center' }}
      >
        <Text variant="body-md" color={theme.color.accent.default} style={{ textDecorationLine: 'underline' }}>
          {contact.address}
        </Text>
        <Text variant="body-sm" color={theme.color.text.secondary}>
          {contact.city}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`Appeler le salon au ${contact.phone}`}
        onPress={() => void openExternal(() => phoneTelUri(contact.phone))}
        style={{ minHeight: theme.touchTarget.min, justifyContent: 'center' }}
      >
        <Text variant="body-md" color={theme.color.accent.default} style={{ textDecorationLine: 'underline' }}>
          {contact.phone}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`Écrire au salon à ${contact.email}`}
        onPress={() => void openExternal(() => `mailto:${contact.email}`)}
        style={{ minHeight: theme.touchTarget.min, justifyContent: 'center' }}
      >
        <Text variant="body-md" color={theme.color.accent.default} style={{ textDecorationLine: 'underline' }}>
          {contact.email}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`Ouvrir le site ${contact.domain}`}
        onPress={() => void openExternal(() => contact.site)}
        style={{ minHeight: theme.touchTarget.min, justifyContent: 'center' }}
      >
        <Text variant="body-md" color={theme.color.accent.default} style={{ textDecorationLine: 'underline' }}>
          {contact.domain}
        </Text>
      </Pressable>
      {contact.pendingNote ? (
        <Text variant="body-sm" color={theme.color.text.secondary} accessibilityRole="text">
          {contact.pendingNote}
        </Text>
      ) : null}
      {error ? (
        <Text variant="body-sm" color={theme.color.error.default} accessibilityRole="alert" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
}
