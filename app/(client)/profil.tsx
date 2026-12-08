import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Switch, View } from 'react-native';
import { Avatar } from '../../src/components/Avatar';
import { BottomSheet } from '../../src/components/BottomSheet';
import { Button } from '../../src/components/Button';
import { Header } from '../../src/components/Header';
import { Input } from '../../src/components/Input';
import { ListItem } from '../../src/components/ListItem';
import { Screen } from '../../src/components/Screen';
import { SegmentedControl } from '../../src/components/SegmentedControl';
import { Text } from '../../src/components/Text';
import { salonProfileCaption } from '../../src/domain';
import { useAsync } from '../../src/hooks/useAsync';
import { registerForPush } from '../../src/lib/push';
import { useAppState } from '../../src/providers/AppState';
import { useTheme, type ThemePreference } from '../../src/theme';

export default function ProfilScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { user, repo, preference, setPreference } = useAppState();
  const opted = useAsync((repository) => (user ? repository.notificationOptIn() : Promise.resolve(false)), [user?.id]);
  const notices = useAsync((repository) => (user ? repository.listMyNotifications() : Promise.resolve([])), [user?.id]);
  const [note, setNote] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [password, setPassword] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [resetStep, setResetStep] = useState<'idle' | 'confirm' | 'busy' | 'done'>('idle');
  return (
    <Screen>
      <Header title="Profil" />
      <View style={{ padding: theme.space[4], gap: theme.space[5] }}>
        {user ? (
          <View style={{ flexDirection: 'row', gap: theme.space[3], alignItems: 'center' }}>
            <Avatar name={user.fullName} size="lg" />
            <View style={{ flex: 1, gap: 2 }}>
              <Text variant="heading-sm">{user.fullName}</Text>
              <Text variant="body-sm" color={theme.color.text.secondary}>
                {user.email}
              </Text>
            </View>
          </View>
        ) : (
          <View style={{ gap: theme.space[3] }}>
            <Text variant="heading-md">Ton compte</Text>
            <Text variant="body-md" color={theme.color.text.secondary}>
              Garde tes rendez-vous, ta carte de fidélité et tes reçus au même endroit.
            </Text>
            <Button label="Connexion" onPress={() => router.push('/connexion')} />
            <Button label="Créer un compte" variant="secondary" onPress={() => router.push('/inscription')} />
          </View>
        )}
        <View style={{ gap: theme.space[2] }}>
          <Text variant="label-sm" color={theme.color.text.muted}>
            Apparence
          </Text>
          <SegmentedControl<ThemePreference>
            value={preference}
            onChange={setPreference}
            options={[
              { value: 'sombre', label: 'Sombre' },
              { value: 'clair', label: 'Clair' },
              { value: 'systeme', label: 'Système' },
            ]}
          />
        </View>
        {user ? (
          <View style={{ gap: theme.space[1] }}>
            {user.role === 'client' ? (
              <ListItem title="Carte de fidélité" subtitle="1 point par dollar, 10 coupes = 1 offerte" onPress={() => router.push('/fidelite')} />
            ) : null}
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, gap: theme.space[3] }}>
              <Text variant="label-md">Rappels</Text>
              <Switch
                accessibilityRole="switch"
                accessibilityLabel="Rappels"
                value={Boolean(opted.data)}
                onValueChange={(next) => {
                  void repo.setNotificationOptIn(next).then(async () => {
                    if (next) {
                      const token = await registerForPush();
                      if (!token) {
                        setNote('Les notifications sont refusées dans les réglages du téléphone.');
                        return;
                      }
                      await repo.setPushToken(token);
                    }
                    setNote(next ? 'Tu recevras les avis de tes rendez-vous.' : 'Les avis sont coupés.');
                  }).catch(() => setNote('Impossible d’enregistrer ce choix.'));
                }}
              />
            </View>
            {note ? (
              <Text variant="body-sm" color={theme.color.text.secondary} accessibilityLiveRegion="polite">
                {note}
              </Text>
            ) : null}
            {notices.data?.slice(0, 4).map((item) => (
              <ListItem key={item.id} title={item.title} subtitle={item.body} onPress={() => router.push(item.path as '/rendez-vous')} />
            ))}
            <ListItem title="Clés d’accès" subtitle="Bientôt — les passkeys arriveront après cette phase" />
            {user.role === 'proprietaire' ? (
              <ListItem
                title="Vérification en deux étapes"
                subtitle={repo.mode === 'supabase' ? 'Application d’authentification, exigée pour l’argent et l’équipe' : 'Offerte sur le projet hébergé'}
                onPress={() => router.push('/mfa')}
              />
            ) : null}
            {user.role !== 'client' ? (
              <ListItem title="Espace équipe" subtitle={user.role === 'proprietaire' ? 'Propriétaire' : 'Coiffeur'} onPress={() => router.push('/admin')} />
            ) : null}
            {repo.mode === 'supabase' ? (
              <Text variant="body-sm" color={theme.color.text.secondary}>
                La déconnexion ferme la session sur tous les appareils.
              </Text>
            ) : null}
            <Button
              label="Déconnexion"
              variant="ghost"
              onPress={() => {
                void repo.signOut();
              }}
            />
            <View style={{ marginTop: theme.space[6] }}>
              <Button label="Supprimer mon compte" variant="destructive" onPress={() => setDeleteOpen(true)} />
            </View>
            <BottomSheet visible={deleteOpen} onClose={() => setDeleteOpen(false)} title="Supprimer le compte">
              <Text variant="body-sm" color={theme.color.text.secondary}>
                Tes rendez-vous à venir sont annulés. Si l’un d’eux a déjà été payé en ligne, le remboursement se règle au salon. Les reçus restent, sans ton nom. Écris SUPPRIMER pour confirmer.
              </Text>
              <Input
                label="Confirmation"
                value={confirmation}
                onChangeText={setConfirmation}
                autoCapitalize="characters"
                error={deleteError ?? undefined}
              />
              {repo.mode === 'supabase' ? (
                <Input label="Mot de passe" value={password} onChangeText={setPassword} secureTextEntry />
              ) : null}
              <Button
                label="Supprimer définitivement"
                variant="destructive"
                loading={deleting}
                onPress={() => {
                  setDeleteError(null);
                  setDeleting(true);
                  void repo.deleteAccount(confirmation, password || undefined).then(
                    () => {
                      setDeleteOpen(false);
                      router.replace('/');
                    },
                    (reason: unknown) => {
                      setDeleting(false);
                      setDeleteError(reason instanceof Error ? reason.message : 'Suppression impossible.');
                    },
                  );
                }}
              />
            </BottomSheet>
          </View>
        ) : null}
        {repo.mode === 'local' && repo.resetDemo ? (
          <View style={{ gap: theme.space[2] }}>
            <Text variant="label-sm" color={theme.color.text.muted}>
              Mode démo
            </Text>
            {resetStep === 'confirm' ? (
              <Text variant="body-sm" color={theme.color.warning.default} accessibilityLiveRegion="polite">
                Appuie encore pour tout remettre comme au départ : rendez-vous, prix, équipe et horaires. Rien ne quitte cet appareil.
              </Text>
            ) : null}
            {resetStep === 'done' ? (
              <Text variant="body-sm" color={theme.color.success.default} accessibilityRole="alert" accessibilityLiveRegion="polite">
                Démo réinitialisée.
              </Text>
            ) : null}
            <Button
              label={resetStep === 'confirm' ? 'Confirmer la réinitialisation' : 'Réinitialiser la démo'}
              variant={resetStep === 'confirm' ? 'destructive' : 'secondary'}
              loading={resetStep === 'busy'}
              onPress={() => {
                if (resetStep !== 'confirm') {
                  setResetStep('confirm');
                  return;
                }
                setResetStep('busy');
                void repo.resetDemo!().then(
                  () => setResetStep('done'),
                  () => setResetStep('idle'),
                );
              }}
            />
          </View>
        ) : null}
        <Text variant="caption" color={theme.color.text.muted}>
          {salonProfileCaption()}
        </Text>
      </View>
    </Screen>
  );
}
