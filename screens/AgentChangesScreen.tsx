import Ionicons from '@expo/vector-icons/Ionicons';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AgentBadge } from '@/components/ui/agent-badge';
import { AppText } from '@/components/ui/app-text';
import { NeonGridBackground } from '@/components/ui/neon-grid-background';
import { designTokens } from '@/constants/design-system';
import { useAppTheme } from '@/hooks/use-app-theme';
import { syncNow } from '@/lib/server-sync';
import { useAppStore } from '@/store/use-app-store';
import type { RootStackParamList } from '@/types/navigation';
import type { AgentChangeLogEntry } from '@/types/workout';

import { ErrorNotice } from './workouts/components/common/ErrorNotice';
import { styles } from './AgentChangesScreen.styles';

type FilterMode = 'active' | 'all' | 'undone';

type ChangeDisplayGroup =
  | {
      kind: 'single';
      key: string;
      entry: AgentChangeLogEntry;
    }
  | {
      kind: 'batch';
      key: string;
      batchId: string;
      agentName: string;
      createdAt: number;
      entries: AgentChangeLogEntry[];
      activeCount: number;
    };

const FILTER_OPTIONS: { id: FilterMode; label: string }[] = [
  { id: 'active', label: 'Active' },
  { id: 'all', label: 'All' },
  { id: 'undone', label: 'Undone' },
];

const timestampFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

function formatOpTypeLabel(opType: string): string {
  return opType.replace(/_/g, ' ');
}

function buildDisplayGroups(entries: AgentChangeLogEntry[]): ChangeDisplayGroup[] {
  const batchMap = new Map<string, AgentChangeLogEntry[]>();
  entries.forEach((entry) => {
    if (!entry.batchId) {
      return;
    }
    const existing = batchMap.get(entry.batchId);
    if (existing) {
      existing.push(entry);
    } else {
      batchMap.set(entry.batchId, [entry]);
    }
  });

  const emittedBatches = new Set<string>();
  const groups: ChangeDisplayGroup[] = [];

  for (const entry of entries) {
    if (entry.batchId) {
      const batchEntries = batchMap.get(entry.batchId) ?? [];
      if (batchEntries.length >= 2) {
        if (emittedBatches.has(entry.batchId)) {
          continue;
        }
        emittedBatches.add(entry.batchId);
        groups.push({
          kind: 'batch',
          key: `batch:${entry.batchId}`,
          batchId: entry.batchId,
          agentName: batchEntries[0].agentName,
          createdAt: batchEntries[0].createdAt,
          entries: batchEntries,
          activeCount: batchEntries.filter((e) => e.undoneAt === null).length,
        });
        continue;
      }
    }

    groups.push({
      kind: 'single',
      key: entry.id,
      entry,
    });
  }

  return groups;
}

