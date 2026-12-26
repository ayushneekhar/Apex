import type * as ExpoLocation from 'expo-location';

import type { GymCoordinates } from '@/types/workout';

export type LocationPermissionState =
  | 'granted'
  | 'denied'
  | 'undetermined'
  | 'unavailable';

export type LocationFixResult =
  | {
      ok: true;
      coords: GymCoordinates;
      accuracyMeters: number | null;
      fromCache: boolean;
    }
  | {
      ok: false;
      reason:
        | 'unavailable'
        | 'permission_denied'
        | 'services_disabled'
        | 'timeout'
        | 'error';
      message: string;
    };

let cachedLocationModule: typeof ExpoLocation | null | undefined;

function getLocationModule(): typeof ExpoLocation | null {
  if (cachedLocationModule !== undefined) {
    return cachedLocationModule;
  }

  try {
    // Lazy require so older native binaries without ExpoLocation linked degrade gracefully.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-location') as typeof ExpoLocation;
    if (mod && typeof mod.getForegroundPermissionsAsync === 'function') {
      cachedLocationModule = mod;
      return mod;
    }
    cachedLocationModule = null;
    return null;
  } catch {
    cachedLocationModule = null;
    return null;
  }
}

export function isLocationModuleAvailable(): boolean {
  return getLocationModule() !== null;
}

export async function getLocationPermissionState(): Promise<LocationPermissionState> {
  const Location = getLocationModule();
  if (!Location) {
    return 'unavailable';
  }

  try {
    const status = await Location.getForegroundPermissionsAsync();
    if (status.granted) {
      return 'granted';
    }
    if (status.status === Location.PermissionStatus.UNDETERMINED) {
      return 'undetermined';
    }
    return 'denied';
  } catch {
    return 'unavailable';
  }
}

// A timeout around getCurrentPositionAsync only stops waiting in JS. A
// short-lived watch lets us stop native updates too, even on late registration.
function requestPosition(
  location: typeof ExpoLocation,
  highAccuracy: boolean,
  timeoutMs: number,
  mayPrompt: boolean
): Promise<ExpoLocation.LocationObject> {
  return new Promise((resolve, reject) => {
    let subscription: ExpoLocation.LocationSubscription | undefined;
    let finished = false;
    const stop = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      subscription?.remove();
    };
    const fail = (error: unknown) => {
      stop();
      reject(error);
    };
    const timer = setTimeout(() => fail(new Error('Location request timed out.')), timeoutMs);
    void location.watchPositionAsync(
      {
        accuracy: highAccuracy ? location.Accuracy.High : location.Accuracy.Balanced,
        mayShowUserSettingsDialog: mayPrompt,
      },
      (position) => {
        stop();
        resolve(position);
      },
      (message) => fail(new Error(message))
    ).then((watch) => {
      if (finished) watch.remove();
      else subscription = watch;
    }, fail);
  });
}

function toFix(
  position: ExpoLocation.LocationObject,
  fromCache: boolean
): LocationFixResult {
  const { latitude, longitude, accuracy } = position.coords;
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
      !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
    return {
      ok: false,
      reason: 'error',
      message: 'Received invalid GPS coordinates.',
    };
  }

  return {
    ok: true,
    coords: {
      latitude: Math.round(latitude * 1_000_000) / 1_000_000,
      longitude: Math.round(longitude * 1_000_000) / 1_000_000,
    },
    accuracyMeters:
      typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy >= 0
        ? Math.round(accuracy)
        : null,
    fromCache,
  };
}

/**
 * Resolves the device's current coordinates without ever throwing.
 * - For silent auto-detection: pass `requestPermission: false`, `highAccuracy: false`.
 * - For explicit user action ("Use Current Location" / "Re-detect"): pass `requestPermission: true`.
 */
export async function getCurrentCoordinates(options?: {
  requestPermission?: boolean;
  highAccuracy?: boolean;
  timeoutMs?: number;
  allowLastKnown?: boolean;
}): Promise<LocationFixResult> {
  const Location = getLocationModule();
  if (!Location) {
    return {
      ok: false,
      reason: 'unavailable',
      message: 'Location module is not available in this build. Install the latest APK to enable GPS.',
    };
  }

  const requestPermission = options?.requestPermission ?? false;
  const highAccuracy = options?.highAccuracy ?? false;
  const timeoutMs = options?.timeoutMs ?? (highAccuracy ? 12_000 : 4_500);
  const allowLastKnown = options?.allowLastKnown ?? !highAccuracy;

  try {
    let permission = await Location.getForegroundPermissionsAsync();
    if (!permission.granted) {
      if (!requestPermission) {
        return {
          ok: false,
          reason: 'permission_denied',
          message: 'Location permission has not been granted yet.',
        };
      }

      permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) {
        return {
          ok: false,
          reason: 'permission_denied',
          message: 'Location permission was denied. Enable it in system settings to use GPS auto-detection.',
        };
      }
    }

    const servicesEnabled = await Location.hasServicesEnabledAsync();
    if (!servicesEnabled) {
      return {
        ok: false,
        reason: 'services_disabled',
        message: 'Location services (GPS) are turned off on this device.',
      };
    }

    if (allowLastKnown) {
      try {
        const lastKnown = await Location.getLastKnownPositionAsync({
          maxAge: 120_000,
          requiredAccuracy: 300,
        });
        if (lastKnown) {
          return toFix(lastKnown, true);
        }
      } catch {
        // Fall through to fresh position request.
      }
    }

    try {
      const current = await requestPosition(Location, highAccuracy, timeoutMs, requestPermission);
      return toFix(current, false);
    } catch (error) {
      // Explicit fresh-fix requests should never silently return stale coordinates.
      if (allowLastKnown) {
        const fallback = await Location.getLastKnownPositionAsync({
          maxAge: 300_000,
          requiredAccuracy: 500,
        }).catch(() => null);
        if (fallback) return toFix(fallback, true);
      }

      const timedOut =
        error instanceof Error && /timed out/i.test(error.message);
      return {
        ok: false,
        reason: timedOut ? 'timeout' : 'error',
        message: timedOut
          ? 'Could not lock onto GPS signal in time. Try again near a window or outdoors.'
          : error instanceof Error && error.message.trim().length > 0
            ? error.message.trim()
            : 'Unable to determine current location.',
      };
    }
  } catch (error) {
    return {
      ok: false,
      reason: 'error',
      message:
        error instanceof Error && error.message.trim().length > 0
          ? error.message.trim()
          : 'Unable to access device location.',
    };
  }
}
