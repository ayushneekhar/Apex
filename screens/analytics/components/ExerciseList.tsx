import { memo } from 'react';
import { Pressable, View } from 'react-native';

import { AgentBadge } from '@/components/ui/agent-badge';
import { AppText } from '@/components/ui/app-text';
import type { AppTheme } from '@/constants/app-themes';
import { designTokens } from '@/constants/design-system';
import type { WeightUnit } from '@/lib/weight';

import {
  type ExerciseHistory,
  METRIC_LABELS,
  type MetricId,
  type MetricSeries,
  formatMetricDelta,
  formatMetricValue,
} from '../analytics-data';
import { styles } from './ExerciseList.styles';
import { Sparkline } from './Sparkline';

const { opacity } = designTokens;

const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

export type ExerciseListItem = {
  history: ExerciseHistory;
  metric: MetricId;
  series: MetricSeries;
  hasPr: boolean;
  delta: number | null;
};

const ExerciseListRow = memo(function ExerciseListRow({
  item,
  rowIndex,
  isSelected,
  theme,
  unit,
  onSelect,
}: {
  item: ExerciseListItem;
  rowIndex: number;
  isSelected: boolean;
  theme: AppTheme;
  unit: WeightUnit;
  onSelect: (name: string) => void;
}) {
  const { history, metric, series, hasPr, delta } = item;
  const count = series.values.length;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: isSelected }}
      accessibilityLabel={`${history.name}, ${METRIC_LABELS[metric].short} ${
        count > 0 ? formatMetricValue(series.values[count - 1], metric, unit) : 'not logged in range'
      }`}
      onPress={() => onSelect(history.name)}
      style={({ pressed }) => [
        styles.row,
        rowIndex > 0 ? { borderTopColor: theme.palette.border, borderTopWidth: 1 } : null,
        isSelected
          ? { backgroundColor: theme.palette.panelSoft }
          : history.hasAgentData
            ? { backgroundColor: `${theme.palette.accentSecondary}0b` }
            : null,
        { opacity: pressed ? opacity.pressedSoft : 1 },
      ]}>
      <View
        style={[styles.selectedBar, { backgroundColor: isSelected ? theme.palette.accent : 'transparent' }]}
      />
      <View style={styles.rowName}>
        <AppText numberOfLines={1}>
          {history.name}
          {hasPr ? <AppText tone="accent"> ★</AppText> : null}
        </AppText>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <AppText variant="micro" tone="muted" numberOfLines={1}>
            {METRIC_LABELS[metric].short} · {shortDate.format(history.lastPerformedAt)}
          </AppText>
          <AgentBadge compact theme={theme} provenance={history.latestAgentProvenance} />
        </View>
      </View>
      <Sparkline
        id={history.name}
        values={series.values}
        color={isSelected ? theme.palette.accent : theme.palette.textMuted}
      />
      <View style={styles.rowValue}>
        <AppText numberOfLines={1}>
          {count > 0 ? formatMetricValue(series.values[count - 1], metric, unit) : '--'}
        </AppText>
        <AppText
          variant="micro"
          numberOfLines={1}
          tone={delta === null || delta === 0 ? 'muted' : delta > 0 ? 'success' : 'danger'}>
          {delta === null ? `${count} session${count === 1 ? '' : 's'}` : formatMetricDelta(delta, metric, unit)}
        </AppText>
      </View>
    </Pressable>
  );
});

/** One compact row per exercise; tapping a row opens it in the chart above. */
export const ExerciseList = memo(function ExerciseList({
  theme,
  items,
  selectedName,
  onSelect,
  unit,
}: {
  theme: AppTheme;
  items: ExerciseListItem[];
  selectedName: string;
  onSelect: (name: string) => void;
  unit: WeightUnit;
}) {
  return (
    <View style={[styles.card, { borderColor: theme.palette.border, backgroundColor: theme.palette.panel }]}>
      <View style={styles.cardHeader}>
        <AppText variant="label">All exercises</AppText>
        <AppText variant="micro" tone="muted">
          Tap to chart
        </AppText>
      </View>

      {items.map((item, rowIndex) => (
        <ExerciseListRow
          key={item.history.name}
          item={item}
          rowIndex={rowIndex}
          isSelected={item.history.name === selectedName}
          theme={theme}
          unit={unit}
          onSelect={onSelect}
        />
      ))}
    </View>
  );
});
