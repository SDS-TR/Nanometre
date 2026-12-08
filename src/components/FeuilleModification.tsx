import { useState } from 'react';
import { View } from 'react-native';
import { formatTime, zonedDateTime } from '../domain';
import type { SlotView } from '../data/types';
import { hapticSelect } from '../lib/haptics';
import { useTheme } from '../theme';
import { BottomSheet } from './BottomSheet';
import { Button } from './Button';
import { Chip } from './Chip';
import { SelecteurDate } from './SelecteurDate';
import { Text } from './Text';

type Period = 'tout' | 'matin' | 'apres-midi';

type Props = {
  visible: boolean;
  summary: string;
  date: string;
  onDate: (date: string) => void;
  onToday: () => void;
  slots: SlotView[];
  slotsReady: boolean;
  earliest: Date;
  selectedStart: number | null;
  onSelect: (startMinute: number) => void;
  closedMessage: string | null;
  error: string | null;
  loading: boolean;
  onClose: () => void;
  onConfirm: () => void;
};

export function FeuilleModification({
  visible,
  summary,
  date,
  onDate,
  onToday,
  slots,
  slotsReady,
  earliest,
  selectedStart,
  onSelect,
  closedMessage,
  error,
  loading,
  onClose,
  onConfirm,
}: Props) {
  const theme = useTheme();
  const [period, setPeriod] = useState<Period>('tout');
  const choices = slots.filter((slot) => {
    if (!slot.available || zonedDateTime(date, slot.startMinute).getTime() < earliest.getTime()) {
      return false;
    }
    if (period === 'matin') {
      return slot.startMinute < 12 * 60;
    }
    if (period === 'apres-midi') {
      return slot.startMinute >= 12 * 60;
    }
    return true;
  });

  return (
    <BottomSheet visible={visible} onClose={onClose} title="Modifier le rendez-vous">
      <Text variant="body-sm" color={theme.color.text.secondary}>
        {summary}
      </Text>
      <Text variant="body-sm" color={theme.color.text.secondary}>
        Tu peux changer la date ou l’heure jusqu’à 24 h avant. L’ancien créneau redevient libre. Tu paies au salon.
      </Text>
      <SelecteurDate date={date} onChange={onDate} onToday={onToday} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
        <Chip label="Tout" selected={period === 'tout'} onPress={() => setPeriod('tout')} />
        <Chip label="Matin" selected={period === 'matin'} onPress={() => setPeriod('matin')} />
        <Chip label="Après-midi" selected={period === 'apres-midi'} onPress={() => setPeriod('apres-midi')} />
      </View>
      {closedMessage ? (
        <Text variant="body-sm" color={theme.color.text.secondary} accessibilityLiveRegion="polite">
          {closedMessage}
        </Text>
      ) : !slotsReady ? (
        <Text variant="body-sm" color={theme.color.text.secondary}>
          Chargement des heures…
        </Text>
      ) : choices.length === 0 ? (
        <Text variant="body-sm" color={theme.color.text.secondary}>
          Aucun créneau libre à 24 h ou plus ce jour-là.
        </Text>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          {choices.map((slot) => (
            <Chip
              key={slot.startMinute}
              label={formatTime(slot.startMinute)}
              selected={selectedStart === slot.startMinute}
              onPress={() => {
                hapticSelect();
                onSelect(slot.startMinute);
              }}
            />
          ))}
        </View>
      )}
      {error ? (
        <Text variant="body-sm" color={theme.color.error.default} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      <Button
        label="Enregistrer"
        accessibilityLabel="Enregistrer la nouvelle heure"
        fullWidth
        loading={loading}
        disabled={selectedStart == null || !choices.some((slot) => slot.startMinute === selectedStart)}
        onPress={onConfirm}
      />
    </BottomSheet>
  );
}
