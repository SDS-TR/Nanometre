import { useState } from 'react';
import { View } from 'react-native';
import { friendlyError, REVIEW_BODY_MAX } from '../domain';
import { useTheme } from '../theme';
import { BottomSheet } from './BottomSheet';
import { Button } from './Button';
import { Input } from './Input';
import { RatingStars } from './RatingStars';
import { Text } from './Text';

type Props = {
  visible: boolean;
  loading?: boolean;
  onClose: () => void;
  onSubmit: (input: { stars: number; body: string }) => Promise<void>;
};

export function FeuilleAvis({ visible, loading = false, onClose, onSubmit }: Props) {
  const theme = useTheme();
  const [stars, setStars] = useState(0);
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const ready = stars >= 1 && stars <= 5 && body.trim().length <= REVIEW_BODY_MAX;

  async function submit() {
    setError(null);
    try {
      await onSubmit({ stars, body: body.trim() });
    } catch (reason) {
      setError(friendlyError(reason, 'Avis impossible'));
    }
  }
  return (
    <BottomSheet visible={visible} onClose={onClose} title="Noter la visite">
      <Text variant="body-sm" color={theme.color.text.secondary}>
        Une note de 1 à 5. Le salon lit l’avis avant de le publier. Tu ne pourras le laisser qu’une fois.
      </Text>
      <RatingStars value={stars} onChange={setStars} label="Ta note" size={28} />
      {stars === 0 ? (
        <Text variant="caption" color={theme.color.text.muted}>
          Choisis une note pour envoyer l’avis.
        </Text>
      ) : (
        <Text variant="caption" color={theme.color.text.secondary}>
          {stars === 1 ? '1 étoile' : `${stars} étoiles`}
        </Text>
      )}
      <Input
        label="Commentaire"
        value={body}
        onChangeText={setBody}
        placeholder="Un mot sur la coupe, si tu veux."
        multiline
        maxLength={REVIEW_BODY_MAX}
      />
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
        <Text variant="caption" color={theme.color.text.muted}>
          {body.trim().length} / {REVIEW_BODY_MAX}
        </Text>
      </View>
      {error ? (
        <Text variant="body-sm" color={theme.color.error.default} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      <Button
        label="Envoyer l’avis"
        onPress={() => void submit()}
        disabled={!ready}
        loading={loading}
        fullWidth
      />
      <Button label="Fermer" variant="ghost" onPress={onClose} disabled={loading} fullWidth />
    </BottomSheet>
  );
}
