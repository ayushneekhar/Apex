import { StyleSheet } from "react-native";

import { designTokens } from "@/constants/design-system";

const { border, overlay, radii, spacing } = designTokens;

export const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: overlay.modalBackdrop,
    justifyContent: "center",
    paddingHorizontal: spacing.xxxl,
  },
  card: {
    borderWidth: border.thin,
    borderRadius: radii.panel,
    padding: spacing.xl,
    gap: spacing.lg,
  },
  fieldRow: {
    flexDirection: "row",
    gap: spacing.md,
  },
  fieldCell: {
    flex: 1,
  },
  actions: {
    flexDirection: "row",
    gap: spacing.sm,
  },
  actionCell: {
    flex: 1,
  },
  actionStack: {
    gap: spacing.sm,
  },
  scopeTabs: {
    flexDirection: "row",
    gap: spacing.xs,
  },
  scopeTab: {
    flex: 1,
    borderWidth: border.thin,
    borderRadius: radii.pill,
    paddingVertical: spacing.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  scopeHint: {
    marginTop: -spacing.xxs,
  },
  exerciseChipContainer: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  exerciseChip: {
    borderWidth: border.thin,
    borderRadius: radii.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  modalScrollContent: {
    gap: spacing.lg,
  },
  noteInput: {
    minHeight: 88,
    textAlignVertical: "top",
  },
  stepRow: {
    flexDirection: "row",
    gap: spacing.xs,
  },
  stepButton: {
    flex: 1,
    borderWidth: border.thin,
    borderRadius: radii.lg,
    paddingVertical: spacing.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  plateCard: {
    borderWidth: border.thin,
    borderRadius: radii.lg,
    padding: spacing.md,
    gap: spacing.xs,
  },
  plateCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  plateSnapPill: {
    borderWidth: border.thin,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
  },
});
