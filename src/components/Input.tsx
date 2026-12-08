import { useState } from 'react';
import { TextInput, View } from 'react-native';
import { useTheme } from '../theme';
import { Text } from './Text';

type Props = {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  error?: string;
  secureTextEntry?: boolean;
  keyboardType?: 'default' | 'email-address' | 'phone-pad' | 'number-pad' | 'decimal-pad';
  autoCapitalize?: 'none' | 'words' | 'sentences' | 'characters';
  autoComplete?: 'email' | 'current-password' | 'new-password' | 'name' | 'off' | 'one-time-code' | 'tel';
  textContentType?: 'emailAddress' | 'password' | 'newPassword' | 'name' | 'none' | 'oneTimeCode' | 'telephoneNumber';
  returnKeyType?: 'done' | 'next' | 'go';
  onSubmitEditing?: () => void;
  disabled?: boolean;
  accessibilityHint?: string;
  multiline?: boolean;
  maxLength?: number;
};

export function Input({
  label,
  value,
  onChangeText,
  placeholder,
  error,
  secureTextEntry,
  keyboardType = 'default',
  autoCapitalize = 'sentences',
  autoComplete,
  textContentType,
  returnKeyType,
  onSubmitEditing,
  disabled = false,
  accessibilityHint,
  multiline = false,
  maxLength,
}: Props) {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: theme.space[2] }}>
      <Text variant="label-sm" color={theme.color.text.secondary}>
        {label}
      </Text>
      <TextInput
        accessibilityLabel={label}
        accessibilityHint={accessibilityHint}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={theme.color.text.muted}
        secureTextEntry={secureTextEntry}
        keyboardType={keyboardType}
        autoCapitalize={autoCapitalize}
        autoComplete={autoComplete}
        textContentType={textContentType}
        returnKeyType={returnKeyType}
        onSubmitEditing={onSubmitEditing}
        editable={!disabled}
        multiline={multiline}
        maxLength={maxLength}
        numberOfLines={multiline ? 4 : undefined}
        textAlignVertical={multiline ? 'top' : 'center'}
        autoCorrect={multiline}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={{
          minHeight: multiline ? 120 : theme.controlHeight.md,
          borderRadius: theme.radius.md,
          paddingHorizontal: theme.space[4],
          paddingVertical: multiline ? theme.space[3] : 0,
          backgroundColor: disabled ? theme.color.bg.sunken : theme.color.bg.elevated,
          color: disabled ? theme.color.text.muted : theme.color.text.primary,
          borderWidth: focused ? 2 : 1,
          borderColor: error ? theme.color.error.default : focused ? theme.color.focus.ring : theme.color.border.default,
          fontFamily: theme.font.family.body,
          fontSize: theme.typography.body.md.fontSize,
        }}
      />
      {error ? (
        <Text variant="caption" color={theme.color.error.default} accessibilityRole="alert" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
}