export default function AgentChangesScreen() {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { layout, opacity } = designTokens;

  const agentChanges = useAppStore((state) => state.agentChanges);
  const mutating = useAppStore((state) => state.mutating);
  const refreshAgentChanges = useAppStore((state) => state.refreshAgentChanges);
  const undoAgentChange = useAppStore((state) => state.undoAgentChange);
  const undoAgentBatch = useAppStore((state) => state.undoAgentBatch);

  const [filter, setFilter] = useState<FilterMode>('active');
  const [syncing, setSyncing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    void refreshAgentChanges();
  }, [refreshAgentChanges]);

  const activeCount = useMemo(
    () => agentChanges.filter((item) => item.undoneAt === null).length,
    [agentChanges]
  );
  const undoneCount = agentChanges.length - activeCount;

  const filteredChanges = useMemo(() => {
    if (filter === 'active') {
      return agentChanges.filter((item) => item.undoneAt === null);
    }
    if (filter === 'undone') {
      return agentChanges.filter((item) => item.undoneAt !== null);
    }
    return agentChanges;
  }, [agentChanges, filter]);

  const groups = useMemo(() => buildDisplayGroups(filteredChanges), [filteredChanges]);

  const handleSyncNow = useCallback(async () => {
    setActionError(null);
    setSyncing(true);
    try {
      const res = await syncNow();
      if (!res.ok) {
        setActionError(res.error);
      }
      await refreshAgentChanges();
    } finally {
      setSyncing(false);
    }
  }, [refreshAgentChanges]);

  const handleUndoSingle = useCallback(
    (entry: AgentChangeLogEntry) => {
      Alert.alert(
        'Undo agent change?',
        `Revert "${entry.summary}"?`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Undo',
            style: 'destructive',
            onPress: () => {
              void (async () => {
                setActionError(null);
                try {
                  await undoAgentChange(entry.id);
                } catch (err) {
                  setActionError(
                    err instanceof Error ? err.message : 'Could not undo this change.'
                  );
                }
              })();
            },
          },
        ]
      );
    },
    [undoAgentChange]
  );

  const handleUndoBatch = useCallback(
    (batchId: string, count: number) => {
      Alert.alert(
        'Undo entire batch?',
        `Revert all ${count} active agent changes in this batch in reverse order?`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: `Undo ${count}`,
            style: 'destructive',
            onPress: () => {
              void (async () => {
                setActionError(null);
                try {
                  await undoAgentBatch(batchId);
                } catch (err) {
                  setActionError(
                    err instanceof Error ? err.message : 'Could not undo this batch.'
                  );
                }
              })();
            },
          },
        ]
      );
    },
    [undoAgentBatch]
  );

  const renderChangeItem = (entry: AgentChangeLogEntry) => {
    const isUndone = entry.undoneAt !== null;

    return (
      <View
        key={entry.id}
        style={[
          styles.changeCard,
          {
            borderColor: isUndone
              ? theme.palette.border
              : `${theme.palette.accentSecondary}44`,
            backgroundColor: isUndone
              ? theme.palette.panelSoft
              : `${theme.palette.accentSecondary}0d`,
            opacity: isUndone ? 0.72 : 1,
          },
        ]}
      >
        <View style={styles.changeTopRow}>
          <View style={styles.changeTitleWrap}>
            <AppText variant="label">{entry.summary}</AppText>
            <View style={styles.metaRow}>
              <AgentBadge
                compact
                detailed
                theme={theme}
                provenance={{
                  source: 'agent',
                  agentName: entry.agentName,
                  agentModifiedAt: entry.createdAt,
                }}
              />
              <View
                style={[
                  styles.opTypeChip,
                  {
                    borderColor: theme.palette.border,
                    backgroundColor: theme.palette.panel,
                  },
                ]}
              >
                <AppText variant="micro" tone="muted">
                  {formatOpTypeLabel(entry.opType)}
                </AppText>
              </View>
            </View>
          </View>
        </View>

        <View style={styles.changeActions}>
          <AppText variant="micro" tone="muted">
            {timestampFormatter.format(new Date(entry.createdAt))}
          </AppText>

          {isUndone ? (
            <View
              style={[
                styles.undonePill,
                {
                  borderColor: theme.palette.border,
                  backgroundColor: theme.palette.panel,
                },
              ]}
            >
              <Ionicons
                name="checkmark-done-outline"
                size={12}
                color={theme.palette.textMuted}
              />
              <AppText variant="micro" tone="muted">
                Undone
              </AppText>
            </View>
          ) : (
            <Pressable
              disabled={mutating}
              onPress={() => handleUndoSingle(entry)}
              style={({ pressed }) => [
                styles.undoButton,
                {
                  borderColor: `${theme.palette.danger}66`,
                  backgroundColor: `${theme.palette.danger}14`,
                  opacity: mutating
                    ? opacity.disabled
                    : pressed
                      ? opacity.pressedSoft
                      : 1,
                },
              ]}
            >
              <Ionicons name="arrow-undo-outline" size={14} color={theme.palette.danger} />
              <AppText variant="micro" style={{ color: theme.palette.danger }}>
                Undo
              </AppText>
            </Pressable>
          )}
        </View>
      </View>
    );
  };

  return (
    <View style={[styles.screen, { backgroundColor: theme.palette.background }]}>
      <NeonGridBackground />

      <ScrollView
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

          <Pressable
            disabled={syncing}
            onPress={() => {
              void handleSyncNow();
            }}
            style={({ pressed }) => [
              styles.syncPill,
              {
                borderColor: `${theme.palette.accentSecondary}55`,
                backgroundColor: `${theme.palette.accentSecondary}14`,
                opacity: syncing ? opacity.disabled : pressed ? opacity.pressedSoft : 1,
              },
            ]}
          >
            <Ionicons
              name="sync-outline"
              size={14}
              color={theme.palette.accentSecondary}
            />
            <AppText variant="micro" style={{ color: theme.palette.accentSecondary }}>
              {syncing ? 'Syncing...' : 'Sync Now'}
            </AppText>
          </Pressable>
        </View>

        <View
          style={[
            styles.hero,
            {
              borderColor: `${theme.palette.accentSecondary}55`,
              backgroundColor: theme.palette.panel,
            },
          ]}
        >
          <View style={styles.heroHeader}>
            <AppText variant="micro" style={{ color: theme.palette.accentSecondary }}>
              AI AGENT ACTIVITY
            </AppText>
            <Ionicons
              name="sparkles-outline"
              size={16}
              color={theme.palette.accentSecondary}
            />
          </View>
          <AppText variant="title">Agent Changes</AppText>
          <AppText tone="muted">
            Every change made by an AI agent is logged with a full snapshot so you can undo any single edit or batch.
          </AppText>

          <View style={styles.statRow}>
            <View
              style={[
                styles.statPill,
                {
                  borderColor: theme.palette.border,
                  backgroundColor: theme.palette.panelSoft,
                },
              ]}
            >
              <AppText variant="micro" tone="muted">
                Active changes
              </AppText>
              <AppText variant="heading" style={{ color: theme.palette.accentSecondary }}>
                {activeCount}
              </AppText>
            </View>
            <View
              style={[
                styles.statPill,
                {
                  borderColor: theme.palette.border,
                  backgroundColor: theme.palette.panelSoft,
                },
              ]}
            >
              <AppText variant="micro" tone="muted">
                Undone
              </AppText>
              <AppText variant="heading">{undoneCount}</AppText>
            </View>
          </View>
        </View>

        <View
          style={[
            styles.filterRow,
            {
              borderColor: theme.palette.border,
              backgroundColor: theme.palette.panelSoft,
            },
          ]}
        >
          {FILTER_OPTIONS.map((option) => {
            const selected = filter === option.id;
            return (
              <Pressable
                key={option.id}
                onPress={() => setFilter(option.id)}
                style={({ pressed }) => [
                  styles.filterButton,
                  {
                    backgroundColor: selected ? theme.palette.accentSecondary : 'transparent',
                    opacity: pressed ? opacity.pressedSoft : 1,
                  },
                ]}
              >
                <AppText
                  variant="micro"
                  style={{
                    color: selected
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

        {actionError ? <ErrorNotice message={actionError} /> : null}

        {groups.length === 0 ? (
          <View
            style={[
              styles.emptyCard,
              {
                borderColor: theme.palette.border,
                backgroundColor: theme.palette.panel,
              },
            ]}
          >
            <Ionicons
              name="sparkles-outline"
              size={28}
              color={theme.palette.textMuted}
            />
            <AppText variant="label">
              {filter === 'active'
                ? 'No active agent changes'
                : filter === 'undone'
                  ? 'No undone changes'
                  : 'No agent changes yet'}
            </AppText>
            <AppText tone="muted" style={styles.emptyText}>
              When an AI agent creates templates, logs sessions, or edits your data, each change will appear here with one-tap undo.
            </AppText>
          </View>
        ) : (
          groups.map((group) => {
            if (group.kind === 'single') {
              return renderChangeItem(group.entry);
            }

            return (
              <View
                key={group.key}
                style={[
                  styles.groupCard,
                  {
                    borderColor: `${theme.palette.accentSecondary}55`,
                    backgroundColor: theme.palette.panel,
                  },
                ]}
              >
                <View
                  style={[
                    styles.batchHeader,
                    { borderBottomColor: theme.palette.border },
                  ]}
                >
                  <View style={styles.batchHeaderText}>
                    <AppText variant="label">
                      Batch · {group.entries.length} changes
                    </AppText>
                    <AppText variant="micro" tone="muted">
                      {group.agentName} · {timestampFormatter.format(new Date(group.createdAt))}
                    </AppText>
                  </View>

                  {group.activeCount > 0 ? (
                    <Pressable
                      disabled={mutating}
                      onPress={() => handleUndoBatch(group.batchId, group.activeCount)}
                      style={({ pressed }) => [
                        styles.undoButton,
                        {
                          borderColor: `${theme.palette.danger}66`,
                          backgroundColor: `${theme.palette.danger}14`,
                          opacity: mutating
                            ? opacity.disabled
                            : pressed
                              ? opacity.pressedSoft
                              : 1,
                        },
                      ]}
                    >
                      <Ionicons
                        name="arrow-undo-outline"
                        size={14}
                        color={theme.palette.danger}
                      />
                      <AppText variant="micro" style={{ color: theme.palette.danger }}>
                        Undo batch
                      </AppText>
                    </Pressable>
                  ) : null}
                </View>

                {group.entries.map((entry) => renderChangeItem(entry))}
              </View>
            );
          })
        )}
      </ScrollView>
    </View>
  );
}
