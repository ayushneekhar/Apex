import type { SqliteExecutor } from './agent-ops';
import {
  convertKgToUnit,
  convertUnitToKg,
  formatWeightFromKg,
  isWeightUnit,
  type WeightUnit,
} from './weight';
import type {
  Gym,
  GymCoordinates,
  GymEquipmentSettings,
  GymSettings,
  GymTemplateMode,
  Workout,
} from '../types/workout';

export const DEFAULT_GYM_RADIUS_METERS = 200;
export const MIN_GYM_RADIUS_METERS = 50;
export const MAX_GYM_RADIUS_METERS = 2000;
export const GYM_RADIUS_PRESETS = [100, 150, 200, 250, 500] as const;

export const STANDARD_KG_BARBELL_KG = 20;
export const STANDARD_LB_BARBELL_LB = 45;
export const STANDARD_KG_PLATES_KG = [25, 20, 15, 10, 5, 2.5, 1.25] as const;
export const STANDARD_LB_PLATES_LB = [45, 35, 25, 10, 5, 2.5] as const;
export const KG_PLATE_CHIPS = [25, 20, 15, 10, 5, 2.5, 1.25, 0.5] as const;
export const LB_PLATE_CHIPS = [45, 35, 25, 10, 5, 2.5, 1.25] as const;

export type EquipmentKind = 'barbell' | 'dumbbell' | 'cable' | 'bodyweight' | 'other';

export type GymDetectionMatch = {
  gym: Gym;
  distanceMeters: number;
  matchedBy: 'gps';
};

export type GymDetectionResult =
  | {
      gym: Gym;
      distanceMeters: number;
      matchedBy: 'gps';
      coords: GymCoordinates;
    }
  | {
      gym: Gym;
      distanceMeters: number | null;
      matchedBy: 'default';
      coords: GymCoordinates | null;
    }
  | {
      gym: null;
      distanceMeters: null;
      matchedBy: 'none';
      coords: GymCoordinates | null;
    };

export type PlateBreakdown = {
  barbellWeightKg: number;
  perSideKg: number[];
  achievableTotalKg: number;
  remainderKg: number;
  belowBar: boolean;
  exact: boolean;
};

export const DEFAULT_GYM_EQUIPMENT_SETTINGS: GymEquipmentSettings = {
  barbellWeightKg: null,
  availablePlatesKg: null,
  plateIncrementKg: null,
  dumbbellIncrementKg: null,
  dumbbellMaxKg: null,
  cableStackIncrementKg: null,
  cableStackMaxKg: null,
};

export const DEFAULT_GYM_SETTINGS: GymSettings = {
  weightUnitOverride: null,
  equipment: { ...DEFAULT_GYM_EQUIPMENT_SETTINGS },
  defaultTemplateIds: [],
  templateMode: 'prioritize',
};

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function normalizePositiveNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return roundTo(value, 3);
}

function normalizePlatesArray(value: unknown): number[] | null {
  if (!Array.isArray(value)) {
    return null;
  }

  const deduped = new Set<number>();
  for (const entry of value) {
    const num = normalizePositiveNumber(entry);
    if (num !== null) {
      deduped.add(num);
    }
  }

  if (deduped.size === 0) {
    return null;
  }

  return Array.from(deduped).sort((a, b) => b - a);
}

export function normalizeGymRadiusMeters(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_GYM_RADIUS_METERS;
  }
  return Math.min(
    MAX_GYM_RADIUS_METERS,
    Math.max(MIN_GYM_RADIUS_METERS, Math.round(value))
  );
}

export function normalizeCoordinate(
  value: unknown,
  min: number,
  max: number
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  if (value < min || value > max) {
    return null;
  }
  return roundTo(value, 6);
}

