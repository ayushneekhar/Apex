import { StyleSheet } from 'react-native';

import { designTokens } from '@/constants/design-system';

const { border, radii, spacing } = designTokens;

export const styles = StyleSheet.create({
  card: {
    borderWidth: border.thin,
    borderRadius: radii.panel,
    padding: spacing.xl,
    gap: spacing.md,
  },
  toggleRow: {
    borderWidth: border.thin,
    borderRadius: radii.lg,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.md,
  },
  toggleTextWrap: {
    flex: 1,
    gap: spacing.xxs,
  },
  fieldStack: {
    gap: spacing.md,
  },
  actionStack: {
    gap: spacing.sm,
  },
});
