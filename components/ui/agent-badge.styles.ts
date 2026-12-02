import { StyleSheet } from 'react-native';

import { designTokens } from '@/constants/design-system';

const { border, radii, spacing } = designTokens;

export const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    borderWidth: border.thin,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxxs,
    alignSelf: 'flex-start',
  },
  badgeCompact: {
    paddingHorizontal: spacing.xs,
    paddingVertical: 1,
  },
  filterTrack: {
    flexDirection: 'row',
    borderWidth: border.thin,
    borderRadius: radii.xl,
    padding: spacing.xxs,
    gap: spacing.xxs,
  },
  filterOption: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.lg,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    flexDirection: 'row',
    gap: spacing.xxs,
  },
});
