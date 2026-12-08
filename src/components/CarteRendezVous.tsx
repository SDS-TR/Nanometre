import { View } from 'react-native';
import { formatCad, formatLongDate, formatTimeRange, quoteCancellation, zonedDateTime } from '../domain';
import { useTheme } from '../theme';
import type { BookingView } from '../data/types';
import { Badge } from './Badge';
import { Button } from './Button';
import { RatingStars } from './RatingStars';
import { Text } from './Text';

const labels = {
  confirme: { label: 'Confirmé', tone: 'success' },
  en_attente_paiement: { label: 'À confirmer', tone: 'warning' },
  honore: { label: 'Honoré', tone: 'neutral' },
  annule: { label: 'Annulé', tone: 'neutral' },
  annule_tardif: { label: 'Annulé · frais', tone: 'warning' },
} as const;

export function CarteRendezVous({
  booking,
  onCancel,
  onPay,
  onReschedule,
  rescheduleHint,
  onReview,
}: {
  booking: BookingView;
  onCancel?: () => void;
  onPay?: () => void;
  onReschedule?: () => void;
  rescheduleHint?: string;
  onReview?: () => void;
}) {
  const theme = useTheme();
  const badge = booking.paymentStatus === 'a_encaisser' && booking.status === 'confirme'
    ? { label: 'À payer au salon', tone: 'info' as const }
    : labels[booking.status];
  const startsAt = zonedDateTime(booking.date, booking.startMinute);
  const quote = quoteCancellation({
    startsAt,
    now: new Date(),
    preTaxCents: booking.priceCents,
    totalCents: booking.totalCents,
    paymentMethod: booking.paymentMethod,
    paymentStatus: booking.paymentStatus,
    status: booking.status,
  });
  return (
    <View
      style={{
        backgroundColor: theme.color.bg.elevated,
        borderRadius: theme.radius.lg,
        borderWidth: 1,
        borderColor: theme.color.border.default,
        padding: theme.space[4],
        gap: theme.space[3],
      }}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.space[2] }}>
        <Text variant="label-md" style={{ flex: 1 }}>
          {formatLongDate(booking.date)}
        </Text>
        <Badge label={badge.label} tone={badge.tone} />
      </View>
      <Text variant="heading-sm">{booking.serviceName}</Text>
      <Text variant="body-sm" color={theme.color.text.secondary}>
        {booking.barberName} · {formatTimeRange(booking.startMinute, booking.startMinute + booking.durationMinutes)}
      </Text>
      <Text variant="label-md" color={theme.color.accent.default}>
        {formatCad(booking.totalCents)}
      </Text>
      {booking.feeCents > 0 ? (
        <Text variant="caption" color={theme.color.text.muted}>
          Frais d’annulation tardive {formatCad(booking.feeCents)} (TPS {formatCad(booking.feeGstCents)}, TVQ {formatCad(booking.feeQstCents)} incluses)
        </Text>
      ) : null}
      {rescheduleHint ? (
        <Text variant="body-sm" color={theme.color.text.secondary}>
          {rescheduleHint}
        </Text>
      ) : null}
      {onReschedule ? (
        <Button
          label="Modifier"
          fullWidth
          onPress={onReschedule}
          accessibilityLabel={`Modifier le rendez-vous du ${formatLongDate(booking.date)}, ${booking.serviceName}`}
        />
      ) : null}
      {booking.reviewed ? (
        <View style={{ gap: theme.space[1] }}>
          <Text variant="body-sm" color={theme.color.text.secondary}>
            Tu as noté cette visite.
          </Text>
          <RatingStars value={booking.reviewStars ?? 0} label="Ta note" />
        </View>
      ) : null}
      {booking.status === 'honore' && !booking.reviewed && onReview ? (
        <Button label="Noter la visite" onPress={onReview} accessibilityLabel={`Noter la visite du ${formatLongDate(booking.date)}`} />
      ) : null}
      {quote.allowed && onCancel ? <Button label="Annuler" variant="secondary" fullWidth onPress={onCancel} /> : null}
      {booking.status === 'en_attente_paiement' && onPay ? <Button label="Confirmer au salon" onPress={onPay} /> : null}
    </View>
  );
}
