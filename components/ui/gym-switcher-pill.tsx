import Ionicons from '@expo/vector-icons/Ionicons';
import { useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, View } from 'react-native';

import { AppText } from '@/components/ui/app-text';
import { NeonButton } from '@/components/ui/neon-button';
import type { AppTheme } from '@/constants/app-themes';
import { designTokens } from '@/constants/design-system';
import {
  calculateDistanceMeters,
  formatDistanceMeters,
  formatGymSettingsChips,
  type GymDetectionResult,
} from '@/lib/gyms';
import { triggerSelectionHaptic } from '@/lib/haptics';
import type { WeightUnit } from '@/lib/weight';
import type {
  Gym,
  GymCoordinates,
  GymDetectionStatus,
  GymSelectionMode,
} from '@/types/workout';

import { styles } from './gym-switcher-pill.styles';

const { opacity } = designTokens;

type GymSwitcherPillProps = {
  theme: AppTheme;
  gyms: Gym[];
  activeGym: Gym | null;
  fallbackLocationName?: string | null;
  globalWeightUnit: WeightUnit;
  selectionMode: GymSelectionMode;
  detectionStatus: GymDetectionStatus;
  detectedCoords: GymCoordinates | null;
  detectedDistanceMeters: number | null;
  compact?: boolean;
  onSelectGym: (gymId: string | null) => Promise<void>;
  onDetectGps: () => Promise<GymDetectionResult>;
  onManageGyms: () => void;
};

