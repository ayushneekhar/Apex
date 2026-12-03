import { useMemo } from "react";
import { Modal, Pressable, View } from "react-native";

import { AppText } from "@/components/ui/app-text";
import { NeonButton } from "@/components/ui/neon-button";
import { NeonInput } from "@/components/ui/neon-input";
import { designTokens } from "@/constants/design-system";
import {
  calculateBarbellPlatesPerSide,
  getEffectiveAvailablePlatesKg,
  getEffectiveBarbellWeightKg,
  getEffectiveMaxWeightKg,
  getEffectiveWeightStepKg,
  inferExerciseEquipmentKind,
} from "@/lib/gyms";
import { triggerSelectionHaptic } from "@/lib/haptics";
import {
  formatWeightFromKg,
  formatWeightInputFromKg,
  parseWeightInputToKg,
} from "@/lib/weight";

import { WEIGHT_KEYBOARD_TYPE } from "../constants";
import type { WorkoutsScreenController } from "../hooks/use-workouts-screen-controller";
import type { CustomWeightApplyScope } from "../types";
import { ErrorNotice } from "./common/ErrorNotice";
import { styles } from "./SessionModal.styles";

const { opacity } = designTokens;

const weightApplyScopeOptions: {
  label: string;
  description: string;
  value: CustomWeightApplyScope;
}[] = [
  { label: "This", description: "current set only", value: "current" },
  { label: "This + next", description: "remaining sets", value: "remaining" },
  { label: "Every set", description: "all sets in exercise", value: "all" },
];

