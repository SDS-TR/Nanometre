import { useState } from 'react';
import { FlatList, View } from 'react-native';
import { formatCad, formatLongDate, friendlyError, isStaff, normalizeSalonClient } from '../domain';
import type { ClientFile } from '../data/types';
import { useAsync } from '../hooks/useAsync';
import { useAppState } from '../providers/AppState';
import { useTheme } from '../theme';
import { Badge } from './Badge';
import { BottomSheet } from './BottomSheet';
import { useToast } from './Toast';
import { Button } from './Button';
import { Input } from './Input';
import { LoadingBlock, StateMessage } from './StateView';
import { Text } from './Text';

export function PanneauClients() {
  const theme = useTheme();
  const { user, repo } = useAppState();
  const clients = useAsync((repository) => repository.listClients(), [user?.id]);
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [sheet, setSheet] = useState(false);
  const toast = useToast();
  const owner = user?.role === 'proprietaire';
  const staff = user ? isStaff(user.role) : false;

  async function save(client: ClientFile) {
    setError(null);
    try {
      await repo.saveClientNote(client.id, note);
      toast({ message: 'Note enregistrée.', tone: 'success' });
    } catch (reason) {
      setError(friendlyError(reason, 'Note impossible.'));
    }
  }

  if (clients.status === 'loading' && !clients.data) {
    return <LoadingBlock />;
  }
  if (clients.status === 'error') {
    return <StateMessage title={clients.error === 'Accès refusé' ? 'Accès refusé' : 'Clients indisponibles'} body={clients.error ?? ''} />;
  }
  const needle = query.trim().toLowerCase();
  const rows = (clients.data ?? []).filter((client) => {
    if (!needle) {
      return true;
    }
    return [client.name, client.phone, client.email].some((value) => (value ?? '').toLowerCase().includes(needle));
  });
  return (
    <View style={{ flex: 1, gap: theme.space[3] }}>
      {!owner ? (
        <Text variant="body-sm" color={theme.color.text.secondary}>
          Les clients de tes rendez-vous, et les clients sans compte que tu as ajoutés. Pas de montants, pas de points.
        </Text>
      ) : null}
      {staff ? (
        <Button label="Ajouter un client" accessibilityLabel="Ajouter un client sans compte" variant="secondary" onPress={() => setSheet(true)} />
      ) : null}
      <Input label="Rechercher un client" value={query} onChangeText={setQuery} autoCapitalize="none" placeholder="Nom, téléphone ou courriel" />
      <FlatList
        data={rows}
        keyExtractor={(client) => client.id}
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: theme.space[3] }}
        ListEmptyComponent={<Text variant="body-sm" color={theme.color.text.muted}>Aucun client pour l’instant.</Text>}
        renderItem={({ item: client }) => {
          const expanded = open === client.id;
          const contact = [client.phone, client.email].filter((value) => value && value.length > 0).join(' · ');
          return (
            <View key={client.id} style={{ backgroundColor: theme.color.bg.elevated, borderRadius: theme.radius.lg, padding: theme.space[4], gap: theme.space[2], borderWidth: 1, borderColor: theme.color.border.default }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: theme.space[2] }}>
                <Text variant="heading-sm">{client.name}</Text>
                {client.id.startsWith('salon:') ? <Badge label="Sans compte" tone="info" /> : null}
              </View>
              {contact ? (
                <Text variant="body-sm" color={theme.color.text.secondary}>
                  {contact}
                </Text>
              ) : null}
              <Button
                label={expanded ? 'Fermer' : 'Voir le dossier'}
                size="sm"
                variant="ghost"
                onPress={() => {
                  setOpen(expanded ? null : client.id);
                  setNote(client.note);
                }}
              />
              <Text variant="body-sm" color={theme.color.text.secondary}>
                {visitsLabel(client.visits)}
                {client.points != null ? ` · ${client.points} points · ${client.stamps ?? 0} tampons` : ''}
                {client.spentHtCents != null ? ` · ${formatCad(client.spentHtCents)} HT` : ''}
              </Text>
              {expanded ? (
                <>
                  <Input label="Note" value={note} onChangeText={setNote} placeholder="Préférence, nuque, ponctualité…" />
                  {error ? <Text variant="body-sm" color={theme.color.error.default} accessibilityRole="alert" accessibilityLiveRegion="polite">{error}</Text> : null}
                  <Button label="Enregistrer la note" size="sm" onPress={() => void save(client)} />
                  {client.history.slice(0, 6).map((row) => (
                    <Text key={row.id ?? `${row.date}-${row.serviceName}-${row.barberName}`} variant="body-sm" color={theme.color.text.secondary}>
                      {`${formatLongDate(row.date)} · ${row.status === 'honore' ? 'Honoré' : row.status === 'confirme' ? 'À venir' : row.status} · ${row.serviceName} · ${row.barberName}${row.priceLabel ? ` · ${row.priceLabel}` : ''}`}
                    </Text>
                  ))}
                </>
              ) : null}
            </View>
          );
        }}
      />
      <FeuilleNouveauClient
        visible={sheet}
        onClose={() => setSheet(false)}
        onCreated={() => {
          setSheet(false);
          setQuery('');
          clients.reload();
        }}
      />
    </View>
  );
}

