import { useEffect, useState } from 'react';
import {
  View,
  TouchableOpacity,
  StyleSheet,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { supabase } from '@/lib/supabase';
import { takeRecoveryPass } from '@/lib/password-recovery';
import { Text, TextInput } from '@/components/ui/text';
import { text } from '@/constants/typography';
import { shared } from '@/styles/shared';
import { colors } from '@/constants/colors';

export default function ResetPasswordScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const { code } = useLocalSearchParams<{ code?: string }>();
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);

  // The emailed link opens this screen with ?code= while app/_layout.tsx is still
  // redeeming it. That then reopens the screen without the code, with a pass, or
  // leaves it if the code is no good. So wait while there's a code.
  useEffect(() => {
    if (code) return;
    const valid = takeRecoveryPass();
    setAllowed(prev => prev || valid);
  }, [code]);

  async function handleSave() {
    if (newPassword.length < 8) {
      Alert.alert(t('resetPassword.tooShort'), t('resetPassword.passwordTooShort'));
      return;
    }
    if (newPassword !== confirmPassword) {
      Alert.alert(t('resetPassword.mismatch'), t('resetPassword.passwordMismatch'));
      return;
    }
    setLoading(true);
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) {
      setLoading(false);
      Alert.alert(t('resetPassword.errorTitle'), error.message);
      return;
    }
    // Revoke any other active sessions so a stolen refresh token can't
    // outlive the password reset.
    await supabase.auth.signOut({ scope: 'others' });
    setLoading(false);
    Alert.alert(t('resetPassword.success'), t('resetPassword.successMessage'), [
      { text: 'OK', onPress: () => router.replace('/(tabs)') },
    ]);
  }

  if (allowed === false) return <Redirect href="/(tabs)" />;
  if (!allowed) {
    return (
      <View style={shared.centered}>
        <ActivityIndicator size="large" color={colors.brand} />
      </View>
    );
  }

  const disabled = loading || newPassword.length === 0 || confirmPassword.length === 0;

  return (
    <KeyboardAwareScrollView
      style={shared.container}
      contentContainerStyle={styles.inner}
      keyboardShouldPersistTaps="handled"
      bottomOffset={24}
    >
      <Text style={shared.title}>{t('resetPassword.title')}</Text>
      <Text style={[shared.subtitle, styles.subtitleNarrow]}>{t('resetPassword.subtitle')}</Text>

      <Text style={shared.label}>{t('resetPassword.newPassword')}</Text>
      <TextInput
        style={shared.input}
        placeholder={t('resetPassword.newPasswordPlaceholder')}
        placeholderTextColor="#9CA3AF"
        value={newPassword}
        onChangeText={setNewPassword}
        secureTextEntry
        textContentType="newPassword"
        autoFocus
      />

      <Text style={shared.label}>{t('resetPassword.confirmPassword')}</Text>
      <TextInput
        style={shared.input}
        placeholder={t('resetPassword.confirmPasswordPlaceholder')}
        placeholderTextColor="#9CA3AF"
        value={confirmPassword}
        onChangeText={setConfirmPassword}
        secureTextEntry
        textContentType="newPassword"
        returnKeyType="done"
        onSubmitEditing={handleSave}
      />

      <TouchableOpacity
        style={[shared.button, disabled && shared.buttonDisabled]}
        onPress={handleSave}
        disabled={disabled}
      >
        {loading
          ? <ActivityIndicator color="#fff" />
          : <Text style={shared.buttonText}>{t('resetPassword.saveButton')}</Text>
        }
      </TouchableOpacity>
    </KeyboardAwareScrollView>
  );
}

const styles = StyleSheet.create({
  inner: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  subtitleNarrow: {
    ...text.body,
    lineHeight: 22,
  },
});
