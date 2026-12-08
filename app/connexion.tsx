import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { Button } from '../src/components/Button';
import { Header } from '../src/components/Header';
import { Input } from '../src/components/Input';
import { Screen } from '../src/components/Screen';
import { Text } from '../src/components/Text';
import { salonStaffEmail } from '../src/domain';
import { demoLoginPrefill } from '../src/lib/demoAuth';
import { safeNext } from '../src/lib/safeNext';
import { useAppState } from '../src/providers/AppState';
import { useTheme } from '../src/theme';

const demos = [
  ['Alex Gagnon', 'alex.gagnon@exemple.ca'],
  ['Karim, propriétaire', salonStaffEmail('karim')],
  ['Julien, coiffeur', salonStaffEmail('julien.morel')],
] as const;

export default function ConnexionScreen() {
  const theme = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ next?: string }>();
  const { repo } = useAppState();
  const prefill = demoLoginPrefill(repo.mode, typeof __DEV__ === 'undefined' ? false : __DEV__);
  const [email, setEmail] = useState(prefill.email);
  const [password, setPassword] = useState(prefill.password);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit() {
    setLoading(true);
    setError(null);
    try {
      const session = await repo.signIn(email, password);
      if (params.next) {
        router.replace(safeNext(params.next) as '/');
      } else if (session.role !== 'client') {
        router.replace('/admin');
      } else {
        router.replace('/');
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Connexion impossible.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Screen>
      <Header back title="Connexion" />
      <View style={{ padding: theme.space[4], gap: theme.space[4] }}>
        <Text variant="heading-lg">Bon retour</Text>
        <Text variant="body-md" color={theme.color.text.secondary}>
          Entre ton courriel et ton mot de passe. Tu peux aussi recevoir un lien magique.
        </Text>
        <Input label="Courriel" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoComplete="email" textContentType="emailAddress" returnKeyType="next" error={error ?? undefined} />
        <Input label="Mot de passe" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoComplete="current-password" textContentType="password" returnKeyType="go" onSubmitEditing={() => void submit()} />
        <Button label="Se connecter" size="lg" fullWidth loading={loading} onPress={submit} />
        <Button label="Recevoir un lien magique" variant="secondary" onPress={() => router.push({ pathname: '/lien-magique', params: { email } })} />
        <Button label="Créer un compte" variant="ghost" onPress={() => router.push('/inscription')} />
        {repo.mode === 'local' ? (
          <View style={{ gap: theme.space[2] }}>
            <Text variant="caption" color={theme.color.text.muted}>
              Comptes de démonstration · mot de passe nanometre
            </Text>
            {demos.map(([label, value]) => (
              <Button key={value} label={label} variant="ghost" onPress={() => setEmail(value)} />
            ))}
          </View>
        ) : null}
      </View>
    </Screen>
  );
}