export function normalizeGymSettings(raw: unknown): GymSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      weightUnitOverride: null,
      equipment: { ...DEFAULT_GYM_EQUIPMENT_SETTINGS },
      defaultTemplateIds: [],
      templateMode: 'prioritize',
    };
  }

  const record = raw as Partial<GymSettings>;
  const eq =
    record.equipment && typeof record.equipment === 'object' && !Array.isArray(record.equipment)
      ? (record.equipment as Partial<GymEquipmentSettings>)
      : {};

  const weightUnitOverride =
    typeof record.weightUnitOverride === 'string' && isWeightUnit(record.weightUnitOverride)
      ? record.weightUnitOverride
      : null;

  const templateMode: GymTemplateMode =
    record.templateMode === 'filter' ? 'filter' : 'prioritize';

  const seenTemplates = new Set<string>();
  const defaultTemplateIds: string[] = [];
  if (Array.isArray(record.defaultTemplateIds)) {
    for (const item of record.defaultTemplateIds) {
      if (typeof item === 'string') {
        const trimmed = item.trim();
        if (trimmed.length > 0 && !seenTemplates.has(trimmed)) {
          seenTemplates.add(trimmed);
          defaultTemplateIds.push(trimmed);
        }
      }
    }
  }

  return {
    weightUnitOverride,
    equipment: {
      barbellWeightKg: normalizePositiveNumber(eq.barbellWeightKg),
      availablePlatesKg: normalizePlatesArray(eq.availablePlatesKg),
      plateIncrementKg: normalizePositiveNumber(eq.plateIncrementKg),
      dumbbellIncrementKg: normalizePositiveNumber(eq.dumbbellIncrementKg),
      dumbbellMaxKg: normalizePositiveNumber(eq.dumbbellMaxKg),
      cableStackIncrementKg: normalizePositiveNumber(eq.cableStackIncrementKg),
      cableStackMaxKg: normalizePositiveNumber(eq.cableStackMaxKg),
    },
    defaultTemplateIds,
    templateMode,
  };
}

export function parseGymSettingsJson(raw: string | null | undefined): GymSettings {
  if (!raw || raw.trim().length === 0) {
    return normalizeGymSettings(null);
  }

  try {
    return normalizeGymSettings(JSON.parse(raw));
  } catch {
    return normalizeGymSettings(null);
  }
}

export function createStandardGymPreset(preset: 'kg' | 'lb' | 'home_kg'): GymSettings {
  if (preset === 'lb') {
    return {
      weightUnitOverride: 'lb',
      equipment: {
        barbellWeightKg: roundTo(convertUnitToKg(STANDARD_LB_BARBELL_LB, 'lb'), 3),
        availablePlatesKg: STANDARD_LB_PLATES_LB.map((lb) =>
          roundTo(convertUnitToKg(lb, 'lb'), 3)
        ),
        plateIncrementKg: roundTo(convertUnitToKg(5, 'lb'), 3),
        dumbbellIncrementKg: roundTo(convertUnitToKg(5, 'lb'), 3),
        dumbbellMaxKg: roundTo(convertUnitToKg(100, 'lb'), 3),
        cableStackIncrementKg: roundTo(convertUnitToKg(10, 'lb'), 3),
        cableStackMaxKg: roundTo(convertUnitToKg(200, 'lb'), 3),
      },
      defaultTemplateIds: [],
      templateMode: 'prioritize',
    };
  }

  if (preset === 'home_kg') {
    return {
      weightUnitOverride: 'kg',
      equipment: {
        barbellWeightKg: 20,
        availablePlatesKg: [20, 15, 10, 5, 2.5, 1.25],
        plateIncrementKg: 2.5,
        dumbbellIncrementKg: 2.5,
        dumbbellMaxKg: 32.5,
        cableStackIncrementKg: null,
        cableStackMaxKg: null,
      },
      defaultTemplateIds: [],
      templateMode: 'prioritize',
    };
  }

  return {
    weightUnitOverride: 'kg',
    equipment: {
      barbellWeightKg: STANDARD_KG_BARBELL_KG,
      availablePlatesKg: [...STANDARD_KG_PLATES_KG],
      plateIncrementKg: 2.5,
      dumbbellIncrementKg: 2.5,
      dumbbellMaxKg: 50,
      cableStackIncrementKg: 5,
      cableStackMaxKg: 100,
    },
    defaultTemplateIds: [],
    templateMode: 'prioritize',
  };
}

/**
 * Idempotent SQLite schema migration for saved gyms and workout session location metadata.
 * Safe to run repeatedly on fresh DBs, existing DBs, and older imported backups.
 */
