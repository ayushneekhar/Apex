import "react-native-reanimated";

// Deep imports: the package barrels pull every font weight / icon set into the
// bundle's assets, which ships ~7MB of unused fonts with every OTA update.
import { Unbounded_400Regular } from "@expo-google-fonts/unbounded/400Regular";
import { Unbounded_500Medium } from "@expo-google-fonts/unbounded/500Medium";
import { Unbounded_700Bold } from "@expo-google-fonts/unbounded/700Bold";
import Ionicons from "@expo/vector-icons/Ionicons";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import {
  DarkTheme,
  NavigationContainer,
  type Theme,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { useFonts } from "expo-font";
import * as SplashScreen from "expo-splash-screen";
import { BlurTargetView } from "expo-blur";
import { StatusBar } from "expo-status-bar";
import {
  createRef,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type RefObject,
} from "react";
import { AppState, Pressable, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import { createTabScreenOptions, styles } from "@/App.styles";
import { AppText } from "@/components/ui/app-text";
import { designTokens } from "@/constants/design-system";
import { useAppTheme } from "@/hooks/use-app-theme";
import { triggerSelectionHaptic } from "@/lib/haptics";
import {
  configureRestNotifications,
  dismissDeliveredRestNotification,
  syncRestCompleteNotification,
} from "@/lib/rest-notifications";
import {
  registerSyncDataChangedHandler,
  syncOnForegroundIfNeeded,
} from "@/lib/server-sync";
import {
  checkNitroOtaForUpdates,
  confirmNitroOtaBundleIfAvailable,
  downloadNitroOtaUpdate,
  reloadNitroOtaApp,
  subscribeNitroOtaRollbacks,
} from "@/lib/nitro-ota";
import WorkoutsScreen from "@/screens/WorkoutsScreen";
import { useAppStore } from "@/store/use-app-store";
import type { RootStackParamList } from "@/types/navigation";

void SplashScreen.preventAutoHideAsync();

const Tab = createBottomTabNavigator();
const RootStack = createNativeStackNavigator<RootStackParamList>();

// Let React Navigation load secondary screens on first visit. Keep Metro's
// literal requires so the app still works offline and with OTA bundles.
/* eslint-disable @typescript-eslint/no-require-imports */
const getAgentChangesScreen = () => (require("@/screens/AgentChangesScreen") as typeof import("@/screens/AgentChangesScreen")).default;
const getAnalyticsScreen = () => (require("@/screens/AnalyticsScreen") as typeof import("@/screens/AnalyticsScreen")).default;
const getGymEditorScreen = () => (require("@/screens/GymEditorScreen") as typeof import("@/screens/GymEditorScreen")).default;
const getGymsScreen = () => (require("@/screens/GymsScreen") as typeof import("@/screens/GymsScreen")).default;
const getHistoryScreen = () => (require("@/screens/HistoryScreen") as typeof import("@/screens/HistoryScreen")).default;
const getSessionDetailScreen = () => (require("@/screens/SessionDetailScreen") as typeof import("@/screens/SessionDetailScreen")).default;
const getSettingsScreen = () => (require("@/screens/SettingsScreen") as typeof import("@/screens/SettingsScreen")).default;
const getWorkoutSummaryScreen = () => (require("@/screens/WorkoutSummaryScreen") as typeof import("@/screens/WorkoutSummaryScreen")).default;
const getWorkoutTemplateCreatorScreen = () => (require("@/screens/WorkoutTemplateCreatorScreen") as typeof import("@/screens/WorkoutTemplateCreatorScreen")).default;
const getWorkoutTemplateEditorScreen = () => (require("@/screens/WorkoutTemplateEditorScreen") as typeof import("@/screens/WorkoutTemplateEditorScreen")).default;
/* eslint-enable @typescript-eslint/no-require-imports */

const APP_TABS = [
  {
    name: "Workouts",
    getComponent: () => WorkoutsScreen,
    iconName: "barbell-outline" as const,
    hapticOnPress: false,
  },
  {
    name: "History",
    getComponent: getHistoryScreen,
    iconName: "time-outline" as const,
    hapticOnPress: true,
  },
  {
    name: "Analytics",
    getComponent: getAnalyticsScreen,
    iconName: "stats-chart-outline" as const,
    hapticOnPress: true,
  },
  {
    name: "Settings",
    getComponent: getSettingsScreen,
    iconName: "settings-outline" as const,
    hapticOnPress: true,
  },
] as const;

function RootTabsScreen() {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const updateCheck = useAppStore((state) => state.nitroOtaUpdateCheck);
  const setNitroOtaUpdateCheck = useAppStore(
    (state) => state.setNitroOtaUpdateCheck
  );
  const [updateBusy, setUpdateBusy] = useState(false);

  const showUpdatePrompt = Boolean(updateCheck?.hasUpdate && updateCheck.isCompatible);
  // Each scene is its own blur target; the tab bar blurs whichever one is focused.
  // The bar can't sit inside the view it blurs, so the whole navigator can't be the target.
  const blurTargets = useMemo(
    () =>
      new Map<string, RefObject<View | null>>(
        APP_TABS.map((tab) => [tab.name, createRef<View>()])
      ),
    []
  );

  const handleDismissUpdate = useCallback(() => {
    setNitroOtaUpdateCheck(null);
  }, [setNitroOtaUpdateCheck]);

  const handleApplyUpdate = useCallback(async () => {
    setUpdateBusy(true);

    try {
      const result = await checkNitroOtaForUpdates();

      if (!result?.hasUpdate || !result.isCompatible) {
        setNitroOtaUpdateCheck(null);
        return;
      }

      await downloadNitroOtaUpdate();
      reloadNitroOtaApp();
    } catch {
      // No-op. Keep prompt available so the user can retry.
    } finally {
      setUpdateBusy(false);
    }
  }, [setNitroOtaUpdateCheck]);

  return (
    <View style={{ flex: 1, backgroundColor: theme.palette.background }}>
      <Tab.Navigator
        initialRouteName="Workouts"
        detachInactiveScreens={false}
        screenLayout={({ children, route }) => (
          <BlurTargetView ref={blurTargets.get(route.name)} style={styles.root}>
            {children}
          </BlurTargetView>
        )}
        screenOptions={({ route }) =>
          createTabScreenOptions(theme, insets, blurTargets.get(route.name))
        }
      >
        {APP_TABS.map((screen) => (
          <Tab.Screen
            key={screen.name}
            name={screen.name}
            getComponent={screen.getComponent}
            listeners={
              screen.hapticOnPress
                ? {
                    tabPress: triggerSelectionHaptic,
                  }
                : undefined
            }
            options={{
              tabBarIcon: ({ color, size }) => (
                <Ionicons name={screen.iconName} size={size} color={color} />
              ),
            }}
          />
        ))}
      </Tab.Navigator>

      {showUpdatePrompt ? (
        <View
          style={[
            styles.updatePrompt,
            {
              left: designTokens.layout.screenHorizontalInset,
              right: designTokens.layout.screenHorizontalInset,
              bottom:
                insets.bottom +
                designTokens.sizes.tabBarBaseHeight +
                designTokens.spacing.md,
              borderColor: theme.palette.border,
              backgroundColor: theme.palette.panel,
            },
          ]}
        >
          <AppText variant="label">New App Update Available</AppText>
          <AppText tone="muted">Would you like to update now?</AppText>
          <View style={styles.updatePromptActions}>
            <Pressable
              onPress={handleDismissUpdate}
              style={({ pressed }) => [
                styles.updatePromptButton,
                {
                  borderColor: theme.palette.border,
                  opacity: pressed ? designTokens.opacity.pressedSoft : 1,
                },
              ]}
            >
              <AppText variant="label" tone="muted">
                Later
              </AppText>
            </Pressable>
            <Pressable
              onPress={() => {
                void handleApplyUpdate();
              }}
              disabled={updateBusy}
              style={({ pressed }) => [
                styles.updatePromptButton,
                {
                  borderColor: theme.palette.accent,
                  backgroundColor: theme.palette.accent,
                  opacity: updateBusy
                    ? designTokens.opacity.disabled
                    : pressed
                    ? designTokens.opacity.pressedSoft
                    : 1,
                },
              ]}
            >
              <AppText variant="label" tone="inverse">
                {updateBusy ? "Updating..." : "Update"}
              </AppText>
            </Pressable>
          </View>
        </View>
      ) : null}

      <StatusBar style={theme.statusBarStyle} />
    </View>
  );
}

export default function App() {
  const theme = useAppTheme();
  const bootstrapError = useAppStore((state) => state.error);
  const hydrated = useAppStore((state) => state.hydrated);
  const bootstrap = useAppStore((state) => state.bootstrap);
  const reloadFromSync = useAppStore((state) => state.reloadFromSync);
  const setNitroOtaUpdateCheck = useAppStore(
    (state) => state.setNitroOtaUpdateCheck
  );

  const [fontsLoaded] = useFonts({
    Unbounded_400Regular,
    Unbounded_500Medium,
    Unbounded_700Bold,
  });

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    void configureRestNotifications().catch(() => undefined);
  }, []);

  // Re-sync rest notification only when returning to foreground without subscribing
  // root App to activeRestTimer changes (which would re-render the navigator on every set).
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        const restTimer = useAppStore.getState().activeSession?.restTimer ?? null;
        if (restTimer?.endsAt && restTimer.endsAt > Date.now()) {
          void syncRestCompleteNotification(restTimer).catch(() => undefined);
        } else {
          void dismissDeliveredRestNotification().catch(() => undefined);
        }
      }
    });

    return () => subscription.remove();
  }, []);

  useEffect(() => {
    return subscribeNitroOtaRollbacks((record) => {
      console.warn("Nitro OTA rollback", record);
    });
  }, []);

  const appReady = fontsLoaded && (hydrated || Boolean(bootstrapError));

  useEffect(() => {
    if (!appReady) {
      return;
    }

    confirmNitroOtaBundleIfAvailable();
  }, [appReady]);

  useEffect(() => {
    if (!appReady) {
      return;
    }

    const unsubscribeSyncReload = registerSyncDataChangedHandler(reloadFromSync);
    void syncOnForegroundIfNeeded();
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        void syncOnForegroundIfNeeded();
      }
    });

    return () => {
      unsubscribeSyncReload();
      subscription.remove();
    };
  }, [appReady, reloadFromSync]);

  useEffect(() => {
    if (!appReady) {
      return;
    }

    void SplashScreen.hideAsync();
  }, [appReady]);

  useEffect(() => {
    if (!appReady) {
      return;
    }

    let cancelled = false;

    const runInitialUpdateCheck = async () => {
      try {
        const result = await checkNitroOtaForUpdates();

        if (!cancelled) {
          setNitroOtaUpdateCheck(result);
        }
      } catch {
        if (!cancelled) {
          setNitroOtaUpdateCheck(null);
        }
      }
    };

    void runInitialUpdateCheck();

    return () => {
      cancelled = true;
    };
  }, [appReady, setNitroOtaUpdateCheck]);

  const navigationTheme = useMemo<Theme>(() => {
    return {
      ...DarkTheme,
      colors: {
        ...DarkTheme.colors,
        primary: theme.palette.accent,
        background: theme.palette.background,
        card: theme.palette.panel,
        border: theme.palette.border,
        text: theme.palette.textPrimary,
        notification: theme.palette.accentStrong,
      },
    };
  }, [theme]);

  if (!appReady) {
    return null;
  }

  return (
    <GestureHandlerRootView
      style={[styles.root, { backgroundColor: theme.palette.background }]}
    >
      <KeyboardProvider>
        <SafeAreaProvider>
          <NavigationContainer theme={navigationTheme}>
            <RootStack.Navigator
              initialRouteName="Tabs"
              screenOptions={{
                headerShown: false,
                contentStyle: {
                  backgroundColor: theme.palette.background,
                },
              }}
            >
              <RootStack.Screen name="Tabs" component={RootTabsScreen} />
              <RootStack.Screen
                name="SessionDetails"
                getComponent={getSessionDetailScreen}
              />
              <RootStack.Screen
                name="WorkoutSummary"
                getComponent={getWorkoutSummaryScreen}
                options={{
                  animation: "fade_from_bottom",
                  gestureEnabled: false,
                }}
              />
              <RootStack.Screen
                name="WorkoutTemplateCreator"
                getComponent={getWorkoutTemplateCreatorScreen}
              />
              <RootStack.Screen
                name="WorkoutTemplateEditor"
                getComponent={getWorkoutTemplateEditorScreen}
              />
              <RootStack.Screen
                name="AgentChanges"
                getComponent={getAgentChangesScreen}
              />
              <RootStack.Screen
                name="Gyms"
                getComponent={getGymsScreen}
              />
              <RootStack.Screen
                name="GymEditor"
                getComponent={getGymEditorScreen}
              />
            </RootStack.Navigator>
          </NavigationContainer>
        </SafeAreaProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}
