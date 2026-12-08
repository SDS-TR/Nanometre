import { Star } from 'lucide-react-native';
import { Pressable, View } from 'react-native';
import { formatRating } from '../domain';
import { useTheme } from '../theme';
import { Text } from './Text';

type Props = {
  value: number;
  count?: number;
  size?: number;
  /** Quand il est fourni, chaque étoile devient un bouton (1 à 5). */
  onChange?: (value: number) => void;
  label?: string;
};

export function RatingStars({ value, count, size = 14, onChange, label = 'Note' }: Props) {
  const theme = useTheme();
  const stars = Array.from({ length: 5 }, (_, index) => {
    const star = index + 1;
    const filled = onChange ? value >= star : value >= star - 0.25;
    return (
      <Star
        key={star}
        size={onChange ? 28 : size}
        color={filled ? theme.color.accent.default : theme.color.border.strong}
        fill={filled ? theme.color.accent.default : 'transparent'}
      />
    );
  });
  if (!onChange) {
    return (
      <View
        accessible
        accessibilityLabel={`${label}, ${formatRating(value)} sur 5${count != null ? `, ${count} avis` : ''}`}
        style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[1] }}
      >
        {stars}
        <Text variant="label-sm" color={theme.color.text.secondary}>
          {formatRating(value)}
          {count != null ? ` (${count})` : ''}
        </Text>
      </View>
    );
  }
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[1] }}>
      {Array.from({ length: 5 }, (_, index) => {
        const star = index + 1;
        const selected = value === star;
        const filled = value >= star;
        return (
          <Pressable
            key={star}
            accessibilityRole="radio"
            accessibilityLabel={star === 1 ? '1 étoile' : `${star} étoiles`}
            accessibilityState={{ selected }}
            onPress={() => onChange(star)}
            hitSlop={4}
            style={{
              minWidth: theme.touchTarget.min,
              minHeight: theme.touchTarget.min,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: theme.radius.md,
              borderWidth: selected ? 2 : 1,
              borderColor: selected ? theme.color.focus.ring : 'transparent',
            }}
          >
            <Star
              size={28}
              color={filled ? theme.color.accent.default : theme.color.border.strong}
              fill={filled ? theme.color.accent.default : 'transparent'}
            />
          </Pressable>
        );
      })}
    </View>
  );
}
