import { useIsFocused } from '@react-navigation/native';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Switch, View } from 'react-native';

import { AppText } from '@/components/ui/app-text';
import { NeonButton } from '@/components/ui/neon-button';
import { NeonInput } from '@/components/ui/neon-input';
import { useAppTheme } from '@/hooks/use-app-theme';
import {
  DEFAULT_SERVER_SYNC_CONFIG,
  isValidServerUrl,
  loadServerSyncConfig,
  loadServerSyncStatus,
  saveServerSyncConfig,
  subscribeServerSyncStatus,
  syncNow,
  type ServerSyncConfig,
  type ServerSyncStatus,
} from '@/lib/server-sync';

import { styles } from './ServerSyncSection.styles';

function formatRelativeSyncTime(timestampMs: number, nowMs: number): string {
  const diffMs = Math.max(0, nowMs - timestampMs);
  const diffMinutes = Math.floor(diffMs / 60_000);

  if (diffMinutes < 1) {
    return 'Last synced just now';
  }

  if (diffMinutes < 60) {
    return `Last synced ${diffMinutes} min ago`;
  }

  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) {
    return `Last synced ${diffHours} hr ago`;
  }

  const diffDays = Math.floor(diffHours / 24);
  return `Last synced ${diffDays} ${diffDays === 1 ? 'day' : 'days'} ago`;
}

