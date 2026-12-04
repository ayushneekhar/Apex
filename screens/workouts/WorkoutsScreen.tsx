import { View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GymSwitcherPill } from "@/components/ui/gym-switcher-pill";
import { NeonGridBackground } from "@/components/ui/neon-grid-background";
import { designTokens } from "@/constants/design-system";

import { ActiveSessionOverlay } from "./components/ActiveSessionOverlay";
import { ProgressStrip } from "./components/ProgressStrip";
import { SavedWorkoutsSection } from "./components/SavedWorkoutsSection";
import { TrackerHeroCard } from "./components/TrackerHeroCard";
import { useWorkoutsScreenController } from "./hooks/use-workouts-screen-controller";
import { styles } from "./WorkoutsScreen.styles";

export default function WorkoutsScreen() {
  const controller = useWorkoutsScreenController();
  const insets = useSafeAreaInsets();
  const { layout } = designTokens;

  return (
    <View
      style={[
        styles.screen,
        {
          backgroundColor: controller.theme.palette.background,
        },
      ]}
    >
      <NeonGridBackground paused={controller.isSessionScreenOpen} />

      <KeyboardAwareScrollView
        bottomOffset={layout.screenTopInset}
        keyboardShouldPersistTaps="handled"
        bounces={false}
        alwaysBounceVertical={false}
        overScrollMode="never"
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: insets.top + layout.screenTopInset,
            paddingBottom: insets.bottom + layout.screenBottomInset,
          },
        ]}
        showsVerticalScrollIndicator={false}
        style={styles.keyboardRoot}
      >
        <ProgressStrip
          theme={controller.theme}
          weekStreak={controller.weekStreak}
          level={controller.level}
        />

        <GymSwitcherPill
          theme={controller.theme}
          gyms={controller.gyms}
          activeGym={controller.activeGym}
          fallbackLocationName={controller.activeSession?.locationName ?? null}
          globalWeightUnit={controller.settings.weightUnit}
          selectionMode={controller.gymSelectionMode}
          detectionStatus={controller.gymDetectionStatus}
          detectedCoords={controller.detectedCoords}
          detectedDistanceMeters={controller.detectedDistanceMeters}
          onSelectGym={controller.selectGym}
          onDetectGps={controller.handleDetectCurrentGym}
          onManageGyms={controller.openGymsManager}
        />

        {!controller.moveTrackerCardToBottom ? (
          <TrackerHeroCard controller={controller} />
        ) : null}

        <SavedWorkoutsSection controller={controller} />

        {controller.moveTrackerCardToBottom ? (
          <TrackerHeroCard controller={controller} />
        ) : null}
      </KeyboardAwareScrollView>

      <ActiveSessionOverlay controller={controller} insets={insets} />
    </View>
  );
}
