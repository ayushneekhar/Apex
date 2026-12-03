import { StyleSheet } from 'react-native';

import { designTokens } from '@/constants/design-system';

const { border, layout, radii, sizes, spacing } = designTokens;

export const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    paddingHorizontal: layout.screenHorizontalInset,
    gap: spacing.lg,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  backButton: {
    width: sizes.iconButton,
    height: sizes.iconButton,
    borderRadius: radii.pill,
    borderWidth: border.thin,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hero: {
    borderWidth: border.thin,
    borderRadius: radii.hero,
    padding: spacing.xxxl,
    gap: spacing.sm,
  },
  actionRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  actionCell: {
    flex: 1,
  },
  gpsBanner: {
    borderWidth: border.thin,
    borderRadius: radii.xl,
    padding: spacing.lg,
    gap: spacing.xs,
  },
  gpsBannerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  emptyCard: {
    borderWidth: border.thin,
    borderRadius: radii.card,
    padding: spacing.xxxl,
    gap: spacing.sm,
  },
  gymCard: {
    borderWidth: border.thin,
    borderRadius: radii.card,
    padding: spacing.xxl,
    gap: spacing.md,
  },
  gymHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  gymTitleWrap: {
    flex: 1,
    gap: spacing.xs,
  },
  gymTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  badge: {
    borderWidth: border.thin,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.md,
  },
  metaItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  chip: {
    borderWidth: border.thin,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
  },
  cardActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    flexWrap: 'wrap',
  },
  cardActionCell: {
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 88,
  },
});
