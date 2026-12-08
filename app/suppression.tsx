import { useRef, useState } from 'react';
import { Linking, Pressable, View } from 'react-native';
import { Button } from '../src/components/Button';
import { Header } from '../src/components/Header';
import { Input } from '../src/components/Input';
import { Screen } from '../src/components/Screen';
import { Text } from '../src/components/Text';
import { getRepository } from '../src/data';
import {
  EXPLICATION_SUPPRESSION,
  INDICATION_CONFIRMATION,
  LEGENDE_RESPONSABLE,
  LIBELLE_DEMANDE,
  MESSAGE_LIEN_COURRIEL,
  SALON_ADDRESS,
  SALON_CITY,
  SALON_NAME,
  SALON_PRIVACY_EMAIL,
  SUITE_DANS_L_APP,
  TITRE_SUPPRESSION,
  envoyerDemandeSuppression,
  erreurAffichee,
  preparerDemandeSuppression,
  salonPendingNote,
} from '../src/domain';
import { useTheme } from '../src/theme';

export default function SuppressionScreen() {
  const theme = useTheme();
  const busyRef = useRef(false);
  const [email, setEmail] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [emailError, setEmailError] = useState<string | null>(null);
  const [confirmationError, setConfirmationError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = salonPendingNote();

  function montrerEchec(champ: 'courriel' | 'confirmation' | 'envoi', texte: string) {
    if (champ === 'courriel') {
      setEmailError(texte);
      return;
    }
    if (champ === 'confirmation') {
      setConfirmationError(texte);
      return;
    }
    setFormError(texte);
  }

  async function submit() {
    setEmailError(null);
    setConfirmationError(null);
    setFormError(null);
    setMessage(null);
    const apercu = preparerDemandeSuppression({ email, confirmation });
    if (!apercu.ok) {
      montrerEchec(apercu.champ, erreurAffichee(apercu));
      return;
    }
    if (busyRef.current) {
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      const result = await envoyerDemandeSuppression(
        { email, confirmation },
        {
          demander: (value) => getRepository().requestAccountDeletion(value),
          ouvrirCourriel: (href) => Linking.openURL(href),
        },
      );
      if (!result.ok) {
        montrerEchec(result.champ, erreurAffichee(result));
        return;
      }
      setMessage(result.message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Header title="Suppression du compte" />
      <View style={{ padding: theme.space[4], gap: theme.space[4] }}>
        <Text variant="heading-lg" accessibilityRole="header">
          {TITRE_SUPPRESSION}
        </Text>
        <Text variant="body-md" color={theme.color.text.secondary}>
          {EXPLICATION_SUPPRESSION}
        </Text>
        <View style={{ gap: theme.space[1] }}>
          <Text variant="label-sm" color={theme.color.text.muted}>
            {SALON_NAME}
          </Text>
          <Text variant="body-sm" color={theme.color.text.secondary}>
            {SALON_ADDRESS}
          </Text>
          <Text variant="body-sm" color={theme.color.text.secondary}>
            {SALON_CITY}
          </Text>
          <Text variant="label-md">{LEGENDE_RESPONSABLE}</Text>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={`${LEGENDE_RESPONSABLE}, ${SALON_PRIVACY_EMAIL}`}
            onPress={() => {
              void Linking.openURL(`mailto:${SALON_PRIVACY_EMAIL}`).catch(() => {
                setFormError(MESSAGE_LIEN_COURRIEL);
              });
            }}
            style={{ minHeight: theme.touchTarget.min, justifyContent: 'center' }}
          >
            <Text variant="body-md" color={theme.color.accent.default} style={{ textDecorationLine: 'underline' }}>
              {SALON_PRIVACY_EMAIL}
            </Text>
          </Pressable>
          {pending ? (
            <Text variant="body-sm" color={theme.color.text.secondary}>
              {pending}
            </Text>
          ) : null}
        </View>
        <Input
          label="Courriel du compte"
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="email"
          textContentType="emailAddress"
          error={emailError ?? undefined}
        />
        <Text variant="body-sm" color={theme.color.text.secondary}>
          {INDICATION_CONFIRMATION}
        </Text>
        <Input
          label="Confirmation"
          value={confirmation}
          onChangeText={setConfirmation}
          autoCapitalize="characters"
          autoComplete="off"
          textContentType="none"
          accessibilityHint={INDICATION_CONFIRMATION}
          error={confirmationError ?? undefined}
        />
        <Button label={LIBELLE_DEMANDE} variant="destructive" loading={busy} onPress={() => void submit()} />
        {formError ? (
          <Text variant="body-sm" color={theme.color.error.default} accessibilityRole="alert" accessibilityLiveRegion="polite">
            {formError}
          </Text>
        ) : null}
        {message ? (
          <Text variant="body-sm" color={theme.color.success.default} accessibilityRole="alert" accessibilityLiveRegion="polite">
            {message}
          </Text>
        ) : null}
        <Text variant="caption" color={theme.color.text.muted}>
          {SUITE_DANS_L_APP}
        </Text>
      </View>
    </Screen>
  );
}