export async function runGymLocationMigrations(db: SqliteExecutor): Promise<void> {
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS gyms (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      latitude REAL,
      longitude REAL,
      radius_meters INTEGER NOT NULL DEFAULT ${DEFAULT_GYM_RADIUS_METERS},
      is_default INTEGER NOT NULL DEFAULT 0,
      settings_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_gyms_is_default
      ON gyms(is_default DESC, updated_at DESC);
  `);

  const sessionColumns = await db.getAllAsync<{ name: string }>(
    'PRAGMA table_info(workout_sessions);'
  );
  const existingSet = new Set(sessionColumns.map((col) => col.name));

  const locationColumns: { name: string; ddl: string }[] = [
    { name: 'gym_id', ddl: 'gym_id TEXT' },
    { name: 'location_name', ddl: 'location_name TEXT' },
    { name: 'latitude', ddl: 'latitude REAL' },
    { name: 'longitude', ddl: 'longitude REAL' },
  ];

  for (const col of locationColumns) {
    if (!existingSet.has(col.name)) {
      await db.execAsync(`ALTER TABLE workout_sessions ADD COLUMN ${col.ddl};`);
    }
  }

  await db.execAsync(`
    CREATE INDEX IF NOT EXISTS idx_workout_sessions_gym_id
      ON workout_sessions(gym_id);
  `);
}

/** Haversine great-circle distance in meters between two WGS84 coordinates. */
export function calculateDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const EARTH_RADIUS_M = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const rLat1 = toRad(lat1);
  const rLat2 = toRad(lat2);

  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const a =
    sinLat * sinLat + Math.cos(rLat1) * Math.cos(rLat2) * sinLon * sinLon;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));

  return EARTH_RADIUS_M * c;
}

export function formatDistanceMeters(distanceMeters: number): string {
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0) {
    return '';
  }

  if (distanceMeters < 1000) {
    return `${Math.round(distanceMeters)}m`;
  }

  const km = distanceMeters / 1000;
  return km >= 10
    ? `${Math.round(km)} km`
    : `${(Math.round(km * 10) / 10).toFixed(1)} km`;
}

export function findNearestMatchingGym(
  gyms: Gym[],
  coords: GymCoordinates
): GymDetectionMatch | null {
  let bestMatch: GymDetectionMatch | null = null;

  for (const gym of gyms) {
    if (gym.latitude === null || gym.longitude === null) {
      continue;
    }

    const distanceMeters = calculateDistanceMeters(
      coords.latitude,
      coords.longitude,
      gym.latitude,
      gym.longitude
    );

    if (distanceMeters > gym.radiusMeters) {
      continue;
    }

    if (
      !bestMatch ||
      distanceMeters < bestMatch.distanceMeters - 0.5 ||
      (Math.abs(distanceMeters - bestMatch.distanceMeters) <= 0.5 &&
        gym.isDefault &&
        !bestMatch.gym.isDefault)
    ) {
      bestMatch = {
        gym,
        distanceMeters,
        matchedBy: 'gps',
      };
    }
  }

  return bestMatch;
}

export function getDefaultGym(gyms: Gym[]): Gym | null {
  return gyms.find((gym) => gym.isDefault) ?? null;
}

export function resolveGymForLocation(
  gyms: Gym[],
  coords: GymCoordinates | null
): GymDetectionResult {
  if (coords) {
    const gpsMatch = findNearestMatchingGym(gyms, coords);
    if (gpsMatch) {
      return {
        ...gpsMatch,
        coords,
      };
    }
  }

  const fallback = getDefaultGym(gyms);
  if (fallback) {
    const distanceMeters =
      coords && fallback.latitude !== null && fallback.longitude !== null
        ? calculateDistanceMeters(
            coords.latitude,
            coords.longitude,
            fallback.latitude,
            fallback.longitude
          )
        : null;

    return {
      gym: fallback,
      distanceMeters,
      matchedBy: 'default',
      coords,
    };
  }

  return {
    gym: null,
    distanceMeters: null,
    matchedBy: 'none',
    coords,
  };
}

export function getEffectiveWeightUnit(
  globalUnit: WeightUnit,
  activeGym: Gym | null
): WeightUnit {
  return activeGym?.settings.weightUnitOverride ?? globalUnit;
}

export function inferExerciseEquipmentKind(exerciseName: string): EquipmentKind {
  const lower = exerciseName.trim().toLowerCase();
  if (!lower) {
    return 'other';
  }

  if (
    /\b(dumbbell|db|goblet|hammer curl|arnold|lateral raise|front raise|rear delt fly|bulgarian)\b/.test(
      lower
    )
  ) {
    return 'dumbbell';
  }

  if (
    /\b(cable|pulldown|pushdown|face pull|machine|leg press|leg extension|leg curl|hack squat|pec deck|chest fly|seated row|assisted|lat pull|crossover|tricep extension|calf raise machine)\b/.test(
      lower
    )
  ) {
    return 'cable';
  }

  if (
    /\b(barbell|bench press|back squat|front squat|squat|deadlift|overhead press|military press|romanian deadlift|rdl|hip thrust|ez-bar|ez bar|preacher curl|pendlay|smith|clean|snatch|barbell row|bent-over row|incline bench|decline bench)\b/.test(
      lower
    )
  ) {
    return 'barbell';
  }

  if (
    /\b(pull-up|pullup|chin-up|chinup|dip|push-up|pushup|plank|crunch|hanging|sit-up|burpee|bodyweight)\b/.test(
      lower
    )
  ) {
    return 'bodyweight';
  }

  return 'other';
}

export function getEffectiveBarbellWeightKg(
  gym: Gym | null,
  unit: WeightUnit
): number {
  const configured = gym?.settings.equipment.barbellWeightKg;
  if (configured !== null && configured !== undefined && configured > 0) {
    return configured;
  }

  return unit === 'lb'
    ? roundTo(convertUnitToKg(STANDARD_LB_BARBELL_LB, 'lb'), 3)
    : STANDARD_KG_BARBELL_KG;
}

export function getEffectiveAvailablePlatesKg(
  gym: Gym | null,
  unit: WeightUnit
): number[] {
  const configured = gym?.settings.equipment.availablePlatesKg;
  if (configured && configured.length > 0) {
    return [...configured].sort((a, b) => b - a);
  }

  return unit === 'lb'
    ? STANDARD_LB_PLATES_LB.map((lb) => roundTo(convertUnitToKg(lb, 'lb'), 3))
    : [...STANDARD_KG_PLATES_KG];
}

export function getEffectiveWeightStepKg(
  gym: Gym | null,
  exerciseName: string,
  unit: WeightUnit
): number {
  const equipment = gym?.settings.equipment;
  const kind = inferExerciseEquipmentKind(exerciseName);

  if (equipment) {
    if (kind === 'dumbbell' && equipment.dumbbellIncrementKg) {
      return equipment.dumbbellIncrementKg;
    }

    if (kind === 'cable' && equipment.cableStackIncrementKg) {
      return equipment.cableStackIncrementKg;
    }

    if (kind === 'barbell') {
      if (equipment.plateIncrementKg) {
        return equipment.plateIncrementKg;
      }
      if (equipment.availablePlatesKg && equipment.availablePlatesKg.length > 0) {
        const smallestPlate =
          equipment.availablePlatesKg[equipment.availablePlatesKg.length - 1];
        return roundTo(smallestPlate * 2, 3);
      }
    }

    if (equipment.plateIncrementKg) {
      return equipment.plateIncrementKg;
    }
  }

  return unit === 'lb' ? roundTo(convertUnitToKg(5, 'lb'), 3) : 2.5;
}

export function getEffectiveMaxWeightKg(
  gym: Gym | null,
  exerciseName: string
): number | null {
  const equipment = gym?.settings.equipment;
  if (!equipment) {
    return null;
  }

  const kind = inferExerciseEquipmentKind(exerciseName);
  if (kind === 'dumbbell') {
    return equipment.dumbbellMaxKg;
  }

  if (kind === 'cable') {
    return equipment.cableStackMaxKg;
  }

  return null;
}

export function hasCustomEquipmentSettings(gym: Gym | null): boolean {
  if (!gym) {
    return false;
  }
  const eq = gym.settings.equipment;
  return (
    eq.barbellWeightKg !== null ||
    (eq.availablePlatesKg !== null && eq.availablePlatesKg.length > 0) ||
    eq.plateIncrementKg !== null ||
    eq.dumbbellIncrementKg !== null ||
    eq.dumbbellMaxKg !== null ||
    eq.cableStackIncrementKg !== null ||
    eq.cableStackMaxKg !== null
  );
}

/**
 * Computes greedy per-side plate breakdown for a barbell weight.
 */
export function calculateBarbellPlatesPerSide(
  totalWeightKg: number,
  barbellWeightKg: number,
  availablePlatesKg: number[]
): PlateBreakdown {
  const sortedPlates = [...availablePlatesKg]
    .filter((p) => Number.isFinite(p) && p > 0)
    .sort((a, b) => b - a);

  if (!Number.isFinite(totalWeightKg) || totalWeightKg <= 0) {
    return {
      barbellWeightKg,
      perSideKg: [],
      achievableTotalKg: 0,
      remainderKg: 0,
      belowBar: true,
      exact: totalWeightKg === 0,
    };
  }

  if (totalWeightKg < barbellWeightKg - 0.01) {
    return {
      barbellWeightKg,
      perSideKg: [],
      achievableTotalKg: roundTo(barbellWeightKg, 3),
      remainderKg: roundTo(barbellWeightKg - totalWeightKg, 3),
      belowBar: true,
      exact: false,
    };
  }

  const targetPerSide = (totalWeightKg - barbellWeightKg) / 2;
  let remainingPerSide = targetPerSide;
  const perSideKg: number[] = [];

  for (const plate of sortedPlates) {
    // Allow tiny floating-point tolerance (15g) for lb->kg roundtrips
    while (remainingPerSide + 0.015 >= plate && perSideKg.length < 16) {
      perSideKg.push(plate);
      remainingPerSide -= plate;
    }
  }

  const loadedPerSide = perSideKg.reduce((sum, plate) => sum + plate, 0);
  const achievableTotalKg = roundTo(barbellWeightKg + loadedPerSide * 2, 3);
  const remainderKg = roundTo(Math.abs(totalWeightKg - achievableTotalKg), 3);

  return {
    barbellWeightKg: roundTo(barbellWeightKg, 3),
    perSideKg,
    achievableTotalKg,
    remainderKg,
    belowBar: false,
    exact: remainderKg <= 0.04,
  };
}

/**
 * Snaps a weight to the active gym's equipment increments/barbell plates and optional max cap.
 */
export function snapWeightToGymEquipmentKg(
  weightKg: number,
  gym: Gym | null,
  exerciseName: string,
  unit: WeightUnit
): { weightKg: number; clampedToMax: boolean } {
  if (!Number.isFinite(weightKg) || weightKg === 0) {
    return { weightKg: 0, clampedToMax: false };
  }

  const sign = weightKg < 0 ? -1 : 1;
  const absWeightKg = Math.abs(weightKg);
  const kind = inferExerciseEquipmentKind(exerciseName);
  const maxWeightKg = getEffectiveMaxWeightKg(gym, exerciseName);

  // For positive barbell weights when barbell or plates are configured, snap via bar + plates
  if (
    sign > 0 &&
    kind === 'barbell' &&
    gym &&
    (gym.settings.equipment.barbellWeightKg !== null ||
      (gym.settings.equipment.availablePlatesKg !== null &&
        gym.settings.equipment.availablePlatesKg.length > 0))
  ) {
    const barKg = getEffectiveBarbellWeightKg(gym, unit);
    const platesKg = getEffectiveAvailablePlatesKg(gym, unit);
    if (absWeightKg <= barKg) {
      return { weightKg: roundTo(barKg, 3), clampedToMax: false };
    }

    const stepKg =
      gym.settings.equipment.plateIncrementKg ??
      roundTo(platesKg[platesKg.length - 1] * 2, 3);
    const stepsAboveBar = Math.round((absWeightKg - barKg) / stepKg);
    const candidate = roundTo(barKg + Math.max(0, stepsAboveBar) * stepKg, 3);
    const breakdown = calculateBarbellPlatesPerSide(candidate, barKg, platesKg);
    return { weightKg: breakdown.achievableTotalKg, clampedToMax: false };
  }

  const stepKg = getEffectiveWeightStepKg(gym, exerciseName, unit);
  let snapped =
    stepKg > 0 ? roundTo(Math.round(absWeightKg / stepKg) * stepKg, 3) : roundTo(absWeightKg, 3);

  // If no custom gym equipment is set, preserve unit-clean rounding (e.g., 5 lb exact)
  if (!gym || !hasCustomEquipmentSettings(gym)) {
    const unitStep = unit === 'lb' ? 5 : 2.5;
    snapped = roundTo(
      convertUnitToKg(
        Math.round(convertKgToUnit(absWeightKg, unit) / unitStep) * unitStep,
        unit
      ),
      3
    );
  }

  let clampedToMax = false;
  if (maxWeightKg !== null && snapped > maxWeightKg) {
    snapped = roundTo(maxWeightKg, 3);
    clampedToMax = true;
  }

  return { weightKg: roundTo(sign * snapped, 3), clampedToMax };
}

/**
 * Applies an active gym's default templates (pin to top or filter) to an ordered workout list.
 */
export function applyGymTemplatesToWorkouts(
  orderedWorkouts: Workout[],
  activeGym: Gym | null,
  showAllOverride = false
): {
  workouts: Workout[];
  gymTemplateIdSet: Set<string>;
  hiddenCount: number;
  isFiltering: boolean;
} {
  if (!activeGym || activeGym.settings.defaultTemplateIds.length === 0) {
    return {
      workouts: orderedWorkouts,
      gymTemplateIdSet: new Set(),
      hiddenCount: 0,
      isFiltering: false,
    };
  }

  const existingById = new Map(orderedWorkouts.map((w) => [w.id, w]));
  const pinnedWorkouts: Workout[] = [];
  const gymTemplateIdSet = new Set<string>();

  for (const id of activeGym.settings.defaultTemplateIds) {
    const workout = existingById.get(id);
    if (workout) {
      pinnedWorkouts.push(workout);
      gymTemplateIdSet.add(id);
    }
  }

  if (pinnedWorkouts.length === 0) {
    return {
      workouts: orderedWorkouts,
      gymTemplateIdSet,
      hiddenCount: 0,
      isFiltering: false,
    };
  }

  const remaining = orderedWorkouts.filter((w) => !gymTemplateIdSet.has(w.id));

  if (activeGym.settings.templateMode === 'filter' && !showAllOverride) {
    return {
      workouts: pinnedWorkouts,
      gymTemplateIdSet,
      hiddenCount: remaining.length,
      isFiltering: true,
    };
  }

  return {
    workouts: [...pinnedWorkouts, ...remaining],
    gymTemplateIdSet,
    hiddenCount: 0,
    isFiltering: false,
  };
}

export function formatGymSettingsChips(
  gym: Gym,
  globalUnit: WeightUnit
): string[] {
  const chips: string[] = [];
  const unit = getEffectiveWeightUnit(globalUnit, gym);
  const eq = gym.settings.equipment;

  if (gym.settings.weightUnitOverride) {
    chips.push(gym.settings.weightUnitOverride.toUpperCase());
  }

  if (eq.barbellWeightKg !== null) {
    chips.push(`Bar ${formatWeightFromKg(eq.barbellWeightKg, unit)}`);
  }

  if (eq.availablePlatesKg && eq.availablePlatesKg.length > 0) {
    chips.push(`${eq.availablePlatesKg.length} plates`);
  }

  if (eq.dumbbellIncrementKg !== null || eq.dumbbellMaxKg !== null) {
    const parts: string[] = [];
    if (eq.dumbbellIncrementKg !== null) {
      parts.push(`+${formatWeightFromKg(eq.dumbbellIncrementKg, unit)}`);
    }
    if (eq.dumbbellMaxKg !== null) {
      parts.push(`max ${formatWeightFromKg(eq.dumbbellMaxKg, unit)}`);
    }
    chips.push(`DB ${parts.join(' · ')}`);
  }

  if (eq.cableStackIncrementKg !== null || eq.cableStackMaxKg !== null) {
    const parts: string[] = [];
    if (eq.cableStackIncrementKg !== null) {
      parts.push(`+${formatWeightFromKg(eq.cableStackIncrementKg, unit)}`);
    }
    if (eq.cableStackMaxKg !== null) {
      parts.push(`max ${formatWeightFromKg(eq.cableStackMaxKg, unit)}`);
    }
    chips.push(`Stack ${parts.join(' · ')}`);
  }

  if (gym.settings.defaultTemplateIds.length > 0) {
    const count = gym.settings.defaultTemplateIds.length;
    const modeLabel = gym.settings.templateMode === 'filter' ? 'filter' : 'pinned';
    chips.push(`${count} template${count === 1 ? '' : 's'} (${modeLabel})`);
  }

  return chips;
}