export function GymSwitcherPill({
  theme,
  gyms,
  activeGym,
  fallbackLocationName,
  globalWeightUnit,
  selectionMode,
  detectionStatus,
  detectedCoords,
  detectedDistanceMeters,
  compact = false,
  onSelectGym,
  onDetectGps,
  onManageGyms,
}: GymSwitcherPillProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [detectHint, setDetectHint] = useState<string | null>(null);

  const displayName = activeGym?.name ?? fallbackLocationName ?? null;
  const isGpsMatched =
    activeGym !== null &&
    selectionMode === 'auto' &&
    detectionStatus === 'matched_gps';

  const statusTagLabel = useMemo(() => {
    if (detectionStatus === 'detecting' || detecting) {
      return 'GPS...';
    }
    if (!displayName) {
      return gyms.length > 0 ? 'SET GYM' : 'ADD GYM';
    }
    if (isGpsMatched) {
      return detectedDistanceMeters !== null
        ? `GPS · ${formatDistanceMeters(detectedDistanceMeters)}`
        : 'GPS';
    }
    if (selectionMode === 'manual') {
      return 'MANUAL';
    }
    if (activeGym?.isDefault) {
      return 'DEFAULT';
    }
    return null;
  }, [
    activeGym?.isDefault,
    detectedDistanceMeters,
    detecting,
    detectionStatus,
    displayName,
    gyms.length,
    isGpsMatched,
    selectionMode,
  ]);

  const handleOpen = () => {
    triggerSelectionHaptic();
    setDetectHint(null);
    if (gyms.length === 0) {
      onManageGyms();
      return;
    }
    setModalOpen(true);
  };

  const handleSelect = async (gymId: string | null) => {
    triggerSelectionHaptic();
    await onSelectGym(gymId);
    setModalOpen(false);
  };

  const handleRedetect = async () => {
    setDetecting(true);
    setDetectHint(null);
    try {
      const result = await onDetectGps();
      if (result.matchedBy === 'gps') {
        setDetectHint(
          `Matched ${result.gym.name} (${formatDistanceMeters(result.distanceMeters)} away).`
        );
      } else if (result.matchedBy === 'default') {
        setDetectHint(`No GPS match nearby — using default gym "${result.gym.name}".`);
      } else {
        setDetectHint('No saved gym matched your current GPS location.');
      }
    } finally {
      setDetecting(false);
    }
  };

  const handleManagePress = () => {
    setModalOpen(false);
    onManageGyms();
  };

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          displayName ? `Active gym ${displayName}. Tap to switch.` : 'Select gym location'
        }
        onPress={handleOpen}
        style={({ pressed }) => [
          styles.pill,
          compact ? styles.pillCompact : null,
          {
            borderColor: activeGym
              ? isGpsMatched
                ? `${theme.palette.accent}80`
                : theme.palette.border
              : theme.palette.border,
            backgroundColor: activeGym
              ? isGpsMatched
                ? `${theme.palette.accent}14`
                : theme.palette.panel
              : theme.palette.panelSoft,
            opacity: pressed ? opacity.pressedSoft : 1,
          },
        ]}
      >
        <View style={styles.pillLeft}>
          <Ionicons
            name={isGpsMatched ? 'navigate' : 'location-outline'}
            size={compact ? 14 : 16}
            color={activeGym ? theme.palette.accent : theme.palette.textMuted}
          />
          <AppText
            variant={compact ? 'micro' : 'label'}
            tone={displayName ? 'primary' : 'muted'}
            numberOfLines={1}
            style={styles.pillName}
          >
            {displayName ?? (gyms.length > 0 ? 'No gym selected' : 'No gyms saved')}
          </AppText>
        </View>

        <View style={styles.pillRight}>
          {activeGym?.settings.weightUnitOverride && !compact ? (
            <View
              style={[
                styles.statusTag,
                {
                  borderColor: theme.palette.border,
                  backgroundColor: theme.palette.panelSoft,
                },
              ]}
            >
              <AppText variant="micro" tone="muted">
                {activeGym.settings.weightUnitOverride.toUpperCase()}
              </AppText>
            </View>
          ) : null}

          {statusTagLabel ? (
            <View
              style={[
                styles.statusTag,
                {
                  borderColor: isGpsMatched
                    ? `${theme.palette.accent}66`
                    : theme.palette.border,
                  backgroundColor: isGpsMatched
                    ? `${theme.palette.accent}22`
                    : theme.palette.panelSoft,
                },
              ]}
            >
              <AppText variant="micro" tone={isGpsMatched ? 'accent' : 'muted'}>
                {statusTagLabel}
              </AppText>
            </View>
          ) : null}

          <Ionicons
            name="chevron-down"
            size={compact ? 13 : 15}
            color={theme.palette.textMuted}
          />
        </View>
      </Pressable>

      <Modal
        visible={modalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setModalOpen(false)}
      >
        <View style={styles.backdrop}>
          <View
            style={[
              styles.modalCard,
              {
                borderColor: theme.palette.border,
                backgroundColor: theme.palette.panel,
              },
            ]}
          >
            <View style={styles.modalHeader}>
              <AppText variant="heading">Select Gym</AppText>
              <Pressable
                hitSlop={8}
                onPress={() => setModalOpen(false)}
                style={({ pressed }) => ({
                  opacity: pressed ? opacity.pressedSoft : 1,
                })}
              >
                <Ionicons name="close" size={20} color={theme.palette.textMuted} />
              </Pressable>
            </View>

            <AppText tone="muted">
              Active gym settings (plates, increments, unit & default templates) auto-load immediately.
            </AppText>

            {detectHint ? (
              <View
                style={[
                  styles.statusBanner,
                  {
                    borderColor: `${theme.palette.accent}55`,
                    backgroundColor: `${theme.palette.accent}14`,
                  },
                ]}
              >
                <Ionicons name="navigate" size={14} color={theme.palette.accent} />
                <AppText variant="micro" tone="accent" style={{ flex: 1 }}>
                  {detectHint}
                </AppText>
              </View>
            ) : null}

            <ScrollView
              bounces={false}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.modalList}
            >
              {gyms.map((gym) => {
                const selected = activeGym?.id === gym.id;
                const distanceMeters =
                  detectedCoords && gym.latitude !== null && gym.longitude !== null
                    ? calculateDistanceMeters(
                        detectedCoords.latitude,
                        detectedCoords.longitude,
                        gym.latitude,
                        gym.longitude
                      )
                    : null;
                const chips = formatGymSettingsChips(gym, globalWeightUnit);

                return (
                  <Pressable
                    key={gym.id}
                    onPress={() => void handleSelect(gym.id)}
                    style={({ pressed }) => [
                      styles.gymRow,
                      {
                        borderColor: selected ? theme.palette.accent : theme.palette.border,
                        backgroundColor: selected
                          ? `${theme.palette.accent}18`
                          : theme.palette.panelSoft,
                        opacity: pressed ? opacity.pressedSoft : 1,
                      },
                    ]}
                  >
                    <View style={styles.gymRowTop}>
                      <View style={styles.gymRowTitleWrap}>
                        <Ionicons
                          name={selected ? 'checkmark-circle' : 'location-outline'}
                          size={16}
                          color={selected ? theme.palette.accent : theme.palette.textMuted}
                        />
                        <AppText
                          variant="label"
                          tone={selected ? 'accent' : 'primary'}
                          numberOfLines={1}
                        >
                          {gym.name}
                        </AppText>
                      </View>
                      {distanceMeters !== null ? (
                        <AppText variant="micro" tone="muted">
                          {formatDistanceMeters(distanceMeters)}
                        </AppText>
                      ) : gym.isDefault ? (
                        <AppText variant="micro" tone="accent">
                          DEFAULT
                        </AppText>
                      ) : null}
                    </View>

                    {chips.length > 0 ? (
                      <View style={styles.chipRow}>
                        {chips.map((chip) => (
                          <View
                            key={chip}
                            style={[
                              styles.chip,
                              {
                                borderColor: theme.palette.border,
                                backgroundColor: theme.palette.panel,
                              },
                            ]}
                          >
                            <AppText variant="micro" tone="muted">
                              {chip}
                            </AppText>
                          </View>
                        ))}
                      </View>
                    ) : null}
                  </Pressable>
                );
              })}

              <Pressable
                onPress={() => void handleSelect(null)}
                style={({ pressed }) => [
                  styles.gymRow,
                  {
                    borderColor: activeGym === null ? theme.palette.accent : theme.palette.border,
                    backgroundColor:
                      activeGym === null ? `${theme.palette.accent}12` : theme.palette.panelSoft,
                    opacity: pressed ? opacity.pressedSoft : 1,
                  },
                ]}
              >
                <View style={styles.gymRowTop}>
                  <View style={styles.gymRowTitleWrap}>
                    <Ionicons
                      name={activeGym === null ? 'checkmark-circle' : 'close-circle-outline'}
                      size={16}
                      color={activeGym === null ? theme.palette.accent : theme.palette.textMuted}
                    />
                    <AppText variant="label" tone={activeGym === null ? 'accent' : 'muted'}>
                      No gym (use global defaults)
                    </AppText>
                  </View>
                </View>
              </Pressable>
            </ScrollView>

            <View style={styles.modalActions}>
              <View style={styles.modalActionRow}>
                <View style={styles.modalActionCell}>
                  <NeonButton
                    title={detecting ? 'Detecting...' : 'Detect GPS'}
                    variant="ghost"
                    disabled={detecting}
                    onPress={() => void handleRedetect()}
                  />
                </View>
                <View style={styles.modalActionCell}>
                  <NeonButton
                    title="Manage Gyms"
                    onPress={handleManagePress}
                  />
                </View>
              </View>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}
