import Ionicons from '@expo/vector-icons/Ionicons';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useMemo, useState } from 'react';
import { Pressable, Switch, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/app-text';
import { NeonButton } from '@/components/ui/neon-button';
import { NeonGridBackground } from '@/components/ui/neon-grid-background';
import { NeonInput } from '@/components/ui/neon-input';
import { designTokens } from '@/constants/design-system';
import { QUICK_WORKOUT_ID } from '@/constants/workout';
import { useAppTheme } from '@/hooks/use-app-theme';
import {
  DEFAULT_GYM_RADIUS_METERS,
  GYM_RADIUS_PRESETS,
  KG_PLATE_CHIPS,
  LB_PLATE_CHIPS,
  MAX_GYM_RADIUS_METERS,
  MIN_GYM_RADIUS_METERS,
  createStandardGymPreset,
} from '@/lib/gyms';
import { triggerSelectionHaptic } from '@/lib/haptics';
import { getCurrentCoordinates } from '@/lib/location';
import {
  convertKgToUnit,
  convertUnitToKg,
  formatWeightInputFromKg,
  parseWeightInputToKg,
  type WeightUnit,
} from '@/lib/weight';
import { useAppStore } from '@/store/use-app-store';
import type { RootStackParamList } from '@/types/navigation';
import type { GymTemplateMode } from '@/types/workout';

import { ErrorNotice } from './workouts/components/common/ErrorNotice';
import { WEIGHT_KEYBOARD_TYPE } from './workouts/constants';
import { styles } from './GymEditorScreen.styles';

type GymEditorNavigationProp = NativeStackNavigationProp<RootStackParamList, 'GymEditor'>;
type GymEditorRouteProp = RouteProp<RootStackParamList, 'GymEditor'>;

function formatOptionalWeightInput(weightKg: number | null, unit: WeightUnit): string {
  if (weightKg === null || !Number.isFinite(weightKg) || weightKg <= 0) {
    return '';
  }
  return formatWeightInputFromKg(weightKg, unit);
}

function platesKgToDisplaySet(platesKg: number[] | null, unit: WeightUnit): number[] {
  if (!platesKg || platesKg.length === 0) {
    return [];
  }
  const chips = unit === 'lb' ? LB_PLATE_CHIPS : KG_PLATE_CHIPS;
  const matched: number[] = [];
  for (const plateKg of platesKg) {
    const inUnit = convertKgToUnit(plateKg, unit);
    const closestChip = chips.find((chip) => Math.abs(chip - inUnit) <= 0.15);
    if (closestChip !== undefined && !matched.includes(closestChip)) {
      matched.push(closestChip);
    }
  }
  return matched.sort((a, b) => b - a);
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export default function GymEditorScreen() {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<GymEditorNavigationProp>();
  const route = useRoute<GymEditorRouteProp>();
  const { layout, opacity } = designTokens;

  const editingGymId = route.params?.gymId;
  const gyms = useAppStore((state) => state.gyms);
  const workouts = useAppStore((state) => state.workouts);
  const globalWeightUnit = useAppStore((state) => state.settings.weightUnit);
  const mutating = useAppStore((state) => state.mutating);
  const addGym = useAppStore((state) => state.addGym);
  const editGym = useAppStore((state) => state.editGym);

  const existingGym = useMemo(
    () => (editingGymId ? gyms.find((item) => item.id === editingGymId) ?? null : null),
    [editingGymId, gyms]
  );

  const initialUnit: WeightUnit =
    existingGym?.settings.weightUnitOverride ?? globalWeightUnit;

  const [name, setName] = useState(existingGym?.name ?? '');
  const [isDefault, setIsDefault] = useState(existingGym?.isDefault ?? gyms.length === 0);
  const [latitudeInput, setLatitudeInput] = useState(
    existingGym?.latitude !== null && existingGym?.latitude !== undefined
      ? String(existingGym.latitude)
      : ''
  );
  const [longitudeInput, setLongitudeInput] = useState(
    existingGym?.longitude !== null && existingGym?.longitude !== undefined
      ? String(existingGym.longitude)
      : ''
  );
  const [radiusInput, setRadiusInput] = useState(
    String(existingGym?.radiusMeters ?? DEFAULT_GYM_RADIUS_METERS)
  );
  const [weightUnitOverride, setWeightUnitOverride] = useState<WeightUnit | null>(
    existingGym?.settings.weightUnitOverride ?? null
  );
  const [barbellWeightInput, setBarbellWeightInput] = useState(() =>
    formatOptionalWeightInput(existingGym?.settings.equipment.barbellWeightKg ?? null, initialUnit)
  );
  const [selectedPlatesDisplay, setSelectedPlatesDisplay] = useState<number[]>(() =>
    platesKgToDisplaySet(existingGym?.settings.equipment.availablePlatesKg ?? null, initialUnit)
  );
  const [plateIncrementInput, setPlateIncrementInput] = useState(() =>
    formatOptionalWeightInput(existingGym?.settings.equipment.plateIncrementKg ?? null, initialUnit)
  );
  const [dumbbellIncInput, setDumbbellIncInput] = useState(() =>
    formatOptionalWeightInput(
      existingGym?.settings.equipment.dumbbellIncrementKg ?? null,
      initialUnit
    )
  );
  const [dumbbellMaxInput, setDumbbellMaxInput] = useState(() =>
    formatOptionalWeightInput(existingGym?.settings.equipment.dumbbellMaxKg ?? null, initialUnit)
  );
  const [cableIncInput, setCableIncInput] = useState(() =>
    formatOptionalWeightInput(
      existingGym?.settings.equipment.cableStackIncrementKg ?? null,
      initialUnit
    )
  );
  const [cableMaxInput, setCableMaxInput] = useState(() =>
    formatOptionalWeightInput(existingGym?.settings.equipment.cableStackMaxKg ?? null, initialUnit)
  );
  const [templateMode, setTemplateMode] = useState<GymTemplateMode>(
    existingGym?.settings.templateMode ?? 'prioritize'
  );
  const [defaultTemplateIds, setDefaultTemplateIds] = useState<string[]>(
    existingGym?.settings.defaultTemplateIds ?? []
  );

  const [locating, setLocating] = useState(false);
  const [locationFeedback, setLocationFeedback] = useState<{
    text: string;
    tone: 'accent' | 'danger' | 'muted';
  } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const effectiveUnit: WeightUnit = weightUnitOverride ?? globalWeightUnit;
  const plateChips = effectiveUnit === 'lb' ? LB_PLATE_CHIPS : KG_PLATE_CHIPS;

  const activeTemplates = useMemo(
    () =>
      workouts.filter(
        (workout) => workout.archivedAt === null && workout.id !== QUICK_WORKOUT_ID
      ),
    [workouts]
  );

  const handleUnitChange = (nextOverride: WeightUnit | null) => {
    triggerSelectionHaptic();
    const prevUnit = effectiveUnit;
    const nextUnit = nextOverride ?? globalWeightUnit;
    setWeightUnitOverride(nextOverride);

    if (prevUnit !== nextUnit) {
      const convertInput = (value: string) => {
        const parsedKg = parseWeightInputToKg(value.trim(), prevUnit);
        if (parsedKg === null || parsedKg <= 0) {
          return value;
        }
        return formatWeightInputFromKg(parsedKg, nextUnit);
      };
      setBarbellWeightInput((val) => convertInput(val));
      setPlateIncrementInput((val) => convertInput(val));
      setDumbbellIncInput((val) => convertInput(val));
      setDumbbellMaxInput((val) => convertInput(val));
      setCableIncInput((val) => convertInput(val));
      setCableMaxInput((val) => convertInput(val));
      // Clear selected display plates when switching units so user can pick native chips
      setSelectedPlatesDisplay([]);
    }
  };

  const applyPreset = (preset: 'kg' | 'lb' | 'home_kg' | 'clear') => {
    triggerSelectionHaptic();
    if (preset === 'clear') {
      setWeightUnitOverride(null);
      setBarbellWeightInput('');
      setSelectedPlatesDisplay([]);
      setPlateIncrementInput('');
      setDumbbellIncInput('');
      setDumbbellMaxInput('');
      setCableIncInput('');
      setCableMaxInput('');
      return;
    }

    const built = createStandardGymPreset(preset);
    const unit = built.weightUnitOverride ?? globalWeightUnit;
    setWeightUnitOverride(built.weightUnitOverride);
    setBarbellWeightInput(formatOptionalWeightInput(built.equipment.barbellWeightKg, unit));
    setSelectedPlatesDisplay(platesKgToDisplaySet(built.equipment.availablePlatesKg, unit));
    setPlateIncrementInput(formatOptionalWeightInput(built.equipment.plateIncrementKg, unit));
    setDumbbellIncInput(formatOptionalWeightInput(built.equipment.dumbbellIncrementKg, unit));
    setDumbbellMaxInput(formatOptionalWeightInput(built.equipment.dumbbellMaxKg, unit));
    setCableIncInput(formatOptionalWeightInput(built.equipment.cableStackIncrementKg, unit));
    setCableMaxInput(formatOptionalWeightInput(built.equipment.cableStackMaxKg, unit));
  };

  const togglePlate = (plateInUnit: number) => {
    triggerSelectionHaptic();
    setSelectedPlatesDisplay((current) => {
      if (current.includes(plateInUnit)) {
        return current.filter((item) => item !== plateInUnit);
      }
      return [...current, plateInUnit].sort((a, b) => b - a);
    });
  };

  const toggleTemplate = (workoutId: string) => {
    triggerSelectionHaptic();
    setDefaultTemplateIds((current) =>
      current.includes(workoutId)
        ? current.filter((id) => id !== workoutId)
        : [...current, workoutId]
    );
  };

  const handleUseCurrentLocation = async () => {
    setLocating(true);
    setLocationFeedback(null);
    setFormError(null);
    try {
      const fix = await getCurrentCoordinates({
        requestPermission: true,
        highAccuracy: true,
        timeoutMs: 12_000,
        allowLastKnown: false,
      });

      if (!fix.ok) {
        setLocationFeedback({ text: fix.message, tone: 'danger' });
        return;
      }

      setLatitudeInput(String(fix.coords.latitude));
      setLongitudeInput(String(fix.coords.longitude));
      setLocationFeedback({
        text:
          fix.accuracyMeters !== null
            ? `Captured GPS (${fix.coords.latitude.toFixed(5)}, ${fix.coords.longitude.toFixed(5)}) · ±${fix.accuracyMeters}m`
            : `Captured GPS (${fix.coords.latitude.toFixed(5)}, ${fix.coords.longitude.toFixed(5)})`,
        tone: 'accent',
      });
    } finally {
      setLocating(false);
    }
  };

  const handleClearCoords = () => {
    triggerSelectionHaptic();
    setLatitudeInput('');
    setLongitudeInput('');
    setLocationFeedback({ text: 'GPS coordinates cleared (manual gym only).', tone: 'muted' });
  };

  const parseOptionalPositiveWeightKg = (
    raw: string,
    label: string
  ): { ok: true; value: number | null } | { ok: false; error: string } => {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { ok: true, value: null };
    }
    const kg = parseWeightInputToKg(trimmed, effectiveUnit);
    if (kg === null || kg <= 0) {
      return { ok: false, error: `${label} must be a positive number.` };
    }
    return { ok: true, value: kg };
  };

  const handleSave = async () => {
    setFormError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError('Gym name is required.');
      return;
    }

    const latTrimmed = latitudeInput.trim();
    const lngTrimmed = longitudeInput.trim();
    let latitude: number | null = null;
    let longitude: number | null = null;

    if (latTrimmed.length > 0 || lngTrimmed.length > 0) {
      const parsedLat = Number.parseFloat(latTrimmed);
      const parsedLng = Number.parseFloat(lngTrimmed);
      if (
        !Number.isFinite(parsedLat) ||
        parsedLat < -90 ||
        parsedLat > 90 ||
        !Number.isFinite(parsedLng) ||
        parsedLng < -180 ||
        parsedLng > 180
      ) {
        setFormError('Enter valid GPS latitude (-90 to 90) and longitude (-180 to 180), or clear both.');
        return;
      }
      latitude = parsedLat;
      longitude = parsedLng;
    }

    const parsedRadius = Number.parseInt(radiusInput.trim(), 10);
    if (
      !Number.isFinite(parsedRadius) ||
      parsedRadius < MIN_GYM_RADIUS_METERS ||
      parsedRadius > MAX_GYM_RADIUS_METERS
    ) {
      setFormError(
        `Detection radius must be between ${MIN_GYM_RADIUS_METERS}m and ${MAX_GYM_RADIUS_METERS}m.`
      );
      return;
    }

    const barbell = parseOptionalPositiveWeightKg(barbellWeightInput, 'Barbell weight');
    if (!barbell.ok) {
      setFormError(barbell.error);
      return;
    }
    const plateInc = parseOptionalPositiveWeightKg(plateIncrementInput, 'Plate increment');
    if (!plateInc.ok) {
      setFormError(plateInc.error);
      return;
    }
    const dbInc = parseOptionalPositiveWeightKg(dumbbellIncInput, 'Dumbbell increment');
    if (!dbInc.ok) {
      setFormError(dbInc.error);
      return;
    }
    const dbMax = parseOptionalPositiveWeightKg(dumbbellMaxInput, 'Max dumbbell weight');
    if (!dbMax.ok) {
      setFormError(dbMax.error);
      return;
    }
    const cableInc = parseOptionalPositiveWeightKg(cableIncInput, 'Cable stack increment');
    if (!cableInc.ok) {
      setFormError(cableInc.error);
      return;
    }
    const cableMax = parseOptionalPositiveWeightKg(cableMaxInput, 'Max cable stack weight');
    if (!cableMax.ok) {
      setFormError(cableMax.error);
      return;
    }

    const availablePlatesKg =
      selectedPlatesDisplay.length > 0
        ? selectedPlatesDisplay
            .map((val) => roundTo(convertUnitToKg(val, effectiveUnit), 3))
            .sort((a, b) => b - a)
        : null;

    const payload = {
      name: trimmedName,
      latitude,
      longitude,
      radiusMeters: parsedRadius,
      isDefault,
      settings: {
        weightUnitOverride,
        equipment: {
          barbellWeightKg: barbell.value,
          availablePlatesKg,
          plateIncrementKg: plateInc.value,
          dumbbellIncrementKg: dbInc.value,
          dumbbellMaxKg: dbMax.value,
          cableStackIncrementKg: cableInc.value,
          cableStackMaxKg: cableMax.value,
        },
        defaultTemplateIds,
        templateMode,
      },
    };

    try {
      if (existingGym) {
        await editGym({ id: existingGym.id, ...payload });
      } else {
        await addGym(payload);
      }
      navigation.goBack();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Could not save gym.');
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: theme.palette.background }]}>
      <NeonGridBackground />

      <KeyboardAwareScrollView
        bottomOffset={layout.screenTopInset}
        bounces={false}
        alwaysBounceVertical={false}
        overScrollMode="never"
        keyboardShouldPersistTaps="handled"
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
            {existingGym ? 'Edit Gym' : 'New Gym'}
          </AppText>
        </View>

        <View
          style={[
            styles.card,
            {
              borderColor: theme.palette.border,
              backgroundColor: theme.palette.panel,
            },
          ]}
        >
          <AppText variant="heading">Gym Details</AppText>
          <NeonInput
            label="Gym Name"
            placeholder="Iron Forge Gym"
            value={name}
            onChangeText={(value) => {
              setName(value);
              setFormError(null);
            }}
          />

          <View
            style={[
              styles.toggleRow,
              {
                borderColor: theme.palette.border,
                backgroundColor: theme.palette.panelSoft,
              },
            ]}
          >
            <View style={styles.toggleTextWrap}>
              <AppText variant="label">Default Fallback Gym</AppText>
              <AppText variant="micro" tone="muted">
                Auto-select when GPS is off or no gym matches nearby
              </AppText>
            </View>
            <Switch
              value={isDefault}
              onValueChange={setIsDefault}
              trackColor={{
                false: theme.palette.border,
                true: theme.palette.accent,
              }}
              thumbColor={theme.palette.textPrimary}
            />
          </View>
        </View>

        <View
          style={[
            styles.card,
            {
              borderColor: theme.palette.border,
              backgroundColor: theme.palette.panel,
            },
          ]}
        >
          <AppText variant="heading">GPS Auto-Detection</AppText>
          <AppText tone="muted">
            Capture this gym’s coordinates while you’re there so Apex switches to it automatically when you start training.
          </AppText>

          <View style={styles.fieldRow}>
            <View style={styles.fieldCell}>
              <NeonButton
                title={locating ? 'Locating...' : 'Use Current Location'}
                onPress={() => void handleUseCurrentLocation()}
                disabled={locating || mutating}
              />
            </View>
            {latitudeInput || longitudeInput ? (
              <NeonButton
                title="Clear"
                variant="ghost"
                onPress={handleClearCoords}
                disabled={locating}
              />
            ) : null}
          </View>

          {locationFeedback ? (
            <View
              style={[
                styles.gpsStatusRow,
                {
                  borderColor:
                    locationFeedback.tone === 'accent'
                      ? `${theme.palette.accent}66`
                      : locationFeedback.tone === 'danger'
                        ? `${theme.palette.danger}66`
                        : theme.palette.border,
                  backgroundColor: theme.palette.panelSoft,
                },
              ]}
            >
              <Ionicons
                name={locationFeedback.tone === 'danger' ? 'alert-circle-outline' : 'navigate'}
                size={14}
                color={
                  locationFeedback.tone === 'accent'
                    ? theme.palette.accent
                    : locationFeedback.tone === 'danger'
                      ? theme.palette.danger
                      : theme.palette.textMuted
                }
              />
              <AppText variant="micro" tone={locationFeedback.tone} style={{ flex: 1 }}>
                {locationFeedback.text}
              </AppText>
            </View>
          ) : null}

          <View style={styles.fieldRow}>
            <View style={styles.fieldCell}>
              <NeonInput
                label="Latitude"
                placeholder="Optional"
                keyboardType={WEIGHT_KEYBOARD_TYPE}
                value={latitudeInput}
                onChangeText={setLatitudeInput}
              />
            </View>
            <View style={styles.fieldCell}>
              <NeonInput
                label="Longitude"
                placeholder="Optional"
                keyboardType={WEIGHT_KEYBOARD_TYPE}
                value={longitudeInput}
                onChangeText={setLongitudeInput}
              />
            </View>
          </View>

          <AppText variant="micro" tone="muted">
            Detection Radius
          </AppText>
          <View style={styles.chipGrid}>
            {GYM_RADIUS_PRESETS.map((presetMeters) => {
              const selected = Number.parseInt(radiusInput, 10) === presetMeters;
              return (
                <Pressable
                  key={presetMeters}
                  onPress={() => {
                    triggerSelectionHaptic();
                    setRadiusInput(String(presetMeters));
                  }}
                  style={[
                    styles.chip,
                    {
                      borderColor: selected ? theme.palette.accent : theme.palette.border,
                      backgroundColor: selected
                        ? `${theme.palette.accent}24`
                        : theme.palette.panelSoft,
                    },
                  ]}
                >
                  <AppText variant="micro" tone={selected ? 'accent' : 'muted'}>
                    {presetMeters}m
                  </AppText>
                </Pressable>
              );
            })}
          </View>

          <NeonInput
            label="Custom Radius"
            keyboardType="number-pad"
            value={radiusInput}
            onChangeText={setRadiusInput}
            suffix="m"
          />
        </View>

        <View
          style={[
            styles.card,
            {
              borderColor: theme.palette.border,
              backgroundColor: theme.palette.panel,
            },
          ]}
        >
          <AppText variant="heading">Equipment & Plates</AppText>
          <AppText tone="muted">
            Auto-loaded for plate breakdowns, warm-up snapping, and quick weight steppers whenever this gym is active.
          </AppText>

          <AppText variant="micro" tone="muted">
            Weight Unit Override
          </AppText>
          <View
            style={[
              styles.segmented,
              {
                borderColor: theme.palette.border,
                backgroundColor: theme.palette.panelSoft,
              },
            ]}
          >
            {(
              [
                { label: `Default (${globalWeightUnit.toUpperCase()})`, value: null },
                { label: 'KG', value: 'kg' as const },
                { label: 'LB', value: 'lb' as const },
              ] as const
            ).map((option) => {
              const selected = weightUnitOverride === option.value;
              return (
                <Pressable
                  key={option.label}
                  onPress={() => handleUnitChange(option.value)}
                  style={[
                    styles.segment,
                    {
                      backgroundColor: selected ? theme.palette.accent : 'transparent',
                    },
                  ]}
                >
                  <AppText variant="micro" tone={selected ? 'inverse' : 'muted'}>
                    {option.label}
                  </AppText>
                </Pressable>
              );
            })}
          </View>

          <AppText variant="micro" tone="muted">
            Quick Presets
          </AppText>
          <View style={styles.chipGrid}>
            {(
              [
                { label: 'Standard KG', preset: 'kg' as const },
                { label: 'Standard LB', preset: 'lb' as const },
                { label: 'Home Gym KG', preset: 'home_kg' as const },
                { label: 'Clear', preset: 'clear' as const },
              ] as const
            ).map((item) => (
              <Pressable
                key={item.preset}
                onPress={() => applyPreset(item.preset)}
                style={({ pressed }) => [
                  styles.chip,
                  {
                    borderColor: theme.palette.border,
                    backgroundColor: theme.palette.panelSoft,
                    opacity: pressed ? opacity.pressedSoft : 1,
                  },
                ]}
              >
                <AppText variant="micro" tone="accent">
                  {item.label}
                </AppText>
              </Pressable>
            ))}
          </View>

          <View style={styles.fieldRow}>
            <View style={styles.fieldCell}>
              <NeonInput
                label="Barbell Weight"
                placeholder={effectiveUnit === 'lb' ? '45' : '20'}
                keyboardType={WEIGHT_KEYBOARD_TYPE}
                value={barbellWeightInput}
                onChangeText={setBarbellWeightInput}
                suffix={effectiveUnit}
              />
            </View>
            <View style={styles.fieldCell}>
              <NeonInput
                label="Plate Step"
                placeholder={effectiveUnit === 'lb' ? '5' : '2.5'}
                keyboardType={WEIGHT_KEYBOARD_TYPE}
                value={plateIncrementInput}
                onChangeText={setPlateIncrementInput}
                suffix={effectiveUnit}
              />
            </View>
          </View>

          <AppText variant="micro" tone="muted">
            Available Plates (per side, {effectiveUnit})
          </AppText>
          <View style={styles.chipGrid}>
            {plateChips.map((plateVal) => {
              const selected = selectedPlatesDisplay.includes(plateVal);
              return (
                <Pressable
                  key={plateVal}
                  onPress={() => togglePlate(plateVal)}
                  style={[
                    styles.chip,
                    {
                      borderColor: selected ? theme.palette.accent : theme.palette.border,
                      backgroundColor: selected
                        ? `${theme.palette.accent}24`
                        : theme.palette.panelSoft,
                    },
                  ]}
                >
                  <AppText variant="micro" tone={selected ? 'accent' : 'muted'}>
                    {plateVal} {effectiveUnit}
                  </AppText>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.fieldRow}>
            <View style={styles.fieldCell}>
              <NeonInput
                label="Dumbbell Step"
                placeholder={effectiveUnit === 'lb' ? '5' : '2.5'}
                keyboardType={WEIGHT_KEYBOARD_TYPE}
                value={dumbbellIncInput}
                onChangeText={setDumbbellIncInput}
                suffix={effectiveUnit}
              />
            </View>
            <View style={styles.fieldCell}>
              <NeonInput
                label="Dumbbell Max"
                placeholder="Optional"
                keyboardType={WEIGHT_KEYBOARD_TYPE}
                value={dumbbellMaxInput}
                onChangeText={setDumbbellMaxInput}
                suffix={effectiveUnit}
              />
            </View>
          </View>

          <View style={styles.fieldRow}>
            <View style={styles.fieldCell}>
              <NeonInput
                label="Cable Stack Step"
                placeholder={effectiveUnit === 'lb' ? '10' : '5'}
                keyboardType={WEIGHT_KEYBOARD_TYPE}
                value={cableIncInput}
                onChangeText={setCableIncInput}
                suffix={effectiveUnit}
              />
            </View>
            <View style={styles.fieldCell}>
              <NeonInput
                label="Cable Stack Max"
                placeholder="Optional"
                keyboardType={WEIGHT_KEYBOARD_TYPE}
                value={cableMaxInput}
                onChangeText={setCableMaxInput}
                suffix={effectiveUnit}
              />
            </View>
          </View>
        </View>

        <View
          style={[
            styles.card,
            {
              borderColor: theme.palette.border,
              backgroundColor: theme.palette.panel,
            },
          ]}
        >
          <AppText variant="heading">Default Templates</AppText>
          <AppText tone="muted">
            Pin or filter specific workout templates whenever this gym is active.
          </AppText>

          <View
            style={[
              styles.segmented,
              {
                borderColor: theme.palette.border,
                backgroundColor: theme.palette.panelSoft,
              },
            ]}
          >
            {(
              [
                { label: 'Pin to top', value: 'prioritize' as const },
                { label: 'Filter list', value: 'filter' as const },
              ] as const
            ).map((option) => {
              const selected = templateMode === option.value;
              return (
                <Pressable
                  key={option.value}
                  onPress={() => {
                    triggerSelectionHaptic();
                    setTemplateMode(option.value);
                  }}
                  style={[
                    styles.segment,
                    {
                      backgroundColor: selected ? theme.palette.accent : 'transparent',
                    },
                  ]}
                >
                  <AppText variant="micro" tone={selected ? 'inverse' : 'muted'}>
                    {option.label}
                  </AppText>
                </Pressable>
              );
            })}
          </View>

          {activeTemplates.length === 0 ? (
            <AppText tone="muted">No active workout templates yet.</AppText>
          ) : (
            <View style={styles.templateList}>
              {activeTemplates.map((workout) => {
                const selected = defaultTemplateIds.includes(workout.id);
                return (
                  <Pressable
                    key={workout.id}
                    onPress={() => toggleTemplate(workout.id)}
                    style={({ pressed }) => [
                      styles.templateRow,
                      {
                        borderColor: selected ? theme.palette.accent : theme.palette.border,
                        backgroundColor: selected
                          ? `${theme.palette.accent}16`
                          : theme.palette.panelSoft,
                        opacity: pressed ? opacity.pressedSoft : 1,
                      },
                    ]}
                  >
                    <View style={styles.templateRowLeft}>
                      <Ionicons
                        name={selected ? 'checkbox' : 'square-outline'}
                        size={18}
                        color={selected ? theme.palette.accent : theme.palette.textMuted}
                      />
                      <AppText
                        variant="label"
                        tone={selected ? 'accent' : 'primary'}
                        numberOfLines={1}
                      >
                        {workout.name}
                      </AppText>
                    </View>
                    <AppText variant="micro" tone="muted">
                      {workout.exercises.length} ex
                    </AppText>
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>

        {formError ? <ErrorNotice message={formError} /> : null}

        <View style={styles.footerActions}>
          <View style={styles.footerCell}>
            <NeonButton
              title="Cancel"
              variant="ghost"
              onPress={() => navigation.goBack()}
              disabled={mutating}
            />
          </View>
          <View style={styles.footerCell}>
            <NeonButton
              title={existingGym ? 'Save Changes' : 'Save Gym'}
              onPress={() => void handleSave()}
              disabled={mutating}
            />
          </View>
        </View>
      </KeyboardAwareScrollView>
    </View>
  );
}
