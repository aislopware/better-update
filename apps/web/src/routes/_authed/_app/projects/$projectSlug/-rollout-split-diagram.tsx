import { CheckCircleIcon, GitBranchIcon } from "@phosphor-icons/react";

interface RolloutSplitDiagramProps {
  readonly oldBranchName: string;
  readonly newBranchName: string;
  readonly newBranchPercentage: number;
}

const clampPercentage = (value: number): number => {
  if (Number.isNaN(value) || value < 0) {
    return 0;
  }
  if (value > 100) {
    return 100;
  }
  return Math.round(value);
};

export const RolloutSplitDiagram = ({
  oldBranchName,
  newBranchName,
  newBranchPercentage,
}: RolloutSplitDiagramProps) => {
  const newPercent = clampPercentage(newBranchPercentage);
  const oldPercent = 100 - newPercent;

  return (
    // No `aria-label` here: a plain div has no role that can carry a name, so
    // the one this used to have was thrown away. Nothing is lost by dropping
    // it — the bar is `aria-hidden` decoration and the legend under it already
    // says both branch names and both percentages in words.
    <div className="flex flex-col gap-2">
      <div className="bg-kumo-tint relative h-7 overflow-hidden rounded-lg" aria-hidden="true">
        {oldPercent > 0 ? (
          <div
            className="bg-kumo-badge-neutral/70 absolute inset-y-0 left-0 transition-[width] duration-300"
            style={{ width: `${oldPercent}%` }}
          />
        ) : null}
        {newPercent > 0 ? (
          <div
            className="bg-kumo-contrast absolute inset-y-0 right-0 transition-[width] duration-300"
            style={{ width: `${newPercent}%` }}
          />
        ) : null}
        {oldPercent > 0 && newPercent > 0 ? (
          <div
            className="bg-kumo-base absolute inset-y-0 w-px transition-[left] duration-300"
            style={{ left: `${oldPercent}%` }}
          />
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="text-kumo-subtle flex items-center gap-1.5">
          <span
            className="bg-kumo-badge-neutral/70 size-2 shrink-0 rounded-full"
            aria-hidden="true"
          />
          <GitBranchIcon weight="bold" className="size-3 shrink-0" />
          <span className="font-medium wrap-anywhere">{oldBranchName}</span>
          <span className="tabular-nums">{oldPercent}%</span>
        </div>
        <div className="text-kumo-default flex items-center gap-1.5">
          <span className="bg-kumo-contrast size-2 shrink-0 rounded-full" aria-hidden="true" />
          <GitBranchIcon weight="bold" className="size-3 shrink-0" />
          <span className="font-medium wrap-anywhere">{newBranchName}</span>
          <span className="tabular-nums">{newPercent}%</span>
          {newPercent === 100 ? (
            <CheckCircleIcon
              weight="bold"
              className="text-kumo-success size-3.5"
              aria-label="Rollout at 100%"
            />
          ) : null}
        </div>
      </div>
    </div>
  );
};
