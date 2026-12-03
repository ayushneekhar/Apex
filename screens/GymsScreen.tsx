import Ionicons from '@expo/vector-icons/Ionicons';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/app-text';
import { NeonButton } from '@/components/ui/neon-button';
import { NeonGridBackground } from '@/components/ui/neon-grid-background';
import { designTokens } from '@/constants/design-system';
import { useAppTheme } from '@/hooks/use-app-theme';
import {
  calculateDistanceMeters,
  formatDistanceMeters,
  formatGymSettingsChips,
} from '@/lib/gyms';
import { isLocationModuleAvailable } from '@/lib/location';
import { useAppStore } from '@/store/use-app-store';
import type { RootStackParamList } from '@/types/navigation';
import type { Gym } from '@/types/workout';

import { styles } from './GymsScreen.styles';

type GymsNavigationProp = NativeStackNavigationProp<RootStackParamList, 'Gyms'>;

export default function GymsScreen() {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<GymsNavigationProp>();
  const { layout, opacity } = designTokens;

  const gyms = useAppStore((state) => state.gyms);
  const settings = useAppStore((state) => state.settings);
  const mutating = useAppStore((state) => state.mutating);
  const detectedCoords = useAppStore((state) => state.detectedCoords);
  const gymDetectionStatus = useAppStore((state) => state.gymDetectionStatus);
  const setDefaultGym = useAppStore((state) => state.setDefaultGym);
  const removeGym = useAppStore((state) => state.removeGym);
  const detectCurrentGym = useAppStore((state) => state.detectCurrentGym);

  const [testingGps, setTestingGps] = useState(false);
  const [gpsStatusMessage, setGpsStatusMessage] = useState<string | null>(null);
  const [gpsStatusTone, setGpsStatusTone] = useState<'accent' | 'muted' | 'danger'>('muted');

  const locationAvailable = useMemo(() => isLocationModuleAvailable(), []);

  const handleTestDetection = async () => {
    setTestingGps(true);
    setGpsStatusMessage(null);
    try {
      const result = await detectCurrentGym({ requestPermission: true, force: true });
      const latestStatus = useAppStore.getState().gymDetectionStatus;
      if (result.matchedBy === 'gps') {
        setGpsStatusTone('accent');
        setGpsStatusMessage(
          `Detected "${result.gym.name}" (${formatDistanceMeters(result.distanceMeters)} from center, radius ${result.gym.radiusMeters}m).`
        );
      } else if (latestStatus === 'permission_denied') {
        setGpsStatusTone('danger');
        setGpsStatusMessage(
          'Location permission denied. Enable foreground location in system settings to use GPS auto-detection.'
        );
      } else if (latestStatus === 'services_disabled') {
        setGpsStatusTone('danger');
        setGpsStatusMessage('Location services (GPS) are turned off on this device.');
      } else if (latestStatus === 'unavailable') {
        setGpsStatusTone('danger');
        setGpsStatusMessage(
          'GPS module is unavailable on this binary. Install the latest APK release.'
        );
      } else if (result.matchedBy === 'default') {
        setGpsStatusTone('muted');
        setGpsStatusMessage(
          `No GPS gym within range — falling back to default gym "${result.gym.name}".`
        );
      } else {
        setGpsStatusTone('muted');
        setGpsStatusMessage('No saved gym matched your current GPS position.');
      }
    } finally {
      setTestingGps(false);
    }
  };

  const handleDeleteGym = (gym: Gym) => {
    Alert.alert(
      'Delete gym?',
      `Delete "${gym.name}"? Your past workout history will keep its logged location name.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            void removeGym(gym.id);
          },
        },
      ]
    );
  };

  return (
    <View style={[styles.screen, { backgroundColor: theme.palette.background }]}>
      <NeonGridBackground />

      <ScrollView
        bounces={false}
        alwaysBounceVertical={false}
        overScrollMode="never"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: insets.top + layout.screenTopInset,
            paddingBottom: insets.bottom + layout.screenBottomInset,
          },
        ]}
      >
        <View style={styles.topBar}>
          <Pressable
            onPress={() => navigation.goBack()}
            hitSlop={8}
            style={({ pressed }) => [
              styles.backButton,
              {
                borderColor: theme.palette.border,
                backgroundColor: theme.palette.panel,
                opacity: pressed ? opacity.pressedSoft : 1,
              },
            ]}
          >
            <Ionicons
              name="chevron-back"
              size={designTokens.sizes.iconSmall}
              color={theme.palette.textPrimary}
            />
          </Pressable>
          <AppText variant="micro" tone="muted">
            Gyms & Locations
          </AppText>
        </View>

        <View
          style={[
            styles.hero,
            {
              borderColor: theme.palette.border,
              backgroundColor: theme.palette.panel,
            },
          ]}
        >
          <AppText variant="display">Gyms</AppText>
          <AppText tone="muted">
            Save your training spots with GPS coordinates, detection radius, equipment weights, and default templates. Apex auto-detects where you are when you train.
          </AppText>

          <View style={styles.actionRow}>
            <View style={styles.actionCell}>
              <NeonButton
                title="Add Gym"
                onPress={() => navigation.navigate('GymEditor')}
                disabled={mutating}
              />
            </View>
            {gyms.length > 0 ? (
              <View style={styles.actionCell}>
                <NeonButton
                  title={testingGps ? 'Detecting...' : 'Detect GPS'}
                  variant="ghost"
                  onPress={() => void handleTestDetection()}
                  disabled={testingGps || mutating}
                />
              </View>
            ) : null}
          </View>
        </View>

        {!locationAvailable ? (
          <View
            style={[
              styles.gpsBanner,
              {
                borderColor: `${theme.palette.danger}66`,
                backgroundColor: theme.palette.panel,
              },
            ]}
          >
            <View style={styles.gpsBannerRow}>
              <Ionicons name="warning-outline" size={16} color={theme.palette.danger} />
              <AppText variant="label" tone="danger">
                GPS Requires Updated App Binary
              </AppText>
            </View>
            <AppText tone="muted">
              You can still manage gyms, enter coordinates manually, and switch gyms anytime. Install the latest APK release to enable live GPS auto-detection.
            </AppText>
          </View>
        ) : null}

        {gpsStatusMessage ? (
          <View
            style={[
              styles.gpsBanner,
              {
                borderColor:
                  gpsStatusTone === 'accent'
                    ? `${theme.palette.accent}66`
                    : gpsStatusTone === 'danger'
                      ? `${theme.palette.danger}66`
                      : theme.palette.border,
                backgroundColor: theme.palette.panel,
              },
            ]}
          >
            <View style={styles.gpsBannerRow}>
              <Ionicons
                name={gpsStatusTone === 'danger' ? 'alert-circle-outline' : 'navigate'}
                size={15}
                color={
                  gpsStatusTone === 'accent'
                    ? theme.palette.accent
                    : gpsStatusTone === 'danger'
                      ? theme.palette.danger
                      : theme.palette.textMuted
                }
              />
              <AppText variant="micro" tone={gpsStatusTone}>
                GPS Check ({gymDetectionStatus.replace(/_/g, ' ')})
              </AppText>
            </View>
            <AppText tone="muted">{gpsStatusMessage}</AppText>
          </View>
        ) : null}

        {gyms.length === 0 ? (
          <View
            style={[
              styles.emptyCard,
              {
                borderColor: theme.palette.border,
                backgroundColor: theme.palette.panel,
              },
            ]}
          >
            <AppText variant="heading">No gyms saved yet</AppText>
            <AppText tone="muted">
              Add your home gym, commercial gym, or travel spot to log locations on workouts and auto-load bar weight, available plates, dumbbell/cable steps, and default templates.
            </AppText>
          </View>
        ) : (
          gyms.map((gym) => {
            const hasCoords = gym.latitude !== null && gym.longitude !== null;
            const distance =
              hasCoords && detectedCoords
                ? calculateDistanceMeters(
                    detectedCoords.latitude,
                    detectedCoords.longitude,
                    gym.latitude!,
                    gym.longitude!
                  )
                : null;
            const chips = formatGymSettingsChips(gym, settings.weightUnit);

            return (
              <View
                key={gym.id}
                style={[
                  styles.gymCard,
                  {
                    borderColor: gym.isDefault
                      ? `${theme.palette.accent}66`
                      : theme.palette.border,
                    backgroundColor: theme.palette.panel,
                  },
                ]}
              >
                <View style={styles.gymHeader}>
                  <View style={styles.gymTitleWrap}>
                    <View style={styles.gymTitleRow}>
                      <AppText variant="heading">{gym.name}</AppText>
                      {gym.isDefault ? (
                        <View
                          style={[
                            styles.badge,
                            {
                              borderColor: theme.palette.accent,
                              backgroundColor: `${theme.palette.accent}20`,
                            },
                          ]}
                        >
                          <AppText variant="micro" tone="accent">
                            DEFAULT
                          </AppText>
                        </View>
                      ) : null}
                    </View>

                    <View style={styles.metaRow}>
                      <View style={styles.metaItem}>
                        <Ionicons
                          name={hasCoords ? 'navigate' : 'location-outline'}
                          size={13}
                          color={hasCoords ? theme.palette.accent : theme.palette.textMuted}
                        />
                        <AppText variant="micro" tone={hasCoords ? 'accent' : 'muted'}>
                          {hasCoords
                            ? `GPS · ${gym.radiusMeters}m radius`
                            : 'Manual only (no GPS)'}
                        </AppText>
                      </View>
                      {distance !== null ? (
                        <AppText variant="micro" tone="muted">
                          {formatDistanceMeters(distance)} away
                        </AppText>
                      ) : null}
                    </View>
                  </View>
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
                            backgroundColor: theme.palette.panelSoft,
                          },
                        ]}
                      >
                        <AppText variant="micro" tone="muted">
                          {chip}
                        </AppText>
                      </View>
                    ))}
                  </View>
                ) : (
                  <AppText variant="micro" tone="muted">
                    Uses app defaults (no equipment or template overrides).
                  </AppText>
                )}

                <View style={styles.cardActions}>
                  <View style={styles.cardActionCell}>
                    <NeonButton
                      title="Edit"
                      variant="ghost"
                      onPress={() => navigation.navigate('GymEditor', { gymId: gym.id })}
                      disabled={mutating}
                    />
                  </View>
                  <View style={styles.cardActionCell}>
                    <NeonButton
                      title={gym.isDefault ? 'Unset Default' : 'Set Default'}
                      variant="ghost"
                      onPress={() => void setDefaultGym(gym.isDefault ? null : gym.id)}
                      disabled={mutating}
                    />
                  </View>
                  <View style={styles.cardActionCell}>
                    <NeonButton
                      title="Delete"
                      variant="danger"
                      onPress={() => handleDeleteGym(gym)}
                      disabled={mutating}
                    />
                  </View>
                </View>
              </View>
            );
          })
        )}
      </ScrollView>
    </View>
  );
}