export function ServerSyncSection() {
  const theme = useAppTheme();
  const isFocused = useIsFocused();

  const [config, setConfig] = useState<ServerSyncConfig>(DEFAULT_SERVER_SYNC_CONFIG);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState<ServerSyncStatus>({
    dirty: false,
    lastSuccessAt: null,
    lastError: null,
    inFlight: false,
    lastAppliedOpsCount: 0,
  });
  const [manualSyncing, setManualSyncing] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    let mounted = true;

    void Promise.all([loadServerSyncConfig(), loadServerSyncStatus()]).then(
      ([loadedConfig, loadedStatus]) => {
        if (!mounted) {
          return;
        }

        setConfig(loadedConfig);
        setStatus(loadedStatus);
        setNowMs(Date.now());
        setLoaded(true);
      }
    );

    const unsubscribe = subscribeServerSyncStatus((nextStatus) => {
      if (!mounted) {
        return;
      }

      setStatus(nextStatus);
      setNowMs(Date.now());
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!isFocused) {
      return;
    }
    const refreshNow = () => {
      setNowMs(Date.now());
    };
    const immediateId = setTimeout(refreshNow, 0);
    const intervalId = setInterval(refreshNow, 30_000);
    return () => {
      clearTimeout(immediateId);
      clearInterval(intervalId);
    };
  }, [isFocused]);

  const urlFormatInvalid =
    config.serverUrl.trim().length > 0 && !isValidServerUrl(config.serverUrl);
  const syncing = manualSyncing || status.inFlight;

  const persistConfig = useCallback(async (nextConfig: ServerSyncConfig) => {
    try {
      const saved = await saveServerSyncConfig(nextConfig);
      setConfig(saved);
      return saved;
    } catch (error) {
      setValidationError(
        error instanceof Error ? error.message : 'Failed to save server sync settings.'
      );
      return nextConfig;
    }
  }, []);

  const handleToggleEnabled = useCallback(
    (nextEnabled: boolean) => {
      setValidationError(null);
      const nextConfig: ServerSyncConfig = {
        ...config,
        enabled: nextEnabled,
      };
      setConfig(nextConfig);
      void persistConfig(nextConfig);
    },
    [config, persistConfig]
  );

  const handleFieldChange = useCallback(
    (field: Exclude<keyof ServerSyncConfig, 'enabled'>, value: string) => {
      setValidationError(null);
      setConfig((prev) => ({
        ...prev,
        [field]: value,
      }));
    },
    []
  );

  const handleFieldBlur = useCallback(() => {
    if (!loaded) {
      return;
    }

    void persistConfig(config);
  }, [config, loaded, persistConfig]);

  const handleSyncNow = useCallback(async () => {
    setValidationError(null);

    if (!isValidServerUrl(config.serverUrl)) {
      setValidationError('Server URL must start with https:// or http://.');
      return;
    }

    if (!config.syncToken.trim()) {
      setValidationError('Sync token is required.');
      return;
    }

    setManualSyncing(true);
    try {
      await persistConfig(config);
      await syncNow();
      const latestStatus = await loadServerSyncStatus();
      setStatus(latestStatus);
      setNowMs(Date.now());
    } finally {
      setManualSyncing(false);
    }
  }, [config, persistConfig]);

  const statusLine = useMemo(() => {
    if (validationError) {
      return {
        text: validationError,
        tone: 'danger' as const,
      };
    }

    if (urlFormatInvalid) {
      return {
        text: 'Server URL must start with https:// or http://.',
        tone: 'danger' as const,
      };
    }

    if (status.lastError) {
      return {
        text: `Last error: ${status.lastError}`,
        tone: 'danger' as const,
      };
    }

    if (status.lastSuccessAt !== null) {
      return {
        text: formatRelativeSyncTime(status.lastSuccessAt, nowMs),
        tone: 'success' as const,
      };
    }

    return {
      text: 'Not synced yet.',
      tone: 'muted' as const,
    };
  }, [nowMs, status.lastError, status.lastSuccessAt, urlFormatInvalid, validationError]);

  return (
    <View
      style={[
        styles.card,
        {
          borderColor: theme.palette.border,
          backgroundColor: theme.palette.panel,
        },
      ]}
    >
      <AppText variant="heading">Server Sync</AppText>
      <AppText tone="muted">
        Two-way sync with your self-hosted server: pull and apply queued AI agent changes, and upload your latest SQLite snapshot.
      </AppText>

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
          <AppText variant="label">Enable Server Sync</AppText>
          <AppText variant="micro" tone="muted">
            Automatically sync after workout and template changes
          </AppText>
        </View>
        <Switch
          value={config.enabled}
          onValueChange={handleToggleEnabled}
          disabled={!loaded}
          trackColor={{
            false: theme.palette.border,
            true: theme.palette.accent,
          }}
          thumbColor={theme.palette.textPrimary}
        />
      </View>

      <View style={styles.fieldStack}>
        <NeonInput
          label="Server URL"
          value={config.serverUrl}
          onChangeText={(value) => handleFieldChange('serverUrl', value)}
          onBlur={handleFieldBlur}
          placeholder="https://sync.example.com"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          editable={loaded && !syncing}
        />

        <NeonInput
          label="Sync Token"
          value={config.syncToken}
          onChangeText={(value) => handleFieldChange('syncToken', value)}
          onBlur={handleFieldBlur}
          placeholder="Bearer token"
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          editable={loaded && !syncing}
        />

        <NeonInput
          label="CF Access Client ID"
          value={config.cfClientId}
          onChangeText={(value) => handleFieldChange('cfClientId', value)}
          onBlur={handleFieldBlur}
          placeholder="Optional"
          autoCapitalize="none"
          autoCorrect={false}
          editable={loaded && !syncing}
        />

        <NeonInput
          label="CF Access Client Secret"
          value={config.cfClientSecret}
          onChangeText={(value) => handleFieldChange('cfClientSecret', value)}
          onBlur={handleFieldBlur}
          placeholder="Optional"
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          editable={loaded && !syncing}
        />
      </View>

      <View style={styles.actionStack}>
        <NeonButton
          title={syncing ? 'Syncing...' : 'Sync Now'}
          onPress={() => {
            void handleSyncNow();
          }}
          disabled={!loaded || syncing || urlFormatInvalid}
        />
      </View>

      <AppText tone={statusLine.tone}>{statusLine.text}</AppText>
    </View>
  );
}
