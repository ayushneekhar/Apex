import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';

import { AppText } from '@/components/ui/app-text';
import type { AppTheme } from '@/constants/app-themes';
import { designTokens } from '@/constants/design-system';
import { useAppTheme } from '@/hooks/use-app-theme';
import { getAgentBadgeLabel, type SourceFilter } from '@/lib/provenance';
import type { AuthorProvenance } from '@/types/workout';

import { styles } from './agent-badge.styles';

const { opacity } = designTokens;

export function AgentBadge({
  provenance,
  detailed = false,
  compact = false,
  theme: themeProp,
  style,
}: {
  provenance: Partial<AuthorProvenance> | null | undefined;
  detailed?: boolean;
  compact?: boolean;
  theme?: AppTheme;
  style?: StyleProp<ViewStyle>;
}) {
  const hookTheme = useAppTheme();
  const theme = themeProp ?? hookTheme;
  const label = getAgentBadgeLabel(provenance, detailed);

  if (!label) {
    return null;
  }

  return (
    <View
      style={[
        styles.badge,
        compact ? styles.badgeCompact : null,
        {
          borderColor: `${theme.palette.accentSecondary}55`,
          backgroundColor: `${theme.palette.accentSecondary}16`,
        },
        style,
      ]}
    >
      <Ionicons
        name="sparkles-outline"
        size={compact ? 10 : 12}
        color={theme.palette.accentSecondary}
      />
      <AppText
        variant="micro"
        numberOfLines={1}
        style={{ color: theme.palette.accentSecondary }}
      >
        {label}
      </AppText>
    </View>
  );
}

const FILTER_OPTIONS: { id: SourceFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'user', label: 'Mine' },
  { id: 'agent', label: 'Agent' },
];

export function SourceFilterBar({
  value,
  onChange,
  agentCount,
  theme: themeProp,
}: {
  value: SourceFilter;
  onChange: (next: SourceFilter) => void;
  agentCount?: number;
  theme?: AppTheme;
}) {
  const hookTheme = useAppTheme();
  const theme = themeProp ?? hookTheme;

  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel="Filter by author"
      style={[
        styles.filterTrack,
        {
          borderColor: theme.palette.border,
          backgroundColor: theme.palette.panelSoft,
        },
      ]}
    >
      {FILTER_OPTIONS.map((option) => {
        const selected = value === option.id;
        const isAgentTab = option.id === 'agent';
        const activeBg = isAgentTab ? theme.palette.accentSecondary : theme.palette.accent;

        return (
          <Pressable
            key={option.id}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => onChange(option.id)}
            style={({ pressed }) => [
              styles.filterOption,
              {
                backgroundColor: selected ? activeBg : 'transparent',
                opacity: pressed ? opacity.pressedSoft : 1,
              },
            ]}
          >
            {isAgentTab ? (
              <Ionicons
                name="sparkles-outline"
                size={12}
                color={selected ? theme.palette.accentContrast : theme.palette.accentSecondary}
              />
            ) : null}
            <AppText
              variant="micro"
              style={{
                color: selected
                  ? theme.palette.accentContrast
                  : isAgentTab
                    ? theme.palette.accentSecondary
                    : theme.palette.textMuted,
              }}
            >
              {isAgentTab && typeof agentCount === 'number'
                ? `${option.label} (${agentCount})`
                : option.label}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}
