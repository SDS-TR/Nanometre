import { Pressable, View } from 'react-native';
import { formatCad, formatLongDate, ledgerState, paymentDisplayMethod } from '../domain';
import type { PaymentLine } from '../data/types';
import { useTheme } from '../theme';
import { Badge } from './Badge';
import { Text } from './Text';

export function LignePaiement({ line, onPress }: { line: PaymentLine; onPress?: () => void }) {
  const theme = useTheme();
  const status = ledgerState(line.status);
  const method = paymentDisplayMethod(line.method, line.tender);
  const amount = formatCad(line.amountCents);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${line.clientName}, ${amount}, ${status.label}, ${method}, ${formatLongDate(line.date)}`}
      accessibilityHint={status.state === 'impaye' ? 'Ouvrir pour noter le paiement reçu au salon' : 'Ouvrir le détail'}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingVertical: theme.space[3],
        opacity: pressed ? 0.75 : 1,
        borderBottomWidth: 1,
        borderBottomColor: theme.color.border.default,
        gap: theme.space[1],
      })}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.space[3] }}>
        <Text variant="label-md" style={{ flex: 1 }}>
          {line.clientName}
        </Text>
        <Text variant="label-md">{amount}</Text>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: theme.space[2] }}>
        <Text variant="body-sm" color={theme.color.text.secondary} style={{ flex: 1 }}>
          {`${formatLongDate(line.date)} · ${line.label} · ${method}`}
        </Text>
        <Badge label={status.label} tone={status.tone} />
      </View>
    </Pressable>
  );
}