function visitsLabel(visits: number): string {
  if (visits <= 0) {
    return 'Aucune visite honorée';
  }
  if (visits === 1) {
    return '1 visite honorée';
  }
  return `${visits} visites honorées`;
}

function fieldOf(message: string): 'name' | 'phone' | 'email' | null {
  if (message.startsWith('Indique le nom')) {
    return 'name';
  }
  if (message === 'Téléphone invalide') {
    return 'phone';
  }
  if (message === 'Courriel invalide.' || message === 'Un client a déjà ce courriel.') {
    return 'email';
  }
  return null;
}

function FeuilleNouveauClient({ visible, onClose, onCreated }: { visible: boolean; onClose: () => void; onCreated: () => void }) {
  const theme = useTheme();
  const { repo } = useAppState();
  const toast = useToast();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const field = error ? fieldOf(error) : null;

  async function submit() {
    setError(null);
    try {
      normalizeSalonClient({ name, phone, email });
    } catch (reason) {
      setError(friendlyError(reason, 'Formulaire incomplet.'));
      return;
    }
    setSaving(true);
    try {
      const created = await repo.addSalonClient({ name, phone, email });
      toast({ message: `${created.name} est ajouté.`, tone: 'success' });
      setName('');
      setPhone('');
      setEmail('');
      onCreated();
    } catch (reason) {
      setError(friendlyError(reason, 'Ajout impossible.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <BottomSheet visible={visible} onClose={onClose} title="Nouveau client">
      <Text variant="body-sm" color={theme.color.text.secondary}>
        Nom, et un téléphone ou un courriel. Le salon ne demande rien d’autre.
      </Text>
      <Input
        label="Nom"
        value={name}
        onChangeText={(value) => {
          setName(value);
          setError(null);
        }}
        autoCapitalize="words"
        autoComplete="name"
        textContentType="name"
        returnKeyType="next"
        error={field === 'name' ? error ?? undefined : undefined}
      />
      <Input
        label="Téléphone"
        value={phone}
        onChangeText={(value) => {
          setPhone(value);
          setError(null);
        }}
        keyboardType="phone-pad"
        autoComplete="tel"
        textContentType="telephoneNumber"
        placeholder="418 555-0142"
        error={field === 'phone' ? error ?? undefined : undefined}
      />
      <Input
        label="Courriel"
        value={email}
        onChangeText={(value) => {
          setEmail(value);
          setError(null);
        }}
        autoCapitalize="none"
        keyboardType="email-address"
        autoComplete="email"
        textContentType="emailAddress"
        placeholder="client@exemple.ca"
        returnKeyType="done"
        onSubmitEditing={() => void submit()}
        error={field === 'email' ? error ?? undefined : undefined}
      />
      {error && !field ? (
        <Text variant="body-sm" color={theme.color.error.default} accessibilityRole="alert" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      <Button label="Ajouter le client" loading={saving} disabled={saving} onPress={() => void submit()} />
      <Button label="Annuler" variant="ghost" disabled={saving} onPress={onClose} />
    </BottomSheet>
  );
}
