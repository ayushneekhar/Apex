import { StyleSheet } from 'react-native';

import { designTokens } from '@/constants/design-system';

const { border, overlay, radii, spacing } = designTokens;

export const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    borderWidth: border.thin,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  pillCompact: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  pillLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flex: 1,
    minWidth: 0,
  },
  pillName: {
    flexShrink: 1,
  },
  pillRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  statusTag: {
    borderWidth: border.thin,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.xs,
    paddingVertical: 1,
  },
  backdrop: {
    flex: 1,
    backgroundColor: overlay.modalBackdrop,
    justifyContent: 'center',
    padding: spacing.xxl,
  },
  modalCard: {
    borderWidth: border.thin,
    borderRadius: radii.card,
    padding: spacing.xxl,
    gap: spacing.md,
    maxHeight: '82%',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  modalList: {
    gap: spacing.sm,
  },
  gymRow: {
    borderWidth: border.thin,
    borderRadius: radii.xl,
    padding: spacing.lg,
    gap: spacing.xs,
  },
  gymRowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  gymRowTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flex: 1,
    minWidth: 0,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: spacing.xxxs,
  },
  chip: {
    borderWidth: border.thin,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.xs,
    paddingVertical: 2,
  },
  modalActions: {
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  modalActionRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  modalActionCell: {
    flex: 1,
  },
  statusBanner: {
    borderWidth: border.thin,
    borderRadius: radii.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
});