export function EditCustomSetModal({
  controller,
}: {
  controller: WorkoutsScreenController;
}) {
  const { theme, effectiveWeightUnit, activeGym, customSetEntry } = controller;
  const exerciseName = customSetEntry?.exerciseName ?? "";

  const equipmentContext = useMemo(() => {
    const kind = inferExerciseEquipmentKind(exerciseName);
    const stepKg = getEffectiveWeightStepKg(activeGym, exerciseName, effectiveWeightUnit);
    const maxWeightKg = getEffectiveMaxWeightKg(activeGym, exerciseName);
    const parsedWeightKg = parseWeightInputToKg(
      controller.customSetWeightInput.trim(),
      effectiveWeightUnit
    );
    const showBarbellPlates =
      kind === "barbell" &&
      parsedWeightKg !== null &&
      parsedWeightKg > 0 &&
      (activeGym === null ||
        activeGym.settings.equipment.barbellWeightKg !== null ||
        (activeGym.settings.equipment.availablePlatesKg !== null &&
          activeGym.settings.equipment.availablePlatesKg.length > 0));

    const plateBreakdown = showBarbellPlates
      ? calculateBarbellPlatesPerSide(
          parsedWeightKg,
          getEffectiveBarbellWeightKg(activeGym, effectiveWeightUnit),
          getEffectiveAvailablePlatesKg(activeGym, effectiveWeightUnit)
        )
      : null;

    const exceedsMax =
      maxWeightKg !== null &&
      parsedWeightKg !== null &&
      Math.abs(parsedWeightKg) > maxWeightKg + 0.01;

    return {
      kind,
      stepKg,
      maxWeightKg,
      parsedWeightKg,
      plateBreakdown,
      exceedsMax,
    };
  }, [
    activeGym,
    controller.customSetWeightInput,
    effectiveWeightUnit,
    exerciseName,
  ]);

  const applyWeightKg = (nextWeightKg: number) => {
    triggerSelectionHaptic();
    controller.setCustomSetWeightInput(
      formatWeightInputFromKg(nextWeightKg, effectiveWeightUnit)
    );
    controller.clearCustomSetError();
  };

  const nudgeWeight = (multiplier: number) => {
    const baseKg = equipmentContext.parsedWeightKg ?? customSetEntry?.actualWeightKg ?? 0;
    const nextKg = Math.round((baseKg + equipmentContext.stepKg * multiplier) * 1000) / 1000;
    applyWeightKg(nextKg);
  };

  const stepLabel = formatWeightFromKg(equipmentContext.stepKg, effectiveWeightUnit);
  const doubleStepLabel = formatWeightFromKg(
    equipmentContext.stepKg * 2,
    effectiveWeightUnit
  );

  return (
    <Modal
      visible={controller.customSetId !== null}
      transparent
      animationType="fade"
      onRequestClose={controller.closeCustomSetModal}
    >
      <View style={styles.backdrop}>
        <View
          style={[
            styles.card,
            {
              borderColor: theme.palette.border,
              backgroundColor: theme.palette.panel,
            },
          ]}
        >
          <AppText variant="heading">
            {controller.customSetEditMode === "reps"
              ? "Edit Reps"
              : "Edit Weight"}
          </AppText>
          <AppText tone="muted">
            {controller.customSetEditMode === "reps"
              ? "Set a custom rep count for this set."
              : activeGym
                ? `Adjust working weight (${activeGym.name} equipment loaded).`
                : "Adjust the working weight for this set."}
          </AppText>

          {controller.customSetEditMode === "reps" ? (
            <NeonInput
              label="Reps"
              keyboardType="number-pad"
              value={controller.customSetRepsInput}
              onChangeText={(value) => {
                controller.setCustomSetRepsInput(value);
                controller.clearCustomSetError();
              }}
            />
          ) : (
            <>
              <NeonInput
                label="Weight"
                keyboardType={WEIGHT_KEYBOARD_TYPE}
                value={controller.customSetWeightInput}
                onChangeText={(value) => {
                  controller.setCustomSetWeightInput(value);
                  controller.clearCustomSetError();
                }}
                suffix={effectiveWeightUnit}
              />

              <View style={styles.stepRow}>
                {(
                  [
                    { label: `-${doubleStepLabel}`, mult: -2 },
                    { label: `-${stepLabel}`, mult: -1 },
                    { label: `+${stepLabel}`, mult: 1 },
                    { label: `+${doubleStepLabel}`, mult: 2 },
                  ] as const
                ).map((btn) => (
                  <Pressable
                    key={btn.label}
                    onPress={() => nudgeWeight(btn.mult)}
                    style={({ pressed }) => [
                      styles.stepButton,
                      {
                        borderColor: theme.palette.border,
                        backgroundColor: theme.palette.panelSoft,
                        opacity: pressed ? opacity.pressedSoft : 1,
                      },
                    ]}
                  >
                    <AppText variant="micro" tone="accent">
                      {btn.label}
                    </AppText>
                  </Pressable>
                ))}
              </View>

              {equipmentContext.plateBreakdown ? (
                <View
                  style={[
                    styles.plateCard,
                    {
                      borderColor: equipmentContext.plateBreakdown.exact
                        ? theme.palette.border
                        : `${theme.palette.accent}66`,
                      backgroundColor: theme.palette.panelSoft,
                    },
                  ]}
                >
                  <View style={styles.plateCardHeader}>
                    <AppText variant="micro" tone="muted">
                      Bar {formatWeightFromKg(equipmentContext.plateBreakdown.barbellWeightKg, effectiveWeightUnit)} · Per side
                    </AppText>
                    {!equipmentContext.plateBreakdown.exact ? (
                      <Pressable
                        onPress={() =>
                          applyWeightKg(
                            equipmentContext.plateBreakdown!.achievableTotalKg
                          )
                        }
                        style={({ pressed }) => [
                          styles.plateSnapPill,
                          {
                            borderColor: theme.palette.accent,
                            backgroundColor: `${theme.palette.accent}20`,
                            opacity: pressed ? opacity.pressedSoft : 1,
                          },
                        ]}
                      >
                        <AppText variant="micro" tone="accent">
                          Snap to{" "}
                          {formatWeightFromKg(
                            equipmentContext.plateBreakdown.achievableTotalKg,
                            effectiveWeightUnit
                          )}
                        </AppText>
                      </Pressable>
                    ) : null}
                  </View>
                  <AppText variant="micro" tone="primary">
                    {equipmentContext.plateBreakdown.belowBar
                      ? `Below empty bar (${formatWeightFromKg(equipmentContext.plateBreakdown.barbellWeightKg, effectiveWeightUnit)})`
                      : equipmentContext.plateBreakdown.perSideKg.length === 0
                        ? "Empty barbell (no plates)"
                        : equipmentContext.plateBreakdown.perSideKg
                            .map((plateKg) =>
                              formatWeightInputFromKg(plateKg, effectiveWeightUnit)
                            )
                            .join(" + ") + ` ${effectiveWeightUnit}`}
                  </AppText>
                </View>
              ) : null}

              {equipmentContext.exceedsMax && equipmentContext.maxWeightKg !== null ? (
                <View
                  style={[
                    styles.plateCard,
                    {
                      borderColor: `${theme.palette.danger}66`,
                      backgroundColor: theme.palette.panelSoft,
                    },
                  ]}
                >
                  <View style={styles.plateCardHeader}>
                    <AppText variant="micro" tone="danger">
                      Exceeds gym max (
                      {formatWeightFromKg(
                        equipmentContext.maxWeightKg,
                        effectiveWeightUnit
                      )}
                      )
                    </AppText>
                    <Pressable
                      onPress={() =>
                        applyWeightKg(
                          (equipmentContext.parsedWeightKg ?? 1) < 0
                            ? -equipmentContext.maxWeightKg!
                            : equipmentContext.maxWeightKg!
                        )
                      }
                      style={({ pressed }) => [
                        styles.plateSnapPill,
                        {
                          borderColor: theme.palette.danger,
                          opacity: pressed ? opacity.pressedSoft : 1,
                        },
                      ]}
                    >
                      <AppText variant="micro" tone="danger">
                        Cap
                      </AppText>
                    </Pressable>
                  </View>
                </View>
              ) : null}

              <View style={styles.scopeTabs}>
                {weightApplyScopeOptions.map((option) => {
                  const isSelected =
                    option.value === controller.customWeightApplyScope;

                  return (
                    <Pressable
                      key={option.value}
                      onPress={() =>
                        controller.setCustomWeightApplyScope(option.value)
                      }
                      style={[
                        styles.scopeTab,
                        {
                          borderColor: isSelected
                            ? theme.palette.accent
                            : theme.palette.border,
                          backgroundColor: isSelected
                            ? theme.palette.accent
                            : theme.palette.panelSoft,
                        },
                      ]}
                    >
                      <AppText
                        variant="label"
                        style={{
                          color: isSelected
                            ? theme.palette.accentContrast
                            : theme.palette.textMuted,
                        }}
                      >
                        {option.label}
                      </AppText>
                    </Pressable>
                  );
                })}
              </View>

              <AppText variant="micro" tone="muted" style={styles.scopeHint}>
                {
                  weightApplyScopeOptions.find(
                    (option) =>
                      option.value === controller.customWeightApplyScope
                  )?.description
                }
              </AppText>
            </>
          )}

          {controller.customSetError ? (
            <ErrorNotice message={controller.customSetError} />
          ) : null}

          <View style={styles.actions}>
            <View style={styles.actionCell}>
              <NeonButton
                title="Cancel"
                variant="ghost"
                onPress={controller.closeCustomSetModal}
              />
            </View>
            <View style={styles.actionCell}>
              <NeonButton
                title="Save"
                onPress={() => void controller.saveCustomSetValues()}
              />
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}
